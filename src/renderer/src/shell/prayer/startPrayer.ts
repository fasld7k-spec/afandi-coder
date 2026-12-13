/**
 * THE PRAYER, WIRED TO THE APP (spec 2026-12-10-office-prayer-design.md).
 *
 * Mounted once per window (App.tsx): a `prayer:start` from main begins the live prayer in this window's
 * store, whatever view is open, so the banner and the mosque overlay work everywhere; the floor reads the
 * same store. A `prayer:adhan` (sent to the primary window only) plays the recording. The store ends
 * itself when the timeline is over.
 *
 * The bundled recordings' lengths are known, so every window times the adhan stage the same way, even
 * those that do not play it.
 */
import gamaliyaUrl from '@/assets/sounds/gamaliya-sheikh-mohamed.mp3?url';
import fajrUrl from '@/assets/sounds/mahmoudeya-sheikh-hamed-fajr.mp3?url';
import type { CleanPrayerConfig, PrayerStart } from '@shared/prayerConfig';
import type { PrayerName } from '@shared/prayerTimes';
import { usePrayerStore } from '@/store/prayerStore';
import { createAdhanPlayer, pickRecording, type AdhanPlayer, type AudioLike, type RecordingSlot } from './adhanPlayer';

/** ffprobe of the bundled files (122.008 s and 195.199 s). */
const BUNDLED_MS: Record<RecordingSlot, number> = { main: 122_008, fajr: 195_199 };
const BUNDLED_URL: Record<RecordingSlot, string> = { main: gamaliyaUrl, fajr: fajrUrl };

let config: CleanPrayerConfig | null = null;
let player: AdhanPlayer | null = null;
/** Lengths of the owner's chosen files once heard: slot → ms. */
const chosenMs = new Map<RecordingSlot, number>();

/** How long the adhan for this prayer lasts, when known. */
export function adhanLengthFor(prayer: PrayerName): number | null {
  const slot = pickRecording(prayer, true);
  const chosen = slot === 'fajr' ? config?.fajrFile : config?.mainFile;
  return chosen ? chosenMs.get(slot) ?? null : BUNDLED_MS[slot];
}

export function stopAdhan(): void { player?.stop(); }
export function adhanPlaying(): boolean { return !!player?.playing(); }

/** Settings' play/stop preview: the slot's recording at the set volume. */
export function previewAdhan(slot: RecordingSlot): Promise<boolean> {
  const start: PrayerStart = { prayer: slot === 'fajr' ? 'fajr' : 'dhuhr', at: Date.now(), friday: false, rakaat: 2, khutbah: false, adhan: true };
  return player?.play(start) ?? Promise.resolve(false);
}

async function sourceFor(slot: RecordingSlot): Promise<string | null> {
  try {
    const a = await window.cth.prayerAudio(slot);
    if (a.kind === 'file') {
      const bytes = Uint8Array.from(atob(a.base64), (ch) => ch.charCodeAt(0));
      return URL.createObjectURL(new Blob([bytes], { type: a.mime }));
    }
  } catch { /* fall back to the bundled one */ }
  return BUNDLED_URL[slot];
}

export function startPrayer(): () => void {
  const cth = window.cth as Partial<typeof window.cth> | undefined;
  if (!cth?.onPrayerStart || !cth.onPrayerAdhan || !cth.prayerGet) return () => {};
  const refresh = (): void => { void cth.prayerGet!().then((v) => { config = v.config; }).catch(() => {}); };
  refresh();
  const offConfig = cth.onConfigChanged?.(() => refresh());

  player = createAdhanPlayer({
    makeAudio: (src) => new Audio(src) as unknown as AudioLike,
    source: sourceFor,
    volume: () => config?.volume ?? 0.8,
    hasFajr: true,
    onLength: (ms) => {
      const cur = usePrayerStore.getState().current;
      if (cur) {
        const slot = pickRecording(cur.start.prayer, true);
        if (slot === 'fajr' ? config?.fajrFile : config?.mainFile) chosenMs.set(slot, ms);
      }
      usePrayerStore.getState().setAdhanMs(ms);
    },
    release: (src) => { if (src.startsWith('blob:')) URL.revokeObjectURL(src); },
    now: () => Date.now()
  });

  const offStart = cth.onPrayerStart((s) => usePrayerStore.getState().begin(s, s.adhan ? adhanLengthFor(s.prayer) : null));
  const offAdhan = cth.onPrayerAdhan((s) => { void player?.play(s); });
  // The PC is going to sleep: no adhan may finish hours later, and the floor prayer ends.
  const offStop = cth.onPrayerStop?.(() => { player?.stop(); usePrayerStore.getState().end(); });
  const ender = setInterval(() => {
    const cur = usePrayerStore.getState().current;
    if (cur && Date.now() - cur.startedAt >= cur.timeline.totalMs) usePrayerStore.getState().end();
  }, 1000);

  return () => {
    offStart();
    offAdhan();
    offStop?.();
    offConfig?.();
    clearInterval(ender);
    player?.stop();
    player = null;
  };
}
