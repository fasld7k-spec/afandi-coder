/**
 * THE PROJECT RAIL (Mission Control redesign 2026-12, blueprint 2.1 item 2 and 3.2).
 *
 * The start side column of the mission shell: the office's places (with counts
 * and their G-chord hints; office cleanup 2026-12-10, audit F8): Office, Chat,
 * Board, Team, the Inbox row, and a folded More with Knowledge, Journal and
 * Test machines (railModel RAIL_PLACES / RAIL_MORE); the projects and their
 * teams from projects.json (each team ordered needs you, broken, working,
 * available, sleeping, the orchestrator pinned with a crown, a final General
 * group for agents on no project), and a footer that does not scroll: Hire,
 * Restore team (n). Another office lives in the breadcrumb menu and the File
 * menu, not here (audit F7). Collapsed it
 * is 56px of portraits with tooltips; the shell sets the width, this reads
 * `nav.railCollapsed` to choose what to draw.
 *
 * Re-render discipline (AgentStrip.tsx's ids-only rule): the rail subscribes to
 * one `id + rank + god` string per agent, which changes only when an agent
 * joins, leaves, moves or changes bucket. Each row reads its own agent through
 * `useAgent`, so a pty chunk on one agent renders that row and nothing else.
 *
 * Click selects (the floor highlights the selected agent; the floor's own click
 * keeps the agent's voice, which is the floor's business, not the rail's).
 * Double click, or Enter, opens the agent's workspace.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useFmtNum } from '@/design/digits';
import { useShallow } from 'zustand/react/shallow';
import { useStore as useZustand } from 'zustand';
import { useStore } from '@/store/store';
import { useRtl } from '@/i18n/useDirection';
import { useAgent } from '@/store/useAgent';
import { modelWord, type HarnessConfig } from '@/store/config';
import { inferAgentProvider } from '@shared/agentProvider';
import { inboxShown, type NavView } from '@/store/nav';
import { inboxCounts, useInbox } from '@/inbox/useInbox';
import { ticketOf, useTaskLedger } from '@/store/taskLedger';
import { isProjectColor } from '@shared/projects';
import { useRestoreTeam } from '@/hooks/useRestoreTeam';
import { SpritePortrait } from '@/components/SpritePortrait';
import { AccountDot, useAgentAccount } from '@/components/AccountChip';
import { Icon } from '@/components/Icon';
import { EditAgentModal } from '@/components/EditAgentModal';
import { useAgentMenu } from '@/components/agentRow/AgentContextMenu';
import { requestComposerFocus } from '@/components/MessageQueueComposer';
import { useChatUnread } from '@/views/chat/chatContacts';
import { useMeetingUnread } from '@/views/chat/meetings';
import { StopButton } from '@/components/StopControl';
import {
  BUCKET_ORDER,
  RAIL_MORE,
  VIEW_CHORDS,
  bucketOf,
  groupByProject,
  naturalStatusParts,
  railFilterStore,
  rankMatchesFilter,
  statusRank,
  viewForChord,
  type FleetFilter,
  type RailBucket,
  type RailGroup,
  type RailProject,
  type Tr
} from './railModel';

/* ---- projects.json, shared by the rail and the command bar's breadcrumb ---- */

let projectsCache: RailProject[] = [];
let activeProjectsCache: RailProject[] = [];
let projectsKey = '';
const projectsListeners = new Set<() => void>();
let projectsTimer: ReturnType<typeof setInterval> | null = null;
/** projects.json has no change event; the meeting room edits it rarely, so a slow poll and a read on focus do. */
const PROJECTS_POLL_MS = 15_000;

/** Read projects.json now and tell every listener when it changed. */
export async function refreshRailProjects(): Promise<void> {
  const api = typeof window !== 'undefined' ? window.cth : undefined;
  if (!api?.projectsList) return;
  try {
    const list = await api.projectsList();
    const next: RailProject[] = (Array.isArray(list) ? list : [])
      .filter((p) => !!p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p): RailProject => ({
        id: p.id,
        name: p.name,
        members: Array.isArray(p.members) ? p.members.filter((m) => typeof m === 'string') : [],
        ...(typeof p.cwd === 'string' && p.cwd.trim() ? { cwd: p.cwd } : {}),
        ...(isProjectColor(p.color) ? { color: p.color } : {}),
        ...(p.archived === true ? { archived: true } : {})
      }));
    const key = JSON.stringify(next);
    if (key === projectsKey) return;
    projectsKey = key;
    projectsCache = next;
    activeProjectsCache = next.filter((p) => !p.archived);
    for (const l of projectsListeners) l();
  } catch {
    /* keep what is shown: a half-written file reads again on the next tick */
  }
}

const onProjectsFocus = (): void => { void refreshRailProjects(); };

function subscribeProjects(fn: () => void): () => void {
  projectsListeners.add(fn);
  if (projectsListeners.size === 1) {
    void refreshRailProjects();
    projectsTimer = setInterval(() => { void refreshRailProjects(); }, PROJECTS_POLL_MS);
    window.addEventListener('focus', onProjectsFocus);
  }
  return () => {
    projectsListeners.delete(fn);
    if (projectsListeners.size === 0) {
      if (projectsTimer) clearInterval(projectsTimer);
      projectsTimer = null;
      window.removeEventListener('focus', onProjectsFocus);
    }
  };
}
const readProjects = (): RailProject[] => activeProjectsCache;
const readAllProjects = (): RailProject[] => projectsCache;

