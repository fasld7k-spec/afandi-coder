/**
 * AUTOMATIC RECOVERY (owner, 2026-12-09): the app, not the manager, fixes an agent that ran out of plan,
 * froze, crashed or keeps failing its card, and tells the manager in one line ("X → Y because Z").
 * The manager decides only what the app escalates.
 *
 *  1. OUT OF PLAN: the open card moves to the agent's twin (the same model on another account) with plan
 *     left, at once: card reassigned, handoff section copied, a first prompt that says to read it and go
 *     on in the same worktree. No twin with plan left: the manager gets a ranked list of replacements
 *     (same level first, then plan left, then the owner's liking) and the exact control request.
 *  2. FROZEN OR CRASHED (a doing card, no output and no hook for STALL_MS, or its process gone): the
 *     cheap fixes in order (StallLadder): nudge, Esc plus a re-prompt, restart resuming the session,
 *     a fresh session from the handoff. Each is logged; after FAILS_BEFORE_ESCALATE failed fixes the
 *     manager gets the evidence and a suggested replacement.
 *  3. REPEATED FAILURE: the same card bounced or failed review REPEAT_FAILS times with one model: the
 *     manager is told to try a stronger model or another engine.
 *  4. SEAMLESS HANDOFF: before a switch the agent is asked for a checkpoint when it can still answer;
 *     otherwise one is built from the card, its last mail and its changed files (fallbackSection).
 *
 * Pure: no fs, no electron, the clock passed in. Main: main/autoRecover.ts. test/auto-recover.test.cjs.
 */
import { span } from './limitsText';
import { reviewVerdict } from './modelRecord';
import { parseSolveTwice, writersBeforePick } from './solveTwice';
import { isOfficeStaff } from './officeStaff';

/** Config field (main/config.ts HarnessConfig): `autoRecover?: boolean`, on when absent. */
export const AUTO_RECOVER_DEFAULT = true;
export function autoRecoverOn(cfg: { autoRecover?: unknown } | null | undefined): boolean {
  const v = cfg?.autoRecover;
  return typeof v === 'boolean' ? v : AUTO_RECOVER_DEFAULT;
}

/** A doing card with no terminal output and no hook for this long is a frozen agent. */
export const STALL_MS = 10 * 60_000;
/** How long each fix gets to show a turn before it counts as failed. */
export const STEP_WAIT_MS: Readonly<Record<StallStep, number>> = { nudge: 3 * 60_000, escape: 3 * 60_000, resume: 5 * 60_000, fresh: 5 * 60_000 };
/** After this many failed fixes the manager is told. */
export const FAILS_BEFORE_ESCALATE = 2;
/** An agent that answered a fix with a turn and then went quiet is idle, not frozen: no ladder for this long. */
export const IDLE_OK_MS = 60 * 60_000;
/** The ladder of a card is forgotten after this long with no stall. */
export const LADDER_MEMORY_MS = 2 * 60 * 60_000;
/** Bounces or failed reviews of one card with one model before a stronger model is suggested. */
export const REPEAT_FAILS = 3;
/** How long a live agent gets to write its checkpoint before one is built for it. */
export const CHECKPOINT_WAIT_MS = 3 * 60_000;
/** At most this many replacements are listed for the manager. */
export const REPLACEMENTS_LISTED = 5;

export interface RecoverAgent {
  id: string;
  name?: string;
  provider?: string;
  model?: string | null;
  isGod?: boolean;
  isAssistant?: boolean;
  /** The office secretary (shared/officeStaff.ts): never takes a card. */
  isSecretary?: boolean;
  onHold?: boolean;
  sleeping?: boolean;
  archived?: boolean;
  stopped?: boolean;
  role?: string;
}

export interface RecoverCard {
  id: string;
  alias?: string;
  title?: string;
  description?: string;
  status?: string;
  assignee?: string;
  coder?: string;
  reviewer?: string;
  /** Two solutions (G3, shared/solveTwice.ts), as written on the card. */
  solveTwice?: unknown;
  coders?: unknown;
}

