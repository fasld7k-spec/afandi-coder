/**
 * THE PRAYER ON ONE FLOOR (spec 2026-12-10-office-prayer-design.md, "The prayer on the floor").
 *
 * Reads the live prayer (store/prayerStore.ts) and moves avatars only: during the adhan the floor goes quiet
 * (OfficeFloor stops errands, café breaks, cheers and the boss's walk); then everyone on the floor walks to the
 * musalla, about half by the wudu taps first; the imam (Eng. Sayed) leads from the mihrab, after Friday's
 * khutbah at the minbar; poses follow the timeline (prayerPlan.ts); at the end everyone is let go and the floor
 * sends them back to their desks. Ghosts and agents waiting for the owner pray too (owner, 2026-12-10).
 *
 * It never writes an agent: status, prompts, mail and turns are untouched. test/prayer-floor.test.cjs.
 */
import type { AvatarRecipe } from '@shared/avatars';
import type { Direction } from './CharacterSprite';
import type { PrayerLayout } from './prayerLayout';
import { usePrayerStore } from '@/store/prayerStore';
import { assignRows, joinLate, leaveRows, poseAt, stageAt, type Pose, type PrayerSlots, type Tile, type Worshipper } from './prayerPlan';

/** What prayerFloor needs of a Character. */
export interface PrayerCharacter {
  prayAt(tile: Tile, dir: Direction, onArrive?: () => void): void;
  setPrayerPose(pose: Pose | null, scarf: boolean): void;
  endPrayer(): void;
  isPraying(): boolean;
  faceDirection(dir: Direction): void;
  setThoughtsMuted(muted: boolean): void;
}

interface AgentLike { id: string; character: string; isGod?: boolean }

export interface PrayerFloorDeps {
  layout: PrayerLayout;
  agents(): readonly AgentLike[];
  runtime(id: string): { character: PrayerCharacter } | undefined;
  recipeOf(character: string): AvatarRecipe | null;
  now(): number;
  random(): number;
  /** The prayer takes this avatar: the floor stops its café break, errand or coffee run first. */
  onHold?(id: string): void;
  /** The prayer let this avatar go: the floor puts it back where its status says (desk, roaming, door). */
  onRelease(id: string): void;
}

export interface PrayerFloor {
  /** The floor is in a prayer (adhan to the end): no errands, café, cheers, boss walk or voice lines. */
  quiet(): boolean;
  /** prayerFloor places this avatar now; the floor's own refresh leaves it alone. */
  holds(agentId: string): boolean;
  update(dt: number): void;
  destroy(): void;
}

type Phase = 'toWudu' | 'wudu' | 'toSeat' | 'seated';
/** `until`: when the wudu pause ends (ms, deps.now clock). */
interface Held { phase: Phase; until: number; seat: Tile; dir: Direction }

const WUDU_MS = 4_000;

/** The status mark a held avatar keeps showing (the owner must still see who needs him). */
export function prayerGlyph(status: string): 'none' | 'blocked' | 'success' | 'compacting' {
  return status === 'blocked' ? 'blocked' : status === 'success' ? 'success' : status === 'compacting' ? 'compacting' : 'none';
}

