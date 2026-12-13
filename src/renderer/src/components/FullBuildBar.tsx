import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFmtNum } from '@/design/digits';
import { PixelButton } from './PixelButton';
import { StopButton } from './StopControl';
import { buildProgress, canStartBuild, itemDone, shownBuild, type BuildState } from '@shared/fullBuild';
import type { PlanSummary } from '@shared/modelEstimate';
import { EstimateLine } from './EstimateLine';

/**
 * FULL BUILD in the manager's chat header (shared/fullBuild.ts says what it is).
 *   off       a "Full Build" button; it opens a small form: an existing project or a new goal.
 *   discuss   "Full Build · discussing" with the draft spec and checklist (folded), Stop, and the
 *             "Build it" button once the manager marked the spec agreed.
 *   building  "Building · 7/12 items", a bar, the checklist, Stop (the build) and the project's Stop;
 *             Resume when the loop guard paused it.
 *   done      "Built · 12/12" until another build starts.
 * While discussing, the app's estimate of the manager's "staff" line (G4, main/modelCostStore.ts) sits by
 * Build it: agents, cards, turns and dollars from the floor's own last 30 days, or "none yet".
 */

type Project = { id: string; name: string; archived?: boolean };
/** A build as main lists it: a discussed one with a "staff" line carries the app's estimate of it. */
type Listed = BuildState & { estimate?: PlanSummary };

const POLL_MS = 4000;

