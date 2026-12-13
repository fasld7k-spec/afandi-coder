/**
 * FULL BUILD PER AGENT (owner, 2026-12-09/10). One switch per agent: while it is on, the app keeps the agent
 * going turn after turn (its Stop hook) until every card of its task is done, deciding for the owner on
 * everything that is not binding. Spec: docs/superpowers/specs/2026-12-09-agent-full-build-design.md.
 *
 * State: `<hive>/agent-builds.json`, `{ "<agentId>": AgentBuildState }`, written only by the app
 * (main/agentBuildStore.ts). The task is a set of card ids: the agent's open cards at switch-on, plus every
 * card newly assigned to it; a card handed to someone else, archived or deleted leaves it.
 *
 * Mirrors the manager's project build (shared/fullBuild.ts) and shares its loop guard numbers.
 * Pure: no fs, no clock (times come in). test/agent-build.test.cjs.
 */

import { MAX_BUILD_TURNS, NO_PROGRESS_TURNS, STALL_TURNS } from './fullBuild';

export const AGENT_BUILDS_FILE = 'agent-builds.json';

/** Why the app stopped prompting: the loop guard, the turn cap, the owner's Stop buttons, an app restart. */
export type AgentBuildPause = 'stalled' | 'turnCap' | 'ownerStop' | 'restart';
const PAUSES: readonly AgentBuildPause[] = ['stalled', 'turnCap', 'ownerStop', 'restart'];

export interface AgentBuildState {
  agentId: string;
  on: boolean;
  /** ISO time the switch was turned on (or resumed). */
  since: string;
  /** The agent's counted turns while on. */
  turns: number;
  /** Turns in a row that ended with no progress. */
  noProgress: number;
  /** Continuations sent by the app. */
  prompts: number;
  /** How many times the loop guard asked for another approach. */
  approachChanges: number;
  /** The progress signature at the last counted Stop (computed by the store). */
  lastSig: string;
  /** Card ids that make up the task. */
  cards: string[];
  paused?: AgentBuildPause;
  /** ISO time the final report was asked for (the switch turned itself off). */
  finishedAt?: string;
  /** ISO time of the newest request to the agent from the owner or the manager, as last seen in the log (the store
   *  keeps it so the answer survives the log tail it scans; never moved backwards). */
  lastAskedAt?: string;
  /** ISO time of the agent's newest `done` to the manager, kept the same way. */
  lastDoneAt?: string;
  /** The task cards as last seen on the board, so the report can name a card hygiene archived before it
   *  (at most MEMO_MAX, oldest first, the oldest that left the task dropped first). A list, not an object: an object
   *  puts integer-like ids first, whatever their age. */
  memo?: MemoCard[];
}

/** One switch as the headers get it (main/agentBuildStore.ts agentBuildList): the state, plus whether the Stop rule
 *  would let the agent idle for others now (agentWaiting), so the renderer keeps no copy of that rule. */
export type AgentBuildEntry = AgentBuildState & { waiting: boolean };

/** A task card as the store last saw it. */
export interface MemoCard {
  id: string;
  title: string;
  status: CardView['status'];
  result?: string;
}

export const MEMO_MAX = 60;
/** A memo card's result is cut to this many characters. */
export const MEMO_RESULT_MAX = 300;

/** One memo card, its result cut to MEMO_RESULT_MAX. */
function memoCard(id: string, title: string, status: CardView['status'], result: unknown): MemoCard {
  const r = typeof result === 'string' ? result.slice(0, MEMO_RESULT_MAX) : '';
  return { id, title, status, ...(r ? { result: r } : {}) };
}

/** What the decision needs of a board card. */
export interface CardView {
  id: string;
  title: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  assignee?: string;
  /** Both writers of a card solved twice, only before the pick (shared/solveTwice.ts writersBeforePick): the card
   *  is each writer's own until then, so the writer who is not the assignee is never told to make a card. */
  coders?: string[];
  archived?: boolean;
  result?: string;
  dependsOn: string[];
}

export type AgentStopDecision =
  | { kind: 'none' }
  | { kind: 'continue'; text: string; log: 'agentbuild-continue' | 'agentbuild-change-approach' }
  | { kind: 'report'; text: string }
  | { kind: 'pause'; reason: AgentBuildPause };

