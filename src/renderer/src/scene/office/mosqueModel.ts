/**
 * THE MOSQUE SCENE'S PLACES (components/MosqueScene.tsx, assets/office/mosque.json from build_mosque.py).
 *
 * The overlay shows the same congregation as the floor: each worshipper's floor tile (prayerPlan.Rows, laid out
 * by prayerLayout) maps to the place with the same index in the mosque picture: the imam to the mihrab (the
 * minbar during the khutbah), the n-th men's tile to the n-th men's place, the women's likewise. Pure.
 */
import type { Rows, Tile } from './prayerPlan';
import type { PrayerLayout } from './prayerLayout';

export interface MosqueMeta {
  w: number;
  h: number;
  imam: [number, number];
  minbar: [number, number];
  men: Array<[number, number]>;
  women: Array<[number, number]>;
  pxPerMetre: number;
}

const same = (a: Tile, b: Tile): boolean => a.x === b.x && a.y === b.y;

export function mosquePlaces(rows: Rows, layout: PrayerLayout, meta: MosqueMeta, khutbah: boolean): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  for (const [id, tile] of rows.seat) {
    if (id === rows.imamId) {
      const [x, y] = khutbah ? meta.minbar : meta.imam;
      out.set(id, { x, y });
      continue;
    }
    const m = layout.men.findIndex((t) => same(t, tile));
    const w = layout.women.findIndex((t) => same(t, tile));
    const place = m >= 0 ? meta.men[m] : w >= 0 ? meta.women[w] : undefined;
    if (place) out.set(id, { x: place[0], y: place[1] });
  }
  return out;
}
