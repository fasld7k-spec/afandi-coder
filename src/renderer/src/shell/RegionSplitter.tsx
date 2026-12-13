import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useRtl } from '@/i18n/useDirection';

/** How far one arrow key press moves the splitter, in px. Shift moves four times as far. */
const KEY_STEP = 16;

export interface RegionSplitterProps {
  /** Which side of the splitter the region it sizes sits on, in reading order:
   *  'start' for the rail (right in Arabic), 'end' for the inbox. */
  side: 'start' | 'end';
  /** The region's current width in px. */
  width: number;
  /** Called with the new width, already clamped to [min, max]. */
  onChange: (px: number) => void;
  min: number;
  max: number;
  /** The width a double click (or Enter) puts back. */
  resetTo: number;
  /** Accessible name, already translated. */
  label: string;
}

/**
 * The handle between two regions of the mission shell (blueprint 2.1).
 *
 * Direction: the drag is measured in screen pixels, then folded into "how much
 * wider did the region get". A region on the start side grows when the pointer
 * moves toward the end side: right in LTR, left in RTL. So the screen delta is
 * multiplied by (rtl ? -1 : 1), and flipped once more for a region on the end
 * side. The arrow keys follow what the handle looks like: the arrow that points
 * away from the region grows it.
 */
export function RegionSplitter({ side, width, onChange, min, max, resetTo, label }: RegionSplitterProps) {
  const rtl = useRtl();
  const startRef = useRef<{ x: number; width: number; pointerId: number } | null>(null);
  const [active, setActive] = useState(false);
  const hi = Math.max(min, max);
  const clamp = (px: number): number => Math.min(hi, Math.max(min, Math.round(px)));
  /** +1 when a pointer moving right (screen +x) widens the region. */
  const grow = (rtl ? -1 : 1) * (side === 'start' ? 1 : -1);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    startRef.current = { x: e.clientX, width, pointerId: e.pointerId };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* capture is a nicety */ }
    setActive(true);
    e.preventDefault();
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = startRef.current;
    if (!s || s.pointerId !== e.pointerId) return;
    onChange(clamp(s.width + (e.clientX - s.x) * grow));
  };
  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = startRef.current;
    if (!s || s.pointerId !== e.pointerId) return;
    startRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    setActive(false);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // Screen direction of the key (+1 = right), folded like a drag.
      const screen = e.key === 'ArrowRight' ? 1 : -1;
      onChange(clamp(width + screen * grow * step));
    } else if (e.key === 'Home') {
      onChange(clamp(min));
    } else if (e.key === 'End') {
      onChange(clamp(hi));
    } else if (e.key === 'Enter') {
      onChange(clamp(resetTo));
    } else {
      return;
    }
    e.preventDefault();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={hi}
      tabIndex={0}
      className="mc-splitter"
      data-active={active ? 'true' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange(clamp(resetTo))}
    />
  );
}
