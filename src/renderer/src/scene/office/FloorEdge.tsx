// The white edge round the office floor. The box keeps its size and the edge is drawn on its
// outer side. The floor sits inside; what its art does not cover is filled with the floor's
// background colour.
//
// `hug` (the Mission layout): the box is the whole stage, and the edge is drawn round the office
// art's own fitted rectangle inside it, so the stage around it shows through instead of dark bands.
// Both modes render the same three elements (box, frame, inside) so switching between them never
// remounts the floor's canvas host.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fitRect, floorEdge, OFFICE_EDGE, OFFICE_FLOOR } from './framing';

/** The area inside the edge, in CSS px; `inset` is its offset from the box's top left. */
export interface FloorInner { w: number; h: number; inset: number }

/** Room kept free above the hugged floor for the lens bar (Mission layout, LensBar.tsx), which sits
 *  in the stage's top corner (9 Dec 2026: at 1366x768 it covered the manager's room). */
export const HUG_TOP_RESERVE = 46;

export function FloorEdge({ fill, hug = false, children }: { fill: string; hug?: boolean; children: (inner: FloorInner) => ReactNode }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    // The border box: the edge is sized from the whole box, its own lines included.
    const measure = () => {
      const r = el.getBoundingClientRect();
      setBox((was) => (was.w === r.width && was.h === r.height ? was : { w: r.width, h: r.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The frame: the whole box, or (hug) the floor's own shape plus the edge on every side, in
  // map px (the floor fills what is inside the edge, so no dark fill shows round it).
  let w = box.w;
  let h = box.h;
  const reserve = hug ? Math.min(HUG_TOP_RESERVE, Math.max(0, box.h - 200)) : 0;
  if (hug && box.w > 0 && box.h > 0) {
    const ring = 2 * (2 * OFFICE_EDGE.line + OFFICE_EDGE.band);
    const frame = fitRect(box.w, box.h - reserve, OFFICE_FLOOR.w + ring, OFFICE_FLOOR.h + ring);
    w = frame.w;
    h = frame.h;
  }
  const edge = floorEdge(w, h);
  const inner = { w: Math.max(0, w - 2 * edge.inset), h: Math.max(0, h - 2 * edge.inset), inset: edge.inset };
  return (
    <div ref={boxRef} data-floor-edge data-floor-hug={hug ? '' : undefined} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', left: (box.w - w) / 2, top: reserve + (box.h - reserve - h) / 2, width: hug ? w : '100%', height: hug ? h : '100%', boxSizing: 'border-box', overflow: 'hidden', background: OFFICE_EDGE.bandColour, border: `${edge.line}px solid ${OFFICE_EDGE.lineColour}` }}>
        <div data-floor-inner style={{ position: 'absolute', inset: edge.band, overflow: 'hidden', border: `${edge.line}px solid ${OFFICE_EDGE.lineColour}`, background: fill }}>
          {children(inner)}
        </div>
      </div>
    </div>
  );
}
