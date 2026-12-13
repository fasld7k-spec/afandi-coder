// The journal's model (redesign 2026-12, blueprint 3.9): every source the
// journal shows (the hive activity log, finished cards, the order line's log,
// the inbox history, meeting minutes) turned into one list of entries, each a
// readable sentence (an i18n key + params) with its raw record kept for the
// expander, then grouped by local day. Pure: no React, no store, no window, so
// test/journal-model.test.cjs drives it through load-ts.

/** What a row is about. The filters show orders, alerts, meetings and cost;
 *  'work' and 'system' rows show under All only ('system' only when asked). */
export type JournalCategory = 'orders' | 'alerts' | 'meetings' | 'cost' | 'work' | 'system';
export type JournalFilter = 'all' | 'orders' | 'alerts' | 'meetings' | 'cost';
export const JOURNAL_FILTERS: readonly JournalFilter[] = ['all', 'orders', 'alerts', 'meetings', 'cost'];

export type JournalSource = 'activity' | 'task' | 'order' | 'inbox' | 'minutes';

export interface JournalSentence {
  /** Full i18n key, e.g. 'journal.s.taskDone'. */
  key: string;
  params: Record<string, string | number>;
  /** Params whose value is itself an i18n key the view translates first. */
  keyParams?: Record<string, string>;
}

export interface JournalEntry {
  id: string;
  /** Epoch ms. */
  at: number;
  category: JournalCategory;
  source: JournalSource;
  sentence: JournalSentence;
  /** The agent the row is about, when there is one. */
  agentId?: string;
  /** The order's id, for order rows (tickets, resend, edit). */
  orderId?: string;
  /** Two entries with the same key are one event seen twice; the order's row wins. */
  dedupeKey?: string;
  /** The record as it came, for the expander. */
  raw: unknown;
}

export type NameOf = (id: string) => string;

/* ---- the activity log ---------------------------------------------------- */

/** One hive log line as ActivitySource hands it: `at` and `kind` always set. */
export interface ActivityLike { at: number; kind: string }

/** Kinds that are plumbing, not news: hidden unless the person asks for system rows. */
const NOISE: ReadonlySet<string> = new Set([
  'pty-submit', 'hook-transport', 'tasks', 'tasks-keyed', 'tasks-hygiene', 'session', 'graphics', 'graphics-set',
  'floor-open', 'floor-waiting', 'inbox-settled', 'drain', 'terminal-handoff', 'secret-read', 'connections',
  'conn-test', 'codex-session-rotated', 'codex-sessions-pruned', 'codex-folders-allowed', 'remote-control-menu',
  'app-exit-call', 'handoff-trim', 'memory-move', 'last-session-saved', 'broadcast-skip-held', 'archived-meaning-migrated',
  'pinned-needs-sort', 'hook-frame-rejected', 'wake-retry', 'codex-windows-sandbox-skipped', 'hive-repo-untracked',
  'hive-repo-large'
]);

/** Kinds that went wrong and the person may want to know about. */
const ALERTS: ReadonlySet<string> = new Set([
  'escalate', 'drop', 'agent-exit', 'restore-hold', 'proxy-degraded', 'hive-file-damaged', 'tasks-write-refused',
  'cwd_invalid', 'clear-request-refused', 'compact-request-refused', 'rules-over-limit', 'worktree-removal-refused',
  'memory-move-abort', 'temp-failed', 'codex-screen-stuck', 'codex-screen-held', 'codex-folders-held',
  'codex-folder-withdrawn', 'session-refused', 'archived-recipient', 'handoff-trim-abort'
]);

/** Kinds about context and token spend. The log has no money rows yet; any kind
 *  that names cost, budget, usage, tokens or a cap lands here too. */
const COST: ReadonlySet<string> = new Set([
  'clear-requested', 'clear-request-done', 'compact-requested', 'compact-request-done'
]);
const COST_WORDS = /cost|budget|usage|token|spend|cap\b|-cap|quota/i;
const MEETING_WORDS = /meeting|minutes/i;

function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** The agent an event names: hive lines say agentId, agent or (agent-hold) id. */
export function agentOfEvent(e: ActivityLike): string | undefined {
  const r = e as unknown as Record<string, unknown>;
  for (const k of ['agentId', 'agent'] as const) {
    if (typeof r[k] === 'string' && r[k]) return r[k] as string;
  }
  if (e.kind === 'agent-hold' && typeof r.id === 'string' && r.id) return r.id;
  return undefined;
}

