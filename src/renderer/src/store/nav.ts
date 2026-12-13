// Mission Control navigation (redesign 2026-12, blueprint 2.2): where the
// person is looking, kept apart from `selectedId` so watching the board never
// changes the open terminal. Pure data and reducers only, no React and no
// zustand, so test/nav-store.test.cjs can drive it through load-ts.

export type NavView = 'floor' | 'board' | 'inbox' | 'chat' | 'fleet' | 'knowledge' | 'journal' | 'workspace' | 'projects' | 'machines';
/** The agent workspace's tabs (office cleanup 2026-12-10): Plan is the manager's.
 *  Messages, Traces and Notes were tabs before; normalizeSub maps them. */
export type NavSub = 'terminal' | 'history' | 'git' | 'plan' | 'tools';
export type OverlayKind = 'task' | 'hire' | 'edit' | 'settings' | 'meeting' | 'quit' | 'newFloor' | 'confirm' | 'palette' | 'mosque';

export interface NavState {
  view: NavView;
  agentId?: string;
  /** The opinion meeting whose group the chat shows; 'chat' only, never with `agentId`. */
  meetingId?: string;
  /** The general chat group the chat shows; 'chat' only, never with `agentId` or `meetingId`. */
  groupId?: string;
  sub?: NavSub;
  lensProjectId?: string;
}

export interface Overlay {
  id: string;
  kind: OverlayKind;
  props?: Record<string, unknown>;
}

/** The store's `nav` field. */
export interface NavSlice extends NavState {
  railCollapsed: boolean;
  inboxCollapsed: boolean | 'auto';
  /** Bottom to top: Esc closes only the last one. */
  overlays: Overlay[];
  /** Oldest first; the last entry is where Back goes. */
  back: NavState[];
  /** Nearest first; the first entry is where Forward goes. */
  forward: NavState[];
  /** The tab last open in each agent's workspace. */
  subByAgent: Record<string, NavSub>;
  /** The inbox drawer over the floor (office cleanup 2026-12-10, audit F15):
   *  its own flag, apart from the region's `inboxCollapsed`. Open only on the
   *  floor, closed whenever the person leaves it, never saved. */
  drawerOpen: boolean;
}

export const NAV_HISTORY_CAP = 50;
export const NAV_STORAGE_KEY = 'cth.nav';

export const NAV_VIEWS: readonly NavView[] = ['floor', 'board', 'inbox', 'chat', 'fleet', 'knowledge', 'journal', 'workspace', 'projects', 'machines'];
export const NAV_SUBS: readonly NavSub[] = ['terminal', 'history', 'git', 'plan', 'tools'];
export const OVERLAY_KINDS: readonly OverlayKind[] = ['task', 'hire', 'edit', 'settings', 'meeting', 'quit', 'newFloor', 'confirm', 'palette', 'mosque'];

export const DEFAULT_SUB: NavSub = 'terminal';

export function isNavView(v: unknown): v is NavView {
  return typeof v === 'string' && (NAV_VIEWS as readonly string[]).includes(v);
}
/** Projects is a tab of the Team view (office cleanup 2026-12-10, audit F8):
 *  'projects' stays a NavView for saved navs and every door that names it,
 *  and lands on 'fleet' (the store's navigate opens the Projects tab). */
export function placeOfView(v: NavView): NavView {
  return v === 'projects' ? 'fleet' : v;
}
/** A nav saved on the old Projects view: the Team view opens on its Projects
 *  tab once (fleetTab.readFleetTab takes it). The other side channel here,
 *  like the traces one below, set while a saved nav is read. */
let projectsTabFirst = false;
export function markOpensOnProjects(): void { projectsTabFirst = true; }
export function takeOpensOnProjects(): boolean {
  const was = projectsTabFirst;
  projectsTabFirst = false;
  return was;
}
export function isNavSub(v: unknown): v is NavSub {
  return typeof v === 'string' && (NAV_SUBS as readonly string[]).includes(v);
}
/** Tabs that are gone, and the nearest tab left: Messages is the chat now (the
 *  header's Open chat) and its log is History; Traces sit inside History; Notes
 *  open from the header's ⋯ over the Terminal. Saved navs and layouts still name them. */
const OLD_SUBS: Readonly<Record<string, NavSub>> = { messages: 'history', traces: 'history', notes: 'terminal' };