/** The active projects and their teams, live (archived ones are left out: the
 *  rail, the command bar and the pickers list these). The same array until
 *  projects.json changes. */
export function useRailProjects(): RailProject[] {
  return useSyncExternalStore(subscribeProjects, readProjects, readProjects);
}

/** Every project, archived ones included (with `archived` set): for finding a
 *  card's project and a name by id. */
export function useAllRailProjects(): RailProject[] {
  return useSyncExternalStore(subscribeProjects, readAllProjects, readAllProjects);
}

/* ---- the Inbox row ------------------------------------------------------- */

/** The rail's Inbox row: the inbox's urgent count (P0 and P1), the one number
 *  every inbox badge shows (inboxModel.inboxCounts), and whether the inbox
 *  shows right now (the region, or the drawer over the floor). */
function useInboxRow(view: NavView, viewportWidth: number): { count: number; open: boolean } {
  const { items } = useInbox();
  const count = useMemo(() => inboxCounts(items).urgent, [items]);
  const inboxCollapsed = useStore((s) => s.nav.inboxCollapsed);
  const drawerOpen = useStore((s) => s.nav.drawerOpen);
  return { count, open: inboxShown(inboxCollapsed, viewportWidth, view, drawerOpen) !== 'folded' };
}

/** The fleet filter the command bar's lights set. */
export function useFleetFilter(): FleetFilter | null {
  return useZustand(railFilterStore, (s) => s.filter);
}

/** react-i18next's `t` as the model's plain `Tr`. */
export function useTr(): Tr {
  const { t } = useTranslation();
  return useCallback<Tr>((key, opts) => String(t(key, opts ?? {})), [t]);
}

/* ---- a slow clock for "3m ago" ------------------------------------------- */

const TICK_MS = 30_000;
let tick = Math.floor(Date.now() / TICK_MS);
const tickListeners = new Set<() => void>();
let tickTimer: ReturnType<typeof setInterval> | null = null;
function subscribeTick(fn: () => void): () => void {
  tickListeners.add(fn);
  if (!tickTimer) {
    tickTimer = setInterval(() => {
      tick = Math.floor(Date.now() / TICK_MS);
      for (const l of tickListeners) l();
    }, TICK_MS);
  }
  return () => {
    tickListeners.delete(fn);
    if (tickListeners.size === 0 && tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  };
}
const readTick = (): number => tick;

/* ---- glyphs the icon set does not have yet (blueprint 4.6: one per destination) ---- */

export type RailGlyphName = 'floor' | 'board' | 'inbox' | 'chat' | 'projects' | 'machines' | 'fleet' | 'knowledge' | 'journal' | 'crown' | 'menu' | 'more';

/** 16px line glyphs drawn in currentColor, from the mockup's set. Icon.tsx has
 *  no map, board, tray, people, brain or crown; these stand in until it does. */
export function RailGlyph({ name, size = 16, style }: { name: RailGlyphName; size?: number; style?: CSSProperties }) {
  const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 } as const;
  let body: ReactNode;
  switch (name) {
    case 'floor':
      body = <><path d="M2 3h12v10H2z" {...stroke} /><path d="M6 3v6h8" {...stroke} /></>;
      break;
    case 'board':
      body = <><rect x="2" y="2" width="3" height="12" fill="currentColor" /><rect x="6.5" y="2" width="3" height="8" fill="currentColor" /><rect x="11" y="2" width="3" height="5" fill="currentColor" /></>;
      break;
    case 'inbox':
      body = <path d="M2 9l2-6h8l2 6v4H2z M2 9h4l1 2h2l1-2h4" {...stroke} />;
      break;
    case 'chat':
      body = <><path d="M2 3h12v8H7l-3 3v-3H2z" {...stroke} /><rect x="5" y="6.5" width="1.5" height="1.5" fill="currentColor" /><rect x="9.5" y="6.5" width="1.5" height="1.5" fill="currentColor" /></>;
      break;
    case 'projects':
      body = <><rect x="2" y="2" width="5" height="5" fill="currentColor" /><rect x="9" y="2" width="5" height="5" {...stroke} /><rect x="2" y="9" width="5" height="5" {...stroke} /><rect x="9" y="9" width="5" height="5" fill="currentColor" /></>;
      break;
    case 'machines':
      body = <><rect x="2" y="2" width="12" height="5" {...stroke} /><rect x="2" y="9" width="12" height="5" {...stroke} /><rect x="4" y="4" width="2" height="1" fill="currentColor" /><rect x="4" y="11" width="2" height="1" fill="currentColor" /></>;
      break;
    case 'fleet':
      body = <><circle cx="5" cy="5" r="2.5" fill="currentColor" /><circle cx="11" cy="5" r="2.5" fill="currentColor" /><path d="M1 14c0-3 2-4.5 4-4.5s4 1.5 4 4.5M7 14c0-3 2-4.5 4-4.5s4 1.5 4 4.5" {...stroke} /></>;
      break;
    case 'knowledge':
      body = <path d="M8 2v12M8 3c-3-2-6 0-5 3-2 2-1 5 1 5 0 2 2 3 4 2M8 3c3-2 6 0 5 3 2 2 1 5-1 5 0 2-2 3-4 2" {...stroke} strokeWidth={1.4} />;
      break;
    case 'journal':
      body = <path d="M3 2h9l1 1v11H3z M5 5h6M5 8h6M5 11h4" {...stroke} strokeWidth={1.4} />;
      break;
    case 'crown':
      body = <path d="M2 12h12v2H2z M2 11L1 4l4 3 3-5 3 5 4-3-1 7z" fill="currentColor" />;
      break;
    case 'menu':
      body = <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth={1.6} />;
      break;
    case 'more':
      // A chevron pointing to the inline end (the fold turns it down when open).
      body = <path d="M6 3l5 5-5 5" {...stroke} strokeWidth={1.6} />;
      break;
  }
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden focusable="false" style={{ display: 'inline-block', flexShrink: 0, ...style }}>
      {body}
    </svg>
  );
}

