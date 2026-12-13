import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';

/**
 * STOP BUTTONS (plan 2026-12-09, Phase 4): Stop all (the command bar's Office controls), Stop project (project list and the
 * projects view), Stop task (the task detail). One button per scope: Stop when nothing is stopped
 * there, Resume when it is. Stop asks first, with "after this step" (default) or "now".
 * The work itself is main/stopWork.ts; the manager keeps running either way.
 */

export type StopTarget = { kind: 'all' } | { kind: 'project'; id: string; name?: string } | { kind: 'task'; id: string; title?: string };
type Mode = 'afterStep' | 'now';
interface ActiveStop { scope: string; mode: Mode; at: string }

function scopeOf(t: StopTarget): string {
  return t.kind === 'all' ? 'all' : `${t.kind}:${t.id}`;
}

// One shared poll for every button on screen, refreshed at once after a stop or resume.
let stops: ActiveStop[] = [];
const listeners = new Set<(s: ActiveStop[]) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
export async function refreshStops(): Promise<void> {
  try {
    const next = await window.cth.controlStops();
    stops = Array.isArray(next) ? next : [];
  } catch { /* main not ready: keep what we had */ }
  for (const l of listeners) l(stops);
}
function useActiveStops(): ActiveStop[] {
  const [list, setList] = useState(stops);
  useEffect(() => {
    listeners.add(setList);
    if (!timer) { void refreshStops(); timer = setInterval(() => { void refreshStops(); }, 5000); }
    return () => {
      listeners.delete(setList);
      if (!listeners.size && timer) { clearInterval(timer); timer = null; }
    };
  }, []);
  return list;
}

/** Is this scope stopped, as last read (no hook: the palette builds its rows once)? */
export function isStopped(target: StopTarget): boolean {
  return stops.some((s) => s.scope === scopeOf(target));
}

/* The palette's Stop all asks through the same confirm as the button: it
   sends this event, and StopAskHost (mounted with the Office controls, always
   in the command bar) shows StopConfirm. */
const STOP_ASK_EVENT = 'mc:stop-ask';

export function askStop(target: StopTarget): void {
  window.dispatchEvent(new CustomEvent<StopTarget>(STOP_ASK_EVENT, { detail: target }));
}

export function StopAskHost() {
  const [asking, setAsking] = useState<StopTarget | null>(null);
  useEffect(() => {
    const onAsk = (e: Event): void => {
      const target = (e as CustomEvent<StopTarget>).detail;
      if (target && typeof target === 'object') setAsking(target);
    };
    window.addEventListener(STOP_ASK_EVENT, onAsk);
    return () => window.removeEventListener(STOP_ASK_EVENT, onAsk);
  }, []);
  if (!asking) return null;
  return <StopConfirm target={asking} onClose={() => { setAsking(null); void refreshStops(); }} />;
}

/** Resume a stopped scope (the button's Resume, the palette's Resume all). */
export async function resumeStop(target: StopTarget): Promise<void> {
  try {
    if (target.kind === 'task') await window.cth.controlResumeTask(target.id);
    else await window.cth.controlResumeProject(target.kind === 'all' ? '*' : target.id);
  } finally { void refreshStops(); }
}

/** Is this scope stopped right now? (the same shared poll the buttons read) */
export function useStopped(target: StopTarget): boolean {
  const active = useActiveStops();
  return active.some((s) => s.scope === scopeOf(target));
}

export function StopButton({ target, size = 'sm', compact = false }: { target: StopTarget; size?: 'sm' | 'md'; compact?: boolean }) {
  const { t } = useTranslation();
  const active = useActiveStops();
  const stopped = active.some((s) => s.scope === scopeOf(target));
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const resume = async () => {
    setBusy(true);
    try { await resumeStop(target); } finally { setBusy(false); }
  };

  const label = stopped ? t('stop.resume')
    : target.kind === 'all' ? t('stop.all') : target.kind === 'project' ? t('stop.project') : t('stop.task');
  return (
    <>
      <PixelButton
        variant={stopped ? 'secondary' : 'destructive'}
        size={size}
        disabled={busy}
        title={stopped ? t('stop.resumeHint') : label}
        dataAttrs={{ 'data-stop-scope': scopeOf(target) }}
        onClick={() => { if (stopped) void resume(); else setAsking(true); }}
      >
        {compact ? (stopped ? '▶' : '■') : label}
      </PixelButton>
      {asking && <StopConfirm target={target} onClose={() => { setAsking(false); void refreshStops(); }} />}
    </>
  );
}

/** The ask before a stop: «after this step» (the default) or «now». The project card's ⋯ asks through it too. */
export function StopConfirm({ target, onClose }: { target: StopTarget; onClose: () => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>('afterStep');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const what = target.kind === 'all' ? t('stop.whatAll')
    : target.kind === 'project' ? t('stop.whatProject', { name: target.name ?? target.id })
      : t('stop.whatTask', { name: target.title ?? target.id });

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = target.kind === 'task'
        ? await window.cth.controlStopTask(target.id, mode)
        : await window.cth.controlStopProject(target.kind === 'all' ? '*' : target.id, mode);
      if (!r.ok) { setError(r.error ?? t('stop.failed')); setBusy(false); return; }
      onClose();
    } catch (e) { setError(String(e)); setBusy(false); }
  };

  return createPortal(
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(26, 19, 32, 0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 900 }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ width: 440, maxWidth: '92vw' }} role="dialog" aria-modal="true" data-stop-confirm>
        <PixelPanel variant="dialog" title={t('stop.confirmTitle')} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: 15, lineHeight: '22px', color: 'var(--cth-ink-900)' }}>{what}</div>
            <div style={{ fontSize: 13, lineHeight: '19px', color: 'var(--cth-ink-700)' }}>{t('stop.managerKeeps')}</div>
            <div role="radiogroup" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(['afterStep', 'now'] as const).map((m) => (
                <label key={m} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer', fontSize: 14, color: 'var(--cth-ink-900)' }}>
                  <input type="radio" name="stop-mode" checked={mode === m} onChange={() => setMode(m)} />
                  <span>
                    {m === 'afterStep' ? t('stop.afterStep') : t('stop.now')}
                    <span style={{ display: 'block', fontSize: 12, color: 'var(--cth-ink-700)' }}>
                      {m === 'afterStep' ? t('stop.afterStepHint') : t('stop.nowHint')}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            {error && <div role="alert" style={{ fontSize: 13, color: 'var(--cth-coral-dark)' }}>{error}</div>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <PixelButton variant="ghost" size="md" onClick={onClose} disabled={busy}>{t('stop.cancel')}</PixelButton>
              <PixelButton variant="destructive" size="md" onClick={() => void go()} disabled={busy}>{t('stop.confirm')}</PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>,
    document.body,
  );
}