/** A tab name as saved or asked for, as a tab that exists; undefined when it names none. */
export function normalizeSub(v: unknown): NavSub | undefined {
  if (isNavSub(v)) return v;
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(OLD_SUBS, v) ? OLD_SUBS[v] : undefined;
}

/** Agents whose saved tab was the old Traces tab: their History opens on the
 *  traces (HistoryPanel reads this, then clears it). The one side channel in
 *  this file, filled while a saved nav or layout is read; a Set, so reading
 *  twice (React's strict mode) is harmless. */
const tracesFirst = new Set<string>();
export function markOpensOnTraces(agentId: string): void { if (nonEmpty(agentId)) tracesFirst.add(agentId); }
export function opensOnTraces(agentId: string): boolean { return tracesFirst.has(agentId); }
export function clearOpensOnTraces(agentId: string): void { tracesFirst.delete(agentId); }

/** The tab a workspace shows: Plan only for the manager, the terminal for anything unknown. */
export function workspaceTab(sub: unknown, isGod: boolean): NavSub {
  const s = normalizeSub(sub) ?? DEFAULT_SUB;
  return s === 'plan' && !isGod ? DEFAULT_SUB : s;
}
export function isOverlayKind(v: unknown): v is OverlayKind {
  return typeof v === 'string' && (OVERLAY_KINDS as readonly string[]).includes(v);
}

function nonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

/** Just the location part of the slice (what history stores). Absent fields stay absent. */
export function navStateOf(nav: NavState): NavState {
  const out: NavState = { view: nav.view };
  if (nav.agentId !== undefined) out.agentId = nav.agentId;
  if (nav.meetingId !== undefined) out.meetingId = nav.meetingId;
  if (nav.groupId !== undefined) out.groupId = nav.groupId;
  if (nav.sub !== undefined) out.sub = nav.sub;
  if (nav.lensProjectId !== undefined) out.lensProjectId = nav.lensProjectId;
  return out;
}

export function sameNavState(a: NavState, b: NavState): boolean {
  return a.view === b.view && a.agentId === b.agentId && a.meetingId === b.meetingId && a.groupId === b.groupId && a.sub === b.sub && a.lensProjectId === b.lensProjectId;
}

export function initialNav(seed?: Partial<NavSlice>): NavSlice {
  const base: NavSlice = {
    view: 'floor',
    railCollapsed: false,
    inboxCollapsed: 'auto',
    overlays: [],
    back: [],
    forward: [],
    subByAgent: {},
    drawerOpen: false
  };
  if (!seed) return base;
  const merged: NavSlice = { ...base, ...seed };
  // The inbox is no stage view any more (office cleanup 2026-12-10): a nav
  // saved there opens the floor with the inbox drawer open.
  if (merged.view === 'inbox') {
    merged.view = 'floor';
    merged.drawerOpen = true;
  }
  if (merged.view !== 'floor') merged.drawerOpen = false;
  // A workspace needs an agent; the chat may name one (its open conversation),
  // a meeting (its group) or a chat group, one at a time; anything else drops those fields.
  const agentId = merged.agentId;
  if (merged.view !== 'chat' || !nonEmpty(merged.meetingId) || nonEmpty(agentId)) delete merged.meetingId;
  if (merged.view !== 'chat' || !nonEmpty(merged.groupId) || nonEmpty(agentId) || nonEmpty(merged.meetingId)) delete merged.groupId;
  if (merged.view === 'chat') {
    if (!nonEmpty(agentId)) delete merged.agentId;
    delete merged.sub;
  } else if (merged.view !== 'workspace' || !nonEmpty(agentId)) {
    if (merged.view === 'workspace') merged.view = 'floor';
    delete merged.agentId;
    delete merged.sub;
  } else {
    merged.sub = normalizeSub(merged.sub) ?? normalizeSub(merged.subByAgent[agentId]) ?? DEFAULT_SUB;
  }
  return merged;
}

/** Where `to` leads from `cur`, or null when it is not a valid place.
 *  - `view` defaults to the current one; `lensProjectId` carries over unless given.
 *  - 'workspace' needs an agent (given, or the one already open); 'chat' may
 *    name one (the conversation to open), a meeting (its group) or a chat
 *    group, one at a time; other views carry no agent, meeting, group or sub.
 *  - With no `sub` given: the same agent keeps its tab, another agent opens the
 *    tab it had last (subByAgent), else the terminal. */