/* ---- the rail ------------------------------------------------------------ */

interface ViewDef { view: NavView; glyph: RailGlyphName; labelKey: string; chord?: string }

/** The five places (railModel RAIL_PLACES, in its order). */
const VIEWS: readonly ViewDef[] = [
  { view: 'floor', glyph: 'floor', labelKey: 'mission.rail.views.floor', chord: VIEW_CHORDS.floor },
  { view: 'chat', glyph: 'chat', labelKey: 'mission.rail.views.chat', chord: VIEW_CHORDS.chat },
  { view: 'board', glyph: 'board', labelKey: 'mission.rail.views.board', chord: VIEW_CHORDS.board },
  { view: 'fleet', glyph: 'fleet', labelKey: 'mission.rail.views.fleet', chord: VIEW_CHORDS.fleet },
  { view: 'inbox', glyph: 'inbox', labelKey: 'mission.rail.views.inbox', chord: VIEW_CHORDS.inbox }
];

/** Under the folded More (railModel RAIL_MORE): the reference pages and the machines. */
const MORE_VIEWS: readonly ViewDef[] = [
  { view: 'knowledge', glyph: 'knowledge', labelKey: 'mission.rail.views.knowledge', chord: VIEW_CHORDS.knowledge },
  { view: 'journal', glyph: 'journal', labelKey: 'mission.rail.views.journal', chord: VIEW_CHORDS.journal },
  { view: 'machines', glyph: 'machines', labelKey: 'mission.rail.views.machines', chord: VIEW_CHORDS.machines }
];

/** The More fold, as the person left it (it opens by itself while one of its places is on screen). */
const MORE_OPEN_KEY = 'cth.rail.moreOpen';
function loadMoreOpen(): boolean {
  try { return window.localStorage.getItem(MORE_OPEN_KEY) === '1'; } catch { return false; }
}

/** Project colours are the six agent accents only (blueprint 4.1: no new hues). */
const PROJECT_ACCENTS = ['sky', 'mint', 'lilac', 'peach', 'lemon', 'coral'] as const;
export function projectAccent(index: number): string {
  return `var(--cth-${PROJECT_ACCENTS[((index % PROJECT_ACCENTS.length) + PROJECT_ACCENTS.length) % PROJECT_ACCENTS.length]})`;
}

/** A project's own colour as a CSS variable (the one picked in the projects
 *  view), or the colour of its place in the list for a project that has none. */
export function projectColorVar(project: { color?: string } | undefined, index: number): string {
  return project && isProjectColor(project.color) ? `var(--cth-${project.color})` : projectAccent(index);
}

const RING_BY_BUCKET: Record<RailBucket, string> = {
  needsYou: 'var(--mc-status-waiting)',
  broken: 'var(--mc-status-blocked)',
  working: 'var(--mc-status-working)',
  available: 'var(--mc-status-idle)',
  sleeping: 'var(--mc-status-idle)'
};

const FILTER_LABEL: Record<FleetFilter, string> = {
  working: 'mission.bar.lights.working',
  needsYou: 'mission.bar.lights.needsYou',
  broken: 'mission.bar.lights.broken'
};

const CLOSED_KEY = 'cth.rail.closedProjects';
function loadClosed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(CLOSED_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Is the person typing somewhere (a field, the composer, a terminal)? Then a letter is theirs, not a shortcut. */
function typingTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.closest('.xterm');
}

const SEP = '\u0001';

export interface ProjectRailProps {
  /** Used only to rebuild a spawn command for a restorable agent saved before
   *  the `command` field existed (the same reason AgentStrip takes it). */
  config?: HarnessConfig | null;
  /** The window width the shell lays out by (MissionShell's own, so the rail
   *  never disagrees with it about whether the inbox shows). */
  viewportWidth?: number;
}

