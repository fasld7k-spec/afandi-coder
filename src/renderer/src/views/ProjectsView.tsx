/**
 * THE PROJECTS TAB of the Team view (Mission Control redesign 2026-12,
 * blueprint 3.6; a view of its own until the office cleanup, audit F8).
 *
 * One card per project in projects.json, on a grid of cards at least 340px
 * wide: a 6px bar in the project's colour, the name and folder, the goal in two
 * lines, the team's portraits with their status rings, a progress bar split
 * done / in progress / blocked / to do, chips for open questions and the last
 * activity, and the pulse: "stalled" after 48 hours with open work and nothing
 * moving, with a button that asks Eng. Sayed why (a line in the order bar, never
 * sent on its own).
 *
 * Which card a task belongs to is shared/projects' projectForTask (through
 * ./projectOfCard, as on the board and in the fleet), the same
 * rule the board uses: the card's own project, else the folder, else a team of
 * one. Tasks that fit no project gather on the General card.
 *
 * Making and editing a project happens here (ProjectEditor below); the meeting
 * sheet (shell/MeetingSheet.tsx) only starts meetings.
 *
 * A card's buttons (office cleanup 2026-12-10, audit F12): Meeting, Order and
 * Focus («تركيز على مشروع», the app-wide project focus), and a ⋯ with Edit,
 * Archive, Stop and Delete.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore, type Agent } from '@/store/store';
import { useTaskLedger, type HiveTask } from '@/store/taskLedger';
import { waitsOnHuman } from '@shared/humanAsk';
import { isOfficeStaff } from '@shared/officeStaff';
import {
  PROJECT_COLORS,
  isProjectColor,
  isProjectStalled,
  latestStamp,
  type Project,
  type ProjectColor
} from '@shared/projects';
import { prefillOrder } from '@/inbox/useInbox';
import { agentCwdLookup, projectOfCard } from './projectOfCard';
import { bucketOf, type RailBucket } from '@/shell/railModel';
import { refreshRailProjects } from '@/shell/ProjectRail';
import { SpritePortrait } from '@/components/SpritePortrait';
import { PixelButton } from '@/components/PixelButton';
import { StopConfirm, refreshStops, useStopped } from '@/components/StopControl';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import { isMachineRef } from '@shared/projects';

/* ---- the test machines a project can run on (views/MachinesView.tsx) ------- */

type MachineChoice = { id: string; name: string; kind: 'local' | 'ssh' };

function useMachineChoices(): MachineChoice[] {
  const [list, setList] = useState<MachineChoice[]>([]);
  useEffect(() => {
    let alive = true;
    void Promise.resolve(window.cth.machinesList()).then((r) => {
      if (alive && r && Array.isArray(r.machines)) setList(r.machines.map((m) => ({ id: m.id, name: m.name, kind: m.kind })));
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  return list;
}

/* ---- "make a project" from elsewhere (the meeting sheet with no projects) -- */

const NEW_PROJECT_EVENT = 'mc:new-project';
let newProjectPending = false;

/** Open the project editor on the Projects tab (the caller navigates there). */
export function requestNewProject(): void {
  newProjectPending = true;
  window.dispatchEvent(new Event(NEW_PROJECT_EVENT));
}

/* ---- reading projects.json ------------------------------------------------- */

/** Clean projects from whatever the bridge answers (an older main has no colour). */
function cleanProjects(raw: unknown): Project[] {
  if (!Array.isArray(raw)) return [];
  const out: Project[] = [];
  raw.forEach((p, i) => {
    if (!p || typeof p !== 'object') return;
    const r = p as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.name !== 'string') return;
    out.push({
      id: r.id,
      name: r.name,
      goal: typeof r.goal === 'string' ? r.goal : '',
      ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}),
      members: Array.isArray(r.members) ? r.members.filter((m): m is string => typeof m === 'string') : [],
      color: isProjectColor(r.color) ? r.color : PROJECT_COLORS[i % PROJECT_COLORS.length],
      ...(r.archived === true ? { archived: true } : {}),
      // Kept so the editor shows them as they are: a save sends both back.
      ...(r.allowPr === true ? { allowPr: true } : {}),
      ...(isMachineRef(r.machine) ? { machine: r.machine } : {}),
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : ''
    });
  });
  return out;
}

/** projects.json, read on mount, when the meeting room closes and after every change made here. */
function useProjects(): { projects: Project[] | null; reload: () => Promise<void> } {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const alive = useRef(true);
  const reload = useCallback(async () => {
    const list = await Promise.resolve(window.cth.projectsList()).catch(() => []);
    if (alive.current) setProjects(cleanProjects(list));
    void refreshRailProjects();
  }, []);
  const meetingOpen = useStore((s) => s.meetingModalOpen);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!meetingOpen) void reload();
  }, [meetingOpen, reload]);
  return { projects, reload };
}

