import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useStore, type Agent } from '@/store/store';
import { useTaskLedger } from '@/store/taskLedger';
import { useFmtNum } from '@/design/digits';
import { useMeetings } from '@/views/chat/meetings';
import { shownBuild, type BuildState } from '@shared/fullBuild';
import { useHiveBoardText } from '@/views/parts/ActivitySource';
import { useGodPlan } from './godPlanSource';
import { planProgress } from './planModel';
import { planRows, waitingForOwner, type PlanRow, type StepState, type WaitingItem } from './planPageModel';

/** How often the Full Build list is read again (the bar reads it every 4 s). */
const BUILDS_MS = 5000;

type Project = { id: string; name: string };

/** The Full Build plans, as main lists them; empty until the first read. */
function useBuilds(): BuildState[] {
  const [builds, setBuilds] = useState<BuildState[]>([]);
  useEffect(() => {
    let alive = true;
    const read = async () => {
      try {
        const list = await window.cth.fullBuildList();
        if (alive) setBuilds(Array.isArray(list) ? list : []);
      } catch { /* main not ready: keep what is shown */ }
    };
    void read();
    const timer = setInterval(() => { void read(); }, BUILDS_MS);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return builds;
}

/** Project names for `ids`, read again whenever one of them is not known yet (a new project). */
function useProjectNames(ids: readonly string[]): (id: string) => string {
  const [projects, setProjects] = useState<Project[]>([]);
  const missing = ids.filter((id) => !projects.some((p) => p.id === id)).sort().join('\u0001');
  useEffect(() => {
    if (!missing) return;
    let alive = true;
    window.cth.projectsList()
      .then((ps) => { if (alive) setProjects(Array.isArray(ps) ? ps : []); })
      .catch(() => { /* the id is shown instead */ });
    return () => { alive = false; };
  }, [missing]);
  return (id) => projects.find((p) => p.id === id)?.name ?? id;
}

/**
 * THE MANAGER'S PLAN TAB (office cleanup 2026-12-10, spec goal 14, audit F4):
 * his current plan (what the ribbon shows), each step with its card on the
 * board, the card's owner, reviewer, state and "done when" count; then what
 * waits for the owner's approval, each with a button to where they approve it
 * (the meeting's group, the Full Build bar in his chat). The approving itself
 * stays there: nothing on this page approves, starts or moves anything. At the
 * end, folded, board.md as he wrote it (the mission shell's one place to read it).
 */
export function PlanPage({ god }: { god: Agent }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const plan = useGodPlan();
  const { tasks } = useTaskLedger();
  const meetings = useMeetings();
  const builds = useBuilds();
  const build = shownBuild(builds);
  const projectName = useProjectNames(build ? [build.projectId] : []);
  const navigate = useStore((s) => s.navigate);
  const [boardOpen, setBoardOpen] = useState(false);

  const rows = useMemo(() => (plan ? planRows(plan, tasks) : []), [plan, tasks]);
  const waiting = waitingForOwner(meetings, build, projectName);
  const progress = plan ? planProgress(plan) : null;
  const id = `mc-plan-page-${god.id}`;

  return (
    <div className="mc-plan-page" role="region" aria-label={t('shell.workspace.planPage.label', { name: god.name })}>
      <section className="mc-plan-page-sec" aria-labelledby={`${id}-plan`}>
        <header className="mc-plan-page-head">
          <h3 id={`${id}-plan`}>{t('mission.plan.title', { name: god.name })}</h3>
          {plan?.title && <span className="mc-plan-page-subject" dir="auto">{plan.title}</span>}
          {progress && progress.total > 0 && (
            <span className="mc-plan-page-count">{t('mission.plan.progress', { done: fmt(progress.done), total: fmt(progress.total) })}</span>
          )}
        </header>
        {plan && rows.length > 0 ? (
          <>
            <p className="mc-plan-page-source">
              {plan.source === 'board' ? t('shell.workspace.planPage.fromBoard') : t('shell.workspace.planPage.fromMessage')}
            </p>
            <ol className="mc-plan-steps">
              {rows.map((row) => <StepRow key={row.n} row={row} />)}
            </ol>
          </>
        ) : (
          <div className="mc-view-empty">
            <p className="mc-view-empty-title">{t('shell.workspace.planPage.emptyTitle')}</p>
            <p>{t('shell.workspace.planPage.emptyBody', { name: god.name })}</p>
          </div>
        )}
      </section>

      <section className="mc-plan-page-sec" aria-labelledby={`${id}-wait`}>
        <header className="mc-plan-page-head">
          <h3 id={`${id}-wait`}>{t('shell.workspace.planPage.waitingTitle')}</h3>
        </header>
        {waiting.length === 0 ? (
          <p className="mc-plan-page-none">{t('shell.workspace.planPage.waitingNone')}</p>
        ) : (
          <ul className="mc-plan-wait">
            {waiting.map((w) => (
              <WaitRow
                key={w.kind === 'meeting' ? `m-${w.id}` : `b-${w.projectId}`}
                item={w}
                onOpen={() => {
                  if (w.kind === 'meeting') navigate({ view: 'chat', meetingId: w.id });
                  else navigate({ view: 'chat', agentId: god.id });
                }}
              />
            ))}
          </ul>
        )}
      </section>

      <details className="mc-plan-board" onToggle={(e) => setBoardOpen(e.currentTarget.open)}>
        <summary>{t('shell.workspace.planPage.board')}</summary>
        {boardOpen && <BoardText />}
      </details>
    </div>
  );
}

/** board.md as the manager wrote it, read (and polled) only while its section is open. */
function BoardText() {
  const { t } = useTranslation();
  const board = useHiveBoardText();
  if (!board.trim()) return <p className="mc-plan-page-none">{t('shell.workspace.planPage.boardEmpty')}</p>;
  return <pre className="mc-plan-board-text" dir="auto">{board}</pre>;
}

function StepRow({ row }: { row: PlanRow }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const agents = useStore((s) => s.agents);
  const openTaskDetail = useStore((s) => s.openTaskDetail);
  const nameOf = (agentId: string) => agents.find((a) => a.id === agentId)?.name ?? agentId;
  return (
    <li className="mc-plan-step" data-state={row.state}>
      <span className="mc-plan-step-n" aria-hidden="true"><bdi>{fmt(row.n)}</bdi></span>
      <div className="mc-plan-step-main">
        <p className="mc-plan-step-text" dir="auto">{row.text}</p>
        <div className="mc-plan-step-meta">
          <span className="mc-plan-step-state">{stateWord(t, row.state)}</span>
          {row.cardId ? (
            <button
              type="button"
              className="mc-plan-step-card"
              onClick={() => { if (row.cardId) openTaskDetail(row.cardId); }}
              aria-label={t('shell.workspace.planPage.cardOpen', { id: row.cardId, title: row.cardTitle ?? '' })}
              title={row.cardTitle}
            >
              <bdi>{row.cardId}</bdi>
            </button>
          ) : (
            <span className="mc-plan-step-dim">{t('shell.workspace.planPage.noCard')}</span>
          )}
          {row.writers.length > 0 ? (
            <span><span className="mc-plan-step-k">{t('shell.workspace.planPage.writers')}</span> <bdi>{row.writers.map(nameOf).join(' · ')}</bdi></span>
          ) : row.ownerId ? (
            <span><span className="mc-plan-step-k">{t('shell.workspace.planPage.owner')}</span> <bdi>{nameOf(row.ownerId)}</bdi></span>
          ) : (
            <span className="mc-plan-step-dim">{t('shell.workspace.planPage.noOwner')}</span>
          )}
          {row.coderId && (
            <span><span className="mc-plan-step-k">{t('shell.workspace.planPage.coder')}</span> <bdi>{nameOf(row.coderId)}</bdi></span>
          )}
          {row.reviewerId ? (
            <span><span className="mc-plan-step-k">{t('shell.workspace.planPage.reviewer')}</span> <bdi>{nameOf(row.reviewerId)}</bdi></span>
          ) : (
            <span className="mc-plan-step-dim">{t('shell.workspace.planPage.noReviewer')}</span>
          )}
          {row.cardId && <span>{t('shell.workspace.planPage.checks', { n: fmt(row.checks) })}</span>}
        </div>
      </div>
    </li>
  );
}

function stateWord(t: TFunction, state: StepState): string {
  switch (state) {
    case 'todo': return t('board.col.todo');
    case 'doing': return t('board.col.doing');
    case 'blocked': return t('board.col.blocked');
    case 'done': return t('board.col.done');
    default: return t('shell.workspace.planPage.planned');
  }
}

function WaitRow({ item, onOpen }: { item: WaitingItem; onOpen: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  if (item.kind === 'meeting') {
    return (
      <li className="mc-plan-wait-row" data-kind="meeting">
        <div className="mc-plan-wait-main">
          <span className="mc-plan-wait-kind">{t('shell.workspace.planPage.meeting')}</span>
          <span className="mc-plan-wait-what"><bdi dir="auto">{item.question}</bdi> · <bdi dir="auto">{item.projectName}</bdi></span>
        </div>
        <button type="button" className="mc-ws-act" onClick={onOpen}>{t('shell.workspace.planPage.openGroup')}</button>
      </li>
    );
  }
  return (
    <li className="mc-plan-wait-row" data-kind="build" data-ready={item.ready ? 'true' : undefined}>
      <div className="mc-plan-wait-main">
        <span className="mc-plan-wait-kind">
          {item.ready
            ? t('shell.workspace.planPage.buildReady', { n: fmt(item.items) })
            : t('shell.workspace.planPage.buildDraft', { n: fmt(item.items) })}
        </span>
        <span className="mc-plan-wait-what"><bdi dir="auto">{item.projectName}</bdi></span>
      </div>
      <button type="button" className="mc-ws-act" onClick={onOpen}>{t('shell.workspace.planPage.openChat')}</button>
    </li>
  );
}