export function ProjectRail({ config, viewportWidth }: ProjectRailProps) {
  const { t } = useTranslation();
  const tr = useTr();
  const collapsed = useStore((s) => s.nav.railCollapsed);
  const view = useStore((s) => s.nav.view);
  const lensProjectId = useStore((s) => s.nav.lensProjectId);
  const navigate = useStore((s) => s.navigate);
  const setRailCollapsed = useStore((s) => s.setRailCollapsed);
  const setLens = useStore((s) => s.setLens);
  const setAddAgentOpen = useStore((s) => s.setAddAgentOpen);
  const selectedId = useStore((s) => s.selectedId);
  const restorableCount = useStore((s) => s.restorableAgents.length);
  const { restoring, autoRestoring, restoreTeam } = useRestoreTeam(config);
  const restoreBusy = restoring || autoRestoring;
  const filter = useFleetFilter();
  const projects = useRailProjects();
  const { count: inboxCount, open: inboxOpen } = useInboxRow(view, viewportWidth ?? window.innerWidth);
  const toggleInbox = useStore((s) => s.toggleInbox);
  // Employees' messages and the meeting groups' events: one badge for the chat.
  const chatUnread = useChatUnread() + useMeetingUnread();
  const { tasks } = useTaskLedger(5000);

  // IDS AND RANKS ONLY: one string per agent, equal until the agent joins,
  // leaves, moves, or changes bucket.
  const rankKeys = useStore(useShallow((s) => s.agents.map((a) => `${a.id}${SEP}${statusRank(a)}${SEP}${a.isGod ? 1 : 0}`)));
  const ranked = useMemo(() => rankKeys.map((k) => {
    const [id, rank, god] = k.split(SEP);
    return { id, rank: Number(rank), isGod: god === '1' };
  }), [rankKeys]);
  const rankById = useMemo(() => new Map<string, number>(ranked.map((a): [string, number] => [a.id, a.rank])), [ranked]);
  const groups = useMemo(() => groupByProject(ranked, projects), [ranked, projects]);

  const openTasks = useMemo(() => (tasks ?? []).filter((task) => task.status !== 'done').length, [tasks]);
  const counts: Partial<Record<NavView, number>> = {
    floor: ranked.length,
    inbox: inboxCount,
    chat: chatUnread,
    board: openTasks,
    fleet: ranked.length
  };

  // More: folded unless the person opened it, or one of its places is on screen.
  const [moreOpen, setMoreOpen] = useState<boolean>(loadMoreOpen);
  const moreHere = (RAIL_MORE as readonly NavView[]).includes(view);
  const moreShown = moreOpen || moreHere;
  const toggleMore = useCallback(() => {
    setMoreOpen((prev) => {
      const next = !prev;
      try { window.localStorage.setItem(MORE_OPEN_KEY, next ? '1' : '0'); } catch { /* private mode: not kept */ }
      return next;
    });
  }, []);

  const [closed, setClosed] = useState<Set<string>>(loadClosed);
  const toggleGroup = useCallback((key: string) => {
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      try { window.localStorage.setItem(CLOSED_KEY, JSON.stringify([...next])); } catch { /* private mode: not kept */ }
      return next;
    });
  }, []);

  // Rename and Edit from the right click menu open the agent's edit sheet here.
  const [editId, setEditId] = useState<string | null>(null);
  const select = useStore((s) => s.select);
  const menu = useAgentMenu({
    onOpen: (id) => { select(id); navigate({ view: 'workspace', agentId: id }); },
    onMessage: (id) => { select(id); requestComposerFocus(id); },
    onRename: (id) => setEditId(id)
  });

  // G then a letter goes to a view; [ folds the rail. Never while the person types.
  const chordAt = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat || typingTarget(e.target)) return;
      // Match the physical key as well: on the Arabic layout [ types 'ج' and G types 'ل'.
      if (e.code === 'BracketLeft' || e.key === '[') {
        setRailCollapsed(!useStore.getState().nav.railCollapsed);
        e.preventDefault();
        return;
      }
      const now = Date.now();
      if (e.code === 'KeyG' || e.key === 'g' || e.key === 'G') {
        chordAt.current = now;
        return;
      }
      if (now - chordAt.current > 1200) return;
      chordAt.current = 0;
      const to = (/^Key[A-Z]$/.test(e.code) ? viewForChord(e.code.slice(3)) : undefined) ?? viewForChord(e.key);
      if (to) {
        navigate({ view: to });
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, setRailCollapsed]);

  const ticketIdOf = useCallback((id: string) => ticketOf(tasks, id)?.id, [tasks]);

  return (
    <nav
      data-project-rail
      aria-label={t('mission.rail.aria')}
      style={{
        display: 'flex', flexDirection: 'column',
        width: '100%', height: '100%', minHeight: 0, minWidth: 0,
        background: 'var(--mc-bg-rail)',
        borderInlineEnd: '1px solid var(--mc-divider)',
        fontFamily: 'var(--mc-font-ui)',
        color: 'var(--mc-text-2)'
      }}
    >
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'flex-end',
        height: 32, flexShrink: 0, paddingInline: 8
      }}>
        <button
          type="button"
          onClick={() => setRailCollapsed(!collapsed)}
          title={`${collapsed ? t('mission.rail.expand') : t('mission.rail.collapse')} · [`}
          aria-label={collapsed ? t('mission.rail.expand') : t('mission.rail.collapse')}
          aria-expanded={!collapsed}
          style={ICON_BUTTON}
        >
          <Icon name="sidebar" />
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', paddingInline: collapsed ? 6 : 8, paddingBlockEnd: 8 }}>
        {!collapsed && <SectionHead>{t('mission.rail.viewsHead')}</SectionHead>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {VIEWS.map((v) => (
            <ViewRow
              key={v.view}
              def={v}
              label={t(v.labelKey)}
              count={counts[v.view]}
              hot={(v.view === 'inbox' && inboxCount > 0) || (v.view === 'chat' && chatUnread > 0)}
              active={v.view === 'inbox' ? inboxOpen : view === v.view}
              collapsed={collapsed}
              chordHint={v.chord ? t('mission.rail.chordHint', { key: v.chord }) : undefined}
              chordShort={v.chord ? t('mission.rail.chordShort', { key: v.chord }) : undefined}
              // The Inbox row opens the inbox where the person is, or folds it when it shows.
              onGo={() => (v.view === 'inbox' ? toggleInbox() : navigate({ view: v.view }))}
            />
          ))}
        </div>

        {/* More (audit F8): Knowledge, Journal and Test machines, folded. */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginBlockStart: 2 }}>
          <MoreToggle open={moreShown} pinned={moreHere} collapsed={collapsed} label={t('mission.rail.more')} pinnedHint={t('mission.rail.moreHere')} onToggle={toggleMore} />
          {moreShown && (
            // Wide, its places sit indented under «More», so they read as its children and not
            // as top-level places; narrow, each glyph stays centred like the rows above.
            <div id={MORE_LIST_ID} role="group" aria-label={t('mission.rail.more')} style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingInlineStart: collapsed ? 0 : MORE_INDENT }}>
              {MORE_VIEWS.map((v) => (
                <ViewRow
                  key={v.view}
                  def={v}
                  label={t(v.labelKey)}
                  count={undefined}
                  hot={false}
                  active={view === v.view}
                  collapsed={collapsed}
                  chordHint={v.chord ? t('mission.rail.chordHint', { key: v.chord }) : undefined}
                  chordShort={v.chord ? t('mission.rail.chordShort', { key: v.chord }) : undefined}
                  onGo={() => navigate({ view: v.view })}
                />
              ))}
            </div>
          )}
        </div>

        {!collapsed && (
          <SectionHead style={{ marginBlockStart: 10 }}>{t('mission.rail.teamsHead')}</SectionHead>
        )}
        {collapsed && <div aria-hidden style={{ height: 1, background: 'var(--mc-divider)', marginBlock: 8 }} />}
        {!collapsed && filter && (
          <button
            type="button"
            onClick={() => railFilterStore.getState().clear()}
            aria-label={t('mission.rail.clearFilter')}
            title={t('mission.rail.clearFilter')}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, marginBlockEnd: 6,
              height: 22, paddingInline: 8, border: 'none', cursor: 'pointer',
              borderRadius: 'var(--mc-radius-pill)', background: 'var(--mc-bg-stage)',
              boxShadow: 'var(--mc-elev-0)', color: 'var(--mc-text-1)',
              fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)'
            }}
          >
            {t('mission.rail.filteredBy', { what: t(FILTER_LABEL[filter]) })}
            <Icon name="x" />
          </button>
        )}
        {groups.map((g) => (
          <TeamGroup
            key={g.key}
            group={g}
            accent={g.projectId ? projectColorVar(projects.find((p) => p.id === g.projectId), projects.findIndex((p) => p.id === g.projectId)) : 'var(--mc-divider)'}
            name={g.name ?? t('mission.rail.general')}
            open={!closed.has(g.key) || (!!lensProjectId && g.projectId === lensProjectId) || !!filter}
            lensed={!!lensProjectId && g.projectId === lensProjectId}
            collapsed={collapsed}
            filter={filter}
            rankById={rankById}
            selectedId={selectedId}
            onToggle={toggleGroup}
            onLens={(id) => setLens(lensProjectId === id ? undefined : id)}
            ticketIdOf={ticketIdOf}
            onContextMenu={menu.open}
            tr={tr}
          />
        ))}
        {menu.element}
      </div>

      {/* The footer does not scroll with the teams (blueprint 2.1). */}
      <div style={{
        flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 6,
        padding: collapsed ? 6 : 10, borderBlockStart: '1px solid var(--mc-divider)',
        background: 'var(--mc-bg-rail)'
      }}>
        <FootButton primary collapsed={collapsed} label={t('mission.rail.hire')} icon={<Icon name="plus" />} onClick={() => setAddAgentOpen(true)} />
        {(restorableCount > 0 || restoreBusy) && (
          <FootButton
            collapsed={collapsed}
            disabled={restoreBusy}
            label={restoreBusy ? t('agentStrip.restoringTeam') : t('mission.rail.restoreTeam', { count: restorableCount })}
            icon={<Icon name="play" />}
            onClick={() => { void restoreTeam(); }}
          />
        )}
      </div>

      {editId && <EditSheet id={editId} onClose={() => setEditId(null)} />}
    </nav>
  );
}