/** The clock for ages and the pulse: once a minute is enough. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/* ---- the numbers on a card ------------------------------------------------- */

interface CardStats {
  done: number;
  doing: number;
  blocked: number;
  todo: number;
  questions: number;
  lastActivity?: number;
}

const EMPTY_STATS: CardStats = { done: 0, doing: 0, blocked: 0, todo: 0, questions: 0 };

function taskStamps(task: HiveTask): Array<string | undefined> {
  return [task.updatedAt, task.completedAt, task.doneAt, task.startedAt, task.reopenedAt, task.createdAt];
}

/** Each project's counts, and the tasks that fit no project (the General card). */
function statsByProject(projects: Project[], tasks: HiveTask[], agents: Agent[], restorable: Agent[]): { byId: Map<string, CardStats>; general: CardStats } {
  const cwdOf = agentCwdLookup(agents, restorable);
  const byId = new Map<string, CardStats>();
  const general: CardStats = { ...EMPTY_STATS };
  const stamps = new Map<string, Array<string | number | undefined>>();
  for (const task of tasks) {
    const pid = projectOfCard(task, projects, cwdOf);
    let s = pid ? byId.get(pid) : general;
    if (!s && pid) { s = { ...EMPTY_STATS }; byId.set(pid, s); }
    if (!s) continue;
    s[task.status] += 1;
    if (waitsOnHuman(task)) s.questions += 1;
    if (pid) {
      const list = stamps.get(pid) ?? [];
      list.push(...taskStamps(task));
      stamps.set(pid, list);
    }
  }
  const lastWords = new Map(agents.map((a) => [a.id, a.recentTextTs] as const));
  for (const p of projects) {
    const s = byId.get(p.id) ?? { ...EMPTY_STATS };
    s.lastActivity = latestStamp([...(stamps.get(p.id) ?? []), ...p.members.map((m) => lastWords.get(m)), p.updatedAt]);
    byId.set(p.id, s);
  }
  return { byId, general };
}

/* ---- the view ---------------------------------------------------------------- */

