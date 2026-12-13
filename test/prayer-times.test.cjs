'use strict';

// Prayer times on the machine, no network (src/shared/prayerTimes.ts): Cairo with the Egyptian
// General Authority of Survey method, Africa/Cairo, summer time, a machine set to another zone.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const pt = require('./load-ts.cjs')('src/shared/prayerTimes.ts');

const CAIRO = { lat: 30.0444, lng: 31.2357, tz: 'Africa/Cairo' };

// Reference: https://api.aladhan.com/v1/timings/<DD-MM-2026>?latitude=30.0444&longitude=31.2357&method=5
// &timezonestring=Africa/Cairo&school=0 (method 5 = Egyptian General Authority of Survey), fetched 2026-12-10.
// Local Cairo wall-clock times.
const REF = {
  '2026-01-15': { fajr: '05:21', sunrise: '06:52', dhuhr: '12:04', asr: '14:57', maghrib: '17:17', isha: '18:39' },
  '2026-04-23': { fajr: '03:47', sunrise: '05:20', dhuhr: '11:53', asr: '15:29', maghrib: '18:27', isha: '19:50' },
  '2026-04-25': { fajr: '04:45', sunrise: '06:18', dhuhr: '12:53', asr: '16:28', maghrib: '19:29', isha: '20:51' },
  '2026-06-21': { fajr: '04:08', sunrise: '05:54', dhuhr: '12:57', asr: '16:32', maghrib: '19:59', isha: '21:33' },
  '2026-10-29': { fajr: '05:39', sunrise: '07:07', dhuhr: '12:39', asr: '15:48', maghrib: '18:11', isha: '19:29' },
  '2026-10-31': { fajr: '04:40', sunrise: '06:08', dhuhr: '11:39', asr: '14:47', maghrib: '17:09', isha: '18:28' }
};

/** "HH:MM" of an instant in Cairo. */
function cairoClock(ms) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
}
function minutes(hhmm) { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }
/** An instant at Cairo noon of a date (Cairo is UTC+2 or +3, so 10:00Z is always that Cairo day). */
function noonOf(date) { return Date.parse(`${date}T10:00:00Z`); }

test('Cairo matches the Egyptian reference within 2 minutes', () => {
  for (const [date, ref] of Object.entries(REF)) {
    const day = pt.prayerDay(CAIRO, 'Egyptian', 'shafi', noonOf(date));
    assert.equal(day.date, date);
    const got = { ...Object.fromEntries(pt.PRAYERS.map((p) => [p, cairoClock(day.times[p])])), sunrise: cairoClock(day.sunrise) };
    for (const k of Object.keys(ref)) {
      assert.ok(Math.abs(minutes(got[k]) - minutes(ref[k])) <= 2, `${date} ${k}: got ${got[k]}, reference ${ref[k]}`);
    }
  }
});

test('summer time moves the clock, not the sun', () => {
  const before = pt.prayerDay(CAIRO, 'Egyptian', 'shafi', noonOf('2026-04-23'));
  const after = pt.prayerDay(CAIRO, 'Egyptian', 'shafi', noonOf('2026-04-25'));
  const local = minutes(cairoClock(after.times.dhuhr)) - minutes(cairoClock(before.times.dhuhr));
  assert.ok(local >= 58 && local <= 61, `local dhuhr moved ${local} min`);
  const utc = ((after.times.dhuhr - before.times.dhuhr) / 60000) - 2 * 24 * 60;
  assert.ok(Math.abs(utc) <= 2, `solar dhuhr moved ${utc} min`);
});