/** The edit sheet for the agent the menu named; closes itself if the agent is gone. */
function EditSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const agent = useAgent(id);
  useEffect(() => { if (!agent) onClose(); }, [agent, onClose]);
  if (!agent) return null;
  return <EditAgentModal agent={agent} onClose={onClose} />;
}

const ICON_BUTTON: CSSProperties = {
  display: 'inline-grid', placeItems: 'center', width: 28, height: 28, padding: 0,
  background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--mc-text-2)',
  borderRadius: 'var(--mc-radius-1)'
};

function SectionHead({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', height: 24, paddingInline: 8,
      fontFamily: 'var(--mc-font-head)', fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)',
      fontWeight: 600, color: 'var(--mc-text-3)', textAlign: 'start',
      ...style
    }}>{children}</div>
  );
}

const MORE_LIST_ID = 'mc-rail-more';
/** How far More's places sit in from «More» on the wide rail: one glyph's width (16px). */
const MORE_INDENT = 16;

/** The More fold's own row: a chevron that turns, the word, and nothing to
 *  count. It stays open while one of its places is on screen (`pinned`). */
function MoreToggle({ open, pinned, collapsed, label, pinnedHint, onToggle }: {
  open: boolean;
  pinned: boolean;
  collapsed: boolean;
  label: string;
  /** Why it does not fold now (one of its places is on screen). */
  pinnedHint: string;
  onToggle: () => void;
}) {
  // The chevron points to the inline end (mirrored in Arabic) and turns down when open.
  const rtl = useRtl();
  const turn = open ? 'rotate(90deg)' : rtl ? 'scaleX(-1)' : undefined;
  return (
    <button
      type="button"
      // While one of its places is on screen it stays open: disabled, and the hint says why.
      onClick={pinned ? undefined : onToggle}
      aria-disabled={pinned || undefined}
      aria-expanded={open}
      aria-controls={open ? MORE_LIST_ID : undefined}
      aria-label={label}
      title={pinned ? pinnedHint : collapsed ? label : undefined}
      data-rail-more
      style={{
        display: 'flex', alignItems: 'center', gap: 9, width: '100%',
        height: 'var(--mc-row-dense)', paddingInline: collapsed ? 0 : 8,
        justifyContent: collapsed ? 'center' : 'flex-start',
        border: 'none', cursor: pinned ? 'default' : 'pointer', textAlign: 'start', opacity: pinned ? 0.7 : 1,
        borderRadius: 'var(--mc-radius-1)', borderInlineStart: '3px solid transparent',
        background: 'transparent', color: 'var(--mc-text-3)',
        fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)'
      }}
    >
      <RailGlyph name="more" style={{ transform: turn, transition: 'transform 120ms' }} />
      {!collapsed && <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>}
    </button>
  );
}

