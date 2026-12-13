/**
 * PRAYER TIMES ON THE MACHINE (spec 2026-12-10-office-prayer-design.md).
 *
 * The five daily prayers for a place, computed offline with adhan-js (batoulapps, MIT): no network.
 * The default place is Cairo with the Egyptian General Authority of Survey method.
 *
 * "Today" is the calendar date in the PLACE's time zone, not the machine's: adhan-js reads the year,
 * month and day of the Date it is given, so the Date passed in is built from the place's calendar day.
 * The results are instants (epoch ms), so Egypt's summer time and a machine set to another zone cannot
 * move a prayer. Showing a time goes through Intl with the place's zone (formatTime).
 *
 * Pure (no Electron, no DOM): main's scheduler, the renderer and test/prayer-times.test.cjs all use it.
 */
import { CalculationMethod, Coordinates, Madhab, PrayerTimes } from 'adhan';

export type PrayerName = 'fajr' | 'dhuhr' | 'asr' | 'maghrib' | 'isha';
/** In the order of the day. */
export const PRAYERS: readonly PrayerName[] = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];

export interface City { id: string; lat: number; lng: number; tz: string }

/** Built-in places. Cairo first (the default); Egypt's cities, then a few others. */
export const CITIES: readonly City[] = [
  { id: 'cairo', lat: 30.0444, lng: 31.2357, tz: 'Africa/Cairo' },
  { id: 'giza', lat: 30.0131, lng: 31.2089, tz: 'Africa/Cairo' },
  { id: 'alexandria', lat: 31.2001, lng: 29.9187, tz: 'Africa/Cairo' },
  { id: 'portSaid', lat: 31.2653, lng: 32.3019, tz: 'Africa/Cairo' },
  { id: 'suez', lat: 29.9668, lng: 32.5498, tz: 'Africa/Cairo' },
  { id: 'ismailia', lat: 30.5965, lng: 32.2715, tz: 'Africa/Cairo' },
  { id: 'mansoura', lat: 31.0409, lng: 31.3785, tz: 'Africa/Cairo' },
  { id: 'tanta', lat: 30.7865, lng: 31.0004, tz: 'Africa/Cairo' },
  { id: 'zagazig', lat: 30.5877, lng: 31.502, tz: 'Africa/Cairo' },
  { id: 'damanhur', lat: 31.0341, lng: 30.4682, tz: 'Africa/Cairo' },
  { id: 'faiyum', lat: 29.3084, lng: 30.8428, tz: 'Africa/Cairo' },
  { id: 'beniSuef', lat: 29.0661, lng: 31.0994, tz: 'Africa/Cairo' },
  { id: 'minya', lat: 28.0871, lng: 30.7618, tz: 'Africa/Cairo' },
  { id: 'asyut', lat: 27.1783, lng: 31.1859, tz: 'Africa/Cairo' },
  { id: 'sohag', lat: 26.5591, lng: 31.6957, tz: 'Africa/Cairo' },
  { id: 'qena', lat: 26.1551, lng: 32.716, tz: 'Africa/Cairo' },
  { id: 'luxor', lat: 25.6872, lng: 32.6396, tz: 'Africa/Cairo' },
  { id: 'aswan', lat: 24.0889, lng: 32.8998, tz: 'Africa/Cairo' },
  { id: 'hurghada', lat: 27.2579, lng: 33.8116, tz: 'Africa/Cairo' },
  { id: 'sharmElSheikh', lat: 27.9158, lng: 34.33, tz: 'Africa/Cairo' },
  { id: 'marsaMatruh', lat: 31.3543, lng: 27.2373, tz: 'Africa/Cairo' },
  { id: 'mecca', lat: 21.4225, lng: 39.8262, tz: 'Asia/Riyadh' },
  { id: 'medina', lat: 24.4672, lng: 39.6111, tz: 'Asia/Riyadh' },
  { id: 'riyadh', lat: 24.7136, lng: 46.6753, tz: 'Asia/Riyadh' },
  { id: 'jeddah', lat: 21.4858, lng: 39.1925, tz: 'Asia/Riyadh' },
  { id: 'dubai', lat: 25.2048, lng: 55.2708, tz: 'Asia/Dubai' },
  { id: 'kuwait', lat: 29.3759, lng: 47.9774, tz: 'Asia/Kuwait' },
  { id: 'doha', lat: 25.2854, lng: 51.531, tz: 'Asia/Qatar' },
  { id: 'amman', lat: 31.9454, lng: 35.9284, tz: 'Asia/Amman' },
  { id: 'istanbul', lat: 41.0082, lng: 28.9784, tz: 'Europe/Istanbul' },
  { id: 'london', lat: 51.5074, lng: -0.1278, tz: 'Europe/London' }
];