test('Cairo date is used when the machine zone differs, near midnight', () => {
  // 2026-03-10T22:30Z is 00:30 on 11 March in Cairo, still 10 March in UTC, 07:30 on 11 March in Tokyo.
  const loader = path.join(__dirname, 'load-ts.cjs');
  const script = `const pt=require(${JSON.stringify(loader)})('src/shared/prayerTimes.ts');` +
    `const d=pt.prayerDay({lat:30.0444,lng:31.2357,tz:'Africa/Cairo'},'Egyptian','shafi',Date.parse('2026-03-10T22:30:00Z'));` +
    `process.stdout.write(JSON.stringify({date:d.date,fajr:d.times.fajr}))`;
  const results = ['UTC', 'Asia/Tokyo', 'America/Los_Angeles'].map((TZ) =>
    JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), env: { ...process.env, TZ } }).toString()));
  for (const r of results) assert.equal(r.date, '2026-03-11');
  assert.equal(new Set(results.map((r) => r.fajr)).size, 1, 'same fajr instant in every zone');
});

test('Friday is flagged by the Cairo calendar', () => {
  assert.equal(pt.prayerDay(CAIRO, 'Egyptian', 'shafi', noonOf('2026-12-11')).friday, true);
  assert.equal(pt.prayerDay(CAIRO, 'Egyptian', 'shafi', noonOf('2026-12-10')).friday, false);
  // 23:30 Cairo on Thursday 10 Dec is 21:30Z: still Thursday.
  assert.equal(pt.prayerDay(CAIRO, 'Egyptian', 'shafi', Date.parse('2026-12-10T21:30:00Z')).friday, false);
  // 00:30 Cairo on Friday 11 Dec is 22:30Z on Thursday.
  assert.equal(pt.prayerDay(CAIRO, 'Egyptian', 'shafi', Date.parse('2026-12-10T22:30:00Z')).friday, true);
});

test("nextPrayer rolls to tomorrow's fajr after isha", () => {
  const late = Date.parse('2026-12-10T20:00:00Z'); // 22:00 Cairo, after isha
  const n = pt.nextPrayer(CAIRO, 'Egyptian', 'shafi', late);
  assert.equal(n.prayer, 'fajr');
  const tomorrow = pt.prayerDay(CAIRO, 'Egyptian', 'shafi', noonOf('2026-12-11'));
  assert.equal(n.at, tomorrow.times.fajr);
  assert.equal(n.friday, true);
});

test('nextPrayer skips disabled prayers', () => {
  const morning = Date.parse('2026-12-10T09:00:00Z'); // 11:00 Cairo
  assert.equal(pt.nextPrayer(CAIRO, 'Egyptian', 'shafi', morning).prayer, 'dhuhr');
  assert.equal(pt.nextPrayer(CAIRO, 'Egyptian', 'shafi', morning, { dhuhr: false }).prayer, 'asr');
  assert.equal(pt.nextPrayer(CAIRO, 'Egyptian', 'shafi', morning, { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false }), null);
});

test('method and Asr school change the times', () => {
  const now = noonOf('2026-06-21');
  const eg = pt.prayerDay(CAIRO, 'Egyptian', 'shafi', now);
  const uq = pt.prayerDay(CAIRO, 'UmmAlQura', 'shafi', now);
  assert.notEqual(eg.times.fajr, uq.times.fajr);
  const hanafi = pt.prayerDay(CAIRO, 'Egyptian', 'hanafi', now);
  assert.ok(hanafi.times.asr > eg.times.asr, 'Hanafi asr is later');
  for (const m of pt.METHODS) assert.ok(Number.isFinite(pt.prayerDay(CAIRO, m, 'shafi', now).times.isha), m);
});

test('every city has a valid IANA zone and Cairo is first', () => {
  assert.equal(pt.CITIES[0].id, 'cairo');
  const ids = new Set();
  for (const c of pt.CITIES) {
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: c.tz }), c.id);
    assert.ok(Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180, c.id);
    assert.ok(!ids.has(c.id), `duplicate ${c.id}`);
    ids.add(c.id);
  }
});

test('formatTime shows the city clock', () => {
  const day = pt.prayerDay(CAIRO, 'Egyptian', 'shafi', noonOf('2026-01-15'));
  assert.equal(pt.formatTime(day.times.dhuhr, 'Africa/Cairo', 'en-GB'), cairoClock(day.times.dhuhr));
});