interface ViewRowProps {
  def: ViewDef;
  label: string;
  count: number | undefined;
  hot: boolean;
  active: boolean;
  collapsed: boolean;
  chordHint: string | undefined;
  chordShort: string | undefined;
  onGo: () => void;
}

function ViewRow({ def, label, count, hot, active, collapsed, chordHint, chordShort, onGo }: ViewRowProps) {
  const fmt = useFmtNum();
  const tip = [label, chordHint].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      onClick={onGo}
      // The Inbox row opens the inbox region (no page of its own): it says whether the inbox shows.
      aria-current={active && def.view !== 'inbox' ? 'page' : undefined}
      aria-expanded={def.view === 'inbox' ? active : undefined}
      aria-label={count !== undefined ? `${label} (${count})` : label}
      title={collapsed ? tip : chordHint}
      data-rail-view={def.view}
      style={{
        display: 'flex', alignItems: 'center', gap: 9, width: '100%',
        height: 'var(--mc-row-dense)', paddingInline: collapsed ? 0 : 8,
        justifyContent: collapsed ? 'center' : 'flex-start',
        border: 'none', cursor: 'pointer', textAlign: 'start',
        borderRadius: 'var(--mc-radius-1)',
        borderInlineStart: active ? '3px solid var(--mc-status-working)' : '3px solid transparent',
        background: active ? 'var(--mc-bg-stage)' : 'transparent',
        boxShadow: active ? 'var(--mc-elev-0)' : 'none',
        color: active ? 'var(--mc-text-1)' : 'var(--mc-text-2)',
        fontWeight: active ? 600 : 400,
        fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)',
        position: 'relative'
      }}
    >
      {/* Narrow, a hot count sits on the glyph's corner, outside the glyph (the quiet counts stay in the label). */}
      <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
        <RailGlyph name={def.glyph} />
        {collapsed && hot && count !== undefined && count > 0 && (
          <span data-rail-corner-badge style={{
            position: 'absolute', insetBlockStart: -7, insetInlineEnd: -11,
            minWidth: 14, height: 14, paddingInline: 3, boxSizing: 'border-box', textAlign: 'center',
            fontFamily: 'var(--mc-font-mono)', fontSize: 9, lineHeight: '14px',
            color: 'var(--mc-on-accent)', background: 'var(--mc-p0)',
            borderRadius: 'var(--mc-radius-pill)', boxShadow: '0 0 0 1.5px var(--mc-bg-rail)'
          }}><bdi>{fmt(count)}</bdi></span>
        )}
      </span>
      {!collapsed && (
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      )}
      {!collapsed && chordShort && (
        <span aria-hidden style={{ fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', color: 'var(--mc-text-3)', opacity: 0.8 }}>
          <bdi>{chordShort}</bdi>
        </span>
      )}
      {!collapsed && count !== undefined && count > 0 && (
        <span style={{
          marginInlineStart: 4,
          minWidth: 18, textAlign: 'center',
          fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', lineHeight: '16px',
          color: hot ? 'var(--mc-on-accent)' : 'var(--mc-text-3)',
          background: hot ? 'var(--mc-p0)' : 'transparent',
          borderRadius: 'var(--mc-radius-pill)', paddingInline: hot ? 5 : 0
        }}><bdi>{fmt(count)}</bdi></span>
      )}
    </button>
  );
}