export function createPrayerFloor(deps: PrayerFloorDeps): PrayerFloor {
  const held = new Map<string, Held>();
  let startedAt: number | null = null;
  let released = false;
  let wuduTurn = 0;
  let imamAt: 'minbar' | 'mihrab' | null = null;
  const slots: PrayerSlots = { imam: deps.layout.imam, men: deps.layout.men, women: deps.layout.women };

  const char = (id: string): PrayerCharacter | undefined => deps.runtime(id)?.character;

  const worshipper = (a: AgentLike, order: number): Worshipper =>
    ({ id: a.id, character: a.character, recipe: deps.recipeOf(a.character), isGod: !!a.isGod, order });

  const releaseAll = (): void => {
    for (const id of held.keys()) {
      const c = char(id);
      if (c) { c.endPrayer(); c.setThoughtsMuted(false); }
      deps.onRelease(id);
    }
    held.clear();
  };

  const goTo = (id: string, h: Held): void => {
    const c = char(id);
    if (!c) return;
    h.phase = 'toSeat';
    c.prayAt(h.seat, h.dir, () => { h.phase = 'seated'; });
  };

  const hold = (id: string, seat: Tile, dir: Direction, viaWudu: boolean): void => {
    const c = char(id);
    if (!c) return;
    deps.onHold?.(id);
    const h: Held = { phase: 'toSeat', until: 0, seat, dir };
    held.set(id, h);
    c.setThoughtsMuted(true);
    const wudu = deps.layout.wudu;
    if (viaWudu && wudu.length) {
      h.phase = 'toWudu';
      const tap = wudu[wuduTurn++ % wudu.length];
      c.prayAt(tap, 'down', () => { h.phase = 'wudu'; h.until = deps.now() + WUDU_MS; });
    } else {
      goTo(id, h);
    }
  };

  return {
    quiet() {
      const cur = usePrayerStore.getState().current;
      return !!cur && stageAt(cur.timeline, deps.now() - cur.startedAt) !== 'done';
    },
    holds(id) { return held.has(id); },
    update(_dt) {
      const store = usePrayerStore.getState();
      const cur = store.current;
      if (!cur) { if (held.size) releaseAll(); startedAt = null; return; }
      if (cur.startedAt !== startedAt) {
        if (held.size) releaseAll();
        startedAt = cur.startedAt; released = false; wuduTurn = 0; imamAt = null;
      }
      const tl = cur.timeline;
      const elapsed = deps.now() - cur.startedAt;
      const stage = stageAt(tl, elapsed);
      if (stage === 'adhan') return;
      if (stage === 'returning' || stage === 'done') {
        if (!released) { releaseAll(); released = true; }
        return;
      }

      const agents = deps.agents().filter((a) => !!deps.runtime(a.id));
      let rows = cur.rows;
      if (!rows) {
        rows = assignRows(agents.map(worshipper), slots);
        store.setRows(rows);
      }
      const khutbah = stage === 'khutbah' || (stage === 'going' && tl.khutbahMs > 0);
      // Everyone seated gets held once; late joiners are fitted in; those who left free their place.
      const present = new Set(agents.map((a) => a.id));
      for (const id of [...held.keys()]) {
        if (present.has(id)) continue;
        // Gone from the floor (archived), or pulled into a real meeting: free the place, and if the avatar is
        // still there let the floor put it where its status (or the meeting) says.
        held.delete(id);
        leaveRows(rows, id);
        const c = char(id);
        if (c) { c.endPrayer(); c.setThoughtsMuted(false); deps.onRelease(id); }
      }
      for (const id of [...rows.seat.keys()]) if (!present.has(id)) leaveRows(rows, id);
      agents.forEach((a, i) => {
        if (held.has(a.id)) return;
        let seat = rows!.seat.get(a.id) ?? null;
        if (!seat) seat = joinLate(rows!, slots, worshipper(a, i), elapsed, tl);
        if (!seat) return;
        const isImam = a.id === rows!.imamId;
        if (isImam) {
          imamAt = khutbah ? 'minbar' : 'mihrab';
          hold(a.id, khutbah ? deps.layout.minbar : seat, khutbah ? 'down' : 'right', false);
        } else {
          hold(a.id, seat, 'right', stage === 'going' && deps.random() < 0.5);
        }
      });
      // The imam moves from the minbar to the mihrab when the khutbah ends.
      const imamId = rows.imamId;
      if (imamId && imamAt === 'minbar' && stage === 'praying') {
        const h = held.get(imamId);
        if (h) { imamAt = 'mihrab'; h.seat = deps.layout.imam; h.dir = 'right'; char(imamId)?.setPrayerPose(null, false); goTo(imamId, h); }
      }
      for (const [id, h] of held) {
        const c = char(id);
        if (!c) continue;
        if (h.phase === 'wudu') {
          if (deps.now() >= h.until || elapsed >= tl.adhanMs + tl.goingMs + tl.khutbahMs) goTo(id, h);
          continue;
        }
        if (h.phase !== 'seated') continue;
        const scarf = rows.women.has(id);
        if (id === imamId && imamAt === 'minbar') { c.setPrayerPose(null, false); continue; }
        if (stage === 'going') c.setPrayerPose('qiyam', scarf);
        else c.setPrayerPose(poseAt(tl, elapsed, id !== imamId) ?? 'qiyam', scarf);
      }
    },
    destroy() { releaseAll(); }
  };
}
