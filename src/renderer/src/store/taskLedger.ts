/**
 * THE TASK LEDGER, READ ONCE (0.5.3).
 *
 * `useTaskLedger` used to be a poll per hook instance, each with its own
 * interval and its own parse of hive/tasks.json, each handing every subscriber a fresh array so
 * everything below it rendered on every tick. Here the renderer keeps ONE
 * copy of the ledger. One timer runs while anybody is listening, at the
 * shortest interval anybody asked for; one read is in flight at a time; a
 * tick that returns the same ledger keeps the same array, so nobody
 * renders for a poll that changed nothing. `refresh` is the same function
 * for everyone, so a screen that writes a card and re-reads still works
 * and the read it forces is shared too.
 *
 * The assignee index is built once per ledger, not once per row: a
 * sidebar with N rows asking "what is this agent's ticket" is N map reads,
 * not N scans of the ledger.
 *
 * A tick asks main with the stamp of the ledger it holds (`hiveTasksSince`).
 * Main parses tasks.json only when the file changed, and while it
 * has not, the answer is the same stamp and no board: nothing crosses,
 * nothing is parsed here and nothing is compared. The whole ledger as text,
 * compared with the last, is only the road for a main or an office that has
 * no such door (an office on an older build).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { parseDoneWhen } from '@shared/doneWhen';
import { parseSolveTwice } from '@shared/solveTwice';

/* ---- the card, and the one parser of hive/tasks.json ---------------------- */

/** A card on the task kanban. Mirrors HiveTask in the main/preload process —
 *  re-declared locally so the renderer doesn't reach into the preload package
 *  (same convention as store/config.ts). Lives here, beside the one parser;
 *  components/TasksKanban re-exports it for the files that import it there. */
export interface HumanQA {
  q: string;
  a?: string;
  askedAt?: string;
  answeredAt?: string;
  /** Set when the human dismisses the ask from the ASK ME board WITHOUT
   *  answering — the question stays on the card (history is preserved) but
   *  openQuestion() stops returning it, so the card leaves ASK ME. */
  dismissedAt?: string;
  /** The agent whose question this is, when the orchestrator records it
   *  (0.5.3). Scopes the ask to that agent's tab; see askerOf in
   *  shared/askMeBadge.ts. */
  from?: string;
  /** A choice (optional; an entry without these works as before): the options shown, the
   *  index of the advised one, whether several may be picked, and the indexes the human
   *  picked (written by the app with `a`, which still carries the answer as text). Indexes
   *  count from 0; renderer/src/components/humanQuestion.ts validates them. */
  options?: Array<{ label: string; detail?: string }>;
  recommended?: number;
  multi?: boolean;
  chosen?: number[];
  /** An approval (plan 2026-12-09 phase 4): the ask is a yes or no on going
   *  ahead, drawn in the Inbox as "Approve and continue" / "No". The answer
   *  still arrives as text in `a`. Optional; only `true` counts. */
  approval?: boolean;
}

export interface HiveTask {
  id: string;
  /** The id a writer gave the card before the harness keyed it (0.5.3). */
  alias?: string;
  title: string;
  description?: string;
  assignee?: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  dependsOn: string[];
  priority: number;
  createdAt: string;
  /** First-class human feedback: the god appends {q} when a card needs the
   *  human; the ASK ME view fills in {a}. Full history stays on the card. */
  humanQA?: HumanQA[];
  /** What the work came to, written on the card by whoever closed it. Already
   *  in the ledger; surfaced in the
   *  renderer since 0.4.9 phase 3, because the founder's "we do not know what
   *  an agent gives as a final answer or resolution" is answered by this field
   *  and by nothing else. Optional: a card can be closed without one. */
  result?: string;
  /** The card's "done when" checks (G2, shared/doneWhen.ts): 1 to 5 short,
   *  measurable lines the manager wrote when he made the card. Set only when
   *  the card carries at least one; `done_when` and one text are read too. */
  doneWhen?: string[];
  /** Two solutions (G3, shared/solveTwice.ts): two writers on different
   *  engines solve the card alone; one reviewer picks or merges. Set only on
   *  such a card; `coders` only when it names at least one writer. */
  solveTwice?: true;
  coders?: string[];
  /** The card's writer and reviewer (agent ids), as the manager sets them for the
   *  review loop (agentPrompt rule 12). Set only when non-empty strings; the
   *  Plan tab names the reviewer. */
  coder?: string;
  reviewer?: string;
  /** Touch stamps the god writes by hand (updatedAt, completedAt) and the one
   *  the hygiene sweep stamps (doneAt). Read by the stale and archive rules
   *  (shared/taskHygiene.ts), never written by the renderer. */
  updatedAt?: string;
  completedAt?: string;
  doneAt?: string;
  /** When work on the card began. Main stamps it on the first move to doing
   *  (0.5.3, shared/taskTimes.ts); the agent's Tasks tab reads it for
   *  "Started ...". reopenedAt is main's stamp for a move out of done. */
  startedAt?: string;
  reopenedAt?: string;
  /** Present only on cards read from tasks-archive.json (v0.4.9 W-A). */
  archivedAt?: string;
  archiveReason?: 'done' | 'stale';
  archiveNote?: string;
}