interface TeamGroupProps {
  group: RailGroup;
  accent: string;
  name: string;
  open: boolean;
  lensed: boolean;
  collapsed: boolean;
  filter: FleetFilter | null;
  rankById: Map<string, number>;
  selectedId: string | null;
  onToggle: (key: string) => void;
  onLens: (projectId: string) => void;
  ticketIdOf: (id: string) => string | undefined;
  onContextMenu: (e: ReactMouseEvent, id: string) => void;
  tr: Tr;
}

function TeamGroup({ group, accent, name, open, lensed, collapsed, filter, rankById, selectedId, onToggle, onLens, ticketIdOf, onContextMenu, tr }: TeamGroupProps) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const ids = filter ? group.agentIds.filter((id) => rankMatchesFilter(rankById.get(id) ?? BUCKET_ORDER.length, filter)) : group.agentIds;
  if (filter && ids.length === 0) return null;
  return (
    <div role="group" aria-label={name} data-rail-group={group.key} style={{ marginBlockEnd: collapsed ? 6 : 4 }}>
      {collapsed ? (
        <div aria-hidden title={name} style={{ height: 4, marginInline: 8, marginBlock: 4, background: accent }} />
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 36, paddingInline: 8 }}>
          <button
            type="button"
            onClick={() => onToggle(group.key)}
            aria-expanded={open}
            style={{
              display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, height: '100%',
              padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'start',
              color: 'var(--mc-text-1)', fontWeight: 600,
              fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)'
            }}
          >
            <span aria-hidden style={{ width: 4, height: 18, flexShrink: 0, background: accent }} />
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
            <small style={{ fontWeight: 400, color: 'var(--mc-text-3)', fontSize: 'var(--mc-fs-meta)', whiteSpace: 'nowrap' }}>
              <bdi>{fmt(group.memberCount)}</bdi>
              {group.brokenCount > 0 && (
                <> · <span style={{ color: 'var(--mc-danger-ink)' }}>{t('mission.rail.brokenCount', { count: group.brokenCount })}</span></>
              )}
            </small>
          </button>
          {group.projectId && (
            <button
              type="button"
              onClick={() => onLens(group.projectId!)}
              aria-pressed={lensed}
              title={lensed ? t('mission.rail.lensOff') : t('mission.rail.lensOn')}
              aria-label={lensed ? t('mission.rail.lensOff') : t('mission.rail.lensOn')}
              style={{ ...ICON_BUTTON, width: 22, height: 22, color: lensed ? 'var(--mc-text-1)' : 'var(--mc-text-3)', boxShadow: lensed ? 'var(--mc-elev-0)' : 'none' }}
            >
              <RailGlyph name="projects" size={12} />
            </button>
          )}
          {/* Stop / Resume this project (plan 2026-12-09 Phase 4). */}
          {group.projectId && <StopButton target={{ kind: 'project', id: group.projectId, name }} compact />}
        </div>
      )}
      {(open || collapsed) && ids.map((id) => (
        <RailAgentRow
          key={id}
          id={id}
          collapsed={collapsed}
          selected={id === selectedId}
          ticketId={ticketIdOf(id)}
          onContextMenu={onContextMenu}
          tr={tr}
        />
      ))}
    </div>
  );
}

interface RailAgentRowProps {
  id: string;
  collapsed: boolean;
  selected: boolean;
  ticketId: string | undefined;
  onContextMenu: (e: ReactMouseEvent, id: string) => void;
  tr: Tr;
}

/** One agent, 52px (48 compact; 40 collapsed): portrait with its status ring, name, the
 *  natural status line and its model. Memoised and its own subscriber (useAgent), as AgentStrip's entries are. */
