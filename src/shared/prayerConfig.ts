/**
 * THE PRAYER SETTINGS (config `prayer`, spec 2026-12-10-office-prayer-design.md).
 *
 * Two switches: `simulate` (the avatars go and pray on the floor) and `adhan` (the sound). The volume,
 * which prayers get the adhan, the place (a built-in city or a custom one), the method, the Asr school,
 * and the two recordings: Fajr and the other prayers, each the bundled one (null) or a file the owner
 * chose, copied into <userData>/adhan/ and named here by its bare file name.
 *
 * Pure: main (scheduler, IPC) and the renderer (Settings) both clean through it.
 */
import { CITIES, METHODS, PRAYERS, type MethodId, type PrayerName, type PrayerPlace } from './prayerTimes';

export interface PrayerConfig {
  simulate?: boolean;
  adhan?: boolean;
  volume?: number;
  prayers?: Partial<Record<PrayerName, boolean>>;
  cityId?: string;
  custom?: { lat: number; lng: number; tz: string };
  method?: MethodId;
  asr?: 'shafi' | 'hanafi';
  fajrFile?: string | null;
  mainFile?: string | null;
}

export interface CleanPrayerConfig {
  simulate: boolean;
  adhan: boolean;
  volume: number;
  prayers: Record<PrayerName, boolean>;
  cityId: string;
  custom?: { lat: number; lng: number; tz: string };
  method: MethodId;
  asr: 'shafi' | 'hanafi';
  fajrFile: string | null;
  mainFile: string | null;
}

/** What starts a prayer, from main's scheduler to every window (`prayer:start`) and the primary (`prayer:adhan`). */
export interface PrayerStart {
  prayer: PrayerName;
  at: number;
  friday: boolean;
  rakaat: number;
  /** Friday dhuhr: a short khutbah before the two rak'ahs. */
  khutbah: boolean;
  /** Whether the adhan sounds for this one (the switch and this prayer's box). */
  adhan: boolean;
  /** Started from «جرّب الآن», not the clock. */
  test?: boolean;
}

export const RAKAAT: Record<PrayerName, number> = { fajr: 2, dhuhr: 4, asr: 4, maghrib: 3, isha: 4 };

export function rakaatOf(prayer: PrayerName, friday: boolean): number {
  return prayer === 'dhuhr' && friday ? 2 : RAKAAT[prayer];
}

const DEFAULT_VOLUME = 0.8;

function zoneOk(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}

function customOk(c: unknown): c is { lat: number; lng: number; tz: string } {
  if (!c || typeof c !== 'object') return false;
  const { lat, lng, tz } = c as Record<string, unknown>;
  return typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat) <= 90
    && typeof lng === 'number' && Number.isFinite(lng) && Math.abs(lng) <= 180
    && zoneOk(tz);
}

/** A bare file name we wrote into <userData>/adhan/ (no folders, no dots-only), else null. */
function fileName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(v) && !v.includes('..') ? v : null;
}

export function cleanPrayerConfig(raw: unknown): CleanPrayerConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const vol = typeof r.volume === 'number' && Number.isFinite(r.volume) ? Math.min(1, Math.max(0, r.volume)) : DEFAULT_VOLUME;
  const rp = (r.prayers && typeof r.prayers === 'object' ? r.prayers : {}) as Record<string, unknown>;
  const prayers = Object.fromEntries(PRAYERS.map((p) => [p, rp[p] !== false])) as Record<PrayerName, boolean>;
  let cityId = 'cairo';
  let custom: CleanPrayerConfig['custom'];
  if (r.cityId === 'custom' && customOk(r.custom)) {
    cityId = 'custom';
    custom = { lat: r.custom.lat, lng: r.custom.lng, tz: r.custom.tz };
  } else if (typeof r.cityId === 'string' && CITIES.some((c) => c.id === r.cityId)) {
    cityId = r.cityId;
  }
  return {
    simulate: r.simulate !== false,
    adhan: r.adhan !== false,
    volume: vol,
    prayers,
    cityId,
    ...(custom ? { custom } : {}),
    method: METHODS.includes(r.method as MethodId) ? (r.method as MethodId) : 'Egyptian',
    asr: r.asr === 'hanafi' ? 'hanafi' : 'shafi',
    fajrFile: fileName(r.fajrFile),
    mainFile: fileName(r.mainFile)
  };
}

export function placeOf(c: CleanPrayerConfig): PrayerPlace {
  if (c.cityId === 'custom' && c.custom) return { ...c.custom };
  const city = CITIES.find((x) => x.id === c.cityId) ?? CITIES[0];
  return { lat: city.lat, lng: city.lng, tz: city.tz };
}