type TaskStatus = HiveTask['status'];

/** Deterministic fallback id derived from a task's content (djb2 → base36).
 *  Used for tasks lacking a valid string id so re-parsing tasks.json on every
 *  5s poll yields the SAME id — no React key churn / card remount. Unlike
 *  shortId() (random, for brand-new tasks), this never changes across polls. */
function stableId(seed: string): string {
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = (((h << 5) + h) ^ seed.charCodeAt(i)) | 0;
  return `t-${(h >>> 0).toString(36)}`;
}

/** The optional stamps a card may carry (hygiene, v0.4.9 W-A), copied only
 *  when they are there, so a parsed card never holds an `undefined` key. */
function stamps(t: Record<string, unknown>): Pick<HiveTask, 'updatedAt' | 'completedAt' | 'doneAt' | 'startedAt' | 'reopenedAt' | 'archivedAt' | 'archiveReason' | 'archiveNote'> {
  const out: Pick<HiveTask, 'updatedAt' | 'completedAt' | 'doneAt' | 'startedAt' | 'reopenedAt' | 'archivedAt' | 'archiveReason' | 'archiveNote'> = {};
  const updated = typeof t.updatedAt === 'string' ? t.updatedAt : typeof t.updated_at === 'string' ? t.updated_at : undefined;
  if (updated) out.updatedAt = updated;
  if (typeof t.completedAt === 'string') out.completedAt = t.completedAt;
  if (typeof t.doneAt === 'string') out.doneAt = t.doneAt;
  if (typeof t.startedAt === 'string') out.startedAt = t.startedAt;
  if (typeof t.reopenedAt === 'string') out.reopenedAt = t.reopenedAt;
  if (typeof t.archivedAt === 'string') out.archivedAt = t.archivedAt;
  if (t.archiveReason === 'done' || t.archiveReason === 'stale') out.archiveReason = t.archiveReason;
  if (typeof t.archiveNote === 'string') out.archiveNote = t.archiveNote;
  return out;
}

/** The card's checks, set only when it has some (an empty or absent field
 *  leaves the key off, for the same reason as the stamps). */
function doneWhenOf(t: Record<string, unknown>): Pick<HiveTask, 'doneWhen'> {
  const checks = parseDoneWhen(t.doneWhen ?? t.done_when);
  return checks.length ? { doneWhen: checks } : {};
}

/** The two-solution fields, set only on a card solved twice (same reason). */
function solveTwiceOf(t: Record<string, unknown>): Pick<HiveTask, 'solveTwice' | 'coders'> {
  const two = parseSolveTwice(t);
  if (!two) return {};
  return two.coders.length ? { solveTwice: true, coders: two.coders } : { solveTwice: true };
}

/** Normalize whatever hive:tasks returns into a typed task array. The god
 *  writes this file by hand — every field except the shape itself is optional
 *  in practice, so EVERY consumer must go through this: it is the renderer's
 *  ONE reader of hive/tasks.json (a raw card without dependsOn once crashed
 *  the detail overlay; ASK ME's own raw reader was folded in here in 0.6).
 *  Tolerant by design and pinned by test/task-ledger.test.cjs:
 *    - not an object / no `tasks` array (a broken or half-written file) -> []
 *    - an entry that is not an object -> dropped; every other card is kept
 *    - a missing or empty id -> a stable synthetic id (same on every parse)
 *    - an unknown status -> 'todo' (a card with an open ask still reaches
 *      ASK ME: waitsOnHuman only excludes 'done')
 *    - missing title / dependsOn / priority / createdAt -> defaults
 *    - a humanQA entry without a string `q` -> dropped; a choice's fields are
 *      kept AS STORED (answers are written by main against the stored entry). */
