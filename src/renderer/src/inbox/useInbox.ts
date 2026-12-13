/**
 * THE INBOX'S DATA (Mission Control, phase 3; blueprint 3.3).
 *
 * One hook for every surface that shows the inbox (the region, the stage's
 * inbox view, the command bar's bell, the task sheet). The sources are read
 * ONCE, here, however many surfaces listen:
 *
 *   - questions: the shared task ledger (store/taskLedger), as ASK ME reads it
 *   - agents: the roster in the store (id, name, status only)
 *   - alerts, from the feeds the floating notices read:
 *       degraded agents   components/degradedFeed (main's hive:degraded; TAKEN
 *                         once, so they are kept here for the session)
 *       damaged files     window.cth.integrityIssues (IntegrityBanner)
 *       a stuck queue     store.messageQueues[*].stuck (StuckQueueNotice)
 *       a crash reload    components/crashReload (RecoveryNotice)
 *       tool versions     window.cth.toolsStatus + versionNotice (ToolVersionNotice)
 *   - meeting minutes: window.cth.inboxMinutes
 *
 * Messages from the agents are not here: they are in the chat (chat channel,
 * spec section 5), where the person answers by typing into the session.
 *
 * The person's own marks (pinned, archived, snoozed, quiet hour) are the
 * InboxState, read once through window.cth.inboxStateGet and written back on
 * every change. Ranking is inboxModel.buildInbox; this file only gathers and
 * re-evaluates (every 30 s and on any change).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@/store/store';
import { refreshTaskLedger, useTaskLedger, type HiveTask } from '@/store/taskLedger';
import { followDegraded, type DegradedEvent } from '@/components/degradedFeed';
import { degradedText, degradedTitle } from '@/components/degradedText';
import { LIMIT_HIT_REASON } from '@shared/limitHit';
import { crashReloadAtBoot } from '@/components/crashReload';
import type { IntegrityIssue } from '@/components/integrityIssues';
import { versionNotice, type ToolStatus } from '@shared/toolCatalog';
import {
  archiveRecord, buildInbox, HISTORY_MS, INBOX_FILTERS, inboxCounts, matchesFilter, type InboxFilter, inQuietHour, isAgentBusy, pruneInboxState, shouldNotify, sortInbox, spentSnoozes,
  type InboxAgent, type InboxAlert, type InboxArchived, type InboxEntry, type InboxKind, type InboxMinutes, type InboxState
} from './inboxModel';
import { tomorrowAt9, type SnoozeChoice } from './inboxKeys';
import { routeNotifyTarget, type NotifyTarget } from '@/notify/notifyRoute';

export type InboxSortMode = 'priority' | 'newest';
/** The header's chips, the filter and the counts live in the pure model (tested there). */
export { INBOX_FILTERS, inboxCounts, matchesFilter, type InboxFilter };

/** The window event the minutes' "turn into task" sends; OrderLine fills its line with `text`. */
export const PREFILL_ORDER_EVENT = 'mc:prefill-order';
export function prefillOrder(text: string): void {
  window.dispatchEvent(new CustomEvent<{ text: string }>(PREFILL_ORDER_EVENT, { detail: { text } }));
}

/** Whether the app shows the mission layout (App.tsx marks its root). */
export function isMissionLayout(): boolean {
  return typeof document !== 'undefined' && document.querySelector('[data-layout="mission"]') !== null;
}

/* ---- the new doors, typed loosely so an older preload still runs --------- */

/** One notice of the desktop notifier's history (main/notifier.ts NoticeRecord). */
interface NoticeLike {
  id: string; at: number; category: string; title: string; body: string; target: NotifyTarget;
  read: boolean; inInbox: boolean; agentId?: string;
}

