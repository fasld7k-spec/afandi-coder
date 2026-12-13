/**
 * WHERE PRAYER HAPPENS ON THE MAP (spec 2026-12-10-office-prayer-design.md, "The musalla on the floor").
 *
 * Reads the musalla from office.tmj: zone `musalla` and the spawn points `musalla-imam`, `musalla-minbar`,
 * `musalla-door`, `musalla-men-<n>`, `musalla-women-<n>` (n = fill order, the middle first) and `wudu-<n>`.
 * tools/office-art/add_musalla.py put them there. The rows face right (the qibla from Cairo is south-east).
 *
 * Pure: the floor, the build check and test/prayer-map.test.cjs read the map through it.
 */
import type { Tile } from './prayerPlan';

export interface PrayerLayout {
  imam: Tile;
  minbar: Tile;
  door: Tile;
  men: Tile[];
  women: Tile[];
  wudu: Tile[];
  zone: { x: number; y: number; w: number; h: number };
  facing: 'right';
}

interface MapLike {
  tilewidth?: number;
  layers: Array<{ name: string; type?: string; objects?: Array<{ name: string; x: number; y: number; width?: number; height?: number }> }>;
}

function numbered(points: Map<string, Tile>, prefix: string): Tile[] {
  return [...points.entries()]
    .filter(([n]) => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length)))
    .sort((a, b) => Number(a[0].slice(prefix.length)) - Number(b[0].slice(prefix.length)))
    .map(([, t]) => t);
}

/** The musalla's places, or null when the map has none. */
export function readPrayerLayout(map: MapLike): PrayerLayout | null {
  const ts = map.tilewidth || 16;
  const points = new Map<string, Tile>();
  for (const o of map.layers.find((l) => l.name === 'spawn-points')?.objects ?? []) {
    points.set(o.name, { x: Math.round(o.x / ts), y: Math.round(o.y / ts) });
  }
  const z = map.layers.find((l) => l.name === 'zones')?.objects?.find((o) => o.name === 'musalla');
  const imam = points.get('musalla-imam');
  const minbar = points.get('musalla-minbar');
  const door = points.get('musalla-door');
  if (!z || !imam || !minbar || !door) return null;
  const men = numbered(points, 'musalla-men-');
  const women = numbered(points, 'musalla-women-');
  if (men.length === 0) return null;
  return {
    imam, minbar, door, men, women,
    wudu: numbered(points, 'wudu-'),
    zone: { x: Math.round(z.x / ts), y: Math.round(z.y / ts), w: Math.round((z.width ?? 0) / ts), h: Math.round((z.height ?? 0) / ts) },
    facing: 'right'
  };
}
