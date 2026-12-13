import { useCallback, useEffect, useMemo, useState, type CSSProperties, type DragEvent as ReactDragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useFmtNum } from '@/design/digits';
import { useTaskLedgerView, type HiveTask } from '@/store/taskLedger';
import { KANBAN_COLUMNS, PriorityDots, waitsOnHuman, writeTaskStatus } from '@/components/TasksKanban';
import { SpritePortrait } from '@/components/SpritePortrait';
import { PrChip } from '@/components/PrChip';
import { showToast } from '@/components/toast';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import type { Project } from '@shared/projects';
import { doneWhenPreview } from '@shared/doneWhen';
import { agentCwdLookup, projectOfCard } from './projectOfCard';
import { IssueImport } from './IssueImport';
import {
  BOARD_COLUMNS,
  DEFAULT_FILTER,
  DONE_RECENT_DAYS,
  NO_PROJECT,
  PRIORITY_BANDS,
  UNASSIGNED,
  canMove,
  cardAgents,
  cardWriters,
  countWaiting,
  doneFolded,
  filterActive,
  filterTasks,
  groupByStatus,
  groupLanes,
  isLanesKey,
  type BoardColumns,
  type BoardFilter,
  type BoardStatus,
  type PriorityBand
} from './boardModel';
import './board.css';

/**
 * THE BOARD (Mission Control, blueprint 3.5): the task ledger across the whole
 * stage. A 44px filter bar (project, agent, priority, "waiting on me", search,
 * "done: last 7 days", swimlanes on L), four columns, cards that open the task
 * sheet on click and change status when dragged to another column, through
 * the same validated write as the sheet (TasksKanban.writeTaskStatus), with
 * a 6s undo. Filtering and grouping live in ./boardModel (tested).
 */

const POLL_MS = 5000;
const UNDO_MS = 6000;
const DRAG_MIME = 'application/x-cth-task';
const LS_LANES = 'cth.board.lanes';

const LABEL_KEY: Record<BoardStatus, string> = {
  todo: 'board.col.todo',
  doing: 'board.col.doing',
  blocked: 'board.col.blocked',
  done: 'board.col.done'
};

/** The status accent of each column (the classic kanban's), as a CSS variable. */
const ACCENT_STYLE: Record<BoardStatus, CSSProperties> = Object.fromEntries(
  KANBAN_COLUMNS.map((c) => [c.key, { '--mc-board-accent': c.accent } as CSSProperties])
) as Record<BoardStatus, CSSProperties>;

function readLanes(): boolean {
  try { return window.localStorage.getItem(LS_LANES) === '1'; } catch { return false; }
}
function writeLanes(on: boolean): void {
  try { window.localStorage.setItem(LS_LANES, on ? '1' : '0'); } catch { /* the session still works */ }
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/** The projects list, re-read when the meeting sheet (where projects are
 *  made and edited) closes. */
function useProjects(): Project[] {
  const meetingModalOpen = useStore((s) => s.meetingModalOpen);
  const meetingOverlay = useStore((s) => s.nav.overlays.some((o) => o.kind === 'meeting'));
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    if (meetingModalOpen || meetingOverlay) return;
    let cancelled = false;
    void Promise.resolve(window.cth.projectsList())
      .catch(() => [])
      .then((list) => { if (!cancelled) setProjects((Array.isArray(list) ? list : []) as Project[]); });
    return () => { cancelled = true; };
  }, [meetingModalOpen, meetingOverlay]);
  return projects;
}

interface Who { name: string; character?: OfficeCharacterName }

