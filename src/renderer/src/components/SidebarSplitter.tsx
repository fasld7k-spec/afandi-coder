import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useRtl } from '@/i18n/useDirection';

export interface SidebarSplitterProps {
  /** Current sidebar width in px. */
  width: number;
  /** Called with the new width (already clamped externally). */
  onChange: (px: number) => void;
  /** Containing viewport width — used to clamp delta to a sane max. */
  viewportWidth: number;
  min?: number;
  max?: number;
}

/** How far one arrow key press moves the splitter, in px. */
const KEY_STEP = 16;

/**
 * Vertical drag handle. Sits between the floor canvas and the sidebar. The
 * shell is a flex row, so in LTR the sidebar is on the right (drag left →
 * wider) and in RTL the row mirrors and the sidebar is on the left (drag
 * right → wider). `dirSign` folds both into one formula.
 */
export function SidebarSplitter({
  width, onChange, viewportWidth, min = 320, max = 1200
}: SidebarSplitterProps) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const startRef = useRef<{ clientX: number; width: number } | null>(null);
  const [active, setActive] = useState(false);

  // +1: the sidebar sits after the splitter on the right (LTR); -1: on the left (RTL).
  const dirSign = rtl ? -1 : 1;
  const clampMax = Math.min(max, Math.max(min, viewportWidth - 360));
  const clamp = (px: number): number => Math.min(clampMax, Math.max(min, px));

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!startRef.current) return;
      // LTR: a drag to the left (toward the floor) grows the sidebar.
      // RTL: the sidebar is on the left, so a drag to the right grows it.
      const delta = (startRef.current.clientX - e.clientX) * dirSign;
      const cap = Math.min(max, Math.max(min, viewportWidth - 360));
      const next = Math.min(cap, Math.max(min, startRef.current.width + delta));
      onChange(next);
    };
    const onUp = () => {
      startRef.current = null;
      setActive(false);
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    if (active) {
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      document.body.style.cursor = 'ew-resize';
    }
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [active, viewportWidth, min, max, onChange, dirSign]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('sidebar.splitter.label')}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={clampMax}
      tabIndex={0}
      onMouseDown={(e) => {
        startRef.current = { clientX: e.clientX, width };
        setActive(true);
        e.preventDefault();
      }}
      onKeyDown={(e) => {
        // Arrow keys move the handle the way it looks: toward the floor grows
        // the sidebar. ArrowLeft points at the floor in LTR, ArrowRight in RTL.
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const towardFloor = e.key === 'ArrowLeft' ? dirSign : -dirSign;
          onChange(clamp(width + towardFloor * KEY_STEP));
          e.preventDefault();
        } else if (e.key === 'Home') {
          onChange(clamp(min));
          e.preventDefault();
        } else if (e.key === 'End') {
          onChange(clamp(clampMax));
          e.preventDefault();
        }
      }}
      onDoubleClick={() => onChange(420)}
      title={t('sidebar.splitter.title')}
      style={{
        width: 10,
        cursor: 'ew-resize',
        flexShrink: 0,
        position: 'relative',
        background: active ? 'var(--cth-cream-300)' : 'transparent'
      }}
    >
      {/* The visible 2px stripe with hash marks in the middle */}
      <div style={{
        position: 'absolute',
        top: 0, bottom: 0, insetInlineStart: 4,
        width: 2,
        background: active ? 'var(--cth-ink-900)' : 'var(--cth-ink-300)'
      }} />
      <div style={{
        position: 'absolute',
        top: '50%', insetInlineStart: 2, transform: 'translateY(-50%)',
        width: 6, height: 24,
        display: 'flex', flexDirection: 'column', justifyContent: 'space-between'
      }}>
        <span style={{ height: 2, background: 'var(--cth-ink-900)' }} />
        <span style={{ height: 2, background: 'var(--cth-ink-900)' }} />
        <span style={{ height: 2, background: 'var(--cth-ink-900)' }} />
      </div>
    </div>
  );
}