const RailAgentRow = memo(function RailAgentRow({ id, collapsed, selected, ticketId, onContextMenu, tr }: RailAgentRowProps) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const agent = useAgent(id);
  const select = useStore((s) => s.select);
  const navigate = useStore((s) => s.navigate);
  const inWorkspace = useStore((s) => s.nav.view === 'workspace' && s.nav.agentId === id);
  const now = useSyncExternalStore(subscribeTick, readTick, readTick) * TICK_MS;
  // The provider account it spends from: one colour per shared quota (shared/accountColors.ts).
  const account = useAgentAccount(agent);
  if (!agent) return null;
  const bucket = bucketOf(agent);
  const parts = naturalStatusParts(agent, tr, { ticketId, now: Math.max(now, agent.recentTextTs ?? 0) });
  const line = [parts.head, parts.ticket, parts.ago].filter(Boolean).join(' · ');
  // Its model in words ("Opus 5.5"), the provider's default when none is set (plan 2026-12-09, phase 6).
  const model = modelWord(inferAgentProvider(agent.command, agent.provider), agent.model) ?? t('fullscreenTerminal.cliDefault');
  const ring = agent.status === 'thinking' ? 'var(--mc-status-thinking)' : RING_BY_BUCKET[bucket];
  const ctx = agent.contextTokens && agent.contextLimit ? Math.min(1, agent.contextTokens / agent.contextLimit) : 0;
  const ctxColor = ctx > 0.75 ? 'var(--mc-status-blocked)' : ctx > 0.55 ? 'var(--mc-status-working)' : 'var(--mc-status-done)';
  const open = (): void => { select(id); navigate({ view: 'workspace', agentId: id }); };
  return (
    <div
      role="button"
      tabIndex={0}
      data-rail-agent={id}
      aria-pressed={selected}
      aria-label={`${agent.name}${agent.isGod ? ` (${t('mission.rail.lead')})` : ''}: ${line} · ${model}`}
      title={collapsed ? `${agent.name} · ${model} · ${line}` : undefined}
      onClick={() => select(id)}
      onDoubleClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { open(); e.preventDefault(); }
        else if (e.key === ' ') { select(id); e.preventDefault(); }
      }}
      onContextMenu={(e) => onContextMenu(e, id)}
      style={{
        position: 'relative',
        display: 'flex', alignItems: 'center', gap: 8,
        height: collapsed ? 'var(--mc-row-agent)' : 'var(--mc-row-rail-agent)',
        paddingInlineStart: collapsed ? 0 : 16, paddingInlineEnd: collapsed ? 0 : 8,
        justifyContent: collapsed ? 'center' : 'flex-start',
        borderRadius: 'var(--mc-radius-1)',
        cursor: 'pointer',
        background: selected || inWorkspace ? 'var(--mc-bg-stage)' : 'transparent',
        boxShadow: selected ? 'var(--mc-elev-0)' : 'none',
        borderInlineStart: inWorkspace ? '3px solid var(--mc-focus)' : '3px solid transparent',
        opacity: bucket === 'sleeping' ? 0.7 : 1
      }}
    >
      <span aria-hidden style={{
        position: 'relative', width: 28, height: 28, flexShrink: 0,
        display: 'grid', placeItems: 'center', overflow: 'hidden',
        borderRadius: '50%', background: 'var(--mc-bg-stage)',
        boxShadow: `inset 0 0 0 2px ${ring}`
      }}>
        <SpritePortrait character={agent.character} size={24} />
      </span>
      {collapsed && account && (
        <AccountDot swatch={account} size={7} style={{ position: 'absolute', insetBlockEnd: 6, insetInlineEnd: 6 }} />
      )}
      {collapsed && agent.isGod && (
        <RailGlyph name="crown" size={10} style={{ position: 'absolute', insetBlockStart: 2, insetInlineEnd: 6, color: 'var(--mc-status-working)' }} />
      )}
      {!collapsed && (
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 6, minWidth: 0,
            fontSize: 'var(--mc-fs-small)', lineHeight: '18px', fontWeight: 600, color: 'var(--mc-text-1)'
          }}>
            {account && <AccountDot swatch={account} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{agent.name}</span>
            {agent.isGod && (
              <span title={t('mission.rail.lead')} style={{ display: 'inline-flex', color: 'var(--mc-status-working)' }}>
                <RailGlyph name="crown" size={12} />
              </span>
            )}
          </div>
          {/* dir="auto": an English action in an Arabic rail is cut at its own end
              ("Updating the to…"), never at its start; aligned with the rail. */}
          <div data-rail-agent-line dir="auto" style={{
            fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-3)',
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textAlign: rtl ? 'right' : 'left'
          }}>
            {parts.head}
            {parts.ticket && <> · <bdi style={{ fontFamily: 'var(--mc-font-mono)' }}>{parts.ticket}</bdi></>}
            {parts.ago && <> · {parts.ago}</>}
          </div>
          <div data-rail-agent-model style={{
            fontSize: 10, lineHeight: '13px', color: 'var(--mc-text-3)', opacity: 0.85,
            fontFamily: 'var(--mc-font-mono)', fontWeight: 400,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'start'
          }}>
            <bdi>{model}</bdi>
          </div>
        </div>
      )}
      {!collapsed && ctx > 0 && (
        <span aria-hidden style={{
          // Under the model line: the row is 52px (48 compact) for its three lines.
          position: 'absolute', insetBlockEnd: 1, insetInlineStart: 52, insetInlineEnd: 10,
          height: 2, background: 'var(--mc-divider)'
        }}>
          <span style={{ display: 'block', height: 2, width: `${Math.round(ctx * 100)}%`, background: ctxColor }} />
        </span>
      )}
    </div>
  );
});

function FootButton({ label, icon, onClick, collapsed, primary, disabled }: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  collapsed: boolean;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={collapsed ? label : undefined}
      aria-label={label}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'flex-start', gap: 8,
        height: 30, paddingInline: collapsed ? 0 : 10, width: '100%',
        border: 'none', cursor: disabled ? 'default' : 'pointer', textAlign: 'start',
        borderRadius: 'var(--mc-radius-0)',
        background: primary ? 'var(--mc-text-1)' : 'var(--mc-bg-stage)',
        color: primary ? 'var(--mc-bg-stage)' : 'var(--mc-text-1)',
        boxShadow: primary ? 'none' : 'var(--mc-elev-0)',
        opacity: disabled ? 0.6 : 1,
        fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)', fontWeight: 600
      }}
    >
      {icon}
      {!collapsed && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>}
    </button>
  );
}