export interface AgentStopInput {
  /** The whole board. */
  cards: CardView[];
  /** Progress signature computed by the store. */
  sig: string;
  /** Inbox messages not already shown mid-turn. */
  waitingMail: number;
  /** The owner's own message is queued in the renderer. */
  ownerQueued: boolean;
  /** An owner stop (stopWork.ts) reaches this agent. */
  ownerStopped: boolean;
  /** The agent's last 'done' to the manager is newer than any request to it from the owner or the manager (the app's
   *  own mail from 'system' is not a request, Ruling 13). */
  reportedAfterRequest: boolean;
  nowIso: string;
}

/** What the agent is told about deciding for the owner while the switch is on (spec, "Decisions for the owner"). */
export const DECISION_RULES = [
  'Decide for the owner: take the choice a careful senior would take for this project, and write one line on the card per decision: "DECISION: <what> because <why>".',
  'Binding things are NOT decided alone: spending money or starting a paid plan, entering or sharing secrets (passwords, keys, tokens), deleting what cannot be restored, publishing or sending anything outside the office, touching production, or a change of scope the owner did not ask for. For these send the owner one mail (to: "human", act "query", subject starting "Full Build: needs you"), keep the card "doing" (never "blocked" for this), and go on with every part that does not depend on the answer. If nothing else can move, take the safe, reversible choice, write it as a DECISION line and go on; undo it if the reply says otherwise.',
  'Never wait for a reply inside a turn.',
  'When your part is finished and goes to review, send the manager your result with act "done" and end your turn; do not set your own card "done" (the manager does after review).',
].join('\n');

const MAKE_ONE_CARD = 'You have no card for this task yet: make one card from the last thing you were asked, assign it to yourself, status "doing", then work on it.';

const nonNeg = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const iso = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : undefined);

/** A fresh, switched-on state. */
export function newAgentBuild(agentId: string, cards: string[], nowIso: string): AgentBuildState {
  return { agentId, on: true, since: nowIso, turns: 0, noProgress: 0, prompts: 0, approachChanges: 0, lastSig: '', cards: [...cards] };
}

const STATUSES: readonly CardView['status'][] = ['todo', 'doing', 'blocked', 'done'];

/** The memo from the file: a list of `{ id, title, status, result? }` (or the first form, an object by id); good rows
 *  kept (the newest MEMO_MAX, one per id, results cut), anything else dropped. */
function parseMemo(raw: unknown): MemoCard[] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const pairs: Array<[unknown, unknown]> = Array.isArray(raw)
    ? raw.map((v) => [v && typeof v === 'object' ? (v as Record<string, unknown>).id : undefined, v])
    : Object.entries(raw as Record<string, unknown>);
  const rows = new Map<string, MemoCard>();
  for (const [id, v] of pairs) {
    if (typeof id !== 'string' || !id.trim() || !v || typeof v !== 'object') continue;
    const m = v as Record<string, unknown>;
    const status = STATUSES.find((st) => st === m.status);
    if (typeof m.title !== 'string' || !status) continue;
    rows.delete(id);
    rows.set(id, memoCard(id, m.title, status, m.result));
  }
  return rows.size ? [...rows.values()].slice(-MEMO_MAX) : undefined;
}

/** One entry from the file; null when it is not a build state (no boolean `on`). */
function parseEntry(key: string, raw: unknown): AgentBuildState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.on !== 'boolean') return null;
  const cards = Array.isArray(r.cards) ? r.cards.filter((c): c is string => typeof c === 'string' && c.trim() !== '') : [];
  const paused = PAUSES.find((p) => p === r.paused);
  const finishedAt = iso(r.finishedAt);
  const lastAskedAt = iso(r.lastAskedAt);
  const lastDoneAt = iso(r.lastDoneAt);
  const memo = parseMemo(r.memo);
  return {
    agentId: typeof r.agentId === 'string' && r.agentId.trim() ? r.agentId : key,
    on: r.on,
    since: iso(r.since) ?? new Date(0).toISOString(),
    turns: nonNeg(r.turns),
    noProgress: nonNeg(r.noProgress),
    prompts: nonNeg(r.prompts),
    approachChanges: nonNeg(r.approachChanges),
    lastSig: typeof r.lastSig === 'string' ? r.lastSig : '',
    cards: [...new Set(cards)],
    ...(paused ? { paused } : {}),
    ...(finishedAt ? { finishedAt } : {}),
    ...(lastAskedAt ? { lastAskedAt } : {}),
    ...(lastDoneAt ? { lastDoneAt } : {}),
    ...(memo ? { memo } : {}),
  };
}

/** Read agent-builds.json's content: good entries kept, anything else dropped. Never throws. */
export function parseAgentBuilds(raw: unknown): Record<string, AgentBuildState> {
  const out: Record<string, AgentBuildState> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const s = parseEntry(key, value);
    if (s) out[key] = s;
  }
  return out;
}

