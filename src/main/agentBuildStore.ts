/**
 * Full Build per agent on disk, and its Stop handler (shared/agentBuild.ts says what it is).
 *
 *  - readAgentBuilds / agentBuildList: `<hive>/agent-builds.json`, for the switch in the headers.
 *  - agentBuildSet: the owner's switch. On (or Resume when paused): the task's cards, and the start mail to the agent
 *    (a quiet note for a temp). Off: `on:false`, and one quiet note to the agent.
 *  - agentBuildOnStop: the Stop hook of an agent whose switch is on. Gathers what the decision needs (the board, the
 *    progress signature, unseen mail, the owner's queue and stops, its last report), writes the state back, logs, and
 *    returns the text that makes the agent go on (or null to let it idle).
 *  - agentBuildRestartPause: at app start, every switch that was on comes back paused ('restart'): nothing is sent
 *    until the owner presses Resume.
 *  - agentBuildOwnerStop: the owner's Stop buttons pause the switches of the agents they reach, at stop time (Ruling 18:
 *    a halted agent's Stop hook is answered by the halt before any continuation runs).
 *  - agentBuildIdleSweep: off the Stop path, on the worker beat: an idle agent whose task the manager finished gets the
 *    report as mail (Ruling 19).
 *  - An entry whose agent is gone, archived or a stopped temp is closed (on:false, no alert) by the list, the restart
 *    pause, the Stop handler and the beat (Ruling 20).
 *
 * Follow-ups (owner, 10 Dec 2026): the newest request to the agent and its newest `done` are kept in its entry
 * (lastAskedAt, lastDoneAt) so they outlive the log tail; an engine with no Stop hook is refused ('engine'); in a
 * working folder another live agent shares, the tree part of the signature is the agent's own written files
 * (main/agentBuildFiles.ts) instead of git; the entry keeps a memo of its task cards for the report; the list carries
 * `waiting` (the Stop rule); a Resume whose cards are all done goes straight to the report.
 *
 * The Stop handler and the readers never throw (a failure there means no continuation); agentBuildSet can, on a disk
 * error, into its IPC answer. test/agent-build-store.test.cjs.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { HiveManager } from './hive';
import { haltsAtHook, ownerStopOf } from './stopWork';
import {
  AGENT_BUILDS_FILE, agentStartText, agentWaiting, finishedReport, newAgentBuild, noteMemo, onAgentStop, openCardsOf,
  parseAgentBuilds, taskCardIds, type AgentBuildEntry, type AgentBuildState, type CardView,
} from '../shared/agentBuild';
import { writersBeforePick } from '../shared/solveTwice';
import { STATUS_PREFIX } from '../shared/broadcast';
import { isTempAgentId } from '../shared/tempAgent';
import { isOfficeStaff } from '../shared/officeStaff';

type HiveLike = Pick<HiveManager, 'root' | 'registry' | 'tasks' | 'inbox' | 'send' | 'appendLog' | 'logTail'>;

export interface AgentBuildDeps {
  /** The owner's own message for this agent is queued in the renderer. */
  ownerQueued(agentId: string): boolean;
  /** This inbox message was already shown to the agent (a wake or mid-turn mail). */
  wasShown(agentId: string, msgId: string): boolean;
  /** The agent's engine has no Stop hook that can continue a turn: the text goes as mail. */
  viaMail: boolean;
  /** The working tree's part of the progress signature (tests); gitTreeSig by default. Null: git failed or was slow. */
  treeSig?(cwd: string): string | null;
  /** The app has a control prompt waiting to be typed into this agent (a compact, an accepted clear): its Stop is
   *  left alone so the prompt can go in (Ruling 22). */
  controlPromptWaiting?(agentId: string): boolean;
  /** The files the agent wrote during its build (main/agentBuildFiles.ts): the tree part of the signature when another
   *  live agent works in the same folder. */
  touchedFiles?(agentId: string): string[];
}

function safeId(id: unknown): id is string { return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id) && !id.includes('..'); }

