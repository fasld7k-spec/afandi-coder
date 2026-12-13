/**
 * THE PRAYER AS A TIMELINE (spec 2026-12-10-office-prayer-design.md, "The prayer on the floor").
 *
 * A prayer start (main's `prayer:start`) becomes a fixed timeline: the adhan, the walk to the musalla,
 * Friday's khutbah, the rak'ahs pose by pose, the walk back. Both the floor (prayerFloor.ts) and the
 * mosque overlay read poses from it, so the two always show the same moment. Rows: who stands where,
 * the imam, the women's rows, a late joiner, one who leaves.
 *
 * Pure (no Pixi, no React): test/prayer-plan.test.cjs pins it. It only reads; it never touches an agent.
 */
import { GARMENTS_MEN, GARMENTS_WOMEN, type AvatarRecipe } from '@shared/avatars';
import type { PrayerStart } from '@shared/prayerConfig';

export interface Tile { x: number; y: number }

export type Stage = 'adhan' | 'going' | 'khutbah' | 'praying' | 'returning' | 'done';
export type Pose = 'qiyam' | 'ruku' | 'sujud' | 'jalsa' | 'salamR' | 'salamL';

export interface Segment { pose: Pose; startMs: number; endMs: number }

export interface Timeline {
  adhanMs: number;
  goingMs: number;
  khutbahMs: number;
  /** From the prayer's start (ms after `begin`), contiguous, covering the praying stage. */
  segments: Segment[];
  prayerMs: number;
  /** When the last rak'ah's standing begins: no one joins after it. */
  lastRakahStartMs: number;
  returningMs: number;
  totalMs: number;
}

export const SILENT_ADHAN_MS = 90_000;
export const GOING_MS = 25_000;
export const RETURNING_MS = 25_000;
export const KHUTBAH_MS = 45_000;
export const FOLLOW_LAG_MS = 300;

/** One rak'ah: standing, bowing, rising, prostration, sitting, prostration (19 s). */
const RAKAH: ReadonlyArray<readonly [Pose, number]> = [
  ['qiyam', 6000], ['ruku', 3000], ['qiyam', 2000], ['sujud', 3000], ['jalsa', 2000], ['sujud', 3000]
];
const MIDDLE_TASHAHHUD_MS = 6000;
const FINAL_TASHAHHUD_MS = 8000;
const SALAM_MS = 1500;

export function buildTimeline(start: PrayerStart, adhanMs: number | null): Timeline {
  const adhan = start.adhan && adhanMs !== null && adhanMs > 0 ? adhanMs : SILENT_ADHAN_MS;
  const khutbahMs = start.khutbah ? KHUTBAH_MS : 0;
  const segments: Segment[] = [];
  let t = adhan + GOING_MS + khutbahMs;
  const push = (pose: Pose, ms: number): void => { segments.push({ pose, startMs: t, endMs: t + ms }); t += ms; };
  let lastRakahStartMs = t;
  const rakaat = Math.max(1, Math.round(start.rakaat));
  for (let r = 1; r <= rakaat; r++) {
    if (r === rakaat) lastRakahStartMs = t;
    for (const [pose, ms] of RAKAH) push(pose, ms);
    if (r === 2 && rakaat > 2) push('jalsa', MIDDLE_TASHAHHUD_MS);
  }
  push('jalsa', FINAL_TASHAHHUD_MS);
  push('salamR', SALAM_MS);
  push('salamL', SALAM_MS);
  const prayerStart = adhan + GOING_MS + khutbahMs;
  const prayerMs = t - prayerStart;
  return {
    adhanMs: adhan, goingMs: GOING_MS, khutbahMs, segments, prayerMs, lastRakahStartMs,
    returningMs: RETURNING_MS, totalMs: prayerStart + prayerMs + RETURNING_MS
  };
}

export function stageAt(tl: Timeline, elapsedMs: number): Stage {
  let t = tl.adhanMs;
  if (elapsedMs < t) return 'adhan';
  if (elapsedMs < (t += tl.goingMs)) return 'going';
  if (elapsedMs < (t += tl.khutbahMs)) return 'khutbah';
  if (elapsedMs < (t += tl.prayerMs)) return 'praying';
  if (elapsedMs < (t += tl.returningMs)) return 'returning';
  return 'done';
}