interface InboxBridge {
  notifyList?: () => Promise<NoticeLike[]>;
  notifyMarkRead?: (ids: string[] | 'all') => Promise<number>;
  onNotifyChanged?: (cb: (e: { unread: number }) => void) => () => void;
  inboxStateGet?: () => Promise<InboxState>;
  inboxStateSet?: (s: InboxState) => Promise<{ ok: boolean }>;
  inboxMinutes?: () => Promise<InboxMinutes[]>;
}
function bridge(): InboxBridge {
  return (window.cth ?? {}) as unknown as InboxBridge;
}

/* ---- the feeds, one copy for every listener ------------------------------ */

interface Feeds {
  degraded: Array<DegradedEvent & { at: number }>;
  /** The desktop notifier's unread notices that nothing else in the inbox shows (main/notifier.ts). */
  notices: NoticeLike[];
  integrity: IntegrityIssue[];
  tools: ToolStatus[];
  minutes: InboxMinutes[];
  state: InboxState;
  stateLoaded: boolean;
  /** The first read of every polled source has answered (or failed): from
   *  then on, an item that appears is really new (useArrivals). */
  primed: boolean;
  now: number;
  mode: InboxSortMode;
  filter: InboxFilter;
}

const LS_MODE = 'cth.inbox.sort';
const EMPTY_STATE: InboxState = { pinned: [], archived: [], snoozed: [] };
const TICK_MS = 30_000;
const INTEGRITY_MS = 10_000;
const TOOLS_MS = 30 * 60_000;

function readMode(): InboxSortMode {
  try { return window.localStorage.getItem(LS_MODE) === 'newest' ? 'newest' : 'priority'; } catch { return 'priority'; }
}

let feeds: Feeds = {
  degraded: [], notices: [], integrity: [], tools: [], minutes: [],
  state: EMPTY_STATE, stateLoaded: false, primed: false, now: Date.now(),
  mode: typeof window !== 'undefined' ? readMode() : 'priority', filter: 'all'
};
const listeners = new Set<() => void>();
function setFeeds(patch: Partial<Feeds>): void {
  feeds = { ...feeds, ...patch };
  for (const l of listeners) l();
}
function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
const readFeeds = (): Feeds => feeds;

/** A damaged file and a tool version have no time of their own: the first time
 *  each was seen this session stands in, ONE map for every surface (so a panel
 *  that mounts later does not restamp it, and an archived one stays archived). */
const firstSeen = new Map<string, number>();

function sameJson(a: unknown, b: unknown): boolean {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

function saveState(next: InboxState): void {
  const pruned = pruneInboxState(next, Date.now());
  setFeeds({ state: pruned });
  // Nothing is written before the saved marks are read: that would wipe them.
  if (!feeds.stateLoaded) return;
  void Promise.resolve(bridge().inboxStateSet?.(pruned)).catch(() => { /* kept for this session */ });
}

/** Marks made before the saved ones were read, folded into them. */
function mergeStates(saved: InboxState, local: InboxState): InboxState {
  const archived = [...saved.archived];
  for (const a of local.archived) if (!archived.some((x) => x.id === a.id && x.at >= a.at)) archived.push(a);
  const snoozed = [...saved.snoozed.filter((s) => !local.snoozed.some((l) => l.id === s.id)), ...local.snoozed];
  const pinned = [...new Set([...saved.pinned, ...local.pinned])];
  const quietUntil = Math.max(saved.quietUntil ?? 0, local.quietUntil ?? 0);
  return { pinned, archived, snoozed, ...(quietUntil ? { quietUntil } : {}) };
}

function asState(raw: unknown): InboxState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<InboxState>;
  return {
    pinned: Array.isArray(r.pinned) ? r.pinned.filter((x): x is string => typeof x === 'string') : [],
    archived: Array.isArray(r.archived) ? r.archived.filter((a) => a && typeof a.id === 'string' && typeof a.at === 'number') : [],
    snoozed: Array.isArray(r.snoozed) ? r.snoozed.filter((s) => s && typeof s.id === 'string') : [],
    ...(typeof r.quietUntil === 'number' ? { quietUntil: r.quietUntil } : {})
  };
}

let users = 0;
let stopFeeds: (() => void) | null = null;