export const nameOf = (a: { id: string; name?: string }): string => a.name || a.id;
export const isTemp = (a: { id: string; role?: string }): boolean => a.role === 'temp' || a.id.startsWith('worker-');

/** The cards an agent is on now: status doing, assigned to it, or one of the two writers of a card solved twice
 *  before its pick (G3: the writer who is not the assignee is on it too). */
export function doingCardsOf(agentId: string, cards: readonly RecoverCard[]): RecoverCard[] {
  return cards.filter((c) => !!c && c.status === 'doing' && (c.assignee === agentId || writersBeforePick(c).includes(agentId)));
}

/**
 * The card patch that moves `from`'s part of `card` to `to`: "assignee" (unless `from` is a writer of a card solved
 * twice who is not its assignee: the other writer keeps it), "coder" when it is `from`, and `from`'s place in
 * "coders" (left as it is when `to` is already there). Null when, before the pick, `to` is the other writer of that
 * card: the two solutions must stay apart. After the pick (writersBeforePick is empty) the winner's card may go to
 * the other writer like any card.
 */
export function handoffPatch(card: RecoverCard, fromId: string, toId: string): { assignee?: string; coder?: string; coders?: string[] } | null {
  const coders = parseSolveTwice(card)?.coders ?? [];
  const apart = writersBeforePick(card);
  if (toId !== fromId && apart.includes(fromId) && apart.includes(toId)) return null;
  const writer = coders.includes(fromId);
  return {
    ...(writer && card.assignee !== fromId ? {} : { assignee: toId }),
    ...(card.coder === fromId ? { coder: toId } : {}),
    ...(writer && !coders.includes(toId) ? { coders: coders.map((id) => (id === fromId ? toId : id)) } : {}),
  };
}

/** A card by its key or alias, any case. */
export function findCard(key: string, cards: readonly RecoverCard[]): RecoverCard | null {
  const k = key.trim().toLowerCase();
  return cards.find((c) => !!c && (c.id.toLowerCase() === k || (!!c.alias && c.alias.toLowerCase() === k))) ?? null;
}

// ─── Replacements ────────────────────────────────────────────────────────────

export interface Candidate {
  id: string;
  name: string;
  provider?: string;
  model?: string | null;
  /** L1..L4, null when unknown. */
  level: number | null;
  /** Plan left in percent, null when no reading. */
  left: number | null;
  /** The owner's liking, −3..+3. */
  pref: number;
}

/** Who may take another agent's card: live, not office staff (the manager, his assistant, the secretary), not a temp,
 *  held or archived one. */
export function mayTakeWork(a: RecoverAgent, fromId: string): boolean {
  return a.id !== fromId && !isOfficeStaff(a) && !a.onHold && !a.archived && !a.stopped && !isTemp(a);
}

const leftRank = (left: number | null): number => (left === null ? 0.5 : left + 1);

/**
 * Replacements for an agent of level `level`, best first: the same level first, then the nearest level
 * (a stronger one before a weaker one), then plan left, then the owner's liking. One known to be out of
 * plan (0% left) is never offered.
 */
export function rankReplacements(level: number | null, cands: readonly Candidate[]): Candidate[] {
  const gap = (c: Candidate): number => {
    if (c.level === null || level === null) return c.level === level ? 0 : 50;
    const d = c.level - level;
    return d >= 0 ? d * 2 : -d * 2 + 1;
  };
  return cands
    .filter((c) => c.left !== 0)
    .slice()
    .sort((a, b) => gap(a) - gap(b) || leftRank(b.left) - leftRank(a.left) || b.pref - a.pref || a.id.localeCompare(b.id));
}