export function parseTasks(raw: unknown): HiveTask[] {
  const list = (raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks))
    ? (raw as { tasks: unknown[] }).tasks
    : [];
  return list
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .map((t, i) => ({
      id: typeof t.id === 'string' && t.id
        ? t.id
        : stableId(`${typeof t.title === 'string' ? t.title : ''}|${typeof t.createdAt === 'string' ? t.createdAt : ''}|${i}`),
      ...(typeof t.alias === 'string' && t.alias ? { alias: t.alias } : {}),
      title: typeof t.title === 'string' ? t.title : '(untitled)',
      description: typeof t.description === 'string' ? t.description : undefined,
      assignee: typeof t.assignee === 'string' ? t.assignee : undefined,
      status: (['todo', 'doing', 'blocked', 'done'] as const).includes(t.status as TaskStatus)
        ? (t.status as TaskStatus) : 'todo',
      dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.filter((d): d is string => typeof d === 'string') : [],
      priority: typeof t.priority === 'number' ? t.priority : 3,
      // The god spells a few cards snake_case (created_at, updated_at); read
      // both so the screen and the main-process sweep date a card the same way.
      createdAt: typeof t.createdAt === 'string' ? t.createdAt : typeof t.created_at === 'string' ? t.created_at : new Date().toISOString(),
      // The stamps and archive fields are set ONLY when present (stamps()
      // below): a key holding `undefined` would ride a spread over the on-disk
      // card in mergeTaskLedger and erase the sweep's doneAt.
      ...stamps(t),
      // Set only when the card carries one, for the same reason as the stamps:
      // an explicit `undefined` riding a spread would erase the god's own text.
      ...(typeof t.result === 'string' && t.result.trim() ? { result: t.result } : {}),
      ...doneWhenOf(t),
      ...solveTwiceOf(t),
      ...(typeof t.coder === 'string' && t.coder.trim() ? { coder: t.coder } : {}),
      ...(typeof t.reviewer === 'string' && t.reviewer.trim() ? { reviewer: t.reviewer } : {}),
      humanQA: Array.isArray(t.humanQA)
        ? (t.humanQA as unknown[])
          .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && typeof (e as { q?: unknown }).q === 'string')
          .map((e) => ({
            q: e.q as string,
            a: typeof e.a === 'string' ? e.a : undefined,
            askedAt: typeof e.askedAt === 'string' ? e.askedAt : undefined,
            answeredAt: typeof e.answeredAt === 'string' ? e.answeredAt : undefined,
            // Preserve a dismissal across the 5s re-parse, else the card would
            // resurface on the next poll (openQuestion would see it as open).
            dismissedAt: typeof e.dismissedAt === 'string' ? e.dismissedAt : undefined,
            // Kept for the same reason: answering writes this array back, and
            // a dropped `from` would move the ask to another agent's tab.
            ...(typeof e.from === 'string' && e.from.trim() ? { from: e.from } : {}),
            // A choice's fields, kept AS STORED: answering writes this array
            // back, so cleaning them here would rewrite the god's options (and
            // shift the indexes after a dropped one). humanQuestion.ts
            // validates them where an ask is drawn.
            ...('options' in e ? { options: e.options as HumanQA['options'] } : {}),
            ...('recommended' in e ? { recommended: e.recommended as number } : {}),
            ...('multi' in e ? { multi: e.multi as boolean } : {}),
            ...('chosen' in e ? { chosen: e.chosen as number[] } : {}),
            // An approval ask (phase 4): kept only when it is `true`.
            ...(e.approval === true ? { approval: true } : {})
          }))
        : undefined
    }));
}

/* ---- the shared ledger ---------------------------------------------------- */

let ledger: HiveTask[] | null = null;
/** Main's stamp for `ledger`, from hiveTasksSince; '' when it came the old road. */
let stamp = '';
/** The ledger as text, only on the old road (a door without hiveTasksSince). */
let raw = '';
const subs = new Set<() => void>();
/** Every mounted hook's interval, keyed by a token; the timer runs at the minimum. */
const wants = new Map<object, number>();
let timer: number | null = null;
let timerMs = 0;
let inflight: Promise<void> | null = null;

function notify(): void {
  subs.forEach((f) => f());
}

/** Read the ledger through the door once; concurrent callers share the read.
 *  Resolves when the read has landed (or failed and kept the last ledger). */
