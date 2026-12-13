import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { MosqueScene } from '@/components/MosqueScene';
import { useStore } from '@/store/store';
import type { Overlay, OverlayKind } from '@/store/nav';
import { MeetingModal } from '@/components/MeetingModal';
import { EditAgentModal } from '@/components/EditAgentModal';
import { PixelPanel } from '@/components/PixelPanel';
import { PixelButton } from '@/components/PixelButton';
import { Palette } from './palette/Palette';

/** Is focus somewhere a key belongs to what is being typed: a terminal (xterm
 *  keeps its own Esc, Ctrl+[ and Alt+arrows) or a text field? */
export function typingTarget(target: EventTarget | null): 'xterm' | 'field' | null {
  const el = target instanceof Element ? target : null;
  if (!el) return null;
  if (el.closest('.xterm')) return 'xterm';
  if (el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return 'field';
  return null;
}

export interface OverlayHostProps {
  /** The New Floor picker is App state (the app menu opens it); the host asks App. */
  onNewFloor: () => void;
}

/** Kinds that are still drawn by App (or by main) and only pass through the
 *  stack: the host opens them the existing way and takes the entry off again,
 *  so an invisible entry never sits on top eating Esc. */
// 'settings' is not bridged any more: App draws it as the Settings sheet from the stack (phase 6).
const BRIDGED: ReadonlySet<OverlayKind> = new Set<OverlayKind>(['hire', 'newFloor', 'quit']);

/**
 * The one overlay stack of the mission shell (blueprint 2.2): `nav.overlays`,
 * bottom to top, each above the last on the --mc-z-* ladder. Esc closes only
 * the top one, and never while focus is in a terminal (Esc belongs to the
 * program running there).
 *
 * What it draws itself: the meeting room, the agent editor, a plain confirm.
 * 'task' stays drawn by App's TaskDetailOverlay (the store keeps the two in
 * step). Settings, hire and New Floor are still App's own modals: the host
 * opens them through their existing doors.
 */
export function OverlayHost({ onNewFloor }: OverlayHostProps) {
  const overlays = useStore((s) => s.nav.overlays);
  const meetingOpen = useStore((s) => s.meetingModalOpen);
  const hasMeeting = overlays.some((o) => o.kind === 'meeting');

  // Esc: the top overlay only.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (useStore.getState().nav.overlays.length === 0) return;
      if (typingTarget(e.target) === 'xterm') return;
      e.preventDefault();
      useStore.getState().closeTopOverlay();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Bridged kinds: open the existing door once, then leave the stack.
  const onNewFloorRef = useRef(onNewFloor);
  onNewFloorRef.current = onNewFloor;
  // Ids already passed on: an effect that runs twice (StrictMode) opens nothing twice.
  const bridged = useRef(new Set<string>());
  useEffect(() => {
    const st = useStore.getState();
    for (const o of overlays) {
      if (!BRIDGED.has(o.kind)) continue;
      if (bridged.current.has(o.id)) { st.closeOverlay(o.id); continue; }
      bridged.current.add(o.id);
      if (o.kind === 'settings') {
        const raw = o.props?.section;
        const section = typeof raw === 'string' ? raw : undefined;
        window.dispatchEvent(new CustomEvent('cth:open-settings', { detail: section ? { section } : {} }));
      } else if (o.kind === 'hire') {
        st.setAddAgentOpen(true);
      } else if (o.kind === 'newFloor') {
        onNewFloorRef.current();
      }
      // 'quit' is main's (onCloseRequested).
      st.closeOverlay(o.id);
    }
  }, [overlays]);

  // The meeting room has two doors: the store flag (the boardroom on the
  // floor, the classic callers) and the stack (the projects view). Each change
  // on one side is mirrored once on the other; the previous values tell who moved.
  const prev = useRef({ open: false, has: false });
  useEffect(() => {
    const p = prev.current;
    prev.current = { open: meetingOpen, has: hasMeeting };
    const st = useStore.getState();
    if (meetingOpen && !p.open && !hasMeeting) {
      st.openOverlay('meeting');
    } else if (!meetingOpen && p.open && hasMeeting) {
      // The modal closed itself (its own ✕ or the scrim).
      for (const o of st.nav.overlays) if (o.kind === 'meeting') st.closeOverlay(o.id);
    } else if (hasMeeting && !p.has && !meetingOpen) {
      st.setMeetingModalOpen(true);
    } else if (!hasMeeting && p.has && meetingOpen) {
      // Esc took it off the stack.
      st.setMeetingModalOpen(false);
    }
  }, [meetingOpen, hasMeeting]);

  return (
    <>
      {overlays.map((o, i) => {
        const body = renderOverlay(o);
        if (!body) return null;
        return (
          <div key={o.id} data-overlay-kind={o.kind} style={layerStyle(o.kind, i)}>
            {body}
          </div>
        );
      })}
    </>
  );
}

/** Each layer is its own stacking context on the z ladder, one step above the
 *  one below it. The dialogs inside draw their own fixed scrim. */
function layerStyle(kind: OverlayKind, index: number): CSSProperties {
  const base = kind === 'palette' ? 'var(--mc-z-palette)' : 'var(--mc-z-dialog)';
  return { position: 'relative', zIndex: `calc(${base} + ${index})` };
}

function renderOverlay(o: Overlay) {
  switch (o.kind) {
    case 'meeting': return <MeetingModal initialProjectId={typeof o.props?.projectId === 'string' ? o.props.projectId : undefined} />;
    case 'edit': return <EditOverlay overlay={o} />;
    case 'confirm': return <ConfirmOverlay overlay={o} />;
    case 'palette': return <Palette overlayId={o.id} />;
    case 'mosque': return <MosqueScene overlayId={o.id} />;
    // 'task': App's TaskDetailOverlay draws it from taskDetailId.
    default: return null;
  }
}

function EditOverlay({ overlay }: { overlay: Overlay }) {
  const rawId = overlay.props?.agentId;
  const agentId = typeof rawId === 'string' ? rawId : undefined;
  const agent = useStore((s) => (agentId ? s.agents.find((a) => a.id === agentId) : undefined));
  const closeOverlay = useStore((s) => s.closeOverlay);
  // The agent left the floor while its editor was open: nothing to edit.
  useEffect(() => { if (!agent) closeOverlay(overlay.id); }, [agent, overlay.id, closeOverlay]);
  if (!agent) return null;
  return <EditAgentModal agent={agent} onClose={() => closeOverlay(overlay.id)} />;
}

/** A plain yes/no. props: { title?, message, confirmLabel?, danger?, checkLabel?, onConfirm(checked) }.
 *  checkLabel draws one tick box (off by default); onConfirm gets its state. */
function ConfirmOverlay({ overlay }: { overlay: Overlay }) {
  const { t } = useTranslation();
  const closeOverlay = useStore((s) => s.closeOverlay);
  const p = overlay.props ?? {};
  const message = typeof p.message === 'string' ? p.message : '';
  const title = typeof p.title === 'string' ? p.title : t('shell.overlay.confirmTitle');
  const confirmLabel = typeof p.confirmLabel === 'string' ? p.confirmLabel : t('shell.overlay.confirm');
  const onConfirm = typeof p.onConfirm === 'function' ? (p.onConfirm as (checked?: boolean) => void) : null;
  const checkLabel = typeof p.checkLabel === 'string' ? p.checkLabel : null;
  const [checked, setChecked] = useState(false);
  const close = () => closeOverlay(overlay.id);
  return (
    <div className="mc-scrim" onClick={close}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        className="mc-confirm"
        onClick={(e) => e.stopPropagation()}
      >
        <PixelPanel variant="dialog" title={title} noPadding>
          <div className="mc-confirm-body">
            {message && <p style={{ whiteSpace: 'pre-line' }}>{message}</p>}
            {checkLabel && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                <span>{checkLabel}</span>
              </label>
            )}
            <div className="mc-confirm-actions">
              <PixelButton variant="secondary" size="md" onClick={close}>{t('common.cancel')}</PixelButton>
              <PixelButton
                variant={p.danger === true ? 'destructive' : 'primary'}
                size="md"
                onClick={() => { close(); onConfirm?.(checked); }}
              >
                {confirmLabel}
              </PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