/** The category a log kind falls in. */
export function categoryOfKind(kind: string, e?: ActivityLike): JournalCategory {
  if (kind === 'message') {
    const from = e ? str((e as unknown as Record<string, unknown>).from) : '';
    return from === 'human' ? 'orders' : 'work';
  }
  if (kind === 'approval') return 'orders';
  if (ALERTS.has(kind)) return 'alerts';
  if (COST.has(kind) || COST_WORDS.test(kind)) return 'cost';
  if (MEETING_WORDS.test(kind)) return 'meetings';
  if (kind === 'stopped' && e && str((e as unknown as Record<string, unknown>).hold)) return 'alerts';
  if (NOISE.has(kind)) return 'system';
  if (['spawn', 'stopped', 'archive', 'agent-hold', 'agent-sleep', 'rename', 'role'].includes(kind)) return 'work';
  return 'system';
}

/** The sentence for one log line. Names go through nameOf; 'human' is the person. */
export function describeActivity(e: ActivityLike, nameOf: NameOf): JournalSentence {
  const r = e as unknown as Record<string, unknown>;
  const agent = agentOfEvent(e);
  const name = agent ? nameOf(agent) : '';
  const s = (key: string, params: Record<string, string | number> = {}): JournalSentence => ({ key: `journal.s.${key}`, params });
  switch (e.kind) {
    case 'spawn': return s('spawn', { name: str(r.name) || name });
    case 'message': {
      const from = str(r.from);
      const to = str(r.to);
      const subject = str(r.subject) || str(r.act);
      const toName = to ? nameOf(to) : '';
      if (from === 'human') return s('messageFromYou', { to: toName, subject });
      if (to === 'human') return s('messageToYou', { from: nameOf(from), subject });
      if (str(r.act) === 'done') return s('messageDone', { from: nameOf(from), to: toName, subject });
      return s('message', { from: nameOf(from), to: toName, subject });
    }
    case 'drain':
    case 'inbox-settled':
      return s('drain', { name, count: num(r.count) });
    case 'escalate': return s('escalate', { subject: str(r.subject) });
    case 'approval': return s(r.approve ? 'approvalGranted' : 'approvalDenied');
    case 'drop': return s('drop', { to: str(r.to) ? nameOf(str(r.to)) : '', reason: str(r.reason) });
    case 'agent-exit': return s('agentExit', { name, code: r.exitCode === null || r.exitCode === undefined ? '?' : str(r.exitCode) });
    case 'restore-hold': return s('restoreHold', { name });
    case 'stopped':
      if (str(r.hold)) return s('stoppedHold', { name });
      return s(r.stopped ? 'stopped' : 'started', { name });
    case 'agent-sleep': return s(r.sleeping ? 'sleep' : 'wake', { name });
    case 'archive': return s(r.archived ? 'archived' : 'unarchived', { name });
    case 'agent-hold': return s(r.onHold ? 'hold' : 'unhold', { name });
    case 'rename': return s('rename', { previous: str(r.previousName), name: str(r.name) || name });
    case 'role': return s('role', { name, role: str(r.role) });
    case 'proxy-degraded': return s('proxyDegraded', { name: name || str(r.name) });
    case 'hive-file-damaged': return s('fileDamaged', { file: str(r.file) });
    case 'tasks-write-refused': return s('tasksRefused');
    case 'cwd_invalid': return s('cwdInvalid', { name, cwd: str(r.cwd) });
    case 'clear-requested': return s('clearRequested', { name });
    case 'clear-request-done': return s('clearDone', { name });
    case 'compact-requested': return s('compactRequested', { name });
    case 'compact-request-done': return s('compactDone', { name });
    case 'clear-request-refused':
    case 'compact-request-refused':
      return s('contextRefused', { name });
    case 'rules-over-limit': return s('rulesOverLimit', { name });
    case 'app-start': return s('appStart', { version: str(r.version) });
    case 'app-quit':
    case 'app-exit':
      return s('appExit');
    default: {
      const category = categoryOfKind(e.kind, e);
      if (category === 'alerts') return s('problem', { kind: e.kind, name });
      if (category === 'cost') return s('costEvent', { kind: e.kind, name });
      return s('other', { kind: e.kind });
    }
  }
}