function filePath(root: string): string { return join(root, AGENT_BUILDS_FILE); }

/** Every agent's state; a missing or damaged file reads as empty. Never throws. */
export function readAgentBuilds(root: string): Record<string, AgentBuildState> {
  try {
    const raw = JSON.parse(readFileSync(filePath(root), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    // Only agent-id keys reach the parser (no `__proto__` or other odd keys).
    return parseAgentBuilds(Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([k]) => safeId(k))));
  } catch { return {}; }
}

function writeAgentBuilds(root: string, all: Record<string, AgentBuildState>): void {
  const path = filePath(root);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

/** Write one agent's entry over what is on disk now (the other agents' entries as they are). */
function writeOne(root: string, s: AgentBuildState): void {
  writeAgentBuilds(root, { ...readAgentBuilds(root), [s.agentId]: s });
}

type Reg = ReturnType<HiveLike['registry']>;

/** A temp (shared/tempAgent.ts): its id, or its registry role. */
const isTemp = (reg: Reg, agentId: string): boolean => isTempAgentId(agentId) || reg.agents[agentId]?.role === 'temp';

/**
 * The agent will not come back to its task (Ruling 20): gone from the registry, archived, or a temp that is stopped.
 * A lasting agent that is only stopped (a former manager, an app quit) is not: it is restored and goes on.
 */
function agentGone(reg: Reg, agentId: string): boolean {
  const a = reg.agents[agentId];
  if (!a) return true;
  if (a.archived) return true;
  return isTemp(reg, agentId) && a.stopped === true;
}

/** Close an entry whose agent is gone: off, finished, no report and no alert. */
function closed(s: AgentBuildState, nowIso: string): AgentBuildState {
  const { paused: _paused, ...rest } = s;
  return { ...rest, on: false, finishedAt: nowIso };
}

/** Close every switched-on entry of a gone agent in `all` (logged once each). True when any was closed. */
function closeGone(hive: HiveLike, all: Record<string, AgentBuildState>, nowIso: string): boolean {
  const reg = hive.registry();
  let changed = false;
  for (const [id, s] of Object.entries(all)) {
    if (!s.on || !agentGone(reg, id)) continue;
    all[id] = closed(s, nowIso);
    changed = true;
    try { hive.appendLog({ kind: 'agentbuild-closed', agentId: id }); } catch { /* best effort */ }
  }
  return changed;
}

/**
 * Every agent's switch, for the headers, each with `waiting` (the Stop decision's rule, shared/agentBuild.ts
 * agentWaiting, its report to the manager included). Entries of gone agents are closed on the way; the request times
 * and memo of every entry that is on are brought up to date, paused ones too (a done sent while paused must still count
 * after Resume).
 */
export function agentBuildList(hive: HiveLike, nowIso = new Date().toISOString()): AgentBuildEntry[] {
  try {
    const root = hive.root();
    if (!root) return [];
    const all = readAgentBuilds(root);
    let changed = false;
    try { changed = closeGone(hive, all, nowIso); } catch { /* shown as read; closed next time */ }
    const out: AgentBuildEntry[] = [];
    let board: CardView[] | null = null;
    let tail: unknown[] | null = null;
    for (const [id, s0] of Object.entries(all)) {
      let s = s0;
      let waiting = false;
      if (s.on) {
        try {
          const reg = hive.registry();
          board ??= boardOf(hive);
          tail ??= logTailOf(hive, TAIL);
          const asked = askedFrom(tail, reg, id, s);
          const next = noteMemo(withAsked(s, asked), board);
          if (next !== s) { all[id] = next; s = next; changed = true; }
          waiting = agentWaiting(s, board, asked.reported); // false while paused
        } catch { waiting = false; }
      }
      out.push({ ...s, waiting });
    }
    try { if (changed) writeAgentBuilds(root, all); } catch { /* written next time */ }
    return out;
  } catch { return []; }
}

const STATUSES: ReadonlySet<string> = new Set(['todo', 'doing', 'blocked', 'done']);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** The board as the decision sees it; malformed rows are skipped. */
function boardOf(hive: HiveLike): CardView[] {
  const t = hive.tasks() as { tasks?: unknown } | null;
  const rows = Array.isArray(t?.tasks) ? t.tasks as unknown[] : [];
  const out: CardView[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const c = row as Record<string, unknown>;
    const id = str(c.id);
    if (!id || typeof c.status !== 'string' || !STATUSES.has(c.status)) continue;
    const assignee = str(c.assignee);
    const result = str(c.result);
    // Two solutions (G3): before the pick the card is both writers' own; after it only the winner's (assignee).
    const coders = writersBeforePick(c);
    out.push({
      id,
      title: typeof c.title === 'string' ? c.title : '',
      status: c.status as CardView['status'],
      ...(assignee ? { assignee } : {}),
      ...(coders.length ? { coders } : {}),
      ...(c.archived === true ? { archived: true } : {}),
      ...(result ? { result } : {}),
      dependsOn: Array.isArray(c.dependsOn) ? c.dependsOn.filter((d): d is string => typeof d === 'string') : [],
    });
  }
  return out;
}

const isManager = (reg: Reg, agentId: string): boolean =>
  agentId === (reg.godId ?? 'god') || reg.agents[agentId]?.isGod === true;
/** The prep assistant and the secretary (shared/officeStaff.ts): left out of all work, so of Full Build too. */
const isStaff = (reg: Reg, agentId: string): boolean => !isManager(reg, agentId) && isOfficeStaff(reg.agents[agentId]);

/** The log lines scanned for requests and reports; an agent with no entry yet gets BIG_TAIL once (switch-on). */
const TAIL = 400;
const BIG_TAIL = 4000;

function logTailOf(hive: HiveLike, n: number): unknown[] {
  try { return hive.logTail(n); } catch { return []; /* no log: nothing asked, nothing reported */ }
}

/** A log line's time (appendLog's `ts`, ms) as ISO; undefined when it has none. */
function tsIso(e: Record<string, unknown>): string | undefined {
  const t = typeof e.ts === 'number' ? e.ts : typeof e.ts === 'string' ? Date.parse(e.ts) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/** The newer of two ISO times (either may be missing). */
function newer(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

interface Asked { open: boolean; reported: boolean; lastAskedAt?: string; lastDoneAt?: string }

/**
 * The agent's newest request and its newest `done`, as which came last. A request counts only from the owner
 * ('human') or the manager (Ruling 13): the app's own mail from `system` (the start mail, a continuation by mail) asks
 * nothing new. Read from the log tail and from the times the entry kept (`known`): a line in the tail is newer than
 * one that fell out of it, so the tail decides when it holds either; else the kept times do.
 */
function askedFrom(tail: unknown[], reg: Reg, agentId: string, known?: Pick<AgentBuildState, 'lastAskedAt' | 'lastDoneAt'>): Asked {
  const asker = (from: unknown): boolean => typeof from === 'string' && (from === 'human' || isManager(reg, from));
  let ask = -1;
  let done = -1;
  let askTs: string | undefined;
  let doneTs: string | undefined;
  for (let i = tail.length - 1; i >= 0 && (ask < 0 || done < 0); i--) {
    const e = tail[i] as Record<string, unknown> | null;
    if (!e || typeof e !== 'object' || e.kind !== 'message') continue;
    if (done < 0 && e.from === agentId && e.act === 'done') { done = i; doneTs = tsIso(e); }
    else if (ask < 0 && e.to === agentId && e.act === 'request' && asker(e.from)) { ask = i; askTs = tsIso(e); }
  }
  const lastAskedAt = newer(known?.lastAskedAt, askTs);
  const lastDoneAt = newer(known?.lastDoneAt, doneTs);
  let reported: boolean;
  let open: boolean;
  if (ask >= 0 || done >= 0) {
    reported = done > ask;
    open = ask > done;
  } else {
    reported = !!lastDoneAt && (!lastAskedAt || Date.parse(lastDoneAt) >= Date.parse(lastAskedAt));
    open = !!lastAskedAt && !reported;
  }
  return { open, reported, ...(lastAskedAt ? { lastAskedAt } : {}), ...(lastDoneAt ? { lastDoneAt } : {}) };
}

/** The big tail unless the entry is on: only a running entry's times are kept up to date (by the list and its Stops). */
function requestsOf(hive: HiveLike, agentId: string, known?: AgentBuildState): Asked {
  return askedFrom(logTailOf(hive, known?.on ? TAIL : BIG_TAIL), hive.registry(), agentId, known);
}

/** The state with the request times seen now (never moved backwards: askedFrom keeps the newer). */
function withAsked(s: AgentBuildState, a: Asked): AgentBuildState {
  if (a.lastAskedAt === s.lastAskedAt && a.lastDoneAt === s.lastDoneAt) return s;
  return { ...s, ...(a.lastAskedAt ? { lastAskedAt: a.lastAskedAt } : {}), ...(a.lastDoneAt ? { lastDoneAt: a.lastDoneAt } : {}) };
}

/**
 * The working tree's state at `cwd` (Ruling 21): a hash of one `git status --porcelain=v2 --branch` (untracked files
 * included; HEAD from its `# branch.oid` line; the upstream and ahead/behind lines left out, a fetch is not the agent's
 * work). Runs on the main thread, so 1.5 s at most. Null when it is not a repo, git is missing or slow, or anything
 * else fails: the caller keeps the tree part it had.
 */
export function gitTreeSig(cwd: string): string | null {
  if (!cwd) return null;
  try {
    const out = execFileSync('git', ['-C', cwd, 'status', '--porcelain=v2', '--branch'], {
      timeout: 1500, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    const lines = out.split('\n').filter((l) => !l.startsWith('# ') || l.startsWith('# branch.oid '));
    return createHash('sha1').update(lines.join('\n')).digest('hex');
  } catch { return null; }
}

/**
 * The tree part for an agent in a shared folder (item 3): a hash of `path:mtimeMs:size` of the files it wrote during
 * its build (a missing one is `path:-`), sorted, so another agent's edits there are not its progress.
 */
export function filesTreeSig(cwd: string, files: readonly string[]): string {
  const parts = [...new Set(files)].sort().map((rel) => {
    try {
      const st = statSync(join(cwd, rel));
      return `${rel}:${st.mtimeMs}:${st.size}`;
    } catch { return `${rel}:-`; }
  });
  return createHash('sha1').update(parts.join('\n')).digest('hex');
}

const sameDir = (a: string, b: string): boolean => {
  const n = (p: string): string => { const r = resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
  return n(a) === n(b);
};

/** Another live (non-archived, not a stopped temp) agent has the same working folder. */
function sharedCwd(reg: Reg, agentId: string, cwd: string): boolean {
  return Object.entries(reg.agents).some(([id, a]) =>
    id !== agentId && !!a && typeof a.cwd === 'string' && a.cwd !== '' && !agentGone(reg, id) && sameDir(a.cwd, cwd));
}

/**
 * The progress signature: each task card's status and result, then the agent's working tree. When git fails or is
 * slow the tree part of the last signature stands (a timeout is not progress, Ruling 21); the tree part is a hex hash
 * or empty, so it is what follows the last '|'. In a folder another live agent shares, the tree part is the agent's
 * own written files (filesTreeSig), not git.
 */
function signature(s: AgentBuildState, board: CardView[], reg: Reg, cwd: string | undefined, deps: AgentBuildDeps): string {
  const byId = new Map(board.map((c) => [c.id, c]));
  const cards = taskCardIds(s, board).map((id) => {
    const c = byId.get(id);
    return `${id}:${c?.status ?? ''}:${c?.result ?? ''}`;
  }).join(',');
  let tree: string | null = null;
  try {
    // Shared folder: shell-written files (Bash, codegen, commits) are invisible here, so such work only counts through
    // card changes; a false stall is recovered with Resume.
    tree = !cwd ? ''
      : sharedCwd(reg, s.agentId, cwd) ? filesTreeSig(cwd, deps.touchedFiles?.(s.agentId) ?? [])
        : (deps.treeSig ?? gitTreeSig)(cwd);
  } catch { tree = null; }
  if (tree === null) {
    const bar = s.lastSig.lastIndexOf('|');
    tree = bar >= 0 ? s.lastSig.slice(bar + 1) : '';
  }
  return `${cards}|${tree}`;
}

const OFF_NOTE = '[FULL BUILD OFF] The owner turned Full Build off for you. Finish your current step, then work normally: end your turn when it is done and ask the owner when you need to.';

/** The app's notes about the switch never wake the agent on their own (shared/broadcast.ts isQuietNote): they ride
 *  its next wake. */
const quiet = (subject: string): string => `${STATUS_PREFIX} ${subject}`;

type SetResult = { ok: true; state: AgentBuildState | null } | { ok: false; error: 'unknown-agent' | 'manager' | 'staff' | 'engine' | 'nothing' | 'no-hive' };

const REPORT_SUBJECT = 'Full Build: done, report now';

/**
 * The owner's switch. On again while paused is Resume (counters reset, the start mail again; a task whose cards are
 * all done goes straight to the report instead). An engine with no Stop hook (stopWork.ts haltsAtHook) is refused
 * with 'engine': nothing would ever continue it.
 */
export function agentBuildSet(hive: HiveLike, agentId: unknown, on: unknown, nowIso = new Date().toISOString()): SetResult {
  const root = hive.root();
  if (!root) return { ok: false, error: 'no-hive' };
  const reg = hive.registry();
  if (!safeId(agentId) || !reg.agents[agentId]) return { ok: false, error: 'unknown-agent' };
  if (isManager(reg, agentId)) return { ok: false, error: 'manager' };
  if (isStaff(reg, agentId) && on === true) return { ok: false, error: 'staff' };
  const old = readAgentBuilds(root)[agentId];

  if (on !== true) {
    if (!old?.on) return { ok: true, state: old ?? null };
    const { paused: _paused, ...rest } = old;
    const state: AgentBuildState = { ...rest, on: false };
    writeOne(root, state);
    hive.send({ to: agentId, act: 'note', subject: quiet('Full Build off'), body: OFF_NOTE }, 'system');
    hive.appendLog({ kind: 'agentbuild-off', agentId });
    return { ok: true, state };
  }

  if (old?.on && !old.paused) return { ok: true, state: old };
  if (!haltsAtHook(reg.agents[agentId]?.provider)) return { ok: false, error: 'engine' };
  const board = boardOf(hive);
  const byId = new Map(board.map((c) => [c.id, c]));
  // An agent with no running entry is looked up in the bigger tail; a running one's entry keeps the times.
  const asked = requestsOf(hive, agentId, old);
  let cards: string[];
  if (old?.on) {
    // Resume: the same task, as it stands on the board now. Every card of it gone elsewhere: nothing to build.
    cards = taskCardIds(old, board);
    if (!cards.length && old.cards.length) return { ok: false, error: 'nothing' };
    // Every card done while it was paused: no start mail, the report now (as the beat sends it, item 7).
    const finished = cards.length > 0 && cards.every((id) => byId.get(id)?.status === 'done') ? finishedReport(old, board, nowIso) : null;
    if (finished) {
      const state = noteMemo(withAsked(finished.state, asked), board);
      writeOne(root, state);
      hive.send({ to: agentId, act: 'request', subject: REPORT_SUBJECT, body: finished.decision.text }, 'system');
      hive.appendLog({ kind: 'agentbuild-done', agentId, turn: state.turns });
      return { ok: true, state };
    }
  } else {
    cards = openCardsOf(agentId, board);
    if (!cards.length && !asked.open) return { ok: false, error: 'nothing' };
  }
  // A Resume keeps the memo of the same task; the request times always carry over.
  const fresh = newAgentBuild(agentId, cards, nowIso);
  const state = noteMemo(withAsked(old?.on && old.memo ? { ...fresh, memo: old.memo } : fresh, asked), board);
  writeOne(root, state);
  const views = cards.map((id) => byId.get(id)).filter((c): c is CardView => !!c);
  // A temp gets it as a quiet note (Ruling 20): it is at work on its job already, and a request it never read would be
  // offered to the manager for resending once the temp is released.
  const body = agentStartText(views);
  if (isTemp(reg, agentId)) hive.send({ to: agentId, act: 'note', subject: quiet('Full Build on'), body }, 'system');
  else hive.send({ to: agentId, act: 'request', subject: 'Full Build on', body }, 'system');
  hive.appendLog({ kind: old?.on ? 'agentbuild-resume' : 'agentbuild-on', agentId, cards: cards.length });
  return { ok: true, state };
}

/**
 * The agent's turn ended. Its switch on: the text that makes it go on, or null. `viaMail`: the text goes to it as a
 * request instead (returned null). Any failure is null.
 */
export function agentBuildOnStop(hive: HiveLike, agentId: string, deps: AgentBuildDeps, nowIso = new Date().toISOString()): string | null {
  try {
    const root = hive.root();
    if (!root || !safeId(agentId)) return null;
    const s = readAgentBuilds(root)[agentId];
    if (!s?.on) return null;
    const reg = hive.registry();
    // The manager has his project build only (an agent promoted with its switch on gets nothing here).
    if (isManager(reg, agentId) || isStaff(reg, agentId)) return null;
    if (agentGone(reg, agentId)) {
      writeOne(root, closed(s, nowIso));
      hive.appendLog({ kind: 'agentbuild-closed', agentId });
      return null;
    }
    // A compact or an accepted clear waits to be typed into this agent: let it idle so it can go in (Ruling 22).
    if (deps.controlPromptWaiting?.(agentId)) return null;
    const ownerStopped = !!ownerStopOf(root, agentId);
    const ownerQueued = deps.ownerQueued(agentId);
    const board = boardOf(hive);
    // The signature (git) only when the decision can use it: not under the owner's stop or queue, not paused.
    const skipSig = ownerStopped || ownerQueued || !!s.paused;
    const sig = skipSig ? s.lastSig : signature(s, board, reg, reg.agents[agentId]?.cwd, deps);
    let waitingMail = 0;
    if (!skipSig) {
      for (const m of hive.inbox(agentId)) if (!(typeof m?.id === 'string' && deps.wasShown(agentId, m.id))) waitingMail++;
    }
    const asked = skipSig ? null : requestsOf(hive, agentId, s);
    const { decision, state: decided } = onAgentStop(s, {
      cards: board, sig, waitingMail, ownerQueued, ownerStopped,
      reportedAfterRequest: asked?.reported ?? false, nowIso,
    });

    if (decision.kind === 'pause' && s.paused) {
      // Already paused (Ruling 9): no log, no alert; the label may move to the new reason.
      const next = noteMemo(s.paused !== decision.reason ? { ...s, paused: decision.reason } : s, board);
      if (next !== s) writeOne(root, next);
      return null;
    }
    // The request times and the memo ride every write (and make one when they changed).
    const state = noteMemo(asked ? withAsked(decided, asked) : decided, board);
    if (state !== s) writeOne(root, state);

    let text: string | null = null;
    if (decision.kind === 'continue') {
      hive.appendLog({ kind: decision.log, agentId, turn: state.turns });
      text = decision.text;
    } else if (decision.kind === 'report') {
      hive.appendLog({ kind: 'agentbuild-done', agentId, turn: state.turns });
      text = decision.text;
    } else if (decision.kind === 'pause') {
      hive.appendLog({ kind: 'agentbuild-paused', agentId, turn: state.turns, reason: decision.reason });
    }
    if (text && deps.viaMail) {
      const subject = decision.kind === 'report' ? REPORT_SUBJECT : 'Full Build: keep going';
      hive.send({ to: agentId, act: 'request', subject, body: text }, 'system');
      return null;
    }
    return text;
  } catch { return null; }
}

/** At app start: every switch that was on and running comes back paused ('restart'); the entries of gone agents are
 *  closed instead. Nothing is sent. */
export function agentBuildRestartPause(hive: HiveLike, nowIso = new Date().toISOString()): void {
  try {
    const root = hive.root();
    if (!root) return;
    const all = readAgentBuilds(root);
    let changed = closeGone(hive, all, nowIso);
    for (const [id, s] of Object.entries(all)) {
      if (s.on && !s.paused) { all[id] = { ...s, paused: 'restart' }; changed = true; }
    }
    if (changed) writeAgentBuilds(root, all);
  } catch { /* best effort */ }
}

/**
 * The owner's Stop buttons reached these agents (stopWork.ts, through its onStopped): each switch that is on is paused
 * 'ownerStop' now (Ruling 18). A halted agent's Stop hook is answered by the halt before the continuation runs, so the
 * Stop handler never sees the stop; and the stop's Resume does not turn the switch back on (the owner's Resume on the
 * switch does). Logged once: a switch already paused moves its label without a log (Ruling 9). Never throws.
 */
export function agentBuildOwnerStop(hive: HiveLike, agentIds: readonly unknown[]): void {
  try {
    const root = hive.root();
    if (!root) return;
    const all = readAgentBuilds(root);
    const newly: string[] = [];
    let changed = false;
    for (const id of new Set(agentIds)) {
      if (!safeId(id)) continue;
      const s = all[id];
      if (!s?.on || s.paused === 'ownerStop') continue;
      if (!s.paused) newly.push(id);
      all[id] = { ...s, paused: 'ownerStop' };
      changed = true;
    }
    if (!changed) return;
    writeAgentBuilds(root, all);
    for (const id of newly) hive.appendLog({ kind: 'agentbuild-paused', agentId: id, turn: all[id].turns, reason: 'ownerStop' });
  } catch { /* best effort: the Stop handler still pauses an agent whose engine reaches it */ }
}

/**
 * Off the Stop path, on the worker beat (Ruling 19): an agent whose switch is on and not paused, whose task is finished
 * (the manager closed its last card while it sat idle), and that is not mid-turn (`busy`, the hooks' open turn) gets
 * the report as mail from 'system'; the switch turns off and `agentbuild-done` is logged (the owner's alert). A
 * mid-turn agent is left to its own Stop. Entries of gone agents are closed. Cheap: one small file read, the board only
 * when a switch is on. Never throws.
 */
export function agentBuildIdleSweep(hive: HiveLike, busy: (agentId: string) => boolean, nowIso = new Date().toISOString()): void {
  try {
    const root = hive.root();
    if (!root) return;
    const all = readAgentBuilds(root);
    const live = Object.values(all).filter((s) => s.on && !s.paused);
    if (!live.length) return;
    const reg = hive.registry();
    let changed = closeGone(hive, all, nowIso);
    let board: CardView[] | null = null;
    const reports: Array<{ agentId: string; text: string; turn: number }> = [];
    for (const s0 of live) {
      const s = all[s0.agentId];
      if (!s?.on || s.paused || isManager(reg, s.agentId) || isStaff(reg, s.agentId)) continue;
      board ??= boardOf(hive);
      const finished = finishedReport(s, board, nowIso);
      if (!finished) continue;
      let midTurn = true;
      try { midTurn = busy(s.agentId); } catch { midTurn = true; }
      if (midTurn) continue;
      all[s.agentId] = noteMemo(finished.state, board);
      changed = true;
      reports.push({ agentId: s.agentId, text: finished.decision.text, turn: finished.state.turns });
    }
    if (!changed) return;
    writeAgentBuilds(root, all);
    for (const r of reports) {
      hive.send({ to: r.agentId, act: 'request', subject: REPORT_SUBJECT, body: r.text }, 'system');
      hive.appendLog({ kind: 'agentbuild-done', agentId: r.agentId, turn: r.turn });
    }
  } catch { /* best effort: the agent's next Stop reports */ }
}
