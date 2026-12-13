import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useTaskLedger } from '@/store/taskLedger';
import { useFmtNum } from '@/design/digits';
import { PixelButton } from './PixelButton';
import { errorKey, liveKeys, stateKey, switchView, type ShownBuild } from './agentBuildView';

/**
 * FULL BUILD PER AGENT, the owner's switch (shared/agentBuild.ts says what it is), in the Chat view's header and the
 * workspace's. The manager has his project build (FullBuildBar) instead: null for him.
 *   off       "Full Build · off"; switching on sends the start mail, or says "nothing to build" inline.
 *   on        "Full Build · on · turn 4 · 1/2" (the task's cards done/total).
 *   waiting   every open card waits on someone else, or it reported and its card is under review (main says so).
 *   paused    why (no progress, turn cap, stopped by you, stopped by the restart) and Resume (= on again).
 * Polls agent-builds.json through main like FullBuildBar. Disabled until the first answer for this agent: a click on
 * a state not yet known could restart a build that is running. The live region names the state kind only.
 */

const POLL_MS = 4000;
const SEP = ' · ';
/** Read by screen readers only. */
const SR_ONLY = {
  position: 'absolute', inlineSize: 1, blockSize: 1, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap'
} as const;

export function AgentBuildSwitch({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  // No switch for the manager (his is the Full Build bar) nor the secretary (left out of all work, Full Build too).
  const noSwitch = useStore((s) => { const a = s.agents.find((x) => x.id === agentId); return !!a?.isGod || !!a?.isSecretary; });
  const known = useStore((s) => s.agents.some((a) => a.id === agentId));
  const { tasks } = useTaskLedger(5000);
  const [state, setState] = useState<ShownBuild | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The agent on screen now: an answer that arrives after the Chat moved to another agent is dropped.
  const shown = useRef(agentId);
  shown.current = agentId;
  const refresh = useCallback(async () => {
    try {
      const list = await window.cth.agentBuildList();
      if (shown.current !== agentId) return;
      setState(Array.isArray(list) ? list.find((s) => s?.agentId === agentId) : undefined);
      setLoaded(true);
    } catch { /* main not ready: keep what we had */ }
  }, [agentId]);
  useEffect(() => {
    if (noSwitch) return undefined;
    setState(undefined);
    setLoaded(false);
    setError(null);
    void refresh();
    const id = setInterval(() => { void refresh(); }, POLL_MS);
    return () => clearInterval(id);
  }, [refresh, noSwitch]);

  const board = useMemo(() => (tasks ?? []).map((c) => ({ id: c.id, status: c.status })), [tasks]);
  // A message about the last click is stale once the switch moved on (on, off, paused, resumed).
  const key = stateKey(state);
  useEffect(() => { setError(null); }, [key]);
  if (noSwitch || !known) return null;

  const view = switchView(state, board);
  const on = view.kind !== 'off';
  const label = t('agentBuild.label');

  const set = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await window.cth.agentBuildSet(agentId, next);
      if (shown.current !== agentId) return;
      if (!r.ok) {
        setError(t(errorKey(r.error)));
      } else if (r.state !== undefined) {
        setState(r.state ?? undefined);
      }
    } catch (e) { setError(t(errorKey(e))); } finally { setBusy(false); void refresh(); }
  };

  const text = view.kind === 'off'
    ? label + SEP + t('agentBuild.off')
    : view.kind === 'on'
      ? t('agentBuild.turn', { turn: fmt(String(view.turn)), done: fmt(String(view.done)), total: fmt(String(view.total)) })
      : view.kind === 'waiting'
        ? label + SEP + t('agentBuild.on') + SEP + t('agentBuild.waiting')
        : label + SEP + t(`agentBuild.paused.${view.reason}`);
  const live = [label, ...liveKeys(view).map((k) => t(k))].join(SEP);
  const off = busy || !loaded;
  const tone = view.kind === 'paused' ? 'var(--mc-status-waiting)' : on ? 'var(--mc-text-1)' : 'var(--mc-text-3)';

  return (
    <span className="mc-agent-build" data-agentbuild={view.kind}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        title={t('agentBuild.hint')}
        disabled={busy || !loaded}
        onClick={() => { void set(!on); }}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, blockSize: 28, paddingInline: 6,
          border: 'none', background: 'transparent', cursor: off ? 'default' : 'pointer',
          borderRadius: 'var(--mc-radius-1)', font: 'inherit',
          fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)', color: tone,
          opacity: off ? 0.6 : 1
        }}
      >
        <span aria-hidden style={{
          position: 'relative', width: 28, height: 16, flexShrink: 0,
          borderRadius: 'var(--mc-radius-pill)',
          background: view.kind === 'paused' ? 'var(--mc-status-waiting)' : on ? 'var(--mc-status-done)' : 'var(--mc-divider)',
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
          transition: 'background var(--mc-dur-collapse) var(--mc-ease)'
        }}>
          <span style={{
            position: 'absolute', insetBlockStart: 2, insetInlineStart: on ? 14 : 2,
            width: 12, height: 12, borderRadius: '50%',
            background: 'var(--mc-bg-sheet)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
            transition: 'inset-inline-start var(--mc-dur-collapse) var(--mc-ease)'
          }} />
        </span>
        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{text}</span>
      </button>
      <span aria-live="polite" style={SR_ONLY}>{live}</span>
      {view.kind === 'paused' && (
        <PixelButton size="sm" variant="primary" disabled={busy || !loaded} onClick={() => { void set(true); }}>{t('agentBuild.resume')}</PixelButton>
      )}
      {error && <span role="alert" style={{ color: 'var(--mc-status-blocked)', fontSize: 'var(--mc-fs-caption)' }}>{error}</span>}
    </span>
  );
}