export function BoardView() {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const { tasks, setTasks, resync } = useTaskLedgerView(POLL_MS);
  const openTaskDetail = useStore((s) => s.openTaskDetail);
  const agents = useStore((s) => s.agents);
  const restorable = useStore((s) => s.restorableAgents);
  const lensProjectId = useStore((s) => s.nav.lensProjectId);
  const projects = useProjects();

  const [filter, setFilter] = useState<BoardFilter>(() => ({ ...DEFAULT_FILTER, project: lensProjectId ?? '' }));
  const [lanes, setLanes] = useState<boolean>(readLanes);
  /** Done columns opened past the fold, by lane key ('' without lanes). */
  const [doneOpen, setDoneOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ lane: string; status: BoardStatus } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // The lens (rail or command bar) picks the project; the board follows it.
  useEffect(() => {
    setFilter((f) => ({ ...f, project: lensProjectId ?? '' }));
  }, [lensProjectId]);

  // "Last 7 days" moves with the clock, not only with the ledger.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const people = useMemo(() => {
    const m = new Map<string, Who>();
    for (const a of restorable) m.set(a.id, { name: a.name, character: a.character });
    for (const a of agents) m.set(a.id, { name: a.name, character: a.character });
    return m;
  }, [agents, restorable]);
  const nameOf = useCallback((id: string) => people.get(id)?.name ?? id, [people]);
  const cwdOf = useMemo(() => agentCwdLookup(agents, restorable), [agents, restorable]);
  const projectOf = useCallback((task: HiveTask) => projectOfCard(task, projects, cwdOf), [projects, cwdOf]);

  const ctx = useMemo(() => ({ now, projectOf, nameOf }), [now, projectOf, nameOf]);
  const shown = useMemo(() => filterTasks(tasks, filter, ctx), [tasks, filter, ctx]);
  const waitingCount = useMemo(() => countWaiting(tasks, filter, ctx), [tasks, filter, ctx]);
  const columns = useMemo(() => groupByStatus(shown), [shown]);
  const laneList = useMemo(
    () => (lanes ? groupLanes(shown, projects.map((p) => p.id), projectOf) : []),
    [lanes, shown, projects, projectOf]
  );

  const assignees = useMemo(() => {
    const ids = new Set<string>();
    for (const task of tasks) for (const id of cardAgents(task)) ids.add(id);
    return [...ids].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  }, [tasks, nameOf]);

  const toggleLanes = useCallback(() => {
    setLanes((on) => { writeLanes(!on); return !on; });
  }, []);

  // L toggles the swimlanes, unless the person is typing or a sheet is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      if (useStore.getState().nav.overlays.length > 0) return;
      if (!isLanesKey(e, isTyping(e.target))) return;
      e.preventDefault();
      toggleLanes();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleLanes]);

  const view = useMemo(() => ({ setTasks, resync }), [setTasks, resync]);

  const move = useCallback(async (id: string, to: BoardStatus) => {
    if (!canMove(tasks, id, to)) return;
    const from = tasks.find((x) => x.id === id)?.status;
    if (!from) return;
    const ok = await writeTaskStatus(id, to, view);
    if (!ok) {
      showToast(t('board.moveFailed'), { tone: 'bad' });
      return;
    }
    showToast(t('board.moved', { id, column: t(LABEL_KEY[to]) }), {
      ms: UNDO_MS,
      action: {
        label: t('board.undo'),
        run: () => {
          void writeTaskStatus(id, from, view).then((back) => {
            if (!back) showToast(t('board.moveFailed'), { tone: 'bad' });
          });
        }
      }
    });
  }, [tasks, view, t]);

  const set = <K extends keyof BoardFilter>(key: K, value: BoardFilter[K]) =>
    setFilter((f) => ({ ...f, [key]: value }));

  const toggleDone = (lane: string) => setDoneOpen((prev) => {
    const next = new Set(prev);
    if (next.has(lane)) next.delete(lane); else next.add(lane);
    return next;
  });

  const drag: DragProps = {
    dragId,
    over,
    onDragStart: (id) => setDragId(id),
    onDragEnd: () => { setDragId(null); setOver(null); },
    onOver: (lane, status) => setOver((o) => (o && o.lane === lane && o.status === status ? o : { lane, status })),
    onLeave: (lane, status) => setOver((o) => (o && o.lane === lane && o.status === status ? null : o)),
    onDrop: (id, status) => {
      setDragId(null);
      setOver(null);
      void move(id, status);
    }
  };

  const projectName = (key: string) =>
    key === NO_PROJECT ? t('board.noProject') : (projects.find((p) => p.id === key)?.name ?? key);

  return (
    <div className="mc-board">
      <div className="mc-board-bar" role="toolbar" aria-label={t('board.filtersAria')}>
        <label className="mc-board-field">
          <span className="mc-board-field-label">{t('board.filter.project')}</span>
          <select className="mc-board-select" value={filter.project} onChange={(e) => set('project', e.target.value)}>
            <option value="">{t('board.filter.all')}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value={NO_PROJECT}>{t('board.noProject')}</option>
          </select>
        </label>
        <label className="mc-board-field">
          <span className="mc-board-field-label">{t('board.filter.agent')}</span>
          <select className="mc-board-select" value={filter.assignee} onChange={(e) => set('assignee', e.target.value)}>
            <option value="">{t('board.filter.all')}</option>
            {assignees.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}
            <option value={UNASSIGNED}>{t('kanban.unassigned')}</option>
          </select>
        </label>
        <label className="mc-board-field">
          <span className="mc-board-field-label">{t('board.filter.priority')}</span>
          <select
            className="mc-board-select"
            value={filter.priority}
            onChange={(e) => set('priority', e.target.value as PriorityBand)}
          >
            {PRIORITY_BANDS.map((b) => <option key={b} value={b}>{t(`board.priority.${b}`)}</option>)}
          </select>
        </label>
        <button
          type="button"
          className="mc-board-chip"
          data-tone="waiting"
          aria-pressed={filter.waitingOnly}
          onClick={() => set('waitingOnly', !filter.waitingOnly)}
        >
          <span aria-hidden="true" className="mc-board-chip-mark">?</span>
          {t('board.filter.waitingOnly')}
          <bdi className="mc-board-chip-count">{waitingCount}</bdi>
        </button>
        <button
          type="button"
          className="mc-board-chip"
          aria-pressed={filter.doneRecent}
          onClick={() => set('doneRecent', !filter.doneRecent)}
        >
          {t('board.filter.doneRecent', { days: fmt(DONE_RECENT_DAYS) })}
        </button>
        {filterActive(filter) && (
          <button type="button" className="mc-board-chip" data-tone="quiet" onClick={() => setFilter({ ...DEFAULT_FILTER, doneRecent: filter.doneRecent })}>
            {t('board.filter.clear')}
          </button>
        )}
        <input
          type="search"
          className="mc-board-search"
          value={filter.query}
          placeholder={t('board.searchPlaceholder')}
          aria-label={t('common.search')}
          dir="auto"
          onChange={(e) => set('query', e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && filter.query) { e.stopPropagation(); set('query', ''); } }}
        />
        <button
          type="button"
          className="mc-board-chip"
          aria-pressed={lanes}
          title={t('board.lanesTitle')}
          onClick={toggleLanes}
        >
          {t('board.lanes')}
          <kbd className="mc-board-kbd">{t('board.lanesKey')}</kbd>
        </button>
        <IssueImport />
      </div>

      {tasks.length === 0 ? (
        <div className="mc-board-empty">
          <p className="mc-board-empty-title">{t('board.emptyTitle')}</p>
          <p>{t('board.emptyBodyGod')}</p>
        </div>
      ) : lanes ? (
        <div className="mc-board-lanes">
          {laneList.length === 0 && <p className="mc-board-none">{t('board.noMatch')}</p>}
          {laneList.map((lane) => (
            <section key={lane.key} className="mc-board-lane" aria-label={projectName(lane.key)}>
              <h3 className="mc-board-lane-head">
                <span>{projectName(lane.key)}</span>
                <bdi className="mc-board-lane-count">{lane.total}</bdi>
              </h3>
              <Columns
                lane={lane.key}
                columns={lane.columns}
                doneOpen={doneOpen.has(lane.key)}
                onToggleDone={() => toggleDone(lane.key)}
                doneRecent={filter.doneRecent}
                people={people}
                onOpen={openTaskDetail}
                drag={drag}
                tasks={tasks}
              />
            </section>
          ))}
        </div>
      ) : (
        <div className="mc-board-cols-wrap">
          <Columns
            lane=""
            columns={columns}
            doneOpen={doneOpen.has('')}
            onToggleDone={() => toggleDone('')}
            doneRecent={filter.doneRecent}
            people={people}
            onOpen={openTaskDetail}
            drag={drag}
            tasks={tasks}
            fill
          />
        </div>
      )}
    </div>
  );
}