const mine = (agentId: string, c: CardView): boolean => (c.assignee === agentId || !!c.coders?.includes(agentId)) && !c.archived;

/** The agent's open cards (todo or doing, assigned to it, not archived), in board order. */
export function openCardsOf(agentId: string, board: CardView[]): string[] {
  return board.filter((c) => mine(agentId, c) && (c.status === 'todo' || c.status === 'doing')).map((c) => c.id);
}

/**
 * The task now: the state's cards still on the board, still the agent's and not archived, then every open card
 * newly assigned to it.
 */
export function taskCardIds(s: AgentBuildState, board: CardView[]): string[] {
  const byId = new Map(board.map((c) => [c.id, c]));
  const kept = s.cards.filter((id) => {
    const c = byId.get(id);
    return !!c && mine(s.agentId, c);
  });
  const seen = new Set(kept);
  return [...kept, ...openCardsOf(s.agentId, board).filter((id) => !seen.has(id))];
}

const cardLine = (c: Pick<CardView, 'id' | 'title' | 'status' | 'result'>): string =>
  `- [${c.id}] ${c.title} (${c.status})${c.result?.trim() ? ` — ${c.result.trim()}` : ''}`;

/**
 * The memo updated from the board: every card of the task now, as it stands, after the ones seen before (those that
 * left the task first, so they are the first dropped past MEMO_MAX). The same object when nothing changed.
 */
export function noteMemo(s: AgentBuildState, board: CardView[]): AgentBuildState {
  const byId = new Map(board.map((c) => [c.id, c]));
  const now = taskCardIds(s, board).map((id) => byId.get(id)).filter((c): c is CardView => !!c);
  if (!now.length && !s.memo) return s;
  const seen = new Set(now.map((c) => c.id));
  const rows = (s.memo ?? []).filter((m) => !seen.has(m.id));
  for (const c of now) rows.push(memoCard(c.id, c.title, c.status, c.result));
  const memo = rows.slice(-MEMO_MAX);
  return JSON.stringify(memo) === JSON.stringify(s.memo ?? []) ? s : { ...s, memo };
}

/** A card held back by others: blocked (an ASK ME question to the manager), or waiting on a card that is not done. */
function heldByOthers(c: CardView, byId: Map<string, CardView>): boolean {
  if (c.status === 'blocked') return true;
  return c.dependsOn.some((id) => {
    const dep = byId.get(id);
    return !!dep && !dep.archived && dep.status !== 'done';
  });
}

/** The cards that left the task (handed on, archived, deleted): from the memo when it saw them, with their result. */
function leftLines(s: AgentBuildState, task: Set<string>): string[] {
  const memo = new Map((s.memo ?? []).map((m) => [m.id, m]));
  const ids = [...new Set([...memo.keys(), ...s.cards])].filter((id) => !task.has(id));
  return ids.map((id) => {
    const m = memo.get(id);
    return m ? `${cardLine(m)} (left your task)` : `- [${id}] (left your task)`;
  });
}

/** Waiting on others (spec): every open card held by others, or reported to the manager with at most one card of its
 *  own left (the one under review); more means work remains. */
function waitingOn(open: CardView[], byId: Map<string, CardView>, reportedAfterRequest: boolean): boolean {
  const free = open.filter((c) => !heldByOthers(c, byId)).length;
  return (reportedAfterRequest && free <= 1) || (open.length > 0 && free === 0);
}

/**
 * The switch shows "waiting on others" (agentBuildList computes it for the renderer): on, not paused, not finished,
 * and the Stop decision would let the agent idle for others.
 */
export function agentWaiting(s: AgentBuildState, board: CardView[], reportedAfterRequest: boolean): boolean {
  if (!s.on || s.paused) return false;
  if (finishedReport(s, board, s.since)) return false;
  const byId = new Map(board.map((c) => [c.id, c]));
  const open = taskCardIds(s, board).map((id) => byId.get(id)).filter((c): c is CardView => !!c && c.status !== 'done');
  return waitingOn(open, byId, reportedAfterRequest);
}

/**
 * The task is finished: every card done, or every card of a task that had some left it (handed on, archived, deleted).
 * Then the report decision and the state to write (off, finishedAt); else null. Used at the agent's Stop and, for an
 * agent that sits idle while the manager closes its last card, by the app's beat (Ruling 19).
 */