export function FullBuildBar() {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const [list, setList] = useState<Listed[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await window.cth.fullBuildList();
      setList(Array.isArray(next) ? next as Listed[] : []);
    } catch { /* main not ready: keep what we had */ }
  }, []);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => { void refresh(); }, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const act = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (!r.ok) setError(r.error ?? t('fullBuild.failed'));
      else setOpening(false);
    } catch (e) { setError(String(e)); } finally { setBusy(false); void refresh(); }
  };

  const s = shownBuild(list);
  const running = !!s && (s.phase === 'discuss' || s.phase === 'building');
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  useEffect(() => {
    if (!opening && !s) return;
    window.cth.projectsList().then((ps) => setProjects(Array.isArray(ps) ? ps : [])).catch(() => { /* keep */ });
  }, [opening, s?.projectId]);

  if (!running && opening) {
    return <StartForm projects={projects.filter((p) => !p.archived)} busy={busy} error={error}
      onCancel={() => { setOpening(false); setError(null); }}
      onStart={(input) => void act(() => window.cth.fullBuildStart(input))} />;
  }
  if (!s || s.phase === 'stopped' || (!running && s.phase !== 'done')) {
    return (
      <div className="mc-chat-status-row">
        <PixelButton size="sm" variant="secondary" onClick={() => setOpening(true)} title={t('fullBuild.startHint')}>{t('fullBuild.start')}</PixelButton>
      </div>
    );
  }

  const p = buildProgress(s);
  const label = s.phase === 'discuss'
    ? t('fullBuild.discussing', { items: fmt(String(p.total)) })
    : s.phase === 'done'
      ? t('fullBuild.built', { done: fmt(String(p.done)), total: fmt(String(p.total)) })
      : t('fullBuild.building', { done: fmt(String(p.done)), total: fmt(String(p.total)) });
  return (
    <div className="mc-chat-status-team" data-fullbuild={s.phase} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div className="mc-chat-status-row" style={{ alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <strong style={{ color: 'var(--mc-text-1, inherit)' }}>{label}</strong>
        <bdi dir="auto">{projectName(s.projectId)}</bdi>
        {s.phase === 'building' && (
          <span className="mc-chat-status-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.pct} style={{ minInlineSize: 60 }}>
            <span style={{ inlineSize: `${p.pct}%` }} />
          </span>
        )}
        {s.paused && <span style={{ color: 'var(--mc-status-waiting)' }}>{t(s.paused === 'stalled' ? 'fullBuild.pausedStalled' : 'fullBuild.pausedTurnCap')}</span>}
        {p.blocked > 0 && <span style={{ color: 'var(--mc-status-blocked)' }}>{t('fullBuild.blocked', { n: fmt(String(p.blocked)) })}</span>}
        {canStartBuild(s) && (
          <PixelButton size="md" variant="primary" disabled={busy} onClick={() => void act(() => window.cth.fullBuildBuild(s.projectId))} title={t('fullBuild.buildHint')}>
            {t('fullBuild.buildIt')}
          </PixelButton>
        )}
        {s.phase === 'building' && s.paused && (
          <PixelButton size="sm" variant="primary" disabled={busy} onClick={() => void act(() => window.cth.fullBuildBuild(s.projectId))}>{t('fullBuild.resume')}</PixelButton>
        )}
        {running && (
          <PixelButton size="sm" variant="destructive" disabled={busy} onClick={() => void act(() => window.cth.fullBuildStop(s.projectId))} title={t('fullBuild.stopHint')}>
            {t('fullBuild.stop')}
          </PixelButton>
        )}
        {s.phase === 'building' && <StopButton target={{ kind: 'project', id: s.projectId, name: projectName(s.projectId) }} compact />}
        {s.phase === 'done' && (
          <PixelButton size="sm" variant="ghost" onClick={() => setOpening(true)}>{t('fullBuild.start')}</PixelButton>
        )}
      </div>
      {s.phase === 'discuss' && !s.agreed && <span>{t('fullBuild.waitingAgree')}</span>}
      {s.phase === 'discuss' && s.estimate !== undefined && <EstimateLine e={s.estimate} />}
      {(s.spec || s.checklist.length > 0) && (
        <details>
          <summary style={{ cursor: 'pointer' }}>{t('fullBuild.checklist', { done: fmt(String(p.done)), total: fmt(String(p.total)) })}</summary>
          {s.spec && <div dir="auto" style={{ whiteSpace: 'pre-wrap', marginBlock: 4 }}>{s.spec}</div>}
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>
            {s.checklist.map((it) => (
              <li key={it.id} data-status={itemDone(it) ? 'done' : it.status} title={it.evidence || it.accept || undefined}>
                <span aria-hidden>{itemDone(it) ? '✓ ' : it.status === 'blocked' ? '⛔ ' : it.status === 'doing' ? '… ' : '○ '}</span>
                <bdi dir="auto">{it.title}</bdi>
                {it.status === 'blocked' && it.blocker && <span style={{ color: 'var(--mc-status-blocked)' }}> · <bdi dir="auto">{it.blocker}</bdi></span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {error && <div role="alert" style={{ color: 'var(--mc-status-blocked)' }}>{error}</div>}
    </div>
  );
}

function StartForm({ projects, busy, error, onCancel, onStart }: {
  projects: Project[];
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onStart: (input: { projectId?: string; goal?: string }) => void;
}) {
  const { t } = useTranslation();
  const [projectId, setProjectId] = useState('');
  const [goal, setGoal] = useState('');
  const ready = !!projectId || !!goal.trim();
  return (
    <div className="mc-chat-status-team" style={{ display: 'flex', flexDirection: 'column', gap: 6 }} role="group" aria-label={t('fullBuild.title')}>
      <strong>{t('fullBuild.title')}</strong>
      <span>{t('fullBuild.intro')}</span>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {t('fullBuild.project')}
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={busy}>
          <option value="">{t('fullBuild.newGoal')}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {projectId ? t('fullBuild.goalOptional') : t('fullBuild.goal')}
        <textarea dir="auto" rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} disabled={busy} placeholder={t('fullBuild.goalPlaceholder')} />
      </label>
      {error && <div role="alert" style={{ color: 'var(--mc-status-blocked)' }}>{error}</div>}
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <PixelButton size="sm" variant="ghost" onClick={onCancel} disabled={busy}>{t('fullBuild.cancel')}</PixelButton>
        <PixelButton size="sm" variant="primary" disabled={busy || !ready}
          onClick={() => onStart(projectId ? { projectId, ...(goal.trim() ? { goal: goal.trim() } : {}) } : { goal: goal.trim() })}>
          {t('fullBuild.begin')}
        </PixelButton>
      </div>
    </div>
  );
}
