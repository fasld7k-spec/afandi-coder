import { Container, Graphics, Sprite } from 'pixi.js';
import { colors } from '@/design/tokens';
import type { TiledMapRenderer } from './TiledMapRenderer';
import type { MonitorConfig } from './themeRegistry';
import type { ScreenMotif } from './floorGlow';

// The office tileset ships every desk PC twice: a dark, switched-off monitor
// (gids 365/366 + 381/382 — what the map paints) and the SAME monitor with a
// lit blue desktop (367/368 + 383/384). DeskScreen overlays the lit variant on
// a desk's monitor block while its agent is seated, plus a tiny screen-life
// animation (scrolling lines + a blinking cursor) so the PC visibly works when
// its owner does. Hidden, the map's off art shows through — no state to undo.
//
// Mission Control (blueprint 3.1, phase 5) adds three optional calls; classic
// never makes them, so it renders exactly as before:
//   - setStatusColor(color | null, { glow }) tints the lit screen in the agent's
//     status colour (null = the stock blue desktop). A change flashes once;
//     `glow` adds a soft 24px halo at 35 % (the floor passes it for `blocked`).
//   - setSleeping(true) keeps the map's switched-off monitor and floats a small
//     'z' over it while the owner is seated.
//   - setMotion({ reduced, lowGraphics }) honours prefers-reduced-motion (no
//     flash, a still screen and a still 'z') and the low-graphics setting (also
//     no glow and no screen animation).
//   - setMotif(m) shows the agent's real tool (floorGlow.screenMotif): shell
//     lines, a diff, a scan bar, a globe, ticks, a plug, thinking dots or a
//     wait bar, 2-3 marks on a dark inset. 'idle' keeps the plain lines.
//     Reduced motion shows one still frame; low graphics keeps the plain lines.

/** gid of the OFF monitor block's top-left tile, as painted in the office map.
 *  Default for the office theme; a theme supplies its own via MonitorConfig. */
export const MONITOR_OFF_TOPLEFT_GID = 365;
/** Matching ON tiles for the office theme, laid out 2×2 directly right of the
 *  off block — used when no per-theme MonitorConfig is passed. */
const DEFAULT_ON_GIDS: ReadonlyArray<readonly [number, number, number]> = [
  // [gid, dx, dy] in tiles relative to the block's top-left
  [367, 0, 0], [368, 1, 0],
  [383, 0, 1], [384, 1, 1]
];

/** Screen interior of the 2×2 (32×32px) block, in local pixels — where the
 *  blue desktop is drawn in the tile art. The animation stays inside it. */
const TILE_SCREEN = { x: 3, y: 5, w: 25, h: 12 };

/** Status glow: how far the halo reaches (px), its peak opacity, and how many rings build it. */
const GLOW_REACH = 24;
const GLOW_ALPHA = 0.35;
const GLOW_STEPS = 6;
/** Status wash over the tileset's lit monitor (the tile art keeps its frame). */
const TINT_ALPHA = 0.55;
/** One flash on a status change: seconds and peak opacity. */
const FLASH_DURATION = 0.4;
const FLASH_ALPHA = 0.7;
/** Light tone for the flash, the 'z' and the scrolling lines on a tinted screen. */
const SCREEN_LIGHT = colors.cream[50];

export interface DeskScreenStatusOptions {
  /** Soft halo around the monitor (the floor asks for it on `blocked`). */
  glow?: boolean;
}

export interface DeskScreenMotion {
  /** prefers-reduced-motion: no flash, a still screen, a still 'z'. */
  reduced?: boolean;
  /** Low graphics setting: also no glow and no screen animation. */
  lowGraphics?: boolean;
}

export class DeskScreen {
  readonly container = new Container();
  private anim = new Graphics();
  private on = false;
  private t = 0;

