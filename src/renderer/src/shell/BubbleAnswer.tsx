import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { isComposingKey } from '@shared/imeGuard';
import { useRtl } from '@/i18n/useDirection';
import { Icon } from '@/components/Icon';
import { InboxItem } from '@/inbox/InboxItem';
import { useInbox } from '@/inbox/useInbox';
import './floorChips.css';

/** OfficeFloor sends this when a question bubble is clicked (x, y: CSS px in the floor container). */
export const BUBBLE_QUESTION_EVENT = 'mc:bubble-question';
export interface BubbleQuestionDetail { agentId: string; taskId: string; qIndex: number; x: number; y: number }

function isDetail(v: unknown): v is BubbleQuestionDetail {
  if (!v || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  return typeof d.agentId === 'string' && typeof d.taskId === 'string' && d.taskId.length > 0
    && typeof d.qIndex === 'number' && Number.isFinite(d.qIndex)
    && typeof d.x === 'number' && Number.isFinite(d.x)
    && typeof d.y === 'number' && Number.isFinite(d.y);
}

/** The popover's width, and the room kept from the floor's edges. */
const POP_W = 380;
const EDGE = 8;
/** Space between the bubble and the popover. */
const GAP = 12;

/**
 * Answering where the question is asked (blueprint 3.1): a click on an
 * agent's question bubble opens a small popover at the bubble with the
 * question and the SAME choices and answer path as the inbox (its own row,
 * InboxItem, standalone, so the picks, drafts and the send all go through
 * askMeActions as there). Esc or a click outside closes it.
 */
export function BubbleAnswer({ hostRef }: { hostRef: RefObject<HTMLDivElement | null> }) {
  const [open, setOpen] = useState<BubbleQuestionDetail | null>(null);

  useEffect(() => {
    const onQuestion = (e: Event) => {
      const d = (e as CustomEvent<unknown>).detail;
      if (isDetail(d)) setOpen({ ...d });
    };
    window.addEventListener(BUBBLE_QUESTION_EVENT, onQuestion);
    return () => window.removeEventListener(BUBBLE_QUESTION_EVENT, onQuestion);
  }, []);

  // Leaving the floor closes it.
  const view = useStore((s) => s.nav.view);
  useEffect(() => { if (view !== 'floor') setOpen(null); }, [view]);

  if (!open) return null;
  return <BubblePopover key={`${open.taskId}:${open.qIndex}:${open.x}:${open.y}`} q={open} hostRef={hostRef} onClose={() => setOpen(null)} />;
}

function BubblePopover({ q, hostRef, onClose }: {
  q: BubbleQuestionDetail;
  hostRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const rtl = useRtl();
  // The inbox's own read (mounted only while the popover is open).
  const inbox = useInbox();
  const popRef = useRef<HTMLDivElement | null>(null);
  const agentName = useStore((s) => s.agents.find((a) => a.id === q.agentId)?.name);
  const entry = inbox.all.find((e) => e.id === `q:${q.taskId}:${q.qIndex}`)
    ?? inbox.all.find((e) => e.taskId === q.taskId && e.source.type === 'task');

  // Esc first (capture), before the lens bar or the overlay stack see it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isComposingKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    const onDown = (e: PointerEvent) => {
      const pop = popRef.current;
      if (pop && e.target instanceof Node && pop.contains(e.target)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [onClose]);

  useEffect(() => { popRef.current?.focus({ preventScroll: true }); }, []);

  const host = hostRef.current;
  const hostW = host?.clientWidth ?? 0;
  const hostH = host?.clientHeight ?? 0;
  const width = hostW > 0 ? Math.min(POP_W, hostW - EDGE * 2) : POP_W;
  const startX = hostW > 0
    ? Math.min(Math.max(q.x - width / 2, EDGE), Math.max(EDGE, hostW - width - EDGE))
    : q.x - width / 2;
  // Under the bubble when it sits in the top half, over it otherwise.
  const below = hostH === 0 || q.y < hostH / 2;
  const place: CSSProperties = {
    // The layer is laid out left to right (the floor's geometry): start = x.
    insetInlineStart: startX,
    width,
    ...(below
      ? { insetBlockStart: q.y + GAP, maxBlockSize: hostH > 0 ? hostH - q.y - GAP - EDGE : undefined }
      : { insetBlockEnd: hostH - q.y + GAP, maxBlockSize: q.y - GAP - EDGE })
  };

  const title = agentName
    ? t('mission.bubble.title', { name: agentName })
    : t('mission.bubble.titleNoName');

  return (
    <div className="mc-bubble-layer" dir="ltr">
      <div
        ref={popRef}
        className="mc-bubble-pop"
        role="dialog"
        aria-label={title}
        tabIndex={-1}
        style={place}
      >
        {/* The popover itself stays in the layer's left-to-right box (startX is
            the floor's x); its content reads in the UI's direction. */}
        <div className="mc-bubble-inner" dir={rtl ? 'rtl' : 'ltr'}>
        <div className="mc-bubble-head">
          <span className="mc-bubble-title">{title}</span>
          <button type="button" className="mc-bubble-close" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <div className="mc-bubble-body">
          {entry ? (
            <InboxItem entry={entry} inbox={inbox} expanded standalone />
          ) : (
            <p className="mc-bubble-muted">{inbox.loaded ? t('inbox.gone') : t('knowledge.loading')}</p>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}