export function resolveNavigate(cur: NavSlice, to: Partial<NavState>): NavState | null {
  const asked = to.view === undefined ? cur.view : to.view;
  if (!isNavView(asked)) return null;
  const view = placeOfView(asked);
  const out: NavState = { view };
  const lens = 'lensProjectId' in to ? to.lensProjectId : cur.lensProjectId;
  if (lens !== undefined) {
    if (!nonEmpty(lens)) return null;
    out.lensProjectId = lens;
  }
  // The chat carries the conversation it opens, only when one is named: an
  // agent's, a meeting's group or a chat group, one at a time.
  if (view === 'chat') {
    if ([to.agentId, to.meetingId, to.groupId].filter((v) => v !== undefined).length > 1) return null;
    if (to.agentId !== undefined) {
      if (!nonEmpty(to.agentId)) return null;
      out.agentId = to.agentId;
    }
    if (to.meetingId !== undefined) {
      if (!nonEmpty(to.meetingId)) return null;
      out.meetingId = to.meetingId;
    }
    if (to.groupId !== undefined) {
      if (!nonEmpty(to.groupId)) return null;
      out.groupId = to.groupId;
    }
    return out;
  }
  if (view !== 'workspace') return out;
  const agentId = to.agentId !== undefined ? to.agentId : cur.view === 'workspace' ? cur.agentId : undefined;
  if (!nonEmpty(agentId)) return null;
  // An old tab name (Messages, Traces, Notes) lands on the nearest tab.
  const sub = to.sub === undefined ? undefined : normalizeSub(to.sub);
  if (to.sub !== undefined && sub === undefined) return null;
  const sameAgent = cur.view === 'workspace' && cur.agentId === agentId;
  out.agentId = agentId;
  out.sub = sub ?? (sameAgent && cur.sub ? cur.sub : cur.subByAgent[agentId] ?? DEFAULT_SUB);
  return out;
}

function rememberSub(subByAgent: Record<string, NavSub>, state: NavState): Record<string, NavSub> {
  if (state.view !== 'workspace' || !state.agentId || !state.sub) return subByAgent;
  if (subByAgent[state.agentId] === state.sub) return subByAgent;
  return { ...subByAgent, [state.agentId]: state.sub };
}

/** 'inbox' stays a NavView for saved navs, layouts and every door that names
 *  it (rail row, palette, notifications, the floor's ask-me), but the one inbox
 *  is the end-side region (office cleanup 2026-12-10, audit F3): going there
 *  opens it where the person is, as the drawer on the floor and as the region
 *  elsewhere. Not a place, so no history. */
export function openInboxNav(nav: NavSlice): NavSlice {
  if (nav.view === 'floor') return nav.drawerOpen ? nav : { ...nav, drawerOpen: true };
  return nav.inboxCollapsed === false ? nav : { ...nav, inboxCollapsed: false };
}

/** Fold the inbox where the person is: the drawer on the floor, the region elsewhere. */
export function closeInboxNav(nav: NavSlice): NavSlice {
  if (nav.view === 'floor') return nav.drawerOpen ? { ...nav, drawerOpen: false } : nav;
  return nav.inboxCollapsed === true ? nav : { ...nav, inboxCollapsed: true };
}

/** Put `state` in place as the current location; history is the caller's.
 *  The floor's drawer stays open only while the floor stays. */
function landOn(nav: NavSlice, state: NavState, back: NavState[], forward: NavState[]): NavSlice {
  const next: NavSlice = {
    railCollapsed: nav.railCollapsed,
    inboxCollapsed: nav.inboxCollapsed,
    overlays: nav.overlays,
    back,
    forward,
    subByAgent: rememberSub(nav.subByAgent, state),
    drawerOpen: state.view === 'floor' && nav.view === 'floor' && nav.drawerOpen,
    ...navStateOf(state)
  };
  return next;
}

function pushCapped(list: NavState[], entry: NavState): NavState[] {
  const out = [...list, entry];
  return out.length > NAV_HISTORY_CAP ? out.slice(out.length - NAV_HISTORY_CAP) : out;
}

/** Go somewhere: the old place goes on Back, Forward is cleared. An invalid or
 *  unchanged target returns `nav` itself (callers can skip the update). */
export function navigateNav(nav: NavSlice, to: Partial<NavState>): NavSlice {
  if (to.view === 'inbox') return openInboxNav(nav);
  const target = resolveNavigate(nav, to);
  if (!target) return nav;
  const cur = navStateOf(nav);
  if (sameNavState(cur, target)) return nav;
  return landOn(nav, target, pushCapped(nav.back, cur), []);
}

