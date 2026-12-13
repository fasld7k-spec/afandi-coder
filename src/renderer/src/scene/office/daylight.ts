// Daylight from the real clock: how dark the office is, how warm the light,
// where the shadows fall and whether the lamps are on. Pure: the same minute
// always gives the same answer. OfficeFloor applies it once a minute
// (TiledMapRenderer.setDaylight, Character.setShadow / setAmbient), and
// test/daylight.test.cjs pins it.
//
// Type-only import, so the test loader needs nothing else.
import type { McTheme } from '../../design/tokens';

export type DayPhase = 'day' | 'dusk' | 'night';

export interface Daylight {
  /** How dark the room is, 0 (noon) .. MAX_DARK (night). */
  dark: number;
  /** 0 neutral .. 1 the orange of sunrise and sunset. */
  warmth: number;
  /** Where shadows fall on screen (x: -1 west .. 1 east, y: up is negative). Zero at night. */
  sunDir: { x: number; y: number };
  /** Shadow stretch: 1 at noon, longer near sunrise and sunset, 1 again at night. */
  shadowLen: number;
  /** Shadow strength under a character. */
  shadowAlpha: number;
  /** 0 off .. 1 on: the lamps come on as the sun goes. */
  lampsOn: number;
  phase: DayPhase;
}

/** The darkest the office ever gets: bubbles and chips must stay readable. */
export const MAX_DARK = 0.55;
/** The dark theme leans the room a little darker, as the old 6 % night tint did. */
export const THEME_NUDGE = 0.06;
/** A character's contact shadow at noon. */
export const NOON_SHADOW_ALPHA = 0.22;

/** 'clock' follows the real time; 'day' keeps the old, evenly lit office. */
export type DaylightMode = 'clock' | 'day';

/** The setting (config floorDaylight) or the layout's default: mission follows
 *  the clock, classic stays as it always looked. */
export function daylightMode(v: unknown, layout: 'mission' | 'classic'): DaylightMode {
  if (v === 'clock' || v === 'day') return v;
  return layout === 'mission' ? 'clock' : 'day';
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** Local hours as a fraction, 0 .. 24. */
export function hourOf(d: Date): number {
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
}

/** A simple sun: 1 at noon, 0 at 6:00 and 18:00, -1 at midnight. */
export function sunElevation(hour: number): number {
  return -Math.cos((2 * Math.PI * hour) / 24);
}

/** The light at a moment (a Date, or local hours 0..24). */
export function daylight(at: Date | number, theme: McTheme = 'light'): Daylight {
  const hour = typeof at === 'number' ? ((at % 24) + 24) % 24 : hourOf(at);
  const elev = sunElevation(hour);
  const sunUp = smoothstep(-0.1, 0.2, elev);
  const night = 1 - smoothstep(-0.3, 0.15, elev);
  let dark = MAX_DARK * night;
  if (theme === 'dark') dark = Math.min(MAX_DARK, dark + THEME_NUDGE);
  const warmth = smoothstep(0, 1, 1 - Math.abs(elev) / 0.3);
  // Morning sun in the east throws shadows west (left), evening ones east.
  const az = Math.sin((Math.PI * (hour - 12)) / 12);
  const high = clamp01(elev);
  const shadowLen = 1 + 1.4 * (1 - high) * sunUp;
  const shadowAlpha = NOON_SHADOW_ALPHA * (sunUp * (1 - 0.35 * (1 - high)) + (1 - sunUp) * 0.7);
  const lampsOn = 1 - smoothstep(-0.15, 0.1, elev);
  const phase: DayPhase = elev > 0.2 ? 'day' : elev > -0.2 ? 'dusk' : 'night';
  return {
    dark,
    warmth,
    // `|| 0` keeps a clean 0 at night, never -0.
    sunDir: { x: az * sunUp || 0, y: -0.35 * sunUp || 0 },
    shadowLen,
    shadowAlpha,
    lampsOn,
    phase
  };
}

/** The evenly lit office of before (setting 'day'): no darkness, noon shadows. */
export const PLAIN_DAY: Daylight = daylight(12, 'light');

/** Night blue and sunset amber for the darkness layer. */
export const NIGHT_BLUE = 0x3a4a7a;
export const DUSK_AMBER = 0xc98a5c;

function mix(a: number, b: number, t: number): number {
  const k = clamp01(t);
  const ch = (s: number) => Math.round(((a >> s) & 255) + ((((b >> s) & 255) - ((a >> s) & 255)) * k));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** The colour of the multiply layer: night blue, warmer near sunset. */
export function tintColor(d: Daylight): number {
  return mix(NIGHT_BLUE, DUSK_AMBER, d.warmth);
}

/** What the multiply layer does to anything under it, as one tint: things
 *  drawn above it (characters, wall props) take this so they match the room. */
export function ambientTint(d: Daylight): number {
  return mix(0xffffff, tintColor(d), d.dark);
}

/** A character's contact shadow: offset and stretch along the sun, and its alpha. */
export interface ShadowPose { dx: number; dy: number; sx: number; alpha: number }

export function shadowPose(d: Daylight): ShadowPose {
  return {
    dx: Math.round(d.sunDir.x * 2.5 * d.shadowLen * 10) / 10 || 0,
    dy: Math.round(d.sunDir.y * 1.5 * 10) / 10 || 0,
    sx: Math.round(d.shadowLen * 100) / 100,
    alpha: Math.round(d.shadowAlpha * 1000) / 1000
  };
}

/** Desk screen light on the floor: faint by day, stronger in the dark. */
export function spillAlpha(dark: number): number {
  return 0.1 + 0.25 * clamp01(dark / MAX_DARK);
}

/** A key that changes only when the look changes (two decimals). */
export function daylightKey(d: Daylight): string {
  const r = (x: number) => Math.round(x * 100);
  return `${r(d.dark)}:${r(d.warmth)}:${r(d.sunDir.x)}:${r(d.shadowLen)}:${r(d.shadowAlpha)}`;
}