export type MethodId =
  | 'Egyptian' | 'MuslimWorldLeague' | 'UmmAlQura' | 'Karachi' | 'NorthAmerica' | 'Dubai'
  | 'Kuwait' | 'Qatar' | 'Singapore' | 'Turkey' | 'Tehran' | 'MoonsightingCommittee';

/** Egyptian first (the default). */
export const METHODS: readonly MethodId[] = [
  'Egyptian', 'MuslimWorldLeague', 'UmmAlQura', 'Karachi', 'NorthAmerica', 'Dubai',
  'Kuwait', 'Qatar', 'Singapore', 'Turkey', 'Tehran', 'MoonsightingCommittee'
];

export type AsrSchool = 'shafi' | 'hanafi';

export interface PrayerPlace { lat: number; lng: number; tz: string }

export interface PrayerDay {
  /** YYYY-MM-DD in the place's zone. */
  date: string;
  friday: boolean;
  sunrise: number;
  /** Epoch ms. */
  times: Record<PrayerName, number>;
}

/** The calendar day at `now` in zone `tz`. weekday: 0 Sunday .. 6 Saturday. */
export function cityDate(now: number, tz: string): { y: number; m: number; d: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' }).formatToParts(now);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { y: Number(get('year')), m: Number(get('month')), d: Number(get('day')), weekday };
}

function timesFor(place: PrayerPlace, method: MethodId, asr: AsrSchool, y: number, m: number, d: number): { sunrise: number; times: Record<PrayerName, number> } {
  const params = CalculationMethod[method]();
  params.madhab = asr === 'hanafi' ? Madhab.Hanafi : Madhab.Shafi;
  // adhan-js reads getFullYear/getMonth/getDate of this Date: local components of the place's day.
  const pt = new PrayerTimes(new Coordinates(place.lat, place.lng), new Date(y, m - 1, d, 12), params);
  return {
    sunrise: pt.sunrise.getTime(),
    times: { fajr: pt.fajr.getTime(), dhuhr: pt.dhuhr.getTime(), asr: pt.asr.getTime(), maghrib: pt.maghrib.getTime(), isha: pt.isha.getTime() }
  };
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** The place's prayer times for the day it is at `now` there. */
export function prayerDay(place: PrayerPlace, method: MethodId, asr: AsrSchool, now: number): PrayerDay {
  const { y, m, d, weekday } = cityDate(now, place.tz);
  return { date: `${y}-${pad(m)}-${pad(d)}`, friday: weekday === 5, ...timesFor(place, method, asr, y, m, d) };
}

/** The next enabled prayer strictly after `now` (today, else tomorrow); null when none is enabled. */
export function nextPrayer(
  place: PrayerPlace, method: MethodId, asr: AsrSchool, now: number,
  enabled?: Partial<Record<PrayerName, boolean>>
): { prayer: PrayerName; at: number; friday: boolean } | null {
  const on = PRAYERS.filter((p) => enabled?.[p] !== false);
  if (on.length === 0) return null;
  const today = prayerDay(place, method, asr, now);
  for (const p of on) if (today.times[p] > now) return { prayer: p, at: today.times[p], friday: today.friday };
  // After the day's last enabled prayer: tomorrow. Step from today's noon so a summer-time day stays one day.
  const tomorrow = prayerDay(place, method, asr, today.times.dhuhr + 24 * 3600 * 1000);
  return { prayer: on[0], at: tomorrow.times[on[0]], friday: tomorrow.friday };
}

/** Hour and minute of an instant on the place's clock. */
export function formatTime(ms: number, tz: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(ms);
}