export function navBackNav(nav: NavSlice): NavSlice {
  if (nav.back.length === 0) return nav;
  const prev = nav.back[nav.back.length - 1];
  const forward = [navStateOf(nav), ...nav.forward].slice(0, NAV_HISTORY_CAP);
  return landOn(nav, prev, nav.back.slice(0, -1), forward);
}

export function navForwardNav(nav: NavSlice): NavSlice {
  if (nav.forward.length === 0) return nav;
  const next = nav.forward[0];
  return landOn(nav, next, pushCapped(nav.back, navStateOf(nav)), nav.forward.slice(1));
}

/** The lens filters what is shown; it is not a place, so it adds no history. */
export function setLensNav(nav: NavSlice, projectId?: string): NavSlice {
  const lens = nonEmpty(projectId) ? projectId : undefined;
  if (nav.lensProjectId === lens) return nav;
  const next: NavSlice = { ...nav };
  if (lens === undefined) delete next.lensProjectId;
  else next.lensProjectId = lens;
  return next;
}

export function openOverlayNav(nav: NavSlice, overlay: Overlay): NavSlice {
  if (!isOverlayKind(overlay.kind) || !nonEmpty(overlay.id)) return nav;
  // The same id twice would make closeOverlay ambiguous: the new one replaces it on top.
  const rest = nav.overlays.filter((o) => o.id !== overlay.id);
  return { ...nav, overlays: [...rest, overlay] };
}

export function closeTopOverlayNav(nav: NavSlice): NavSlice {
  if (nav.overlays.length === 0) return nav;
  return { ...nav, overlays: nav.overlays.slice(0, -1) };
}

export function closeOverlayNav(nav: NavSlice, id: string): NavSlice {
  if (!nav.overlays.some((o) => o.id === id)) return nav;
  return { ...nav, overlays: nav.overlays.filter((o) => o.id !== id) };
}

export function closeOverlaysOfKindNav(nav: NavSlice, kind: OverlayKind): NavSlice {
  if (!nav.overlays.some((o) => o.kind === kind)) return nav;
  return { ...nav, overlays: nav.overlays.filter((o) => o.kind !== kind) };
}

/** Under this window width an inbox set to 'auto' folds by itself. */
export const INBOX_AUTO_BELOW = 1440;

/** Is the inbox folded right now (off the floor)? 'auto' follows the window
 *  width. inboxShown adds the floor's rule. */
export function inboxFolded(v: boolean | 'auto', viewportWidth: number): boolean {
  return v === 'auto' ? viewportWidth < INBOX_AUTO_BELOW : v;
}

/** How the inbox shows: folded to its column, the region beside the stage, or
 *  (on the floor) a drawer over the floor, so the office keeps its width
 *  (audit F15). On the floor only the drawer's own flag counts. */
export type InboxShown = 'folded' | 'region' | 'drawer';
export function inboxShown(v: boolean | 'auto', viewportWidth: number, view: NavView, drawerOpen: boolean): InboxShown {
  if (view === 'floor') return drawerOpen ? 'drawer' : 'folded';
  return inboxFolded(v, viewportWidth) ? 'folded' : 'region';
}

/** Under these widths a rail set to follow the window folds to its narrow
 *  column by itself: the floor gives the office the room up to 1440. */
export const RAIL_AUTO_BELOW = 1280;
export const RAIL_FLOOR_AUTO_BELOW = 1440;
export function railNarrow(view: NavView, viewportWidth: number): boolean {
  return viewportWidth < (view === 'floor' ? RAIL_FLOOR_AUTO_BELOW : RAIL_AUTO_BELOW);
}

/** What the rail's auto fold does when the narrow rule changes (MissionShell):
 *  fold an open rail; open again one that folded by itself (`autoFolded`, the
 *  shell's mark) once wide; just drop the mark when the person opened it
 *  meanwhile. A rail the owner opened himself on the floor stays open when he
 *  comes back to the floor. */
export type RailAutoStep = 'fold' | 'open' | 'clearMark' | null;
export function railAutoFold(s: { narrow: boolean; collapsed: boolean; autoFolded: boolean; onFloor: boolean; ownerOpenedOnFloor: boolean }): RailAutoStep {
  if (s.narrow) {
    if (s.collapsed) return null;
    return s.onFloor && s.ownerOpenedOnFloor ? null : 'fold';
  }
  if (!s.autoFolded) return null;
  return s.collapsed ? 'open' : 'clearMark';
}

