// The manager's wall: a small status board in the manager's office, one tile
// per agent in that agent's status colour. Pure layout; OfficeFloor draws it.
// test/boss-wall.test.cjs pins it.

/** One agent as the wall needs it. */
export interface WallAgent { id: string; isGod?: boolean; status: string }

export interface WallTile { id: string; x: number; y: number; size: number; status: string }

export const WALL_TILE = 3;
export const WALL_GAP = 1;
export const WALL_COLS = 6;

/** One tile per agent except the manager, in roster order, filling rows of
 *  `cols` left to right. x/y are local to the panel's inner top-left. */
export function bossWall(agents: readonly WallAgent[], cols = WALL_COLS): WallTile[] {
  const n = Math.max(1, Math.floor(cols));
  const out: WallTile[] = [];
  for (const a of agents) {
    if (a.isGod) continue;
    const i = out.length;
    out.push({
      id: a.id,
      x: (i % n) * (WALL_TILE + WALL_GAP),
      y: Math.floor(i / n) * (WALL_TILE + WALL_GAP),
      size: WALL_TILE,
      status: a.status
    });
  }
  return out;
}

/** The panel's inner size for a wall of `count` tiles. */
export function wallSize(count: number, cols = WALL_COLS): { w: number; h: number } {
  const n = Math.max(1, Math.floor(cols));
  const c = Math.min(Math.max(count, 1), n);
  const r = Math.max(1, Math.ceil(count / n));
  return { w: c * (WALL_TILE + WALL_GAP) - WALL_GAP, h: r * (WALL_TILE + WALL_GAP) - WALL_GAP };
}

/** Who sits in the manager's chair after the manager changes. Seat 0 is the
 *  manager's. `holder`: whether someone holds seat 0 now (the old manager).
 *  `newGodSeat`: the new manager's current seat (null: none), or undefined when
 *  the new manager is not on the floor yet (it claims seat 0 when it arrives).
 *  The old manager takes the first free seat from 1 up, which may be the one
 *  the new manager just left. */
export function planManagerSwap(
  claimed: Iterable<number>,
  seatCount: number,
  holder: boolean,
  newGodSeat: number | null | undefined
): { claims: number[]; holderSeat: number | null; newGodSeat: number | null } {
  const set = new Set(claimed);
  if (holder) set.delete(0);
  if (newGodSeat != null && newGodSeat !== 0) set.delete(newGodSeat);
  let holderSeat: number | null = null;
  if (holder) {
    for (let i = 1; i < seatCount; i++) {
      if (!set.has(i)) { set.add(i); holderSeat = i; break; }
    }
  }
  const present = newGodSeat !== undefined;
  if (present) set.add(0);
  return { claims: [...set].sort((a, b) => a - b), holderSeat, newGodSeat: present ? 0 : null };
}