function startFeeds(): () => void {
  let live = true;
  const timers: Array<ReturnType<typeof setInterval>> = [];

  // Degraded agents: taken from main once, so they stay here for the session.
  const offDegraded = followDegraded((evt) => {
    if (feeds.degraded.some((d) => d.agentId === evt.agentId && d.reason === evt.reason && d.message === evt.message)) return;
    setFeeds({ degraded: [...feeds.degraded, { ...evt, at: Date.now() }] });
  });

  const readIntegrity = (): Promise<void> => {
    return Promise.resolve(window.cth?.integrityIssues?.()).then((list) => {
      if (!live) return;
      const next = Array.isArray(list) ? list : [];
      if (!sameJson(next, feeds.integrity)) setFeeds({ integrity: next });
    }, () => { /* keep the last answer */ });
  };
  const readTools = (): Promise<void> => {
    return Promise.resolve(window.cth?.toolsStatus?.()).then((list) => {
      if (live && Array.isArray(list)) setFeeds({ tools: list });
    }, () => { /* no notice this round */ });
  };
  const readMinutes = (): Promise<void> => {
    return Promise.resolve(bridge().inboxMinutes?.()).then((list) => {
      if (!live || !Array.isArray(list)) return;
      if (!sameJson(list, feeds.minutes)) setFeeds({ minutes: list });
    }, () => { /* keep the last answer */ });
  };
  // Every toast lands here too (main/notifier.ts): its unread notices, read again on each change.
  const readNotices = (): Promise<void> => {
    return Promise.resolve(bridge().notifyList?.()).then((list) => {
      if (!live || !Array.isArray(list)) return;
      const next = list.filter((n) => n && !n.read && !n.inInbox);
      if (!sameJson(next, feeds.notices)) setFeeds({ notices: next });
    }, () => { /* keep the last answer */ });
  };
  const offNotices = bridge().onNotifyChanged?.(() => { void readNotices().catch(() => undefined); });

  // The person's marks, once.
  void Promise.resolve(bridge().inboxStateGet?.()).then((saved) => {
    if (!live) return;
    const merged = mergeStates(asState(saved), feeds.state);
    setFeeds({ stateLoaded: true });
    saveState(merged);
  }, () => { if (live) setFeeds({ stateLoaded: true }); });

  const swallow = (): void => { /* settled */ };
  void Promise.all([readIntegrity(), readTools(), readMinutes(), readNotices()].map((p) => p.catch(swallow)))
    .then(() => { if (live && !feeds.primed) setFeeds({ primed: true }); });
  timers.push(setInterval(() => { void readIntegrity().catch(swallow); }, INTEGRITY_MS));
  timers.push(setInterval(() => { void readTools().catch(swallow); }, TOOLS_MS));
  timers.push(setInterval(() => {
    void readMinutes().catch(swallow);
    setFeeds({ now: Date.now() });
  }, TICK_MS));

  return () => {
    live = false;
    offDegraded?.();
    offNotices?.();
    for (const t of timers) clearInterval(t);
  };
}

let stopTimer: ReturnType<typeof setTimeout> | null = null;

/** Keeps the feeds running while any surface listens. The stop waits a
 *  moment: a surface that unmounts and mounts again (the region folding, React's
 *  strict double mount) must not drop a degraded notice taken in between. */
function useFeedsRunning(): void {
  useEffect(() => {
    users++;
    if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
    if (!stopFeeds) stopFeeds = startFeeds();
    return () => {
      users--;
      if (users > 0) return;
      stopTimer = setTimeout(() => {
        stopTimer = null;
        if (users === 0) { stopFeeds?.(); stopFeeds = null; }
      }, 1000);
    };
  }, []);
}

/* ---- alerts and what each can do ----------------------------------------- */

export interface InboxAlertAction {
  key: string;
  label: string;
  run: () => void;
  primary?: boolean;
  /** Archive the item after running. */
  archives?: boolean;
}