export function topOverlay(nav: Pick<NavSlice, 'overlays'>): Overlay | undefined {
  return nav.overlays[nav.overlays.length - 1];
}

/** Where a classic Command-Center tab lives in the mission shell. 'terminal'
 *  is the orchestrator's workspace, so it needs his id; null when there is no
 *  matching place (unknown tab, or no orchestrator yet). No Command Center is
 *  docked in the mission shell (office cleanup 2026-12-10): every tab is a view. */
export function ccTabToNav(tab: string, godId: string | null | undefined): Partial<NavState> | null {
  switch (tab) {
    case 'tasks': return { view: 'board' };
    case 'askme':
    case 'human': return { view: 'inbox' };
    case 'activity': return { view: 'journal' };
    case 'memory':
    case 'graph':
    case 'skills': return { view: 'knowledge' };
    // The temps and the timers are Fleet tabs (ccTabFleetTab says which).
    case 'workers':
    case 'triggers': return { view: 'fleet' };
    // 'floor' was the dispatch box (it may carry a seeded order): that is the
    // order line now, under the orchestrator's terminal, and it takes the seed.
    case 'floor':
    case 'terminal': return nonEmpty(godId) ? { view: 'workspace', agentId: godId, sub: 'terminal' } : null;
    default: return null;
  }
}

/** The Fleet tab a Command-Center tab names (the temps, the timers); undefined for the others. */
export function ccTabFleetTab(tab: string): 'workers' | 'triggers' | undefined {
  return tab === 'workers' || tab === 'triggers' ? tab : undefined;
}

/** What survives a reload: the place, each agent's tab, and the two folds.
 *  History, overlays and the lens are this session's only. */
export interface PersistedNav {
  view: NavView;
  agentId?: string;
  subByAgent: Record<string, NavSub>;
  railCollapsed: boolean;
  inboxCollapsed: boolean | 'auto';
}

export function persistableNav(nav: NavSlice): PersistedNav {
  const out: PersistedNav = {
    view: nav.view,
    subByAgent: nav.subByAgent,
    railCollapsed: nav.railCollapsed,
    inboxCollapsed: nav.inboxCollapsed
  };
  if (nav.agentId !== undefined) out.agentId = nav.agentId;
  return out;
}

/** Read what `persistableNav` wrote. Anything missing or malformed falls back
 *  field by field; unparseable text yields {}. */
export function parsePersistedNav(raw: string | null | undefined): Partial<NavSlice> {
  if (!raw) return {};
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return {}; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const d = data as Record<string, unknown>;
  const out: Partial<NavSlice> = {};
  if (isNavView(d.view)) out.view = placeOfView(d.view);
  if (d.view === 'projects') markOpensOnProjects();
  if (nonEmpty(d.agentId)) out.agentId = d.agentId;
  if (typeof d.railCollapsed === 'boolean') out.railCollapsed = d.railCollapsed;
  if (typeof d.inboxCollapsed === 'boolean' || d.inboxCollapsed === 'auto') out.inboxCollapsed = d.inboxCollapsed;
  if (d.subByAgent && typeof d.subByAgent === 'object' && !Array.isArray(d.subByAgent)) {
    const subs: Record<string, NavSub> = {};
    for (const [id, sub] of Object.entries(d.subByAgent as Record<string, unknown>)) {
      const tab = normalizeSub(sub);
      if (nonEmpty(id) && tab) subs[id] = tab;
      if (sub === 'traces') markOpensOnTraces(id);
    }
    out.subByAgent = subs;
  }
  return out;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch { return null; }
}

/** The slice to start with: what was saved, validated, else the defaults. */
export function loadNav(storage: StorageLike | null = defaultStorage()): NavSlice {
  if (!storage) return initialNav();
  let raw: string | null = null;
  try { raw = storage.getItem(NAV_STORAGE_KEY); } catch { /* unreadable: defaults */ }
  return initialNav(parsePersistedNav(raw));
}

export function saveNav(nav: NavSlice, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try { storage.setItem(NAV_STORAGE_KEY, JSON.stringify(persistableNav(nav))); } catch { /* full or blocked: the session still works */ }
}
