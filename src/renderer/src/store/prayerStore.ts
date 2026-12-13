/**
 * THE LIVE PRAYER in this window (spec 2026-12-10-office-prayer-design.md).
 *
 * `begin` turns main's `prayer:start` into a timeline (scene/office/prayerPlan.ts); the floor
 * (prayerFloor.ts) fills `rows` once it knows who is on the floor, and the mosque overlay and the banner
 * read the same state. A second start while one runs is ignored. Never touches agents.
 */
import { create } from 'zustand';
import type { PrayerStart } from '@shared/prayerConfig';
import { buildTimeline, type Rows, type Timeline } from '@/scene/office/prayerPlan';

export interface LivePrayer {
  start: PrayerStart;
  /** Date.now() when this window began it: elapsed = now - startedAt. */
  startedAt: number;
  timeline: Timeline;
  rows: Rows | null;
}

interface PrayerState {
  current: LivePrayer | null;
  begin: (start: PrayerStart, adhanMs: number | null) => void;
  end: () => void;
  /** The adhan's real length, once its audio loaded (primary window). */
  setAdhanMs: (ms: number) => void;
  setRows: (rows: Rows) => void;
}

export const usePrayerStore = create<PrayerState>((set, get) => ({
  current: null,
  begin: (start, adhanMs) => {
    if (get().current) return;
    set({ current: { start, startedAt: Date.now(), timeline: buildTimeline(start, adhanMs), rows: null } });
  },
  end: () => set({ current: null }),
  setAdhanMs: (ms) => {
    const cur = get().current;
    if (!cur || !cur.start.adhan || !(ms > 0)) return;
    set({ current: { ...cur, timeline: buildTimeline(cur.start, ms) } });
  },
  setRows: (rows) => {
    const cur = get().current;
    if (cur) set({ current: { ...cur, rows } });
  }
}));