/** The pose at a moment: the imam's, or a follower's 300 ms behind. Null outside the khutbah and prayer. */
export function poseAt(tl: Timeline, elapsedMs: number, follower: boolean): Pose | null {
  const prayerStart = tl.adhanMs + tl.goingMs + tl.khutbahMs;
  const prayerEnd = prayerStart + tl.prayerMs;
  if (tl.khutbahMs > 0 && elapsedMs >= prayerStart - tl.khutbahMs && elapsedMs < prayerStart) return follower ? 'jalsa' : 'qiyam';
  const t = follower ? elapsedMs - FOLLOW_LAG_MS : elapsedMs;
  if (elapsedMs < prayerStart || t >= prayerEnd) return null;
  if (t < prayerStart) return 'qiyam'; // a follower still standing for the opening takbir
  for (const s of tl.segments) if (t >= s.startMs && t < s.endMs) return s.pose;
  return null;
}

export interface Worshipper {
  id: string;
  character: string;
  recipe: AvatarRecipe | Pick<AvatarRecipe, 'cloth'> | null;
  isGod: boolean;
  /** Hire order: lower is longer-serving. */
  order: number;
}

export interface PrayerSlots { imam: Tile; men: Tile[]; women: Tile[] }

export interface Rows {
  imamId: string | null;
  seat: Map<string, Tile>;
  /** Who prays in the women's rows (so a late joiner or a leaver keeps the lists right). */
  women: Set<string>;
}

const BUILTIN_WOMEN = new Set(['pam', 'angela', 'phyllis', 'kelly', 'meredith']);
const MEN_GARMENTS = new Set<string>(GARMENTS_MEN);
const WOMEN_ONLY = new Set<string>(GARMENTS_WOMEN.filter((g) => !MEN_GARMENTS.has(g)));

/** Built-in women by name; any other avatar by a garment only the women's catalogue has. */
export function praysWithWomen(character: string, recipe: Worshipper['recipe']): boolean {
  if (BUILTIN_WOMEN.has(character)) return true;
  return !!recipe && WOMEN_ONLY.has(String(recipe.cloth));
}

const key = (t: Tile): string => `${t.x},${t.y}`;

function freeTile(rows: Rows, list: Tile[], fromBack: boolean): Tile | null {
  const taken = new Set([...rows.seat.values()].map(key));
  const order = fromBack ? [...list].reverse() : list;
  return order.find((t) => !taken.has(key(t))) ?? null;
}

/** Everyone given gets a place: the imam in front, men front to back, women in their rows; overflow
 *  wraps into the other list's spare tiles (from the back); with no tile left, no seat. */
export function assignRows(people: Worshipper[], slots: PrayerSlots): Rows {
  const sorted = [...people].sort((a, b) => a.order - b.order);
  const women = new Set(sorted.filter((p) => praysWithWomen(p.character, p.recipe)).map((p) => p.id));
  const men = sorted.filter((p) => !women.has(p.id));
  const imam = men.find((p) => p.isGod) ?? men[0] ?? null;
  const rows: Rows = { imamId: imam?.id ?? null, seat: new Map(), women };
  if (imam) rows.seat.set(imam.id, slots.imam);
  for (const p of sorted) {
    if (p === imam) continue;
    const own = women.has(p.id) ? slots.women : slots.men;
    const other = women.has(p.id) ? slots.men : slots.women;
    const tile = freeTile(rows, own, false) ?? freeTile(rows, other, true);
    if (tile) rows.seat.set(p.id, tile);
  }
  return rows;
}

/** Someone who arrives during the prayer: the last free tile of their rows, before the last rak'ah. */
export function joinLate(rows: Rows, slots: PrayerSlots, person: Worshipper, elapsedMs: number, tl: Timeline): Tile | null {
  if (rows.seat.has(person.id)) return rows.seat.get(person.id)!;
  if (elapsedMs >= tl.lastRakahStartMs) return null;
  const isWoman = praysWithWomen(person.character, person.recipe);
  const tile = freeTile(rows, isWoman ? slots.women : slots.men, true) ?? freeTile(rows, isWoman ? slots.men : slots.women, true);
  if (!tile) return null;
  rows.seat.set(person.id, tile);
  if (isWoman) rows.women.add(person.id);
  return tile;
}

/** Someone who left the floor (archived, gone): their tile is free again. */
export function leaveRows(rows: Rows, id: string): void {
  rows.seat.delete(id);
  rows.women.delete(id);
  if (rows.imamId === id) rows.imamId = null;
}