export function refreshTaskLedger(): Promise<void> {
  if (inflight) return inflight;
  const api = typeof window === 'undefined' ? undefined : window.cth;
  if (!api?.hiveTasks) return Promise.resolve();
  inflight = (async () => {
    try {
      // The same file is the same ledger: keep the array so subscribers do
      // not render for a tick that changed nothing.
      const since = typeof api.hiveTasksSince === 'function'
        ? await api.hiveTasksSince(ledger === null ? '' : stamp).catch(() => null)
        : null;
      if (since && typeof since.stamp === 'string') {
        if (!('tasks' in since) && ledger !== null) return;
        stamp = since.stamp;
        raw = '';
        take(since.tasks);
        return;
      }
      const got = await api.hiveTasks();
      const text = JSON.stringify(got ?? null);
      if (ledger !== null && text === raw) return;
      raw = text;
      stamp = '';
      take(got);
    } catch {
      /* keep the last ledger */
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

function take(got: unknown): void {
  ledger = parseTasks(got);
  byAssignee = null;
  notify();
}

function retime(): void {
  let min = Infinity;
  for (const ms of wants.values()) min = Math.min(min, ms);
  if (!Number.isFinite(min)) {
    if (timer !== null) { window.clearInterval(timer); timer = null; timerMs = 0; }
    return;
  }
  if (timer !== null && timerMs === min) return;
  if (timer !== null) window.clearInterval(timer);
  timerMs = min;
  timer = window.setInterval(() => { void refreshTaskLedger(); }, min);
}

function subscribe(cb: () => void): () => void {
  subs.add(cb);
  return () => { subs.delete(cb); };
}
const read = (): HiveTask[] | null => ledger;
/** The ledger as it is right now, for code that is not a hook (the rail's
 *  open mark records which cards were already done). Null before the first read. */
export function readTaskLedger(): HiveTask[] | null { return ledger; }

/** The ledger, live, shared by every caller. Null until the first read lands. */
export function useTaskLedger(pollMs = 5000): { tasks: HiveTask[] | null; refresh: () => Promise<void> } {
  const tasks = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    const token = {};
    wants.set(token, pollMs);
    retime();
    // The first listener reads now; later ones get what is already here and
    // the next tick, rather than each forcing a read of their own.
    if (ledger === null) void refreshTaskLedger();
    return () => { wants.delete(token); retime(); };
  }, [pollMs]);
  return { tasks, refresh: refreshTaskLedger };
}

/** One screen's view of the shared ledger with room for an optimistic edit
 *  (a dismissed card gone at once, a moved card in its new column, an answer
 *  shown before the next read). The edit holds only until the shared ledger
 *  changes — the next read that differs is the disk's word, as each screen's
 *  own poll used to be. `resync` drops the edit and reads now: what a screen
 *  calls when its write failed, because a failed write leaves the file (and so
 *  the shared ledger) unchanged and the edit would otherwise stay. Empty, not
 *  null, before the first read, as the screens' own polls started. */
export function useTaskLedgerView(pollMs = 5000): {
  tasks: HiveTask[];
  setTasks: (next: HiveTask[] | ((prev: HiveTask[]) => HiveTask[])) => void;
  refresh: () => Promise<void>;
  resync: () => Promise<void>;
} {
  const { tasks: shared, refresh } = useTaskLedger(pollMs);
  const base = shared ?? NONE;
  const baseRef = useRef(base);
  baseRef.current = base;
  const [local, setLocal] = useState<{ of: HiveTask[]; tasks: HiveTask[] } | null>(null);
  const tasks = local && local.of === base ? local.tasks : base;
  const setTasks = useCallback((next: HiveTask[] | ((prev: HiveTask[]) => HiveTask[])) => {
    setLocal((prev) => {
      const of = baseRef.current;
      const cur = prev && prev.of === of ? prev.tasks : of;
      return { of, tasks: typeof next === 'function' ? next(cur) : next };
    });
  }, []);
  const resync = useCallback(() => { setLocal(null); return refreshTaskLedger(); }, []);
  return { tasks, setTasks, refresh, resync };
}

/* ---- the assignee index, one per ledger ---------------------------------- */
let byAssignee: { of: HiveTask[]; map: Map<string, HiveTask[]> } | null = null;
const NONE: HiveTask[] = [];

/** Every card an agent holds, in ledger order; the same array until the
 *  ledger changes, so a memoised row can compare it by reference. */
export function tasksOf(tasks: HiveTask[] | null, assignee: string): HiveTask[] {
  if (!tasks) return NONE;
  if (!byAssignee || byAssignee.of !== tasks) {
    const map = new Map<string, HiveTask[]>();
    for (const t of tasks) {
      if (!t.assignee) continue;
      const list = map.get(t.assignee);
      if (list) list.push(t); else map.set(t.assignee, [t]);
    }
    byAssignee = { of: tasks, map };
  }
  return byAssignee.map.get(assignee) ?? NONE;
}

/** The card a row names for an agent: doing before blocked before todo,
 *  never a done one (the rule AgentsScreen's ticketFor set in 0.4.9). */
const TICKET_ORDER: Record<string, number> = { doing: 0, blocked: 1, todo: 2 };
export function ticketOf(tasks: HiveTask[] | null, assignee: string): HiveTask | null {
  let best: HiveTask | null = null;
  for (const t of tasksOf(tasks, assignee)) {
    if (t.status === 'done') continue;
    if (!best || (TICKET_ORDER[t.status] ?? 9) < (TICKET_ORDER[best.status] ?? 9)) best = t;
  }
  return best;
}

/** Test seam: forget everything, as a fresh renderer would. */
export function resetTaskLedgerForTests(): void {
  ledger = null; stamp = ''; raw = ''; byAssignee = null;
  if (timer !== null) { window.clearInterval(timer); timer = null; timerMs = 0; }
  wants.clear();
}