/** Log lines to entries. Ids are stable while the line stays in the window:
 *  time, kind, and the count of earlier lines with the same time and kind. */
export function activityEntries(events: readonly ActivityLike[], nameOf: NameOf): JournalEntry[] {
  const seen = new Map<string, number>();
  const out: JournalEntry[] = [];
  for (const e of events) {
    // A line without a stamp (ActivitySource gives it at 0) has no place on a timeline.
    if (!e || typeof e.kind !== 'string' || !e.kind || !Number.isFinite(e.at) || e.at <= 0) continue;
    const base = `a:${e.at}:${e.kind}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const r = e as unknown as Record<string, unknown>;
    const agentId = agentOfEvent(e);
    const msgId = e.kind === 'message' && str(r.from) === 'human' ? str(r.id) : '';
    out.push({
      id: `${base}:${n}`,
      at: e.at,
      category: categoryOfKind(e.kind, e),
      source: 'activity',
      sentence: describeActivity(e, nameOf),
      ...(agentId ? { agentId } : {}),
      ...(msgId ? { dedupeKey: `msg:${msgId}` } : {}),
      raw: e
    });
  }
  return out;
}

/* ---- finished cards ------------------------------------------------------ */

export interface TaskLike {
  id: string;
  title?: string;
  assignee?: string;
  status: string;
  completedAt?: string;
  doneAt?: string;
  updatedAt?: string;
}

function isoMs(v: string | undefined): number {
  if (!v) return NaN;
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : NaN;
}

/** One row per card that is done and says when: "Ali finished HES-112". */
export function taskEntries(tasks: readonly TaskLike[], nameOf: NameOf): JournalEntry[] {
  const out: JournalEntry[] = [];
  for (const task of tasks) {
    if (!task || task.status !== 'done') continue;
    let at = isoMs(task.completedAt);
    if (!Number.isFinite(at)) at = isoMs(task.doneAt);
    if (!Number.isFinite(at)) at = isoMs(task.updatedAt);
    if (!Number.isFinite(at)) continue;
    const who = task.assignee && task.assignee !== 'human' ? task.assignee : undefined;
    out.push({
      id: `t:${task.id}`,
      at,
      category: 'work',
      source: 'task',
      sentence: who
        ? { key: 'journal.s.taskDone', params: { name: nameOf(who), task: task.id, title: task.title ?? '' } }
        : { key: 'journal.s.taskDoneNobody', params: { task: task.id, title: task.title ?? '' } },
      ...(who ? { agentId: who } : {}),
      raw: task
    });
  }
  return out;
}

/* ---- the order line's log ------------------------------------------------ */

export interface OrderLike {
  id: string;
  at: string;
  text: string;
  target: { kind: 'god' } | { kind: 'agent'; id: string };
  intent: 'request' | 'query' | 'inform';
  projectId?: string;
  messageId?: string;
}

/** One row per order: "You asked Eng. Sayed to: …". */
export function orderEntries(orders: readonly OrderLike[], nameOf: NameOf, godName: string): JournalEntry[] {
  const out: JournalEntry[] = [];
  for (const o of orders) {
    if (!o || typeof o.id !== 'string') continue;
    const at = isoMs(o.at);
    if (!Number.isFinite(at)) continue;
    const name = o.target.kind === 'god' ? godName : nameOf(o.target.id);
    const intent = o.intent === 'query' || o.intent === 'inform' ? o.intent : 'request';
    out.push({
      id: `o:${o.id}`,
      at,
      category: 'orders',
      source: 'order',
      sentence: { key: `journal.s.order.${intent}`, params: { name, text: o.text } },
      ...(o.target.kind === 'agent' ? { agentId: o.target.id } : {}),
      orderId: o.id,
      ...(o.messageId ? { dedupeKey: `msg:${o.messageId}` } : {}),
      raw: o
    });
  }
  return out;
}

/* ---- the inbox history and meeting minutes ------------------------------- */

export interface InboxArchivedLike {
  id: string;
  at: number;
  kind?: string;
  title?: string;
  titleKey?: string;
  agentId?: string;
  taskId?: string;
}

/** One row per item the person closed in the inbox. */
export function inboxEntries(archived: readonly InboxArchivedLike[]): JournalEntry[] {
  const out: JournalEntry[] = [];
  for (const a of archived) {
    if (!a || typeof a.id !== 'string' || !Number.isFinite(a.at)) continue;
    const category: JournalCategory = a.kind === 'alert' ? 'alerts' : a.kind === 'minutes' ? 'meetings' : 'orders';
    const key = a.kind === 'alert' ? 'journal.s.inboxAlert' : a.kind === 'minutes' ? 'journal.s.inboxMinutes' : 'journal.s.inboxClosed';
    const title = a.title ?? a.taskId ?? '';
    out.push({
      id: `i:${a.id}:${a.at}`,
      at: a.at,
      category,
      source: 'inbox',
      sentence: {
        key,
        params: { title },
        ...(!a.title && a.titleKey ? { keyParams: { title: a.titleKey } } : {})
      },
      ...(a.agentId ? { agentId: a.agentId } : {}),
      raw: a
    });
  }
  return out;
}

export interface MinutesLike { projectId: string; path: string; title: string; at: number }

/** One row per meeting's minutes file. */
export function minutesEntries(minutes: readonly MinutesLike[], projectName: (id: string) => string): JournalEntry[] {
  const out: JournalEntry[] = [];
  for (const m of minutes) {
    if (!m || typeof m.path !== 'string' || !Number.isFinite(m.at)) continue;
    out.push({
      id: `m:${m.path}`,
      at: m.at,
      category: 'meetings',
      source: 'minutes',
      sentence: { key: 'journal.s.minutes', params: { project: projectName(m.projectId), title: m.title } },
      raw: m
    });
  }
  return out;
}

/* ---- merging, filtering, grouping ---------------------------------------- */

/** All lists as one, newest first. An event seen twice (an order and the hive
 *  message it sent) keeps the order's row; equal ids keep the first. */
export function mergeEntries(...lists: ReadonlyArray<readonly JournalEntry[]>): JournalEntry[] {
  const byId = new Map<string, JournalEntry>();
  const byDedupe = new Map<string, JournalEntry>();
  for (const list of lists) {
    for (const e of list) {
      if (byId.has(e.id)) continue;
      if (e.dedupeKey) {
        const other = byDedupe.get(e.dedupeKey);
        if (other) {
          if (other.source === 'order' || e.source !== 'order') continue;
          byId.delete(other.id);
        }
        byDedupe.set(e.dedupeKey, e);
      }
      byId.set(e.id, e);
    }
  }
  return [...byId.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function matchesJournalFilter(e: JournalEntry, filter: JournalFilter, showSystem: boolean): boolean {
  if (filter === 'all') return showSystem || e.category !== 'system';
  return e.category === filter;
}

/** Local midnight of the day `at` falls on. */
export function dayStart(at: number): number {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export type DayLabel = { kind: 'today' } | { kind: 'yesterday' } | { kind: 'date'; at: number };

export interface JournalDay {
  /** Local midnight. */
  start: number;
  label: DayLabel;
  entries: JournalEntry[];
}

/** Entries (any order) as days, newest day first, newest entry first in each. */
export function groupByDay(entries: readonly JournalEntry[], now: number): JournalDay[] {
  const today = dayStart(now);
  const n = new Date(now);
  const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1).getTime();
  const days = new Map<number, JournalEntry[]>();
  for (const e of entries) {
    const start = dayStart(e.at);
    const list = days.get(start);
    if (list) list.push(e);
    else days.set(start, [e]);
  }
  return [...days.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([start, list]) => ({
      start,
      label: start === today ? { kind: 'today' } : start === yesterday ? { kind: 'yesterday' } : { kind: 'date', at: start },
      entries: [...list].sort((a, b) => b.at - a.at)
    }));
}

/** How long ago, as a key of mission.rail.ago (shared with the rail) and a count. */
export function ageOf(at: number, now: number): { key: string; count?: number } {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return { key: 'mission.rail.ago.now' };
  const m = Math.floor(s / 60);
  if (m < 60) return { key: 'mission.rail.ago.minutes', count: m };
  const h = Math.floor(m / 60);
  if (h < 24) return { key: 'mission.rail.ago.hours', count: h };
  return { key: 'mission.rail.ago.days', count: Math.floor(h / 24) };
}

/** The raw record for the expander: pretty JSON, never throws. */
export function rawJson(raw: unknown): string {
  try {
    return JSON.stringify(raw, null, 2) ?? String(raw);
  } catch {
    return String(raw);
  }
}