export function finishedReport(s: AgentBuildState, board: CardView[], nowIso: string): { decision: Extract<AgentStopDecision, { kind: 'report' }>; state: AgentBuildState } | null {
  if (!s.on) return null;
  const byId = new Map(board.map((c) => [c.id, c]));
  const cards = taskCardIds(s, board);
  const task = cards.map((id) => byId.get(id)).filter((c): c is CardView => !!c);
  const allDone = task.length > 0 && task.every((c) => c.status === 'done');
  const allLeft = task.length === 0 && s.cards.length > 0;
  if (!allDone && !allLeft) return null;
  const { paused: _paused, ...rest } = s;
  return {
    decision: {
      kind: 'report',
      text: [
        '[FULL BUILD] Your task is finished. Send the owner one report now as mail to "human": what was done per card, the DECISION lines you wrote, and what waits on him. Full Build is now off for you; after the report, work normally.',
        ...task.map(cardLine),
        ...leftLines(s, new Set(cards)),
      ].join('\n'),
    },
    state: { ...rest, on: false, cards, finishedAt: nowIso },
  };
}

const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * What to do when the agent's turn ends while its switch is on (spec, "At the end of each turn").
 * Returns the decision and the state to write.
 */
export function onAgentStop(s: AgentBuildState, input: AgentStopInput): { decision: AgentStopDecision; state: AgentBuildState } {
  const none = { kind: 'none' } as const;
  if (!s.on) return { decision: none, state: s };
  if (input.ownerStopped) return { decision: { kind: 'pause', reason: 'ownerStop' }, state: { ...s, paused: 'ownerStop' } };
  if (input.ownerQueued) return { decision: none, state: s };

  const byId = new Map(input.cards.map((c) => [c.id, c]));
  const cards = taskCardIds(s, input.cards);
  const task = cards.map((id) => byId.get(id)).filter((c): c is CardView => !!c);
  const open = task.filter((c) => c.status !== 'done');

  // Every card done, or every card of a task that had some left it: report once, also when the build is paused (its
  // cards can still reach done while it is).
  const finished = finishedReport(s, input.cards, input.nowIso);
  if (finished) return finished;
  if (s.paused) return { decision: none, state: s };

  // Waiting on others: idle, the switch stays on, no turn and no stall counted. Having reported to the manager
  // counts only while at most one card of its own is left (the one under review); more means work remains.
  if (waitingOn(open, byId, input.reportedAfterRequest)) {
    const same = sameList(cards, s.cards) && s.lastSig === input.sig;
    return { decision: none, state: same ? s : { ...s, cards, lastSig: input.sig } };
  }

  const turns = s.turns + 1;
  const progressed = input.sig !== s.lastSig || !sameList(cards, s.cards);
  const noProgress = progressed ? 0 : s.noProgress + 1;
  const counted = { ...s, cards, turns, noProgress, lastSig: input.sig };
  if (turns >= MAX_BUILD_TURNS) return { decision: { kind: 'pause', reason: 'turnCap' }, state: { ...counted, paused: 'turnCap' } };
  if (noProgress >= STALL_TURNS) return { decision: { kind: 'pause', reason: 'stalled' }, state: { ...counted, paused: 'stalled' } };

  const approach = noProgress > 0 && noProgress % NO_PROGRESS_TURNS === 0;
  const mail = input.waitingMail > 0
    ? [`You have ${input.waitingMail} message${input.waitingMail === 1 ? '' : 's'} waiting; read your inbox first.`]
    : [];
  const text = [
    ...mail,
    `[FULL BUILD] Turn ${turns}: keep going without asking the owner.`,
    ...(open.length ? ['Your open cards:', ...open.map(cardLine)] : [MAKE_ONE_CARD]),
    ...(approach ? [`NO PROGRESS for ${noProgress} turns: change approach now. Split the step, try another way, or mark only that part as waiting on the owner (one "Full Build: needs you" mail) and go on with the rest. Write what you changed as a DECISION line.`] : []),
    DECISION_RULES,
  ].join('\n');
  return {
    decision: { kind: 'continue', text, log: approach ? 'agentbuild-change-approach' : 'agentbuild-continue' },
    state: { ...counted, prompts: s.prompts + 1, approachChanges: s.approachChanges + (approach ? 1 : 0) },
  };
}

/** The first prompt when the switch turns on (or resumes) and the agent is idle. */
export function agentStartText(cards: CardView[]): string {
  return [
    '[FULL BUILD ON] The owner turned on Full Build for you: work turn after turn until every card of your task is done, without asking the owner.',
    ...(cards.length ? ['Your cards:', ...cards.map(cardLine)] : [MAKE_ONE_CARD]),
    DECISION_RULES,
  ].join('\n');
}