interface AlertRecord extends InboxAlert {
  actions: InboxAlertAction[];
  /** False for a damaged file: it stays until the file reads again. */
  archivable: boolean;
}

const INTEGRITY_NAMED: Record<string, string> = { 'config.json': 'integrity.file.config', 'tasks.json': 'integrity.file.tasks', 'registry.json': 'integrity.file.registry' };

/* ---- the hook ------------------------------------------------------------- */

export interface InboxApi {
  /** What wants the person now, in display order (pins first). */
  items: InboxEntry[];
  loaded: boolean;
  mode: InboxSortMode;
  setMode: (m: InboxSortMode) => void;
  filter: InboxFilter;
  setFilter: (f: InboxFilter) => void;
  /** The sources have loaded (ledger, saved marks, first polls): arrivals count from here. */
  ready: boolean;
  /** Everything the sources hold, archives and snoozes ignored (the task sheet's question, even snoozed). */
  all: InboxEntry[];
  pinned: string[];
  isPinned: (id: string) => boolean;
  togglePin: (id: string) => void;
  /** Archive an entry (its snapshot is kept for the history), or an id alone. */
  archive: (entry: InboxEntry | string) => void;
  unarchive: (id: string) => void;
  canArchive: (entry: InboxEntry) => boolean;
  /** Whether a snooze choice can apply to this entry now ("until idle" needs a busy agent). */
  snoozeUsable: (entry: InboxEntry, choice: SnoozeChoice) => boolean;
  snooze: (entry: InboxEntry, choice: SnoozeChoice) => void;
  quiet: boolean;
  quietUntil?: number;
  setQuiet: (on: boolean) => void;
  /** Archived (answered items count, they are archived on send) since midnight. */
  doneToday: number;
  /** Items hidden by a snooze right now. */
  snoozedCount: number;
  /** Archived in the last 30 days, newest first, from the archive's own
   *  snapshots (an answered question stays listed); `live` when its source
   *  still holds it, so it can be put back. */
  history: InboxHistoryRow[];
  tasks: HiveTask[];
  alertActions: (entry: InboxEntry) => InboxAlertAction[];
  minutes: (entry: InboxEntry) => InboxMinutes | undefined;
  /** Whether a NEW entry should flash and auto-open the region (inboxModel.shouldNotify). */
  notifies: (entry: InboxEntry) => boolean;
  refresh: () => void;
}

export interface InboxHistoryRow {
  id: string;
  /** When it was archived. */
  at: number;
  kind: InboxKind;
  priority: InboxEntry['priority'];
  title: string;
  titleKey?: string;
  createdAt: number;
  /** Still produced by its source: Restore brings it back. */
  live: boolean;
}