/** Stronger first, then another engine than `provider`, then plan left and liking: for a card that keeps failing. */
export function rankStronger(level: number | null, provider: string | undefined, model: string | null | undefined, cands: readonly Candidate[]): Candidate[] {
  return cands
    .filter((c) => c.left !== 0 && !(c.model === model && c.provider === provider))
    .filter((c) => level === null || c.level === null || c.level > level || (c.level === level && c.provider !== provider))
    .slice()
    .sort((a, b) => (b.level ?? 0) - (a.level ?? 0)
      || Number(b.provider !== provider) - Number(a.provider !== provider)
      || leftRank(b.left) - leftRank(a.left) || b.pref - a.pref || a.id.localeCompare(b.id));
}

/** `1. hoda2 "Hoda 2" agy/gemini-3 L3, 90% left, pref +1` */
export function candidateLine(c: Candidate, i: number): string {
  const bits = [
    `${c.provider ?? '?'}${c.model ? `/${c.model}` : ''}`,
    c.level === null ? 'L?' : `L${c.level}`
  ].join(' ');
  const left = c.left === null ? 'no reading' : `${c.left}% left`;
  const pref = c.pref ? `, pref ${c.pref > 0 ? '+' : ''}${c.pref}` : '';
  return `${i + 1}. ${c.id} "${c.name}" ${bits}, ${left}${pref}`;
}

/** The control request that hands a card over (shared/controlRequest.ts action "handoff"). */
export function handoffCommand(controlDir: string, fromId: string, toId: string, cardId: string, reason: string): string {
  const json = JSON.stringify({ agent: fromId, action: 'handoff', to: toId, card: cardId, reason });
  return `write ${controlDir.replace(/\\/g, '/')}/${fromId}.json containing ${json}`;
}

/** The one line the manager reads after every switch. */
export function switchNote(from: string, to: string, why: string): string {
  return `${from} → ${to} because ${why}`;
}

/** The manager's request when an out of plan agent has no twin with plan left. */
export function noTwinRequest(o: {
  agent: RecoverAgent; card: RecoverCard; resetsAt: number | null; now: number; ranked: readonly Candidate[]; controlDir: string;
}): { subject: string; body: string } {
  const name = nameOf(o.agent);
  const reset = o.resetsAt === null ? 'its reset (time not reported)' : `the reset in ${span(Math.max(0, o.resetsAt - o.now))}`;
  const top = o.ranked.slice(0, REPLACEMENTS_LISTED);
  const subject = `[recover] ${name} is out of plan and no twin has plan left: pick who takes ${o.card.id}`;
  const body = [
    `${name} (${o.agent.id}, ${o.agent.provider ?? '?'}${o.agent.model ? `/${o.agent.model}` : ''}) cannot work until ${reset}. Its card ${o.card.id}${o.card.title ? ` "${o.card.title}"` : ''} is open.`,
    top.length ? 'Replacements, best first (same level, then plan left, then the owner\'s liking):' : 'No other agent can take it now: hold the card until the reset, or start one.',
    ...top.map(candidateLine),
    top.length ? `To hand it over, ${handoffCommand(o.controlDir, o.agent.id, top[0].id, o.card.id, `${name} out of plan`)} (another "to" for another pick). The app moves the card, copies the handoff and tells the new agent to continue in the same worktree.` : '',
    'Or hold the card until the reset.'
  ].filter(Boolean).join('\n');
  return { subject, body };
}

// ─── Handoff sections ────────────────────────────────────────────────────────

const sectionHeading = /^##\s+(.*)$/;
function workIdOfHeading(line: string): string | null {
  const m = sectionHeading.exec(line);
  if (!m) return null;
  const h = m[1].trim();
  const bar = h.indexOf('|');
  return (bar < 0 ? h : h.slice(0, bar)).trim();
}

/** A section of handoff.md for one of these work ids (any case), word for word, or null. */
export function findSection(text: string | null | undefined, workIds: ReadonlyArray<string | undefined>): string | null {
  if (!text) return null;
  const want = new Set(workIds.filter((w): w is string => !!w).map((w) => w.toLowerCase()));
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const id = workIdOfHeading(lines[i]);
    if (id === null || !want.has(id.toLowerCase())) continue;
    let end = i + 1;
    while (end < lines.length && workIdOfHeading(lines[end]) === null) end++;
    return lines.slice(i, end).join('\n').replace(/\s+$/, '');
  }
  return null;
}