  private screen: { x: number; y: number; w: number; h: number };
  /** Drawn screen-glow mode (`rect` given) vs the tileset's lit sprites. */
  private readonly rectMode: boolean;
  /** The stock lit screen (drawn rect or lit tiles); hidden while sleeping. */
  private lit = new Container();
  private litRect: Graphics | null = null;
  /** Status layers, all empty until setStatusColor / setSleeping is called. */
  private glow = new Graphics();
  private tint = new Graphics();
  private flash = new Graphics();
  private zzz = new Graphics();
  private statusColor: number | null = null;
  private wantGlow = false;
  private sleeping = false;
  private flashLeft = 0;
  private reduced = false;
  private lowGraphics = false;
  private motif: ScreenMotif = 'idle';

  /** `rect`: the monitor's screen in the rendered floor, relative to the block's top-left in map px.
   *  With it the lit screen is drawn there (a soft desktop glow) instead of the tileset's lit monitor. */
  constructor(mapRenderer: TiledMapRenderer, topLeft: { x: number; y: number }, monitor?: MonitorConfig, rect?: { x: number; y: number; w: number; h: number }) {
    const ts = mapRenderer.tileSize;
    this.screen = rect ?? TILE_SCREEN;
    this.rectMode = !!rect;
    // The halo goes first so it sits behind the monitor; it stays empty unless asked for.
    this.glow.eventMode = 'none';
    this.container.addChild(this.glow);
    this.lit.eventMode = 'none';
    this.container.addChild(this.lit);
    if (rect) {
      this.litRect = new Graphics();
      this.drawLitRect(null);
      this.lit.addChild(this.litRect);
    }
    const onGids = rect ? [] : monitor?.onGids ?? DEFAULT_ON_GIDS;
    for (const [gid, dx, dy] of onGids) {
      const tex = mapRenderer.textureForGid(gid);
      if (!tex) continue;
      const s = new Sprite(tex);
      s.x = dx * ts;
      s.y = dy * ts;
      this.lit.addChild(s);
    }
    this.tint.eventMode = 'none';
    this.lit.addChild(this.tint);
    this.anim.eventMode = 'none';
    this.container.addChild(this.anim);
    this.flash.eventMode = 'none';
    this.flash.visible = false;
    this.container.addChild(this.flash);
    this.zzz.eventMode = 'none';
    this.zzz.visible = false;
    this.container.addChild(this.zzz);
    this.container.x = topLeft.x * ts;
    this.container.y = topLeft.y * ts;
    // Sort with the characters: the block's bottom edge sits above the seated
    // agent's anchor row, so the avatar's head draws over the keyboard, not
    // under it — same painter's order the map art implies.
    this.container.zIndex = (topLeft.y + 2) * ts - 1;
    this.container.visible = false;
    this.container.eventMode = 'none';
  }

  /** Light the screen (agent sat down) or cut it (stood up / left). */
  setOn(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.container.visible = on;
    if (!on) { this.anim.clear(); this.t = 0; this.endFlash(); }
  }

  /** Tint the lit screen in a status colour; null brings back the stock blue
   *  desktop. A real change of colour flashes the screen once (not under reduced
   *  motion, not while off or asleep). `glow` adds the soft halo (never on low graphics). */
  setStatusColor(color: number | null, opts?: DeskScreenStatusOptions): void {
    const glow = !!opts?.glow;
    const changed = color !== this.statusColor;
    if (!changed && glow === this.wantGlow) return;
    this.statusColor = color;
    this.wantGlow = glow;
    if (this.litRect) this.drawLitRect(color);
    this.drawTint();
    this.drawGlow();
    if (changed && color !== null && this.on && !this.sleeping && !this.reduced) {
      const s = this.screen;
      this.flashLeft = FLASH_DURATION;
      this.flash.clear();
      this.flash.rect(s.x, s.y, s.w, s.h).fill({ color: SCREEN_LIGHT });
      this.flash.alpha = FLASH_ALPHA;
      this.flash.visible = true;
    } else if (color === null) {
      this.endFlash();
    }
  }

