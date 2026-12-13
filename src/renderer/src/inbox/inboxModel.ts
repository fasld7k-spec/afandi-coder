/**
 * THE INBOX, MERGED AND RANKED (Mission Control, phase 3; blueprint 3.3).
 *
 * One list for everything that wants the person: open agent questions (the old
 * ASK ME board), alerts (degraded agents, a stuck queue, recovery, damaged
 * files, tool versions) and meeting minutes. Messages from the agents are in
 * the chat, not here (chat channel, spec section 5).
 * Ranked by how much downstream work an item holds up, how long it has waited,
 * and whether the asker sits idle on it, with the "why here?" reasons kept on
 * the item so the panel can show them.
 *
 * Pure: no React, no store, no window. Its imports are the existing pure rules
 * (shared/humanAsk for "open", shared/askMeBadge for "whose question",
 * askMeOrder for the ask time, humanQuestion for headline and options), so the
 * Inbox cannot disagree with ASK ME on what is waiting. Tested directly in
 * test/inbox-model.test.cjs.
 *
 * Text (titles, bodies, labels) is copied as written. Nothing here trims,
 * reshapes or reorders an Arabic question; the only cut is humanQuestion's
 * headline split, the same one ASK ME draws.
 */
import type { HiveTask, HumanQA } from '../store/taskLedger';
import { openQuestion } from '@shared/humanAsk';
import { askerOf } from '@shared/askMeBadge';
import { askedAtMs } from '../components/askMeOrder';
import { normalizeHumanQA, splitHeadline } from '../components/humanQuestion';

/* ---- the shared contract ---------------------------------------------------- */

export type InboxKind = 'question' | 'approval' | 'review' | 'alert' | 'minutes';

/** The header's chips. Minutes have no chip of their own: they show under All
 *  (messages from the agents are in the chat, chat channel spec section 5). */
export type InboxFilter = 'all' | 'question' | 'approval' | 'review' | 'alert';
export const INBOX_FILTERS: readonly InboxFilter[] = ['all', 'question', 'approval', 'review', 'alert'];

export function matchesFilter(kind: InboxKind, filter: InboxFilter): boolean {
  if (filter === 'all') return true;
  return kind === filter;
}

/** The inbox's numbers. Every badge (the rail's Inbox row, the folded column
 *  and its kinds, the panel's header and kind chips) shows the urgent ones,
 *  P0 and P1 (office cleanup 2026-12-10, audit F3): one rule, so they never
 *  disagree. `byFilter` (all items) only decides which kind chips are worth showing. */