/** handoff.md with `section` in place of the one with the same work id, or added at the end. */
export function upsertSection(text: string | null | undefined, section: string): string {
  const id = workIdOfHeading(section.split('\n')[0]);
  const base = text && text.trim() ? text.replace(/\s+$/, '') : '';
  if (id === null) return `${base}${base ? '\n\n' : ''}${section.trim()}\n`;
  const lines = base ? base.split('\n') : [];
  for (let i = 0; i < lines.length; i++) {
    const h = workIdOfHeading(lines[i]);
    if (h === null || h.toLowerCase() !== id.toLowerCase()) continue;
    let end = i + 1;
    while (end < lines.length && workIdOfHeading(lines[end]) === null) end++;
    const out = [...lines.slice(0, i), ...section.trim().split('\n'), ...(end < lines.length ? ['', ...lines.slice(end)] : [])];
    return `${out.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
  }
  return `${base}${base ? '\n\n' : ''}${section.trim()}\n`;
}

const oneLine = (s: string | undefined, max: number): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** A checkpoint the app builds when the agent cannot write one: from the card, its last mail and the
 *  files changed in its worktree. Marked as built, so the reader knows to check the files. */
export function fallbackSection(o: {
  card: RecoverCard; from: RecoverAgent; why: string; now: number;
  lastMail?: { subject?: string; body?: string; created_at?: string } | null;
  files?: readonly string[] | null; workdir?: string | null;
}): string {
  const files = (o.files ?? []).slice(0, 40);
  const t = new Date(o.now);
  const hhmm = `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
  const mail = o.lastMail ? `${oneLine(o.lastMail.subject, 120)}${o.lastMail.body ? `: ${oneLine(o.lastMail.body, 400)}` : ''}` : '';
  return [
    `## ${o.card.id} | ${oneLine(o.card.title, 100) || 'card'}`,
    `_touched: ${t.toISOString()}_`,
    `State: built by the app, not by ${nameOf(o.from)}, because ${o.why}. ${o.card.description ? `Card: ${oneLine(o.card.description, 600)}` : ''}`.trim(),
    `Next: read the files below and the card, check what is done, then finish the card.${mail ? ` ${nameOf(o.from)}'s last mail: ${mail}` : ''}`,
    `Files touched: ${files.length ? '' : 'none found'}${o.workdir ? `(in ${o.workdir.replace(/\\/g, '/')})` : ''}`,
    ...files.map((f) => `- ${f}`),
    'Timeline:',
    `- ${hhmm} ${nameOf(o.from)} stopped: ${o.why}`,
    `Open: whatever the card asks that the files do not show yet.`
  ].join('\n');
}

/** The new agent's first prompt (its wake mail): read the handoff and go on. */
export function continuePrompt(o: { card: RecoverCard; from: RecoverAgent; handoffPath: string | null; workdir?: string | null; why: string; own?: boolean }): string {
  const where = o.workdir ? ` The work so far is in ${o.workdir.replace(/\\/g, '/')}: continue there, on its branch; do not start a new one.` : '';
  const title = o.card.title ? ` "${oneLine(o.card.title, 100)}"` : '';
  return [
    o.own ? `You continue card ${o.card.id}${title} because ${o.why}.` : `You take over card ${o.card.id}${title} from ${nameOf(o.from)} (${o.from.id}) because ${o.why}.`,
    `First read the section "${o.card.id}" in ${o.handoffPath ? o.handoffPath.replace(/\\/g, '/') : 'your handoff.md'} (State, Next, Files touched, Timeline, Open), then continue from Next.${where}`,
    'Keep that section current as you work. Report to whoever gave the card when it is done.'
  ].join(' ');
}

/** The ask a live agent gets before its card moves (rides its next hook as a steer). */
export function handoffCheckpointText(card: RecoverCard, toName: string, handoffPath: string): string {
  return [
    '<checkpoint>',
    `Your card ${card.id} moves to ${toName} now. Update its section in ${handoffPath.replace(/\\/g, '/')} (State, Next, Files touched, Timeline, Open) and its _touched:_ line so ${toName} can continue. Only that file. Then stop work on ${card.id}.`,
    '</checkpoint>'
  ].join('\n');
}

// ─── The stall ladder ────────────────────────────────────────────────────────

export type StallStep = 'nudge' | 'escape' | 'resume' | 'fresh';

export interface StallFacts {
  id: string;
  /** The doing card's key, or null. */
  card: string | null;
  /** It has a live terminal. */
  live: boolean;
  /** Its process ended on its own (crashed, exited, killed) and nothing runs for it. */
  exited: boolean;
  /** Newest terminal output, epoch ms (0: none). */
  lastOutputAt: number;
  /** Newest hook, epoch ms (0: none). */
  lastHookAt: number;
  /** It has ever sent a hook: then only a hook proves a fix worked. */
  hooks: boolean;
  /** Something else holds it on purpose: paused, halted, on hold, asleep, waiting on a person, out of plan. */
  held: boolean;
  /** A restart is allowed (not a temp, a window to run it). */
  canRestart: boolean;
}

export type StallAction =
  | { kind: 'step'; step: StallStep; failures: number; tried: StallStep[] }
  | { kind: 'failed'; step: StallStep; failures: number }
  | { kind: 'recovered'; step: StallStep }
  | { kind: 'escalate'; failures: number; tried: StallStep[]; quietMs: number; exited: boolean }
  | { kind: 'exhausted'; tried: StallStep[] };

interface LadderState {
  card: string;
  tried: Array<{ step: StallStep; at: number }>;
  /** The newest step still waiting for its verdict. */
  pending: boolean;
  failures: number;
  escalated: boolean;
  exhausted: boolean;
  idleOkUntil: number;
  touched: number;
}

export function stepsFor(f: Pick<StallFacts, 'exited' | 'live' | 'canRestart'>): StallStep[] {
  const typed: StallStep[] = f.live && !f.exited ? ['nudge', 'escape'] : [];
  return f.canRestart ? [...typed, 'resume', 'fresh'] : typed;
}

/**
 * One state per agent. `decide` is called on every beat with the agent's facts and returns what to do
 * now, in order. A fix counts as failed when STEP_WAIT_MS pass with no turn after it; the next fix is
 * then taken at once. A fix that brought a turn ends the stall, and quiet after it is idleness for
 * IDLE_OK_MS (an agent waiting on a review is not frozen). The ladder goes on from where it was if the
 * same card stalls again, so a fix that only seemed to work is not tried in a loop.
 */
export class StallLadder {
  private readonly state = new Map<string, LadderState>();

  constructor(private readonly opts: { stallMs?: number } = {}) {}

  decide(f: StallFacts, now: number): StallAction[] {
    let s = this.state.get(f.id);
    if (!f.card) { this.state.delete(f.id); return []; }
    if (s && (s.card !== f.card || now - s.touched > LADDER_MEMORY_MS)) { this.state.delete(f.id); s = undefined; }
    if (f.held) return [];
    const proof = f.hooks ? f.lastHookAt : Math.max(f.lastHookAt, f.lastOutputAt);
    const out: StallAction[] = [];
    if (s?.pending) {
      const last = s.tried[s.tried.length - 1];
      if (proof > last.at && !f.exited) {
        s.pending = false;
        s.idleOkUntil = now + IDLE_OK_MS;
        s.touched = now;
        return [{ kind: 'recovered', step: last.step }];
      }
      if (now - last.at < STEP_WAIT_MS[last.step]) return [];
      s.pending = false;
      s.failures += 1;
      s.touched = now;
      out.push({ kind: 'failed', step: last.step, failures: s.failures });
    } else {
      const quiet = now - Math.max(f.lastOutputAt, f.lastHookAt);
      const stalled = f.exited || (f.live && quiet >= (this.opts.stallMs ?? STALL_MS) && !(s && now < s.idleOkUntil));
      if (!stalled) return [];
    }
    if (!s) {
      s = { card: f.card, tried: [], pending: false, failures: 0, escalated: false, exhausted: false, idleOkUntil: 0, touched: now };
      this.state.set(f.id, s);
    }
    if (s.exhausted) return out;
    const done = new Set(s.tried.map((t) => t.step));
    const next = stepsFor(f).find((st) => !done.has(st));
    const tried = s.tried.map((t) => t.step);
    const quietMs = now - Math.max(f.lastOutputAt, f.lastHookAt);
    if (!s.escalated && (s.failures >= FAILS_BEFORE_ESCALATE || !next)) {
      s.escalated = true;
      out.push({ kind: 'escalate', failures: s.failures, tried, quietMs, exited: f.exited });
    }
    if (!next) {
      s.exhausted = true;
      if (tried.length) out.push({ kind: 'exhausted', tried });
      return out;
    }
    s.tried.push({ step: next, at: now });
    s.pending = true;
    s.touched = now;
    out.push({ kind: 'step', step: next, failures: s.failures, tried });
    return out;
  }

  forget(agentId: string): void { this.state.delete(agentId); }
}

/** The text of each typed fix. */
export function nudgeText(card: RecoverCard, quietMs: number): string {
  return `[recover] You have been quiet for ${span(quietMs)} on card ${card.id}${card.title ? ` "${oneLine(card.title, 80)}"` : ''}. Continue it now; if you are blocked or waiting, set the card's status and say so in one line.`;
}
export function rePromptText(card: RecoverCard, handoffPath: string | null): string {
  return `[recover] Your last step was stopped because nothing moved. Read the section "${card.id}" in ${handoffPath ? handoffPath.replace(/\\/g, '/') : 'your handoff.md'} and continue card ${card.id} from Next. Avoid the step that hung (a long command: run it in the background or with a time limit).`;
}

/** The manager's message when the fixes failed. */
export function stallEscalation(o: {
  agent: RecoverAgent; card: RecoverCard; failures: number; tried: readonly StallStep[]; quietMs: number; exited: boolean;
  exit?: { exitCode?: number; signal?: number } | null; ranked: readonly Candidate[]; controlDir: string;
}): { subject: string; body: string } {
  const name = nameOf(o.agent);
  const what = o.exited
    ? `its process ended${typeof o.exit?.exitCode === 'number' ? ` (exit ${o.exit.exitCode})` : ''}${typeof o.exit?.signal === 'number' && o.exit.signal ? ` (signal ${o.exit.signal})` : ''}`
    : `no output and no hook for ${span(o.quietMs)}`;
  const top = o.ranked.slice(0, 3);
  return {
    subject: `[recover] ${name} is stuck on ${o.card.id}: ${o.failures} fix${o.failures === 1 ? '' : 'es'} failed`,
    body: [
      `${name} (${o.agent.id}) has card ${o.card.id}${o.card.title ? ` "${o.card.title}"` : ''} in doing and ${what}.`,
      `The app tried: ${o.tried.length ? o.tried.join(', ') : 'nothing it can do for this agent'}${o.failures ? `; ${o.failures} brought no turn` : ''}. It goes on with the next fix if one is left; it never waits on you.`,
      top.length ? 'Suggested replacements, best first:' : 'No other agent can take the card now.',
      ...top.map(candidateLine),
      top.length ? `To move the card, ${handoffCommand(o.controlDir, o.agent.id, top[0].id, o.card.id, `${name} stuck`)}.` : '',
      'Decide only this: move the card, or leave it to the app\'s next fix.'
    ].filter(Boolean).join('\n')
  };
}

// ─── Repeated failure on one card ────────────────────────────────────────────

export interface MailLike { from?: string; to?: string; act?: string; subject?: string; body?: string; work?: string; created_at?: string }

/** Failed reviews sent to each card's author (its coder, else its assignee), per card. */
export function reviewFails(cards: readonly RecoverCard[], mail: readonly MailLike[]): Map<string, number> {
  const out = new Map<string, number>();
  const byKey = new Map<string, RecoverCard>();
  for (const c of cards) {
    if (!c || typeof c.id !== 'string') continue;
    byKey.set(c.id.toLowerCase(), c);
    if (c.alias) byKey.set(c.alias.toLowerCase(), c);
  }
  for (const m of mail) {
    if (!m || m.act === 'query' || !m.work) continue;
    const c = byKey.get(m.work.trim().toLowerCase());
    if (!c) continue;
    const author = c.coder || c.assignee;
    if (!author || m.from === author || m.to !== author) continue;
    const text = `${m.subject ?? ''}\n${m.body ?? ''}`;
    if (!(c.reviewer && m.from === c.reviewer) && !/\breview/i.test(text)) continue;
    if (reviewVerdict(text) !== 'fail') continue;
    out.set(c.id, (out.get(c.id) ?? 0) + 1);
  }
  return out;
}

/**
 * Bounces per card and author (a card set back from done, or from doing to todo, with the same
 * assignee), counted from the card statuses seen on each beat; and the suggestion, once per card,
 * author and model, when bounces or failed reviews reach REPEAT_FAILS.
 */
export class RepeatFailures {
  private readonly last = new Map<string, { status?: string; assignee?: string }>();
  private readonly bounces = new Map<string, number>();
  private readonly told = new Set<string>();

  /** Feed the cards; returns the cards now due a suggestion: { card, author, model, count }. */
  check(cards: readonly RecoverCard[], fails: ReadonlyMap<string, number>, modelOf: (agentId: string) => string | null | undefined): Array<{ card: RecoverCard; author: string; model: string; count: number }> {
    const due: Array<{ card: RecoverCard; author: string; model: string; count: number }> = [];
    for (const c of cards) {
      if (!c || typeof c.id !== 'string') continue;
      const prev = this.last.get(c.id);
      this.last.set(c.id, { status: c.status, assignee: c.assignee });
      const author = c.coder || c.assignee;
      if (!author) continue;
      const bk = `${c.id}|${author}`;
      if (prev && prev.assignee === c.assignee
        && ((prev.status === 'done' && c.status !== 'done') || (prev.status === 'doing' && c.status === 'todo'))) {
        this.bounces.set(bk, (this.bounces.get(bk) ?? 0) + 1);
      }
      if (c.status === 'done') continue;
      const count = Math.max(this.bounces.get(bk) ?? 0, fails.get(c.id) ?? 0);
      const model = modelOf(author);
      if (count < REPEAT_FAILS || !model) continue;
      const key = `${c.id}|${author}|${model}`;
      if (this.told.has(key)) continue;
      this.told.add(key);
      due.push({ card: c, author, model, count });
    }
    return due;
  }
}

/** The manager's message for a card that keeps failing with one model. */
export function repeatFailureMessage(o: {
  card: RecoverCard; author: RecoverAgent; count: number; ranked: readonly Candidate[]; controlDir: string;
}): { subject: string; body: string } {
  const name = nameOf(o.author);
  const top = o.ranked.slice(0, 3);
  return {
    subject: `[recover] ${o.card.id} failed ${o.count} times with ${name} (${o.author.model ?? 'its model'}): try a stronger model or another engine`,
    body: [
      `Card ${o.card.id}${o.card.title ? ` "${o.card.title}"` : ''} bounced or failed review ${o.count} times with ${name} (${o.author.id}, ${o.author.provider ?? '?'}${o.author.model ? `/${o.author.model}` : ''}).`,
      top.length ? 'Stronger models or other engines, best first:' : 'No stronger model or other engine is free now; split the card or ask the human.',
      ...top.map(candidateLine),
      top.length ? `To move it, ${handoffCommand(o.controlDir, o.author.id, top[0].id, o.card.id, `failed ${o.count} times`)}.` : ''
    ].filter(Boolean).join('\n')
  };
}