/* ---- columns ------------------------------------------------------------- */

interface DragProps {
  dragId: string | null;
  over: { lane: string; status: BoardStatus } | null;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onOver: (lane: string, status: BoardStatus) => void;
  onLeave: (lane: string, status: BoardStatus) => void;
  onDrop: (id: string, status: BoardStatus) => void;
}

function hasCard(e: ReactDragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes(DRAG_MIME);
}

function Columns({ lane, columns, doneOpen, onToggleDone, doneRecent, people, onOpen, drag, tasks, fill }: {
  lane: string;
  columns: BoardColumns;
  doneOpen: boolean;
  onToggleDone: () => void;
  doneRecent: boolean;
  people: ReadonlyMap<string, Who>;
  onOpen: (id: string) => void;
  drag: DragProps;
  tasks: readonly HiveTask[];
  fill?: boolean;
}) {
  const { t } = useTranslation();
  const dragging = drag.dragId ? tasks.find((x) => x.id === drag.dragId) : undefined;
  const folded = doneFolded(columns.done.length, doneOpen);
  return (
    <div className="mc-board-cols" data-fill={fill ? 'true' : undefined} data-done-folded={folded ? 'true' : undefined}>
      {BOARD_COLUMNS.map((status) => {
        const cards = columns[status];
        const isOver = !!drag.over && drag.over.lane === lane && drag.over.status === status;
        const dropHere = isOver && !!dragging && dragging.status !== status;
        const dropProps = {
          onDragOver: (e: ReactDragEvent<HTMLElement>) => {
            if (!hasCard(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            drag.onOver(lane, status);
          },
          onDragLeave: (e: ReactDragEvent<HTMLElement>) => {
            const next = e.relatedTarget;
            if (next instanceof Node && e.currentTarget.contains(next)) return;
            drag.onLeave(lane, status);
          },
          onDrop: (e: ReactDragEvent<HTMLElement>) => {
            if (!hasCard(e)) return;
            e.preventDefault();
            const id = e.dataTransfer.getData(DRAG_MIME);
            if (id) drag.onDrop(id, status);
          }
        };

        if (status === 'done' && folded) {
          return (
            <section
              key={status}
              className="mc-board-col mc-board-done-fold"
              data-status={status}
              style={ACCENT_STYLE[status]}
              data-over={dropHere ? 'true' : undefined}
              aria-label={t(LABEL_KEY[status])}
              {...dropProps}
            >
              <bdi className="mc-board-done-count">{cards.length}</bdi>
              <span className="mc-board-done-label">{t(LABEL_KEY[status])}</span>
              {doneRecent && <span className="mc-board-done-note">{t('board.filter.doneRecent')}</span>}
              <button type="button" className="mc-board-chip" onClick={onToggleDone}>{t('board.showAll')}</button>
            </section>
          );
        }

        return (
          <section
            key={status}
            className="mc-board-col"
            data-status={status}
            style={ACCENT_STYLE[status]}
            data-over={dropHere ? 'true' : undefined}
            aria-label={t(LABEL_KEY[status])}
            {...dropProps}
          >
            <header className="mc-board-col-head">
              <span>{t(LABEL_KEY[status])}</span>
              {status === 'done' && doneOpen && cards.length > 0 && (
                <button type="button" className="mc-board-link" onClick={onToggleDone}>{t('board.fold')}</button>
              )}
              <bdi className="mc-board-col-count">{cards.length}</bdi>
            </header>
            <div className="mc-board-col-body">
              {cards.length === 0 && !dropHere && <span className="mc-board-col-empty" aria-hidden="true">—</span>}
              {cards.map((task) => (
                <BoardCard
                  key={task.id}
                  task={task}
                  who={task.assignee ? people.get(task.assignee) ?? { name: task.assignee } : undefined}
                  writers={cardWriters(task)?.map((id) => people.get(id)?.name ?? id)}
                  dragging={drag.dragId === task.id}
                  onOpen={() => onOpen(task.id)}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DRAG_MIME, task.id);
                    e.dataTransfer.effectAllowed = 'move';
                    drag.onDragStart(task.id);
                  }}
                  onDragEnd={drag.onDragEnd}
                />
              ))}
              {dropHere && (
                <div className="mc-board-drop">{t('board.dropHere', { column: t(LABEL_KEY[status]) })}</div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/* ---- card ---------------------------------------------------------------- */

function BoardCard({ task, who, writers, dragging, onOpen, onDragStart, onDragEnd }: {
  task: HiveTask;
  who?: Who;
  /** Two solutions (G3, shared/solveTwice.ts): both writers' names, on a card solved twice only. */
  writers?: string[];
  dragging: boolean;
  onOpen: () => void;
  onDragStart: (e: ReactDragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
}) {
  const { t } = useTranslation();
  const waiting = waitsOnHuman(task);
  const level = Math.max(1, Math.min(5, task.priority));
  // "Done when" (G2, shared/doneWhen.ts): the first checks and "+N more"; the sheet lists them all.
  const checks = doneWhenPreview(task.doneWhen ?? []);
  const twice = writers ? t('board.solveTwice', { names: writers.length ? writers.join(' · ') : '—' }) : null;
  return (
    <button
      type="button"
      className="mc-board-card"
      draggable
      data-dragging={dragging ? 'true' : undefined}
      title={t('kanban.openTaskDetails')}
      onClick={onOpen}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      {waiting && (
        <span className="mc-board-flag" title={t('kanban.needsYouTitle')} aria-label={t('kanban.needsYouTitle')}>
          <span aria-hidden="true">?</span>
        </span>
      )}
      <bdi className="mc-board-card-id">{task.id}</bdi>
      <span className="mc-board-card-title" dir="auto">{task.title}</span>
      {checks.shown.length > 0 && (
        <span className="mc-board-card-checks">
          {checks.shown.map((check, i) => (
            <span key={i} className="mc-board-card-check" dir="auto" title={check}>{check}</span>
          ))}
          {checks.more > 0 && (
            <span className="mc-board-card-check" data-more="true">{t('board.doneWhenMore', { count: checks.more })}</span>
          )}
        </span>
      )}
      {/* Two solutions (G3): the card is solved twice; both writers show, the foot keeps the assignee. */}
      {twice && <span className="mc-board-card-twice" dir="auto" title={twice}>{twice}</span>}
      <span className="mc-board-card-foot">
        {who ? (
          <>
            <span className="mc-board-avatar" aria-hidden="true">
              {who.character
                ? <SpritePortrait character={who.character} size={20} />
                : <span className="mc-board-avatar-initial">{Array.from(who.name)[0] ?? ''}</span>}
            </span>
            <span className="mc-board-card-who" dir="auto">{who.name}</span>
          </>
        ) : (
          <span className="mc-board-card-who" data-none="true">{t('kanban.unassigned')}</span>
        )}
        {/* The card's pull request (shared/prFlow.ts): number and checks, a click opens it. */}
        <PrChip card={task.id} compact />
        <span className="mc-board-card-prio"><PriorityDots level={level} /></span>
      </span>
    </button>
  );
}