export function inboxCounts(items: readonly Pick<InboxEntry, 'kind' | 'priority'>[]): {
  byFilter: Record<InboxFilter, number>; urgentBy: Record<InboxFilter, number>; p0: number; urgent: number;
} {
  const byFilter: Record<InboxFilter, number> = { all: 0, question: 0, approval: 0, review: 0, alert: 0 };
  const urgentBy: Record<InboxFilter, number> = { all: 0, question: 0, approval: 0, review: 0, alert: 0 };
  let p0 = 0;
  for (const e of items) {
    const urgent = e.priority <= 1;
    for (const k of INBOX_FILTERS) {
      if (!matchesFilter(e.kind, k)) continue;
      byFilter[k]++;
      if (urgent) urgentBy[k]++;
    }
    if (e.priority === 0) p0++;
  }
  return { byFilter, urgentBy, p0, urgent: urgentBy.all };
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** What an opened question shows under its title (office cleanup, audit F11):
 *  the title is the question's headline (or the whole question), so that line
 *  is not drawn twice. The rest of the question, null when there is none; the
 *  whole question when the title is something else. */
export function questionRest(title: string, q: string): string | null {
  const t = squash(title);
  if (squash(q) === t) return null;
  const { headline, body } = splitHeadline(q);
  if (headline !== null && squash(headline) === t) return body.trim() ? body.trim() : null;
  return q;
}

/** 0 = P0 (most urgent) ... 3 = information only. */
export type InboxPriority = 0 | 1 | 2 | 3;

/** One "why here?" line: an i18n key under inbox.reason.* and its values. */
export interface InboxReason {
  key: string;
  params?: Record<string, string | number>;
}

export interface InboxEntry {
  /** Stable across reads: 'q:<taskId>:<qIndex>', 'a:<type>:<ref>', 'n:<projectId>:<path>'. */
  id: string;
  kind: InboxKind;
  priority: InboxPriority;
  titleKey?: string;
  title: string;
  body?: string;
  agentId?: string;
  projectId?: string;
  taskId?: string;
  /** Epoch ms the item began waiting. */
  createdAt: number;
  /** Other open tasks held up behind this item. */
  blocks: number;
  /** The asking agent sits idle or waiting on it. */
  askerWaiting: boolean;
  score: number;
  reasons: InboxReason[];
  choices?: { label: string; recommended?: boolean }[];
  source: {
    type: 'task' | 'degraded' | 'integrity' | 'stuck' | 'recovery' | 'toolVersion' | 'minutes' | 'notice';
    ref: string;
  };
}

/** One archived item: its id and when, plus what it looked like then (so the
 *  30-day history can still show it after its source has gone, e.g. an
 *  answered question). The snapshot fields are optional: older files lack them. */
export interface InboxArchived {
  id: string;
  at: number;
  /** An older file may hold 'message' (the Inbox's mail section before the
   *  chat): its history row still reads, through inbox.kind.message. */
  kind?: InboxKind;
  priority?: InboxPriority;
  title?: string;
  titleKey?: string;
  agentId?: string;
  taskId?: string;
  createdAt?: number;
}

/** The longest title an archive snapshot keeps. */
export const SNAPSHOT_TITLE_MAX = 300;

export interface InboxState {
  pinned: string[];
  archived: InboxArchived[];
  snoozed: { id: string; until?: number; untilAgentIdle?: string; untilTaskDone?: string }[];
  quietUntil?: number;
}

export interface InboxAgent { id: string; name: string; status?: string }

export interface InboxAlert {
  type: InboxEntry['source']['type'];
  ref: string;
  title: string;
  body?: string;
  at: number;
  severity: 'error' | 'warn' | 'info';
  agentId?: string;
}

export interface InboxMinutes { projectId: string; path: string; title: string; at: number }

export interface InboxSource {
  tasks: HiveTask[];
  agents: InboxAgent[];
  alerts: InboxAlert[];
  minutes?: InboxMinutes[];
}

/* ---- tuning ------------------------------------------------------------------ */

/** How much each priority level multiplies the score. */
export const PRIORITY_WEIGHT: Record<InboxPriority, number> = { 0: 8, 1: 4, 2: 2, 3: 1 };

/** The age factor never passes this, so a week old notice cannot outrank a fresh blocker. */
export const AGE_FACTOR_CAP = 4;

/** History is kept this long (archived ids older than this are dropped by pruneInboxState); the footer names the days. */
export const HISTORY_DAYS = 30;
export const HISTORY_MS = HISTORY_DAYS * 24 * 60 * 60 * 1000;

/** Agent statuses that mean "sitting on it": the asker is not working. */
const WAITING_STATUSES = new Set(['waiting', 'idle', 'blocked']);
/** Agent statuses that mean "busy" for snooze-until-idle. */
const BUSY_STATUSES = new Set(['working', 'thinking', 'busy']);

/** Whether an agent status counts as busy (what "snooze until the agent is idle" waits out). */
export function isAgentBusy(status: string | undefined): boolean {
  return BUSY_STATUSES.has(status ?? '');
}

/** 1 for a fresh item, growing slowly (log2 of ten minute steps), capped. */
export function ageFactor(createdAt: number, now: number): number {
  const minutes = Math.max(0, (now - createdAt) / 60000);
  return Math.min(AGE_FACTOR_CAP, 1 + Math.log2(1 + minutes / 10));
}

export function scoreOf(blocks: number, createdAt: number, now: number, askerWaiting: boolean, priority: InboxPriority): number {
  return (1 + Math.max(0, blocks)) * ageFactor(createdAt, now) * (askerWaiting ? 2 : 1) * PRIORITY_WEIGHT[priority];
}

/* ---- helpers ----------------------------------------------------------------- */

function ms(raw: string | undefined): number | null {
  if (!raw) return null;
  const v = Date.parse(raw);
  return Number.isNaN(v) ? null : v;
}

function ageMinutes(createdAt: number, now: number): number {
  return Math.max(0, Math.floor((now - createdAt) / 60000));
}

/** The roster entry a name or id points at (asks record either). */
function findAgent(agents: readonly InboxAgent[], who: string | undefined): InboxAgent | undefined {
  const w = (who ?? '').trim();
  if (!w) return undefined;
  return agents.find((a) => a.id === w) ?? agents.find((a) => a.name === w)
    ?? agents.find((a) => a.name.toLowerCase() === w.toLowerCase());
}

function isAssignedTo(t: HiveTask, agent: InboxAgent | undefined, raw: string): boolean {
  const a = (t.assignee ?? '').trim();
  if (!a) return false;
  if (agent) return a === agent.id || a === agent.name;
  return a === raw;
}

/** Ids of other open tasks held up by `task`: cards that depend on it, plus
 *  cards queued (todo or blocked) for the same agent the answer frees. */
function blockedBy(task: HiveTask, all: readonly HiveTask[], asker: InboxAgent | undefined, askerRaw: string): number {
  const held = new Set<string>();
  for (const t of all) {
    if (t.id === task.id || t.status === 'done') continue;
    const deps = Array.isArray(t.dependsOn) ? t.dependsOn : [];
    if (deps.includes(task.id) || (task.alias && deps.includes(task.alias))) held.add(t.id);
    else if ((t.status === 'todo' || t.status === 'blocked') && (askerRaw || asker) && isAssignedTo(t, asker, askerRaw)) held.add(t.id);
  }
  return held.size;
}

/** Open tasks on an agent's plate (what an alert about that agent holds up). */
function openWorkOf(all: readonly HiveTask[], agent: InboxAgent | undefined, raw: string): number {
  if (!raw && !agent) return 0;
  return all.filter((t) => t.status !== 'done' && isAssignedTo(t, agent, raw)).length;
}

/* ---- snooze and archive ------------------------------------------------------ */

type Snooze = InboxState['snoozed'][number];

/** Whether one snooze still hides its item. An entry with several conditions
 *  ends at the first one that lets go (whichever comes first): a time passed,
 *  the agent went idle (or is gone), the task is done (or gone). An entry with
 *  no condition hides nothing. */
export function snoozeActive(s: Snooze, ctx: { tasks: readonly HiveTask[]; agents: readonly InboxAgent[] }, now: number): boolean {
  let any = false;
  if (typeof s.until === 'number') {
    any = true;
    if (now >= s.until) return false;
  }
  if (s.untilAgentIdle) {
    any = true;
    const agent = findAgent(ctx.agents, s.untilAgentIdle);
    if (!agent || !isAgentBusy(agent.status)) return false;
  }
  if (s.untilTaskDone) {
    any = true;
    const task = ctx.tasks.find((t) => t.id === s.untilTaskDone || t.alias === s.untilTaskDone);
    if (!task || task.status === 'done') return false;
  }
  return any;
}

/**
 * Condition snoozes (until the agent is idle, until the task is done) that
 * have let go: a snooze is used up once it releases, so the item does not
 * vanish again the next time the agent gets busy. Time snoozes are left to
 * pruneInboxState. The caller drops what this returns and persists.
 */
export function spentSnoozes(state: Pick<InboxState, 'snoozed'>, ctx: { tasks: readonly HiveTask[]; agents: readonly InboxAgent[] }, now: number): Snooze[] {
  return (state.snoozed ?? []).filter((s) => (s.untilAgentIdle || s.untilTaskDone) && !snoozeActive(s, ctx, now));
}

/** The archive record for an entry: its id, the time, and what it showed. */
export function archiveRecord(e: InboxEntry, at: number): InboxArchived {
  return {
    id: e.id,
    at,
    kind: e.kind,
    priority: e.priority,
    title: e.title.length > SNAPSHOT_TITLE_MAX ? `${e.title.slice(0, SNAPSHOT_TITLE_MAX - 1)}…` : e.title,
    ...(e.titleKey ? { titleKey: e.titleKey } : {}),
    ...(e.agentId ? { agentId: e.agentId } : {}),
    ...(e.taskId ? { taskId: e.taskId } : {}),
    createdAt: e.createdAt
  };
}

/** Archive hides what was there when it was archived; the same id raised again
 *  later (a new alert after the archive) comes back. */
function isArchived(e: InboxEntry, archived: ReadonlyMap<string, number>): boolean {
  const at = archived.get(e.id);
  return at !== undefined && e.createdAt <= at;
}

/** Whether a quiet hour is on now. */
export function inQuietHour(state: Pick<InboxState, 'quietUntil'>, now: number): boolean {
  return typeof state.quietUntil === 'number' && now < state.quietUntil;
}

/** Whether a new entry should ring (sound, toast) now: never in a quiet hour except P0. */
export function shouldNotify(entry: Pick<InboxEntry, 'priority'>, state: Pick<InboxState, 'quietUntil'>, now: number): boolean {
  return entry.priority === 0 || !inQuietHour(state, now);
}

/** The state with history older than 30 days, finished time snoozes, an ended
 *  quiet hour and duplicate pins dropped. Pure; the caller persists it. */
export function pruneInboxState(state: InboxState, now: number): InboxState {
  const pinned = [...new Set(state.pinned)];
  const archived = state.archived.filter((a) => now - a.at <= HISTORY_MS);
  const snoozed = state.snoozed.filter((s) => !(typeof s.until === 'number' && now >= s.until && !s.untilAgentIdle && !s.untilTaskDone));
  const out: InboxState = { pinned, archived, snoozed };
  if (inQuietHour(state, now)) out.quietUntil = state.quietUntil;
  return out;
}

/* ---- building ---------------------------------------------------------------- */

function questionEntry(task: HiveTask, all: readonly HiveTask[], agents: readonly InboxAgent[], now: number): InboxEntry | null {
  const open = openQuestion<HumanQA>(task);
  if (!open) return null;
  const qIndex = Array.isArray(task.humanQA) ? task.humanQA.indexOf(open) : -1;
  const askerRaw = askerOf(task);
  const asker = findAgent(agents, askerRaw);
  const askerName = asker?.name ?? askerRaw;
  const createdAt = askedAtMs(open) ?? ms(task.updatedAt) ?? ms(task.createdAt) ?? now;
  const blocks = blockedBy(task, all, asker, askerRaw);
  const askerWaiting = !!asker && WAITING_STATUSES.has(asker.status ?? '');
  const priority: InboxPriority = askerWaiting && blocks > 0 ? 0 : 1;

  const { headline, body } = splitHeadline(open.q);
  const shown = normalizeHumanQA(open);
  const rec = shown?.recommended;
  const choices = shown?.options?.map((o, i) => (rec === i ? { label: o.label, recommended: true } : { label: o.label }));

  const reasons: InboxReason[] = [];
  reasons.push(askerName ? { key: 'inbox.reason.question', params: { name: askerName } } : { key: 'inbox.reason.questionAnon' });
  if (askerWaiting) reasons.push({ key: 'inbox.reason.waiting', params: { name: askerName } });
  if (blocks > 0) reasons.push({ key: 'inbox.reason.blocks', params: { n: blocks } });
  const age = ageMinutes(createdAt, now);
  if (age >= 1) reasons.push({ key: 'inbox.reason.age', params: { minutes: age } });

  return {
    id: `q:${task.id}:${qIndex}`,
    // An ask marked `approval: true` (phase 4) is a yes or no on going ahead:
    // the Inbox draws it as Approve and continue / No.
    kind: open.approval === true ? 'approval' : 'question',
    priority,
    title: headline ?? open.q,
    ...(headline && body ? { body } : {}),
    ...(asker ? { agentId: asker.id } : askerRaw ? { agentId: askerRaw } : {}),
    taskId: task.id,
    createdAt,
    blocks,
    askerWaiting,
    score: scoreOf(blocks, createdAt, now, askerWaiting, priority),
    reasons,
    ...(choices && choices.length ? { choices } : {}),
    source: { type: 'task', ref: task.id }
  };
}

function alertEntry(a: InboxAlert, all: readonly HiveTask[], agents: readonly InboxAgent[], now: number): InboxEntry {
  const agent = findAgent(agents, a.agentId);
  const blocks = a.agentId ? openWorkOf(all, agent, a.agentId.trim()) : 0;
  const priority: InboxPriority = a.severity === 'error' ? 0 : a.severity === 'warn' ? 1 : 3;
  const reasons: InboxReason[] = [{ key: `inbox.reason.${a.severity}` }];
  if (blocks > 0) reasons.push({ key: 'inbox.reason.blocks', params: { n: blocks } });
  const age = ageMinutes(a.at, now);
  if (age >= 1) reasons.push({ key: 'inbox.reason.age', params: { minutes: age } });
  return {
    id: `a:${a.type}:${a.ref}`,
    kind: 'alert',
    priority,
    title: a.title,
    ...(a.body ? { body: a.body } : {}),
    ...(agent ? { agentId: agent.id } : a.agentId ? { agentId: a.agentId } : {}),
    createdAt: a.at,
    blocks,
    askerWaiting: false,
    score: scoreOf(blocks, a.at, now, false, priority),
    reasons,
    source: { type: a.type, ref: a.ref }
  };
}

function minutesEntry(n: InboxMinutes, now: number): InboxEntry {
  const reasons: InboxReason[] = [{ key: 'inbox.reason.minutes' }];
  const age = ageMinutes(n.at, now);
  if (age >= 1) reasons.push({ key: 'inbox.reason.age', params: { minutes: age } });
  return {
    id: `n:${n.projectId}:${n.path}`,
    kind: 'minutes',
    priority: 2,
    title: n.title,
    projectId: n.projectId,
    createdAt: n.at,
    blocks: 0,
    askerWaiting: false,
    score: scoreOf(0, n.at, now, false, 2),
    reasons,
    source: { type: 'minutes', ref: n.path }
  };
}

/**
 * Every item that wants the person now, ranked (priority order). Archived
 * items and items under an active snooze are left out. Never throws on a
 * hand-edited ledger: a card without an open ask simply adds nothing.
 */
export function buildInbox(src: InboxSource, state: InboxState, now: number): InboxEntry[] {
  const tasks = Array.isArray(src.tasks) ? src.tasks : [];
  const agents = Array.isArray(src.agents) ? src.agents : [];
  const byId = new Map<string, InboxEntry>();
  const put = (e: InboxEntry): void => {
    const prev = byId.get(e.id);
    if (!prev || e.createdAt >= prev.createdAt) byId.set(e.id, e);
  };

  for (const t of tasks) {
    const e = questionEntry(t, tasks, agents, now);
    if (e) put(e);
  }
  for (const a of src.alerts ?? []) put(alertEntry(a, tasks, agents, now));
  for (const n of src.minutes ?? []) put(minutesEntry(n, now));

  const archived = new Map<string, number>();
  for (const a of state?.archived ?? []) {
    const prev = archived.get(a.id);
    if (prev === undefined || a.at > prev) archived.set(a.id, a.at);
  }
  const ctx = { tasks, agents };
  const snoozes = state?.snoozed ?? [];
  const visible = [...byId.values()].filter((e) =>
    !isArchived(e, archived) && !snoozes.some((s) => s.id === e.id && snoozeActive(s, ctx, now)));
  return sortInbox(visible, 'priority', state?.pinned ?? []);
}

function byPriority(a: InboxEntry, b: InboxEntry): number {
  return a.priority - b.priority || b.score - a.score || b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function byNewest(a: InboxEntry, b: InboxEntry): number {
  return b.createdAt - a.createdAt || a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * The list in display order. Pinned items always come first, in the order
 * they were pinned; the rest by priority (P0 first, then score, then newest)
 * or newest first. Returns a new array.
 */
export function sortInbox(items: InboxEntry[], mode: 'priority' | 'newest', pinned: string[]): InboxEntry[] {
  const pinOrder = new Map<string, number>();
  for (const id of pinned ?? []) if (!pinOrder.has(id)) pinOrder.set(id, pinOrder.size);
  const cmp = mode === 'newest' ? byNewest : byPriority;
  return [...items].sort((a, b) => {
    const pa = pinOrder.get(a.id);
    const pb = pinOrder.get(b.id);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return cmp(a, b);
  });
}