  /** Owner asleep: the screen goes off (the map's dark monitor shows) with a small 'z'. */
  setSleeping(sleeping: boolean): void {
    if (sleeping === this.sleeping) return;
    this.sleeping = sleeping;
    this.lit.visible = !sleeping;
    this.glow.visible = !sleeping;
    this.zzz.visible = sleeping;
    if (sleeping) {
      this.anim.clear();
      this.endFlash();
      this.drawZ(this.t);
    } else {
      this.zzz.clear();
    }
  }

  /** Motion and graphics budget (prefers-reduced-motion, the low graphics setting). */
  setMotion(m: DeskScreenMotion): void {
    const low = !!m.lowGraphics;
    const reduced = !!m.reduced || low;
    if (reduced === this.reduced && low === this.lowGraphics) return;
    this.reduced = reduced;
    this.lowGraphics = low;
    if (reduced) this.endFlash();
    this.drawGlow();
    if (this.sleeping) this.drawZ(this.t);
  }

  /** Show the agent's tool on the screen; 'idle' is the plain scrolling lines. */
  setMotif(m: ScreenMotif): void {
    this.motif = m;
  }

  update(dt: number): void {
    if (!this.on) return;
    this.t += dt;
    if (this.flashLeft > 0) {
      this.flashLeft = Math.max(0, this.flashLeft - dt);
      this.flash.alpha = FLASH_ALPHA * (this.flashLeft / FLASH_DURATION);
      if (this.flashLeft === 0) this.endFlash();
    }
    if (this.sleeping) {
      if (!this.reduced) this.drawZ(this.t);
      return;
    }
    const g = this.anim;
    g.clear();
    if (this.motif !== 'idle' && !this.lowGraphics) {
      this.drawMotif(g, this.reduced ? 0.9 : this.t);
      return;
    }
    // The stock screen keeps its pale-blue lines; a status-tinted one uses the light tone.
    const lineColor = this.statusColor === null ? 0xcfe6ff : SCREEN_LIGHT;
    if (this.reduced) {
      // A still screen (reduced motion / low graphics): two resting lines, no cursor blink.
      for (let i = 0; i < 2; i++) {
        g.rect(this.screen.x + 2, this.screen.y + 2 + i * 3, 6 + i * 4, 1).fill({ color: lineColor, alpha: 0.55 });
      }
      return;
    }
    // Two faint "output" lines scrolling up the desktop, wrapping around —
    // the eternal build log — plus a cursor blinking in the lower left.
    for (let i = 0; i < 2; i++) {
      const phase = (this.t * 3.2 + i * (this.screen.h / 2)) % this.screen.h;
      const y = this.screen.y + this.screen.h - 1 - phase;
      const w = 6 + ((i * 7 + Math.floor(this.t / 1.7)) % 9);
      g.rect(this.screen.x + 2, Math.round(y), w, 1).fill({ color: lineColor, alpha: 0.55 });
    }
    if (Math.floor(this.t / 0.53) % 2 === 0) {
      g.rect(this.screen.x + 2, this.screen.y + this.screen.h - 2, 2, 2).fill({ color: 0xffffff, alpha: 0.9 });
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }

  /** One frame of the tool motif at time `t`, on a dark inset so it reads on any status colour. */
  private drawMotif(g: Graphics, t: number): void {
    const s = this.screen;
    const x = Math.round(s.x + 1), y = Math.round(s.y + 1);
    const w = Math.max(6, Math.round(s.w - 2)), h = Math.max(4, Math.round(s.h - 2));
    g.rect(x, y, w, h).fill({ color: 0x141a26, alpha: 0.82 });
    const row = (i: number) => y + 1 + i * 2; // three 1px rows fit a 6px inset
    const rows = Math.max(1, Math.min(3, Math.floor((h - 1) / 2)));
    switch (this.motif) {
      case 'shell': {
        // green output lines growing, newest at the bottom, plus a cursor
        const step = Math.floor(t * 2.5);
        for (let i = 0; i < rows; i++) {
          const len = 3 + ((step + i * 5) % 7) * 2;
          g.rect(x + 1, row(i), Math.min(len, w - 4), 1).fill({ color: 0x7be38a, alpha: 0.9 });
        }
        if (Math.floor(t / 0.5) % 2 === 0) g.rect(x + w - 3, row(rows - 1), 2, 1).fill({ color: 0xe8fff0 });
        break;
      }
      case 'diff': {
        // removed (red) and added (green) lines, the added ones growing
        const grow = (t * 0.8) % 1;
        for (let i = 0; i < rows; i++) {
          const added = i % 2 === 1 || i === rows - 1;
          const len = added ? Math.round(4 + grow * (w - 8)) : 5 + i * 2;
          g.rect(x + 1, row(i), 1, 1).fill({ color: added ? 0x6cd47e : 0xe06c6c });
          g.rect(x + 3, row(i), Math.min(len, w - 4), 1).fill({ color: added ? 0x6cd47e : 0xe06c6c, alpha: 0.8 });
        }
        break;
      }
      case 'scan': {
        // grey text lines with a bright bar sweeping across them
        for (let i = 0; i < rows; i++) g.rect(x + 1, row(i), w - 2 - i * 3, 1).fill({ color: 0x9aa6b8, alpha: 0.6 });
        const bx = x + 1 + Math.round(((t * 0.7) % 1) * (w - 3));
        g.rect(bx, y, 2, h).fill({ color: 0xbfe3ff, alpha: 0.75 });
        break;
      }
      case 'web': {
        // a small globe: a ring with a meridian turning, and a dot orbiting
        const r = Math.max(2, Math.floor(h / 2) - 0.5);
        const cx = x + 2 + r, cy = y + h / 2;
        g.circle(cx, cy, r).stroke({ color: 0x8fd3ff, width: 1, alpha: 0.9 });
        g.rect(cx - r, Math.round(cy), r * 2, 1).fill({ color: 0x8fd3ff, alpha: 0.55 });
        const m = Math.round(Math.sin(t * 2.2) * (r - 1));
        g.rect(Math.round(cx + m), Math.round(cy - r + 1), 1, Math.round(r * 2 - 1)).fill({ color: 0x8fd3ff, alpha: 0.7 });
        for (let i = 0; i < rows; i++) g.rect(cx + r + 3, row(i), Math.max(2, w - r * 2 - 8 - i * 2), 1).fill({ color: 0xcfe6ff, alpha: 0.5 });
        break;
      }
      case 'todo': {
        // a short list; one more box ticks each beat
        const done = Math.floor(t * 0.8) % (rows + 1);
        for (let i = 0; i < rows; i++) {
          const ticked = i < done;
          g.rect(x + 1, row(i), 1, 1).fill({ color: ticked ? 0x6cd47e : 0x9aa6b8 });
          g.rect(x + 3, row(i), Math.min(6 + i * 3, w - 4), 1).fill({ color: ticked ? 0x6cd47e : 0xcfe6ff, alpha: ticked ? 0.55 : 0.7 });
        }
        break;
      }
      case 'mcp': {
        // a plug: two prongs and a cord, the link light blinking
        const cy = Math.round(y + h / 2);
        g.rect(x + 2, cy - 1, 2, 1).fill({ color: 0xd8dde6 });
        g.rect(x + 2, cy + 1, 2, 1).fill({ color: 0xd8dde6 });
        g.rect(x + 4, cy - 1, 2, 3).fill({ color: 0xb7a2e8 });
        g.rect(x + 6, cy, Math.max(2, w - 12), 1).fill({ color: 0xb7a2e8, alpha: 0.7 });
        const on = Math.floor(t / 0.4) % 2 === 0;
        g.rect(x + w - 4, cy - 1, 2, 2).fill({ color: on ? 0x7be38a : 0x3a4656 });
        break;
      }
      case 'think': {
        // three dots breathing one after another
        const cy = Math.round(y + h / 2);
        for (let i = 0; i < 3; i++) {
          const a = 0.35 + 0.65 * Math.max(0, Math.sin(t * 3 - i * 0.9));
          g.rect(x + Math.round(w / 2) - 5 + i * 4, cy, 2, 1).fill({ color: SCREEN_LIGHT, alpha: a });
        }
        break;
      }
      case 'wait': {
        // a slow bar going back and forth: on hold
        const cy = Math.round(y + h / 2);
        const span = w - 8;
        const p = (Math.sin(t * 1.4) + 1) / 2;
        g.rect(x + 2, cy, w - 4, 1).fill({ color: 0x9aa6b8, alpha: 0.35 });
        g.rect(x + 2 + Math.round(p * span), cy, 4, 1).fill({ color: SCREEN_LIGHT, alpha: 0.85 });
        break;
      }
    }
  }

  private endFlash(): void {
    this.flashLeft = 0;
    this.flash.visible = false;
    this.flash.clear();
  }

  /** The drawn lit screen (rect mode): the stock blue when `color` is null, else the status colour. */
  private drawLitRect(color: number | null): void {
    const g = this.litRect;
    if (!g) return;
    const r = this.screen;
    g.clear();
    if (color === null) {
      g.rect(r.x - 1, r.y - 1, r.w + 2, r.h + 2).fill({ color: 0x9cc8ff, alpha: 0.22 });
      g.rect(r.x, r.y, r.w, r.h).fill({ color: 0x2f62a8 });
      g.rect(r.x, r.y, r.w, r.h * 0.4).fill({ color: 0x6a9be0, alpha: 0.5 });
    } else {
      g.rect(r.x - 1, r.y - 1, r.w + 2, r.h + 2).fill({ color, alpha: 0.3 });
      g.rect(r.x, r.y, r.w, r.h).fill({ color });
      g.rect(r.x, r.y, r.w, r.h * 0.4).fill({ color: SCREEN_LIGHT, alpha: 0.25 });
    }
  }

  /** Tile mode: wash the tileset's lit desktop in the status colour. */
  private drawTint(): void {
    this.tint.clear();
    if (this.rectMode || this.statusColor === null) return;
    const s = this.screen;
    this.tint.rect(s.x, s.y, s.w, s.h).fill({ color: this.statusColor, alpha: TINT_ALPHA });
  }

  /** Soft halo: stacked rounded rects whose alphas add up to GLOW_ALPHA over the screen. */
  private drawGlow(): void {
    this.glow.clear();
    if (!this.wantGlow || this.statusColor === null || this.lowGraphics) return;
    const s = this.screen;
    const step = GLOW_ALPHA / GLOW_STEPS;
    for (let i = GLOW_STEPS; i >= 1; i--) {
      const e = (GLOW_REACH * i) / GLOW_STEPS;
      this.glow.roundRect(s.x - e, s.y - e, s.w + e * 2, s.h + e * 2, e).fill({ color: this.statusColor, alpha: step });
    }
  }

  /** A pixel 'z' (5×5) at the screen's upper right, bobbing gently unless motion is reduced. */
  private drawZ(t: number): void {
    const g = this.zzz;
    g.clear();
    const s = this.screen;
    const bob = this.reduced ? 0 : Math.round(Math.sin(t * 2));
    const x = Math.round(s.x + s.w - 7);
    const y = Math.round(s.y - 4 + bob);
    const c = { color: SCREEN_LIGHT, alpha: 0.9 };
    g.rect(x, y, 5, 1).fill(c);
    g.rect(x + 3, y + 1, 1, 1).fill(c);
    g.rect(x + 2, y + 2, 1, 1).fill(c);
    g.rect(x + 1, y + 3, 1, 1).fill(c);
    g.rect(x, y + 4, 5, 1).fill(c);
  }
}
