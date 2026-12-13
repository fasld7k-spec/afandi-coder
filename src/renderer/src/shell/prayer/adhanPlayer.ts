/**
 * THE ADHAN PLAYER (spec 2026-12-10-office-prayer-design.md, "The adhan player").
 *
 * Plays one adhan at a time: a second `prayer:adhan` while one sounds is ignored. Fajr has its own
 * recording (Sheikh Hamed, Mahmoudeya mosque); the other prayers use the main one (Sheikh Mohamed,
 * Gamaliya). The files are played unedited (their licence forbids sharing edited copies); in case a
 * recording's last phrase is clipped, the volume ramps to silence over its last 300 ms.
 *
 * The core is free of the DOM and Vite: Audio, the sources and the volume are injected
 * (test/prayer-player.test.cjs). shell/prayer/startPrayer.ts wires it to the app.
 */
import type { PrayerStart } from '@shared/prayerConfig';
import type { PrayerName } from '@shared/prayerTimes';

export type RecordingSlot = 'fajr' | 'main';

export const FADE_S = 0.3;

export function pickRecording(prayer: PrayerName, hasFajr: boolean): RecordingSlot {
  return prayer === 'fajr' && hasFajr ? 'fajr' : 'main';
}

/** The volume at `t` seconds of a `duration`-second recording: `base` until the last 300 ms, then down to 0. */
export function fadeVolume(base: number, t: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return base;
  const left = duration - t;
  if (left >= FADE_S) return base;
  if (left <= 0) return 0;
  return base * (left / FADE_S);
}

export interface AudioLike {
  src: string;
  volume: number;
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  onended: (() => void) | null;
  onloadedmetadata: (() => void) | null;
  ontimeupdate: (() => void) | null;
  play(): Promise<void>;
  pause(): void;
}

export interface AdhanPlayerDeps {
  makeAudio(src: string): AudioLike;
  /** A playable URL for the slot (a bundled asset or a blob of the owner's file), or null. */
  source(slot: RecordingSlot): Promise<string | null>;
  volume(): number;
  /** Whether a Fajr recording exists (bundled or chosen). */
  hasFajr: boolean;
  /** The recording's real length once known, so the floor's adhan stage matches it. */
  onLength(ms: number): void;
  /** Called when a source is no longer needed (revoke a blob URL). */
  release?(src: string): void;
  /** Wall clock (ms): a recording that resumes long after its time (the PC slept mid-adhan) is stopped. */
  now?(): number;
}

export interface AdhanPlayer {
  play(start: PrayerStart): Promise<boolean>;
  stop(): void;
  playing(): boolean;
}

export function createAdhanPlayer(deps: AdhanPlayerDeps): AdhanPlayer {
  let current: AudioLike | null = null;
  let loading = false;
  const done = (a: AudioLike): void => {
    if (current === a) current = null;
    deps.release?.(a.src);
  };
  return {
    async play(start) {
      if (loading || (current && !current.paused && !current.ended)) return false;
      loading = true;
      try {
        const src = await deps.source(pickRecording(start.prayer, deps.hasFajr));
        if (!src) return false;
        const a = deps.makeAudio(src);
        const base = Math.min(1, Math.max(0, deps.volume()));
        a.volume = base;
        a.onloadedmetadata = () => { if (Number.isFinite(a.duration) && a.duration > 0) deps.onLength(Math.round(a.duration * 1000)); };
        const began = deps.now?.() ?? 0;
        a.ontimeupdate = () => {
          const lengthMs = Number.isFinite(a.duration) && a.duration > 0 ? a.duration * 1000 : 10 * 60_000;
          if (deps.now && deps.now() - began > lengthMs + 5_000) { a.pause(); done(a); return; }
          a.volume = fadeVolume(base, a.currentTime, a.duration);
        };
        a.onended = () => done(a);
        current = a;
        try { await a.play(); } catch { done(a); return false; }
        return true;
      } finally {
        loading = false;
      }
    },
    stop() {
      const a = current;
      if (!a) return;
      a.pause();
      done(a);
    },
    playing() {
      return !!current && !current.paused && !current.ended;
    }
  };
}
