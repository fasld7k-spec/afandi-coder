/**
 * THE LIVE FLOOR TILE'S RULES (office cleanup 2026-12-10, spec goal 6, audit F6).
 *
 * While an agent's workspace is open the office floor's box shrinks to a
 * 320x240 tile (Stage.tsx). It shows on the Terminal tab only (on the other
 * tabs it covered their rows), folds to a chip, and sits in a corner of the
 * terminal area itself, never over the chat pane beside the terminal or the
 * message box under it: Stage measures the terminal area (the anchor
 * TerminalPanel publishes, miniAnchor.ts) and hands its insets to the CSS.
 *
 * Pure: no React, no DOM, type imports only; test/mini-tile.test.cjs loads it.
 */
import type { NavSub, NavView } from '../store/nav';

export type MiniCorner = 'top-end' | 'top-start' | 'bottom-end' | 'bottom-start';
export const MINI_CORNERS: readonly MiniCorner[] = ['top-end', 'top-start', 'bottom-end', 'bottom-start'];

export function isMiniCorner(v: unknown): v is MiniCorner {
  return typeof v === 'string' && (MINI_CORNERS as readonly string[]).includes(v);
}

/** The tile's measures, in px; workspace.css uses the same numbers
 *  (.mc-stage-floor[data-mini], --mc-mini-gap, --mc-mini-bottom, .mc-mini-chip),
 *  and test/mini-tile.test.cjs checks that they agree. */
export const MINI_W = 320;
export const MINI_H = 240;
export const MINI_GAP = 12;
/** Kept clear above the terminal's foot: about six rows, the engine's own input box. */
export const MINI_BOTTOM = 104;
export const CHIP_H = 28;
/** Room the chip needs (its width is a few words; this is generous). */
const CHIP_W = 160;

/** What the floor box does now. */
export interface MiniTile {
  /** The box keeps the tile's size: anywhere in the workspace, so a tab switch never resizes the canvas. */
  sized: boolean;
  /** The Terminal tab is open (the stage measures its area then). */
  onTerminal: boolean;
  /** The tile is on show (the Terminal tab, not folded, room for it). */
  show: boolean;
  /** The chip is on show instead: folded, or the terminal area too small for the tile. */
  chip: boolean;
  /** The chip stands in because the tile does not fit (not the person's fold): it opens the floor. */
  cramped: boolean;
  corner: MiniCorner;
}

/** The terminal area's size; unknown until the stage has measured it. */
export interface AreaSize { width: number; height: number }

/** Does the tile fit in the area, its gaps and the clear band at the foot included? */
export function tileFits(area: AreaSize): boolean {
  return area.height >= MINI_H + MINI_BOTTOM + MINI_GAP && area.width >= MINI_W + 2 * MINI_GAP;
}

/** Does the chip fit? Below this nothing is drawn: the rail and Back still reach the floor. */
export function chipFits(area: AreaSize): boolean {
  return area.height >= CHIP_H + MINI_BOTTOM + MINI_GAP && area.width >= CHIP_W + 2 * MINI_GAP;
}

/**
 * The tile for a place. `corner` is the one the person dragged it to, if any;
 * by default it sits in the bottom corner at the inline end: bottom right in
 * English, bottom left in Arabic, mirrored like the rest of the shell (the
 * visual check of 2026-12-10 superseded ruling 9, the physical right in both).
 */
export function miniTile(o: {
  view: NavView;
  tab: NavSub | null;
  folded: boolean;
  corner: MiniCorner | null;
  /** The terminal area, once measured. The tile never leaves it: when it is too
   *  short or narrow (the stacked split, a small window) the chip stands in,
   *  and when even the chip does not fit, nothing shows. */
  area?: AreaSize | null;
}): MiniTile {
  const sized = o.view === 'workspace';
  const onTerminal = sized && o.tab === 'terminal';
  const fits = !o.area || tileFits(o.area);
  const chipRoom = !o.area || chipFits(o.area);
  const cramped = onTerminal && !o.folded && !fits && chipRoom;
  return {
    sized,
    onTerminal,
    show: onTerminal && !o.folded && fits,
    chip: (onTerminal && o.folded && chipRoom) || cramped,
    cramped,
    corner: o.corner ?? 'bottom-end'
  };
}

/** A box in screen pixels (DOMRect's physical sides). */
export interface ScreenBox { left: number; top: number; right: number; bottom: number } // rtl-ok: DOMRect sides

/** How far each side of the terminal area sits inside the stage body, by logical side. */
export interface AreaInsets { blockStart: number; blockEnd: number; inlineStart: number; inlineEnd: number }

/**
 * The terminal area's insets in the stage body, which the tile's corner CSS
 * adds to its gap. With the chat pane open beside the terminal, the inset on
 * the pane's side is the pane's width, so the tile stays on the terminal.
 */
export function areaInsets(area: ScreenBox, body: ScreenBox, rtl: boolean): AreaInsets {
  const px = (n: number) => Math.max(0, Math.round(n));
  const fromLeft = px(area.left - body.left); // rtl-ok: screen coordinates
  const fromRight = px(body.right - area.right); // rtl-ok: screen coordinates
  return {
    blockStart: px(area.top - body.top),
    blockEnd: px(body.bottom - area.bottom),
    inlineStart: rtl ? fromRight : fromLeft,
    inlineEnd: rtl ? fromLeft : fromRight
  };
}
