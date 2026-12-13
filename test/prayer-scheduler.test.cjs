'use strict';

// When a prayer comes (src/main/prayer/scheduler.ts): fires once inside the minute after its time,
// never late after a sleep, the adhan to the primary window only, the switches, a config change,
// Friday, and «جرّب الآن».

const test = require('node:test');
const assert = require('node:assert/strict');
const { PrayerScheduler } = require('./load-ts.cjs')('src/main/prayer/scheduler.ts');
const pt = require('./load-ts.cjs')('src/shared/prayerTimes.ts');
const pc = require('./load-ts.cjs')('src/shared/prayerConfig.ts');

const CAIRO = { lat: 30.0444, lng: 31.2357, tz: 'Africa/Cairo' };
const DAY = pt.prayerDay(CAIRO, 'Egyptian', 'shafi', Date.parse('2026-12-10T10:00:00Z'));
const FRIDAY = pt.prayerDay(CAIRO, 'Egyptian', 'shafi', Date.parse('2026-12-11T10:00:00Z'));

function rig(raw = {}) {
  let now = 0;
  let cfg = pc.cleanPrayerConfig(raw);
  const all = [];
  const primary = [];
  const timers = [];
  const s = new PrayerScheduler({
    now: () => now,
    config: () => cfg,
    toAll: (ch, p) => all.push({ ch, p }),
    toPrimary: (ch, p) => primary.push({ ch, p }),
    setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearInterval: (id) => { timers[id - 1] = null; }
  });
  return {
    s, all, primary, timers,
    at(ms) { now = ms; s.check(); },
    setConfig(r) { cfg = pc.cleanPrayerConfig(r); s.reset(); }
  };
}

test('fires once at the time', () => {
  const r = rig();
  r.at(DAY.times.dhuhr - 10_000);
  assert.equal(r.all.length, 0);
  r.at(DAY.times.dhuhr + 5_000);
  assert.equal(r.all.length, 1);
  assert.equal(r.all[0].ch, 'prayer:start');
  assert.deepEqual(
    { prayer: r.all[0].p.prayer, at: r.all[0].p.at, rakaat: r.all[0].p.rakaat, khutbah: r.all[0].p.khutbah, adhan: r.all[0].p.adhan },
    { prayer: 'dhuhr', at: DAY.times.dhuhr, rakaat: 4, khutbah: false, adhan: true });
  r.at(DAY.times.dhuhr + 35_000);
  r.s.reset();
  r.at(DAY.times.dhuhr + 50_000);
  assert.equal(r.all.length, 1, 'never twice');
});

test('a wake after the window fires nothing and the next prayer still fires', () => {
  const r = rig();
  r.at(DAY.times.asr - 60_000);
  r.at(DAY.times.asr + 5 * 60_000); // woke 5 minutes late
  assert.equal(r.all.length, 0);
  assert.equal(r.primary.length, 0);
  r.at(DAY.times.maghrib + 1_000);
  assert.equal(r.all.length, 1);
  assert.equal(r.all[0].p.prayer, 'maghrib');
  assert.equal(r.all[0].p.rakaat, 3);
});

test('the window is the minute after the time, not before', () => {
  const r = rig();
  r.at(DAY.times.isha - 1);
  assert.equal(r.all.length, 0);
  r.at(DAY.times.isha + 60_000);
  assert.equal(r.all.length, 1, 'exactly 60 s late still fires');
  const r2 = rig();
  r2.at(DAY.times.isha + 60_001);
  assert.equal(r2.all.length, 0);
});

test('only the primary window gets prayer:adhan', () => {
  const r = rig();
  r.at(DAY.times.fajr + 2_000);
  assert.equal(r.primary.length, 1);
  assert.equal(r.primary[0].ch, 'prayer:adhan');
  assert.equal(r.primary[0].p.prayer, 'fajr');
  assert.ok(r.all.every((m) => m.ch === 'prayer:start'), 'no adhan broadcast to every window');
});

test('a disabled prayer still starts the simulation without the adhan', () => {
  const r = rig({ prayers: { asr: false } });
  r.at(DAY.times.asr + 3_000);
  assert.equal(r.all.length, 1);
  assert.equal(r.all[0].p.adhan, false);
  assert.equal(r.primary.length, 0);
});

test('the adhan alone plays when the simulation is off', () => {
  const r = rig({ simulate: false });
  r.at(DAY.times.maghrib + 3_000);
  assert.equal(r.all.length, 0);
  assert.equal(r.primary.length, 1);
});

test('adhan off and simulation off sends nothing', () => {
  const r = rig({ simulate: false, adhan: false });
  r.at(DAY.times.maghrib + 3_000);
  assert.equal(r.all.length + r.primary.length, 0);
});

test('config change re-arms', () => {
  const r = rig();
  r.setConfig({ cityId: 'alexandria' });
  const alex = pt.prayerDay(pc.placeOf(pc.cleanPrayerConfig({ cityId: 'alexandria' })), 'Egyptian', 'shafi', Date.parse('2026-12-10T10:00:00Z'));
  assert.ok(alex.times.dhuhr - DAY.times.dhuhr > 70_000, 'Alexandria is more than a minute later');
  r.at(DAY.times.dhuhr + 5_000);
  assert.equal(r.all.length, 0, "Cairo's time no longer fires");
  r.at(alex.times.dhuhr + 5_000);
  assert.equal(r.all.length, 1);
});

test("friday dhuhr carries khutbah and 2 rak'ahs", () => {
  const r = rig();
  r.at(FRIDAY.times.dhuhr + 1_000);
  assert.equal(r.all[0].p.friday, true);
  assert.equal(r.all[0].p.khutbah, true);
  assert.equal(r.all[0].p.rakaat, 2);
  r.at(FRIDAY.times.asr + 1_000);
  assert.equal(r.all[1].p.khutbah, false);
  assert.equal(r.all[1].p.rakaat, 4);
});

test("tryNow fires the next prayer's name at once, flagged test", () => {
  const r = rig();
  r.at(DAY.times.dhuhr + 2 * 60_000); // after dhuhr's window: next is asr
  const s = r.s.tryNow();
  assert.equal(s.prayer, 'asr');
  assert.equal(s.test, true);
  assert.equal(r.all.length, 1);
  assert.equal(r.primary.length, 1);
  // the real asr still fires on time
  r.at(DAY.times.asr + 1_000);
  assert.equal(r.all.length, 2);
  assert.equal(r.all[1].p.test, undefined);
});

test('start checks every 30 s and stop clears it', () => {
  const r = rig();
  r.s.start();
  assert.equal(r.timers.length, 1);
  assert.equal(r.timers[0].ms, 30_000);
  r.s.stop();
  assert.equal(r.timers[0], null);
});

test('suspend stops the adhan and the prayer in every window', () => {
  const r = rig();
  r.at(DAY.times.dhuhr + 1_000);
  r.s.suspend();
  assert.equal(r.all.filter((m) => m.ch === 'prayer:stop').length, 1);
});

test("a floor process follows the main install's prayer settings", () => {
  const { pickPrayerConfig } = require('./load-ts.cjs')('src/main/prayer/scheduler.ts');
  assert.equal(pickPrayerConfig(true, { simulate: true }, { simulate: false }).simulate, false);
  assert.equal(pickPrayerConfig(true, { cityId: 'giza' }, undefined).cityId, 'giza', 'no shared config: its own');
  assert.equal(pickPrayerConfig(false, { cityId: 'giza' }, { cityId: 'aswan' }).cityId, 'giza', 'the main install reads its own');
});