export function ProjectsView() {
  const { t } = useTranslation();
  const { projects, reload } = useProjects();
  const { tasks } = useTaskLedger(5000);
  const agents = useStore((s) => s.agents);
  const restorable = useStore((s) => s.restorableAgents);
  const lens = useStore((s) => s.nav.lensProjectId);
  const now = useMinuteClock();
  const [editing, setEditing] = useState<Project | 'new' | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const machines = useMachineChoices();

  // The meeting sheet's "make a project" lands here.
  useEffect(() => {
    const open = () => { newProjectPending = false; setEditing('new'); };
    if (newProjectPending) open();
    window.addEventListener(NEW_PROJECT_EVENT, open);
    return () => window.removeEventListener(NEW_PROJECT_EVENT, open);
  }, []);

  const list = projects ?? [];
  const active = useMemo(() => list.filter((p) => !p.archived), [list]);
  const archived = useMemo(() => list.filter((p) => p.archived), [list]);
  const { byId, general } = useMemo(() => statsByProject(list, tasks ?? [], agents, restorable), [list, tasks, agents, restorable]);
  const generalOpen = general.todo + general.doing + general.blocked;

  return (
    <div className="mc-view-scroll" style={{ padding: 16, gap: 12 }}>
      {/* The tab names the page; its one action sits at the end. */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12 }}>
        <PixelButton variant="primary" size="sm" onClick={() => setEditing('new')}>
          {t('meeting.newProject')}
        </PixelButton>
      </div>

      {projects !== null && list.length === 0 && (
        <p style={{ margin: 0, color: 'var(--mc-text-2)', fontSize: 'var(--mc-fs-small)' }}>{t('mission.projects.empty')}</p>
      )}

      <div style={GRID}>
        {active.map((p) => (
          <ProjectCard
            key={p.id}
            project={p}
            stats={byId.get(p.id) ?? EMPTY_STATS}
            agents={agents}
            now={now}
            lensed={lens === p.id}
            machines={machines}
            onEdit={() => setEditing(p)}
            onChanged={reload}
          />
        ))}
        {generalOpen > 0 && (
          <article style={CARD} aria-label={t('mission.rail.general')}>
            <div aria-hidden style={{ height: 6, background: 'var(--mc-divider)' }} />
            <div style={CARD_BODY}>
              <h3 style={CARD_TITLE}>{t('mission.rail.general')}</h3>
              <p style={GOAL}>{t('mission.projects.generalBody')}</p>
              <ProgressBar stats={general} />
              <div style={CHIPS}>
                <Chip>{t('mission.projects.openTasks', { count: generalOpen })}</Chip>
                {general.questions > 0 && <Chip hot>{t('mission.projects.questions', { count: general.questions })}</Chip>}
              </div>
            </div>
          </article>
        )}
      </div>

      {archived.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            style={{ ...LINK_BUTTON, alignSelf: 'flex-start', fontWeight: 600, color: 'var(--mc-text-2)' }}
          >
            {t('mission.projects.archivedHead', { count: archived.length })}
          </button>
          {showArchived && (
            <div style={GRID}>
              {archived.map((p) => (
                <ProjectCard
                  key={p.id}
                  project={p}
                  stats={byId.get(p.id) ?? EMPTY_STATS}
                  agents={agents}
                  now={now}
                  lensed={lens === p.id}
                  machines={machines}
                  onEdit={() => setEditing(p)}
                  onChanged={reload}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {editing && (
        <ProjectEditor
          project={editing === 'new' ? null : editing}
          taken={list}
          machines={machines}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void reload(); }}
        />
      )}
    </div>
  );
}

/* ---- one card ---------------------------------------------------------------- */

const RING: Record<RailBucket, string> = {
  needsYou: 'var(--mc-status-waiting)',
  broken: 'var(--mc-status-blocked)',
  working: 'var(--mc-status-working)',
  available: 'var(--mc-status-idle)',
  sleeping: 'var(--mc-status-idle)'
};

function ProjectCard({ project: p, stats, agents, now, lensed, machines, onEdit, onChanged }: {
  project: Project;
  stats: CardStats;
  agents: Agent[];
  now: number;
  lensed: boolean;
  machines: MachineChoice[];
  onEdit: () => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const openOverlay = useStore((s) => s.openOverlay);
  const setLens = useStore((s) => s.setLens);
  const team = useMemo(
    () => p.members.map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => !!a),
    [p.members, agents]
  );
  const open = stats.todo + stats.doing + stats.blocked;
  const total = open + stats.done;
  const stalled = isProjectStalled(p, stats.lastActivity, open, now);
  const color = `var(--cth-${p.color})`;

  const order = () => prefillOrder(`#${p.id} `);
  const askWhy = () => prefillOrder(`#${p.id} ${t('mission.projects.askWhyText', { name: p.name })}`);
  const toggleArchive = async () => {
    await Promise.resolve(window.cth.projectsArchive(p.id, !p.archived)).catch(() => undefined);
    if (!p.archived && lensed) setLens(undefined);
    await onChanged();
  };
  const remove = () => {
    const names = team.map((a) => a.name).join(', ') || t('mission.projects.noTeam');
    openOverlay('confirm', {
      title: t('mission.projects.deleteTitle', { name: p.name }),
      message: t('mission.projects.deleteBody', { name: p.name, team: names, folder: `projects/${p.id}/meetings` }),
      confirmLabel: t('meeting.delete'),
      danger: true,
      onConfirm: () => {
        void (async () => {
          await Promise.resolve(window.cth.projectsDelete(p.id)).catch(() => undefined);
          if (lensed) setLens(undefined);
          await onChanged();
        })();
      }
    });
  };

  return (
    <article
      aria-label={p.name}
      style={{ ...CARD, boxShadow: lensed ? `inset 0 0 0 2px ${color}, var(--mc-elev-1)` : CARD.boxShadow, opacity: p.archived ? 0.75 : 1 }}
    >
      <div aria-hidden style={{ height: 6, background: color }} />
      <div style={CARD_BODY}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
          <h3 style={{ ...CARD_TITLE, flexShrink: 0, maxWidth: '60%' }} title={p.name}>{p.name}</h3>
          {p.cwd && (
            <bdi
              title={p.cwd}
              style={{
                marginInlineStart: 'auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', color: 'var(--mc-text-3)', direction: 'ltr'
              }}
            >
              {p.cwd}
            </bdi>
          )}
        </div>

        <p style={GOAL} title={p.goal || undefined}>{p.goal || t('mission.projects.noGoal')}</p>

        <div style={{ display: 'flex', alignItems: 'center', minHeight: 32 }}>
          {team.length === 0 && <span style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' }}>{t('mission.projects.noTeam')}</span>}
          {team.map((a, i) => (
            <span
              key={a.id}
              title={a.name}
              style={{
                display: 'inline-flex', width: 28, height: 28, alignItems: 'center', justifyContent: 'center',
                marginInlineStart: i === 0 ? 0 : -8, background: 'var(--mc-bg-sheet)',
                boxShadow: `0 0 0 2px ${RING[bucketOf(a)]}`, position: 'relative', zIndex: team.length - i
              }}
            >
              <SpritePortrait character={a.character as OfficeCharacterName} size={26} />
            </span>
          ))}
        </div>

        <ProgressBar stats={stats} />
        <div style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' }}>
          {total > 0
            ? t('mission.projects.progress', { done: stats.done, total })
            : t('mission.projects.noTasks')}
        </div>

        <div style={CHIPS}>
          <Chip hot={stats.questions > 0}>{t('mission.projects.questions', { count: stats.questions })}</Chip>
          {stats.lastActivity !== undefined && !stalled && (
            <Chip>{t('mission.projects.lastActivity', { age: ageText(t, now - stats.lastActivity) })}</Chip>
          )}
          {stalled && stats.lastActivity !== undefined && (
            <span style={{ ...CHIP_STYLE, background: 'var(--cth-coral-light)', color: 'var(--mc-danger-ink)', boxShadow: 'none' }}>
              {t('mission.projects.stalled', { hours: Math.floor((now - stats.lastActivity) / 3_600_000) })}
              <button type="button" onClick={askWhy} style={{ ...LINK_BUTTON, color: 'inherit', textDecoration: 'underline' }}>
                {t('mission.projects.askWhyGod')}
              </button>
            </span>
          )}
          {p.archived && <Chip>{t('mission.projects.archivedChip')}</Chip>}
          {p.machine && (
            <Chip>{t('machines.projectRunsOn', { name: machines.find((m) => m.id === p.machine)?.name ?? t('machines.projectGone') })}</Chip>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBlockStart: 'auto' }}>
          {!p.archived && (
            <>
              <PixelButton variant="primary" size="sm" onClick={() => openOverlay('meeting', { projectId: p.id })}>
                {t('shell.projects.meet')}
              </PixelButton>
              <PixelButton variant="secondary" size="sm" onClick={order} title={t('mission.projects.orderHintGod')}>
                {t('mission.projects.order')}
              </PixelButton>
              <PixelButton
                variant="secondary"
                size="sm"
                onClick={() => setLens(lensed ? undefined : p.id)}
                title={lensed ? t('mission.rail.lensOff') : t('mission.rail.lensOn')}
              >
                {lensed ? t('mission.projects.lensOff') : t('mission.projects.lens')}
              </PixelButton>
            </>
          )}
          <CardMenu project={p} onEdit={onEdit} onArchive={() => void toggleArchive()} onDelete={remove} />
        </div>
      </div>
    </article>
  );
}

/**
 * The card's ⋯ (audit F12): Edit, Archive (or Bring back), Stop (or Resume)
 * and Delete, the rarer and riskier doors kept out of the card's face. Stop
 * asks first, «after this step» or «now», as its button did; an archived
 * project has nothing running, so it has no Stop.
 */
function CardMenu({ project: p, onEdit, onArchive, onDelete }: {
  project: Project;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const target = useMemo(() => ({ kind: 'project' as const, id: p.id, name: p.name }), [p.id, p.name]);
  const stopped = useStopped(target);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Opened: focus goes to the first item.
  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [open]);

  const close = (refocus: boolean): void => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const pick = (run: () => void) => () => { close(true); run(); };
  const resume = async (): Promise<void> => {
    try { await window.cth.controlResumeProject(p.id); } finally { void refreshStops(); }
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLSpanElement>): void => {
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    items[next].focus();
  };

  return (
    <span
      style={{ position: 'relative', display: 'inline-flex', marginInlineStart: 'auto' }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}
      onKeyDown={onKeyDown}
    >
      <button
        ref={buttonRef}
        type="button"
        className="cth-tip"
        data-tip={t('mission.projects.more')}
        aria-label={t('mission.projects.more')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={MORE_BUTTON}
      >
        ⋯
      </button>
      {open && (
        <div ref={menuRef} role="menu" aria-label={t('mission.projects.more')} style={MENU}>
          <button type="button" role="menuitem" style={MENU_ITEM} onClick={pick(onEdit)}>{t('mission.projects.edit')}</button>
          <button type="button" role="menuitem" style={MENU_ITEM} onClick={pick(onArchive)}>
            {p.archived ? t('mission.projects.unarchive') : t('mission.projects.archive')}
          </button>
          {!p.archived && (
            <button
              type="button"
              role="menuitem"
              style={MENU_ITEM}
              title={stopped ? t('stop.resumeHint') : undefined}
              onClick={pick(() => { if (stopped) void resume(); else setAsking(true); })}
            >
              {stopped ? t('stop.resume') : t('stop.project')}
            </button>
          )}
          <button type="button" role="menuitem" style={{ ...MENU_ITEM, color: 'var(--mc-danger-ink)' }} onClick={pick(onDelete)}>
            {t('meeting.delete')}
          </button>
        </div>
      )}
      {asking && <StopConfirm target={target} onClose={() => { setAsking(false); void refreshStops(); }} />}
    </span>
  );
}

const MORE_BUTTON: CSSProperties = {
  display: 'inline-grid', placeItems: 'center', width: 28, height: 26, padding: 0,
  border: 'none', cursor: 'pointer', background: 'transparent',
  borderRadius: 'var(--mc-radius-1)', color: 'var(--mc-text-2)',
  fontSize: 'var(--mc-fs-body)', lineHeight: 1
};

const MENU: CSSProperties = {
  position: 'absolute', insetBlockEnd: 'calc(100% + 4px)', insetInlineEnd: 0,
  zIndex: 'var(--mc-z-floor-chrome)',
  minWidth: 180, display: 'flex', flexDirection: 'column', paddingBlock: 4,
  background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-2)'
};

const MENU_ITEM: CSSProperties = {
  display: 'flex', alignItems: 'center', border: 0, background: 'transparent',
  paddingBlock: 6, paddingInline: 10, font: 'inherit', fontSize: 'var(--mc-fs-small)',
  color: 'var(--mc-text-1)', textAlign: 'start', cursor: 'pointer'
};

type TFn = ReturnType<typeof useTranslation>['t'];

/** "4m ago" in the rail's words. */
function ageText(t: TFn, ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return t('mission.rail.ago.now');
  if (min < 60) return t('mission.rail.ago.minutes', { count: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('mission.rail.ago.hours', { count: h });
  return t('mission.rail.ago.days', { count: Math.floor(h / 24) });
}

/** Done mint, in progress lemon, blocked coral, to do ink-100. */
function ProgressBar({ stats }: { stats: CardStats }) {
  const { t } = useTranslation();
  const parts: Array<{ key: keyof CardStats; n: number; color: string }> = [
    { key: 'done', n: stats.done, color: 'var(--cth-mint)' },
    { key: 'doing', n: stats.doing, color: 'var(--cth-lemon)' },
    { key: 'blocked', n: stats.blocked, color: 'var(--cth-coral)' },
    { key: 'todo', n: stats.todo, color: 'var(--cth-ink-100)' }
  ];
  const total = parts.reduce((s, p) => s + p.n, 0);
  return (
    <div
      role="img"
      aria-label={t('mission.projects.barAria', { done: stats.done, doing: stats.doing, blocked: stats.blocked, todo: stats.todo })}
      style={{ display: 'flex', height: 8, background: 'var(--cth-ink-100)', overflow: 'hidden' }}
    >
      {total > 0 && parts.filter((p) => p.n > 0).map((p) => (
        <span key={p.key} style={{ flexGrow: p.n, flexBasis: 0, background: p.color }} />
      ))}
    </div>
  );
}

function Chip({ children, hot }: { children: ReactNode; hot?: boolean }) {
  return (
    <span style={{ ...CHIP_STYLE, ...(hot ? { background: 'var(--mc-p0-soft)', color: 'var(--mc-danger-ink)', boxShadow: 'none' } : {}) }}>
      {children}
    </span>
  );
}

/* ---- making and editing a project -------------------------------------------- */

function ProjectEditor({ project, taken, machines, onClose, onSaved }: {
  project: Project | null;
  taken: Project[];
  machines: MachineChoice[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const team = useMemo(() => agents.filter((a) => !isOfficeStaff(a) && a.status !== 'ghost'), [agents]);
  const [name, setName] = useState(project?.name ?? '');
  const [goal, setGoal] = useState(project?.goal ?? '');
  const [cwd, setCwd] = useState(project?.cwd ?? '');
  const [members, setMembers] = useState<string[]>(project?.members ?? []);
  const firstFree = PROJECT_COLORS.find((c) => !taken.some((p) => p.color === c)) ?? PROJECT_COLORS[taken.length % PROJECT_COLORS.length];
  const [color, setColor] = useState<ProjectColor>(project?.color ?? firstFree);
  // Pushes and pull requests (shared/prFlow.ts): off until the owner turns it on here.
  const [allowPr, setAllowPr] = useState<boolean>(project?.allowPr === true);
  // Where its tests, builds and renders run (shared/machines.ts); '' = not said.
  const [machine, setMachine] = useState<string>(project?.machine ?? '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { nameRef.current?.focus(); }, []);
  // Esc closes the editor (it is the view's own, not on the overlay stack).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (useStore.getState().nav.overlays.length > 0) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggle = (id: string) => setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
  const pick = async () => {
    const r = await Promise.resolve(window.cth.chooseFolder()).catch(() => null);
    if (r && r.ok) setCwd(r.path);
  };
  const save = async () => {
    if (!name.trim()) { setNote(t('meeting.needName')); return; }
    setBusy(true);
    try {
      const r = await window.cth.projectsSave({ id: project?.id, name, goal, cwd, members, color, allowPr, machine });
      if (!r.ok) { setNote(r.error ?? t('mission.projects.saveFailed')); return; }
      onSaved();
    } catch {
      setNote(t('mission.projects.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const title = project ? t('mission.projects.editTitle', { name: project.name }) : t('mission.projects.newTitle');
  return (
    <div style={SCRIM} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} style={SHEET} onClick={(e) => e.stopPropagation()}>
        <div style={SHEET_HEAD}>
          <h3 style={{ ...CARD_TITLE, flex: 1 }}>{title}</h3>
          <button type="button" onClick={onClose} aria-label={t('common.close')} style={LINK_BUTTON}>✕</button>
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, overflow: 'auto' }}>
          <label style={FIELD}>
            <span style={LABEL}>{t('meeting.name')}</span>
            <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} style={INPUT} />
          </label>
          <div style={FIELD}>
            <span style={LABEL}>{t('meeting.folder')}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                dir="ltr"
                aria-label={t('meeting.folder')}
                style={{ ...INPUT, flex: 1, fontFamily: 'var(--mc-font-mono)', textAlign: 'start' }}
              />
              <PixelButton variant="secondary" size="md" onClick={() => void pick()}>{t('mission.projects.chooseFolder')}</PixelButton>
            </div>
          </div>
          <label style={FIELD}>
            <span style={LABEL}>{t('meeting.goal')}</span>
            <textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={2} style={{ ...INPUT, resize: 'vertical' }} />
          </label>
          <div style={FIELD}>
            <span style={LABEL}>{t('mission.projects.color')}</span>
            <div role="radiogroup" aria-label={t('mission.projects.color')} style={{ display: 'flex', gap: 6 }}>
              {PROJECT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={color === c}
                  aria-label={t(`mission.projects.colors.${c}`)}
                  title={t(`mission.projects.colors.${c}`)}
                  onClick={() => setColor(c)}
                  style={{
                    width: 26, height: 26, border: 'none', cursor: 'pointer', background: `var(--cth-${c})`,
                    boxShadow: color === c ? '0 0 0 2px var(--mc-bg-sheet), 0 0 0 4px var(--mc-text-1)' : 'var(--mc-elev-0)'
                  }}
                />
              ))}
            </div>
          </div>
          <label style={FIELD}>
            <span style={LABEL}>{t('machines.projectField')}</span>
            <select value={machine} onChange={(e) => setMachine(e.target.value)} style={INPUT}>
              <option value="">{t('machines.projectNone')}</option>
              {machines.map((m) => (
                <option key={m.id} value={m.id}>{m.kind === 'local' ? `${m.name} (${t('machines.thisPc')})` : m.name}</option>
              ))}
              {machine && !machines.some((m) => m.id === machine) && <option value={machine}>{t('machines.projectGone')}</option>}
            </select>
            <span style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)', textAlign: 'start' }}>{t('machines.projectFieldHint')}</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }} data-setting-field="allowPr">
            <input type="checkbox" checked={allowPr} onChange={(e) => setAllowPr(e.target.checked)} style={{ marginTop: 3 }} />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-1)' }}>
                {t('mission.projects.allowPr', { defaultValue: 'Allow pushes and pull requests' })}
              </span>
              <span style={{ fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-2)' }}>
                {t('mission.projects.allowPrHint', { defaultValue: 'The app may push an agent’s branch to GitHub and open a pull request for a done card, then watch its CI. Never the default branch, never a force push, never a merge.' })}
              </span>
            </span>
          </label>
          <div style={FIELD}>
            <span style={LABEL}>{t('meeting.team', { count: members.length })}</span>
            <TeamChips agents={team} members={members} onToggle={toggle} />
          </div>
          {note && <div role="alert" style={{ fontSize: 'var(--mc-fs-small)', color: 'var(--mc-danger-ink)' }}>{note}</div>}
        </div>
        <div style={SHEET_FOOT}>
          <PixelButton variant="ghost" size="md" onClick={onClose}>{t('meeting.cancel')}</PixelButton>
          <PixelButton variant="primary" size="md" onClick={() => void save()} disabled={busy}>{t('common.save')}</PixelButton>
        </div>
      </div>
    </div>
  );
}

/** The team picker shared with the meeting sheet: one chip per agent, on or off. */
/** The team as chips to tick; `disabled` (the meeting sheet's member check running) takes no press. */
export function TeamChips({ agents, members, onToggle, disabled }: { agents: Agent[]; members: string[]; onToggle: (id: string) => void; disabled?: boolean }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {agents.map((a) => {
        const on = members.includes(a.id);
        return (
          <button
            key={a.id}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onToggle(a.id)}
            title={a.model ?? undefined}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, paddingBlock: 3, paddingInlineStart: 3, paddingInlineEnd: 8,
              cursor: disabled ? 'not-allowed' : 'pointer', border: 'none', fontSize: 'var(--mc-fs-small)', fontFamily: 'inherit',
              background: on ? 'var(--cth-mint-light)' : 'var(--mc-bg-stage)',
              boxShadow: on ? 'inset 0 0 0 2px var(--mc-text-2)' : 'var(--mc-elev-0)',
              color: 'var(--mc-text-1)'
            }}
          >
            <span style={{ display: 'inline-flex', boxShadow: `0 0 0 2px ${RING[bucketOf(a)]}` }}>
              <SpritePortrait character={a.character as OfficeCharacterName} size={22} />
            </span>
            {a.name}
          </button>
        );
      })}
    </div>
  );
}

/* ---- styles (tokens only) ---------------------------------------------------- */

const GRID: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
  gap: 12,
  alignItems: 'stretch'
};
const CARD: CSSProperties = {
  display: 'flex', flexDirection: 'column', minWidth: 0,
  background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-1)', color: 'var(--mc-text-1)'
};
const CARD_BODY: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, padding: 12, flex: 1, minWidth: 0 };
const CARD_TITLE: CSSProperties = {
  margin: 0, fontFamily: 'var(--mc-font-head)', fontSize: 'var(--mc-fs-section)', fontWeight: 600,
  color: 'var(--mc-text-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'start'
};
const GOAL: CSSProperties = {
  margin: 0, fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)', color: 'var(--mc-text-2)',
  display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', textAlign: 'start'
};
const CHIPS: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6 };
const CHIP_STYLE: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, paddingInline: 8, paddingBlock: 2,
  fontSize: 'var(--mc-fs-caption)', background: 'var(--mc-bg-stage)', boxShadow: 'var(--mc-elev-0)', color: 'var(--mc-text-2)'
};
const LINK_BUTTON: CSSProperties = {
  background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'var(--mc-text-2)'
};
const SCRIM: CSSProperties = {
  position: 'fixed', inset: 0, background: 'var(--mc-scrim)', zIndex: 'var(--mc-z-dialog)',
  display: 'flex', alignItems: 'center', justifyContent: 'center'
};
const SHEET: CSSProperties = {
  width: 560, maxWidth: '94vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column',
  background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-2)', color: 'var(--mc-text-1)'
};
const SHEET_HEAD: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, paddingInline: 16, paddingBlock: 12, borderBlockEnd: '1px solid var(--mc-divider)'
};
const SHEET_FOOT: CSSProperties = {
  display: 'flex', justifyContent: 'flex-end', gap: 8, paddingInline: 16, paddingBlock: 12, borderBlockStart: '1px solid var(--mc-divider)'
};
const FIELD: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 };
const LABEL: CSSProperties = { fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-2)', textAlign: 'start' };
const INPUT: CSSProperties = {
  width: '100%', boxSizing: 'border-box', paddingInline: 8, paddingBlock: 6, fontSize: 'var(--mc-fs-body)', fontFamily: 'inherit',
  background: 'var(--mc-bg-stage)', border: 'none', boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-300)', color: 'var(--mc-text-1)'
};

/** The sheet styles, shared with shell/MeetingSheet.tsx so the two dialogs look alike. */
export const sheetStyles = { SCRIM, SHEET, SHEET_HEAD, SHEET_FOOT, FIELD, LABEL, INPUT, LINK_BUTTON, CARD_TITLE };