function startOfToday(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function useInbox(): InboxApi {
  const { t, i18n } = useTranslation();
  useFeedsRunning();
  const f = useSyncExternalStore(subscribe, readFeeds, readFeeds);
  const { tasks: ledger } = useTaskLedger(5000);
  const tasks = useMemo(() => ledger ?? [], [ledger]);

  // Ids, names and statuses only: the roster changes on every streamed line.
  const agentKeys = useStore(useShallow((s) => s.agents.map((a) => `${a.id}\u0001${a.name}\u0001${a.status}`)));
  const agents = useMemo<InboxAgent[]>(() => agentKeys.map((k) => {
    const [id, name, status] = k.split('\u0001');
    return { id, name, status };
  }), [agentKeys]);
  const queues = useStore((s) => s.messageQueues);
  const setStuck = useStore((s) => s.setQueuedMessageStuck);

  const records = useMemo<AlertRecord[]>(() => {
    const out: AlertRecord[] = [];
    const nameOf = (id: string): string => agents.find((a) => a.id === id)?.name ?? id;
    const tr = (k: string, o?: Record<string, unknown>): string => String(t(k, o ?? {}));
    for (const d of f.degraded) {
      // Plan 9 Dec, Phase 2: an account out of plan (main/limitWatch.ts) is a warning, not a fix to make.
      const limit = d.reason === LIMIT_HIT_REASON;
      out.push({
        type: 'degraded', ref: `${d.agentId}:${d.reason}:${d.message}`, at: d.at, severity: limit ? 'warn' : 'error', agentId: d.agentId,
        title: degradedTitle(tr, d.reason, d.name), body: degradedText(tr, d.reason, d.message, i18n.language),
        actions: [
          { key: 'open', label: t('inbox.action.openAgent'), run: () => useStore.getState().navigate({ view: 'workspace', agentId: d.agentId }) },
          { key: 'dismiss', label: t('degradedToast.dismiss'), run: () => { /* archived */ }, archives: true }
        ],
        archivable: true
      });
    }
    for (const issue of f.integrity) {
      const base = issue.file.split(/[\\/]/).pop() ?? issue.file;
      const name = INTEGRITY_NAMED[base] ? t(INTEGRITY_NAMED[base]) : base;
      const copy = issue.copy ? issue.copy.split(/[\\/]/).pop() ?? issue.copy : '';
      const body = [issue.copy ? t('integrity.body', { copy }) : '', base === 'config.json' ? t('integrity.defaults') : ''].filter(Boolean).join(' ');
      out.push({
        type: 'integrity', ref: issue.file, at: f.now, severity: 'error',
        title: t('integrity.title', { file: name }), ...(body ? { body } : {}),
        actions: [{ key: 'show', label: t('integrity.show'), run: () => { void window.cth.revealDamagedFile(issue.file); }, primary: true }],
        archivable: false
      });
    }
    const crash = crashReloadAtBoot();
    if (crash) {
      const time = new Date(crash.at).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });
      out.push({
        type: 'recovery', ref: `crash:${crash.at}`, at: crash.at, severity: 'info',
        title: t('recovery.title', { time }), body: t('recovery.body'),
        actions: [{ key: 'ok', label: t('recovery.ok'), run: () => { /* archived */ }, archives: true, primary: true }],
        archivable: true
      });
    }
    for (const [agentId, list] of Object.entries(queues)) {
      for (const m of list) {
        const stuck = m.stuck;
        if (!stuck) continue;
        const word = stuck.moved ? 'moved' : stuck.boxGone ? 'boxGone' : 'stuck';
        const actions: InboxAlertAction[] = [];
        if (word === 'stuck') actions.push({ key: 'press', label: t('queueComposer.pressReturn'), run: () => setStuck(agentId, m.id, { ...stuck, pressNow: true }), primary: true });
        actions.push({ key: 'retype', label: t('queueComposer.typeAgain'), run: () => setStuck(agentId, m.id, null) });
        actions.push({ key: 'open', label: t('inbox.action.openAgent'), run: () => useStore.getState().navigate({ view: 'workspace', agentId }) });
        out.push({
          type: 'stuck', ref: `${agentId}:${m.id}`, at: m.ts, severity: 'warn', agentId,
          title: t('inbox.alert.stuck', { name: nameOf(agentId) }),
          body: `${t(`queueComposer.${word}Title`, { name: nameOf(agentId) })}\n\n${m.text.length > 280 ? `${m.text.slice(0, 279)}…` : m.text}`,
          actions, archivable: true
        });
      }
    }
    for (const tool of f.tools) {
      const notice = versionNotice(tool);
      if (!notice) continue;
      out.push({
        type: 'toolVersion', ref: `${tool.id}:${notice.installed}`, at: f.now, severity: 'info',
        title: t('inbox.alert.toolVersion', { tool: tool.label }),
        body: `${t('setupPanel.versionNotice', { installed: notice.installed, pinned: notice.pinned })}\n\n${notice.command}`,
        actions: [
          { key: 'copy', label: t('common.copy'), run: () => { void navigator.clipboard.writeText(notice.command).catch(() => { /* on screen to select */ }); }, primary: true },
          { key: 'dismiss', label: t('degradedToast.dismiss'), run: () => { /* archived */ }, archives: true }
        ],
        archivable: true
      });
    }
    // The notifier's notices: needs you first, then problems and limits; done and info at the bottom.
    for (const n of f.notices) {
      const severity: InboxAlert['severity'] = n.category === 'needsYou' ? 'error' : n.category === 'problems' || n.category === 'limits' ? 'warn' : 'info';
      const markRead = (): void => { void Promise.resolve(bridge().notifyMarkRead?.([n.id])).catch(() => undefined); };
      out.push({
        type: 'notice', ref: n.id, at: n.at, severity, ...(n.agentId ? { agentId: n.agentId } : {}),
        title: n.title, ...(n.body ? { body: n.body } : {}),
        actions: [
          {
            key: 'open', label: t('notify.inbox.open'), primary: true, archives: true,
            run: () => {
              markRead();
              const s = useStore.getState();
              routeNotifyTarget(n.target, { navigate: (to) => s.navigate(to as Parameters<typeof s.navigate>[0]), openTaskDetail: (id) => s.openTaskDetail(id) });
            }
          },
          { key: 'dismiss', label: t('degradedToast.dismiss'), run: markRead, archives: true }
        ],
        archivable: true
      });
    }
    return out;
  }, [f.degraded, f.notices, f.integrity, f.tools, f.now, queues, agents, t, i18n.language, setStuck]);

  // A damaged file and a tool version have no time of their own; the first
  // time each is seen (module-wide) stands in, so it does not look new on
  // every tick or in a panel that mounts later. One archived earlier (even
  // in an earlier run) dates from no later than its archive, so it stays archived.
  const archivedAtById = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of f.state.archived) if ((m.get(a.id) ?? -1) < a.at) m.set(a.id, a.at);
    return m;
  }, [f.state.archived]);
  const alerts = useMemo<InboxAlert[]>(() => records.map((r) => {
    if (r.type !== 'integrity' && r.type !== 'toolVersion') return r;
    const key = `${r.type}:${r.ref}`;
    let at = firstSeen.get(key) ?? r.at;
    const archivedAt = archivedAtById.get(`a:${key}`);
    if (archivedAt !== undefined && archivedAt < at) at = archivedAt;
    firstSeen.set(key, at);
    return { ...r, at };
  }), [records, archivedAtById]);

  const src = useMemo(() => ({ tasks, agents, alerts, minutes: f.minutes }), [tasks, agents, alerts, f.minutes]);
  const now = f.now;
  const state = f.state;

  const visible = useMemo(() => buildInbox(src, state, now), [src, state, now]);
  const items = useMemo(() => sortInbox(visible, f.mode, state.pinned), [visible, f.mode, state.pinned]);
  // Everything known, marks aside: for the history, the snoozed count and the task sheet.
  const everything = useMemo(() => buildInbox(src, { pinned: [], archived: [], snoozed: [] }, now), [src, now]);
  const archivedAt = archivedAtById;

  // The history reads the archive itself: what was closed stays listed for
  // 30 days even when its source no longer has it (an answered question).
  const history = useMemo<InboxHistoryRow[]>(() => {
    const liveById = new Map(everything.map((e) => [e.id, e] as const));
    const latest = new Map<string, InboxArchived>();
    for (const a of state.archived) {
      const prev = latest.get(a.id);
      if (!prev || a.at >= prev.at) latest.set(a.id, a);
    }
    const rows: InboxHistoryRow[] = [];
    for (const a of latest.values()) {
      if (now - a.at > HISTORY_MS) continue;
      const e = liveById.get(a.id);
      // Raised again since the archive: it is in the list, not the history.
      if (e && e.createdAt > a.at) continue;
      const kind = a.kind ?? e?.kind;
      const title = a.title ?? e?.title;
      if (!kind || title === undefined) continue; // an old record with nothing to show
      const titleKey = a.titleKey ?? e?.titleKey;
      rows.push({
        id: a.id, at: a.at, kind, priority: a.priority ?? e?.priority ?? 3, title,
        ...(titleKey ? { titleKey } : {}),
        createdAt: a.createdAt ?? e?.createdAt ?? a.at,
        live: !!e
      });
    }
    return rows.sort((x, y) => y.at - x.at);
  }, [everything, state.archived, now]);
  const archivedLive = useMemo(
    () => everything.filter((e) => { const at = archivedAt.get(e.id); return at !== undefined && e.createdAt <= at; }).length,
    [everything, archivedAt]
  );
  const snoozedCount = Math.max(0, everything.length - archivedLive - visible.length);
  const ready = ledger !== null && f.stateLoaded && f.primed;

  // A condition snooze (until idle, until done) is used up once it lets go:
  // otherwise the item would hide again the next time the agent got busy.
  // Judged only once the ledger, the saved marks and the roster are read (an
  // empty roster would release everything at boot).
  useEffect(() => {
    if (ledger === null || !f.stateLoaded || agents.length === 0) return;
    const spent = spentSnoozes(state, { tasks, agents }, now);
    if (!spent.length) return;
    const cur = feeds.state;
    saveState({
      ...cur,
      snoozed: cur.snoozed.filter((x) => !spent.some((sp) =>
        sp.id === x.id && sp.untilAgentIdle === x.untilAgentIdle && sp.untilTaskDone === x.untilTaskDone && sp.until === x.until))
    });
  }, [ledger, f.stateLoaded, agents, tasks, state, now]);
  const today = startOfToday(now);
  const doneToday = useMemo(() => new Set(state.archived.filter((a) => a.at >= today).map((a) => a.id)).size, [state.archived, today]);

  const setMode = useCallback((m: InboxSortMode) => {
    try { window.localStorage.setItem(LS_MODE, m); } catch { /* this session only */ }
    setFeeds({ mode: m });
  }, []);
  const setFilter = useCallback((filter: InboxFilter) => setFeeds({ filter }), []);
  const togglePin = useCallback((id: string) => {
    const s = feeds.state;
    saveState({ ...s, pinned: s.pinned.includes(id) ? s.pinned.filter((x) => x !== id) : [...s.pinned, id] });
  }, []);
  const archive = useCallback((target: InboxEntry | string) => {
    const s = feeds.state;
    const at = Date.now();
    const id = typeof target === 'string' ? target : target.id;
    // A notice archived is a notice read (main/notifier.ts): it leaves the bell's history too.
    if (id.startsWith('a:notice:')) void Promise.resolve(bridge().notifyMarkRead?.([id.slice('a:notice:'.length)])).catch(() => undefined);
    const record: InboxArchived = typeof target === 'string' ? { id, at } : archiveRecord(target, at);
    saveState({
      ...s,
      archived: [...s.archived.filter((a) => a.id !== id), record],
      pinned: s.pinned.filter((x) => x !== id),
      snoozed: s.snoozed.filter((x) => x.id !== id)
    });
    setFeeds({ now: at });
  }, []);
  const unarchive = useCallback((id: string) => {
    const s = feeds.state;
    saveState({ ...s, archived: s.archived.filter((a) => a.id !== id) });
  }, []);
  const snoozeUsable = useCallback((entry: InboxEntry, choice: SnoozeChoice): boolean => {
    if (choice === 'agentIdle') {
      if (!entry.agentId) return false;
      const agent = agents.find((a) => a.id === entry.agentId) ?? agents.find((a) => a.name === entry.agentId);
      // Only a busy agent can "go idle": on an idle one the snooze would do nothing now.
      return !!agent && isAgentBusy(agent.status);
    }
    if (choice === 'taskDone') {
      if (!entry.taskId) return false;
      const task = tasks.find((x) => x.id === entry.taskId || x.alias === entry.taskId);
      return !!task && task.status !== 'done';
    }
    return true;
  }, [agents, tasks]);
  const snooze = useCallback((entry: InboxEntry, choice: SnoozeChoice) => {
    if (!snoozeUsable(entry, choice)) return;
    const s = feeds.state;
    const at = Date.now();
    let rule: InboxState['snoozed'][number];
    if (choice === 'agentIdle' && entry.agentId) rule = { id: entry.id, untilAgentIdle: entry.agentId };
    else if (choice === 'taskDone' && entry.taskId) rule = { id: entry.id, untilTaskDone: entry.taskId };
    else if (choice === 'tomorrow') rule = { id: entry.id, until: tomorrowAt9(at) };
    else rule = { id: entry.id, until: at + 60 * 60_000 };
    saveState({ ...s, snoozed: [...s.snoozed.filter((x) => x.id !== entry.id), rule] });
    setFeeds({ now: at });
  }, [snoozeUsable]);
  const setQuiet = useCallback((on: boolean) => {
    const s = feeds.state;
    const at = Date.now();
    const next: InboxState = { pinned: s.pinned, archived: s.archived, snoozed: s.snoozed };
    if (on) next.quietUntil = at + 60 * 60_000;
    saveState(next);
    setFeeds({ now: at });
  }, []);

  const recordFor = useCallback((entry: InboxEntry) =>
    records.find((r) => r.type === entry.source.type && r.ref === entry.source.ref), [records]);
  const alertActions = useCallback((entry: InboxEntry) => recordFor(entry)?.actions ?? [], [recordFor]);
  const canArchive = useCallback((entry: InboxEntry) => entry.kind !== 'alert' || (recordFor(entry)?.archivable ?? true), [recordFor]);
  const minutes = useCallback((entry: InboxEntry) =>
    entry.source.type === 'minutes' ? f.minutes.find((m) => m.path === entry.source.ref && (!entry.projectId || m.projectId === entry.projectId)) : undefined, [f.minutes]);
  const notifies = useCallback((entry: InboxEntry) => shouldNotify(entry, state, Date.now()), [state]);
  const refresh = useCallback(() => { void refreshTaskLedger(); setFeeds({ now: Date.now() }); }, []);
  const isPinned = useCallback((id: string) => state.pinned.includes(id), [state.pinned]);

  return {
    items, loaded: ledger !== null, ready, all: everything,
    mode: f.mode, setMode, filter: f.filter, setFilter,
    pinned: state.pinned, isPinned, togglePin, archive, unarchive, canArchive, snoozeUsable, snooze,
    quiet: inQuietHour(state, now), quietUntil: state.quietUntil, setQuiet,
    doneToday, snoozedCount, history, tasks,
    alertActions, minutes, notifies, refresh
  };
}

