/**
 * IPC for prayer times in the office (shared/prayerTimes.ts, shared/prayerConfig.ts, prayer/scheduler.ts).
 *
 *   prayer:get        → { config, today, next }
 *   prayer:save       (patch) → the same view; the scheduler looks again at once
 *   prayer:tryNow     → a PrayerStart fired now («جرّب الآن»)
 *   prayer:chooseFile ('fajr' | 'main') → pick an audio file, copied into <userData>/adhan/
 *   prayer:clearFile  ('fajr' | 'main') → back to the bundled recording
 *   prayer:audio      ('fajr' | 'main') → { kind: 'bundled' } or the chosen file's bytes (base64)
 *
 * Events: `prayer:start` to every window of this process, `prayer:adhan` to its primary window only, and
 * only in the main install: a floor process (its own window and config) prays but never sounds the adhan,
 * so several open floors still give one adhan.
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { extname, join } from 'node:path';
import { readConfig, writeConfig } from '../config';
import { isFloorProcess, sharedDataDir } from '../sharedData';
import { allLiveWebContents, liveWebContents } from '../windows';
import { PrayerScheduler, pickPrayerConfig } from '../prayer/scheduler';
import { cleanPrayerConfig, placeOf, type CleanPrayerConfig, type PrayerConfig, type PrayerStart } from '../../shared/prayerConfig';
import { nextPrayer, prayerDay, type PrayerDay, type PrayerName } from '../../shared/prayerTimes';

export type RecordingSlot = 'fajr' | 'main';
const AUDIO_EXT: Record<string, string> = { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4' };
const MAX_AUDIO_BYTES = 30 * 1024 * 1024;

export interface PrayerView {
  config: CleanPrayerConfig;
  /** A floor process: it follows the main install's prayer settings and cannot change them. */
  floor: boolean;
  today: PrayerDay;
  next: { prayer: PrayerName; at: number; friday: boolean } | null;
}

/** The main install's prayer settings, read by a floor process (its own config is a copy from first boot). */
function sharedPrayer(): unknown {
  try {
    const dir = sharedDataDir();
    if (!dir) return undefined;
    return (JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as { prayer?: unknown }).prayer;
  } catch { return undefined; }
}

function config(): CleanPrayerConfig { return pickPrayerConfig(isFloorProcess(), readConfig().prayer, isFloorProcess() ? sharedPrayer() : undefined); }

function view(): PrayerView {
  const c = config();
  const now = Date.now();
  return { config: c, floor: isFloorProcess(), today: prayerDay(placeOf(c), c.method, c.asr, now), next: nextPrayer(placeOf(c), c.method, c.asr, now, c.prayers) };
}

function adhanDir(): string { return join((isFloorProcess() && sharedDataDir()) || app.getPath('userData'), 'adhan'); }

function slotField(slot: RecordingSlot): 'fajrFile' | 'mainFile' { return slot === 'fajr' ? 'fajrFile' : 'mainFile'; }

function saveConfig(patch: Partial<PrayerConfig>): CleanPrayerConfig {
  const next = cleanPrayerConfig({ ...config(), ...patch });
  writeConfig({ prayer: next });
  return next;
}

function removeOld(name: string | null): void {
  if (!name) return;
  try { unlinkSync(join(adhanDir(), name)); } catch { /* already gone */ }
}

let scheduler: PrayerScheduler | null = null;

/** Look again now (config written, PC woke up). */
export function prayerRecheck(): void { scheduler?.reset(); }

/** The PC is going to sleep: stop the adhan and the prayer in every window (it must not finish late on wake). */
export function prayerSuspend(): void { scheduler?.suspend(); }

export function registerPrayerIpc(): void {
  const floor = isFloorProcess();
  scheduler = new PrayerScheduler({
    now: () => Date.now(),
    config,
    toAll: (ch, p) => { for (const wc of allLiveWebContents()) wc.send(ch, p); },
    toPrimary: (ch, p) => { if (!floor) liveWebContents()?.send(ch, p); },
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>)
  });
  scheduler.start();

  // The sealed visual check (Task 12): MD_PRAYER_TEST_AT=1 fires «جرّب الآن» once, 5 s after start-up.
  if (process.env.MD_PRAYER_TEST_AT) setTimeout(() => { scheduler?.tryNow(); }, 5_000);

  ipcMain.handle('prayer:get', (): PrayerView => view());

  ipcMain.handle('prayer:save', (_e, patch: unknown): PrayerView => {
    if (isFloorProcess()) return view();      // a floor follows the main install's settings
    const p = (patch && typeof patch === 'object' ? patch : {}) as Partial<PrayerConfig>;
    // Recordings change only through chooseFile / clearFile.
    const { fajrFile: _f, mainFile: _m, ...rest } = p;
    void _f; void _m;
    saveConfig(rest);
    scheduler?.reset();
    return view();
  });

  ipcMain.handle('prayer:tryNow', (): PrayerStart | null => scheduler?.tryNow() ?? null);

  ipcMain.handle('prayer:chooseFile', async (evt, slot: unknown): Promise<{ ok: boolean; name?: string; error?: string }> => {
    if (slot !== 'fajr' && slot !== 'main') return { ok: false, error: 'bad slot' };
    if (isFloorProcess()) return { ok: false, error: 'floor' };
    const win = BrowserWindow.fromWebContents(evt.sender) ?? undefined;
    const opts = { title: 'Adhan recording', properties: ['openFile' as const], filters: [{ name: 'Audio', extensions: ['mp3', 'ogg', 'oga', 'wav', 'm4a'] }] };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return { ok: false, error: 'cancelled' };
    const src = res.filePaths[0];
    const ext = extname(src).toLowerCase();
    if (!AUDIO_EXT[ext]) return { ok: false, error: 'not an audio file' };
    try {
      if (statSync(src).size > MAX_AUDIO_BYTES) return { ok: false, error: 'file over 30 MB' };
      mkdirSync(adhanDir(), { recursive: true });
      const name = `adhan-${slot}-${Date.now()}${ext}`;
      copyFileSync(src, join(adhanDir(), name));
      const field = slotField(slot);
      const old = config()[field];
      saveConfig({ [field]: name });
      removeOld(old);
      return { ok: true, name };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('prayer:clearFile', (_e, slot: unknown): PrayerView => {
    if ((slot === 'fajr' || slot === 'main') && !isFloorProcess()) {
      const field = slotField(slot);
      const old = config()[field];
      saveConfig({ [field]: null });
      removeOld(old);
    }
    return view();
  });

  ipcMain.handle('prayer:audio', (_e, slot: unknown): { kind: 'bundled' } | { kind: 'file'; mime: string; base64: string } => {
    if (slot !== 'fajr' && slot !== 'main') return { kind: 'bundled' };
    const name = config()[slotField(slot)];
    if (!name) return { kind: 'bundled' };
    const file = join(adhanDir(), name);
    const mime = AUDIO_EXT[extname(name).toLowerCase()];
    if (!mime || !existsSync(file)) return { kind: 'bundled' };
    try { return { kind: 'file', mime, base64: readFileSync(file).toString('base64') }; } catch { return { kind: 'bundled' }; }
  });
}