/**
 * Items that arrived since the last render: `fresh` holds them for the 2-step
 * flash, and `newP0` counts up each time a P0 that may make noise arrives (a
 * quiet hour silences everything else). Nothing counts as arrived until the
 * sources are `ready` (InboxApi.ready): the list as first loaded is the
 * baseline, not news.
 */
export function useArrivals(items: readonly InboxEntry[], notifies: (e: InboxEntry) => boolean, ready: boolean): { fresh: ReadonlySet<string>; newP0: number } {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const [newP0, setNewP0] = useState(0);
  useEffect(() => {
    if (!ready) { seen.current = null; return; }
    const ids = new Set(items.map((e) => e.id));
    const before = seen.current;
    seen.current = ids;
    if (!before) return;
    const arrived = items.filter((e) => !before.has(e.id) && notifies(e));
    if (!arrived.length) return;
    setFresh(new Set(arrived.map((e) => e.id)));
    if (arrived.some((e) => e.priority === 0)) setNewP0((n) => n + 1);
  }, [items, notifies, ready]);
  // The flash is two steps long; then the stripe is plain again.
  useEffect(() => {
    if (!fresh.size) return;
    const timer = window.setTimeout(() => setFresh(new Set()), 900);
    return () => window.clearTimeout(timer);
  }, [fresh]);
  return { fresh, newP0 };
}
