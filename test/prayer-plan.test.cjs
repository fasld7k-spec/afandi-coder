'use strict';

// The prayer as a timeline (src/renderer/src/scene/office/prayerPlan.ts) and the live prayer
// (src/renderer/src/store/prayerStore.ts): stages, poses, rak'ahs, rows, the imam, late joiners.

const test = require('node:test');
const assert = require('node:assert/strict');
const plan = require('./load-ts.cjs')('src/renderer/src/scene/office/prayerPlan.ts');

const AT = Date.parse('2026-12-10T10:48:00Z');
function start(prayer, extra = {}) {
  const rakaat = { fajr: 2, dhuhr: 4, asr: 4, maghrib: 3, isha: 4 }[prayer];
  return { prayer, at: AT, friday: false, rakaat, khutbah: false, adhan: true, ...extra };
}
const RAKAH = 6000 + 3000 + 2000 + 3000 + 2000 + 3000;
const FINAL = 8000 + 1500 + 1500;

function poses(tl) { return tl.segments.map((s) => s.pose); }

test("fajr totals 2 rak'ahs plus final tashahhud and taslim", () => {
  const tl = plan.buildTimeline(start('fajr'), 120_000);
  assert.equal(tl.adhanMs, 120_000);
  assert.equal(tl.goingMs, 25_000);
  assert.equal(tl.khutbahMs, 0);
  assert.equal(tl.prayerMs, 2 * RAKAH + FINAL);
  assert.equal(tl.returningMs, 25_000);
  assert.equal(tl.totalMs, 120_000 + 25_000 + 2 * RAKAH + FINAL + 25_000);
  assert.equal(poses(tl).filter((p) => p === 'ruku').length, 2);
  assert.equal(poses(tl).filter((p) => p === 'sujud').length, 4);
  assert.deepEqual(poses(tl).slice(-2), ['salamR', 'salamL']);
  // segments are contiguous from the start of praying
  let t = tl.adhanMs + tl.goingMs;
  for (const s of tl.segments) { assert.equal(s.startMs, t); assert.ok(s.endMs > s.startMs); t = s.endMs; }
  assert.equal(t, tl.adhanMs + tl.goingMs + tl.prayerMs);
});

test("maghrib has a middle tashahhud after rak'ah 2", () => {
  const tl = plan.buildTimeline(start('maghrib'), 100_000);
  assert.equal(tl.prayerMs, 3 * RAKAH + 6000 + FINAL);
  assert.equal(poses(tl).filter((p) => p === 'ruku').length, 3);
  const isha = plan.buildTimeline(start('isha'), 100_000);
  assert.equal(isha.prayerMs, 4 * RAKAH + 6000 + FINAL);
});

test("jumu'ah has a 45 s khutbah then 2 rak'ahs", () => {
  const tl = plan.buildTimeline(start('dhuhr', { friday: true, rakaat: 2, khutbah: true }), 100_000);
  assert.equal(tl.khutbahMs, 45_000);
  assert.equal(tl.prayerMs, 2 * RAKAH + FINAL);
  const inKhutbah = tl.adhanMs + tl.goingMs + 10_000;
  assert.equal(plan.stageAt(tl, inKhutbah), 'khutbah');
  assert.equal(plan.poseAt(tl, inKhutbah, false), 'qiyam', 'the imam stands');
  assert.equal(plan.poseAt(tl, inKhutbah, true), 'jalsa', 'the rows sit and listen');
});

test('adhan stage is 90 s without sound', () => {
  assert.equal(plan.buildTimeline(start('asr', { adhan: false }), 120_000).adhanMs, 90_000);
  assert.equal(plan.buildTimeline(start('asr'), null).adhanMs, 90_000);
  assert.equal(plan.buildTimeline(start('asr'), 0).adhanMs, 90_000);
});

test('stages run in order and end in done', () => {
  const tl = plan.buildTimeline(start('fajr'), 60_000);
  assert.equal(plan.stageAt(tl, 0), 'adhan');
  assert.equal(plan.stageAt(tl, 59_999), 'adhan');
  assert.equal(plan.stageAt(tl, 60_000), 'going');
  assert.equal(plan.stageAt(tl, 85_000), 'praying');
  assert.equal(plan.stageAt(tl, 85_000 + tl.prayerMs), 'returning');
  assert.equal(plan.stageAt(tl, tl.totalMs), 'done');
  assert.equal(plan.stageAt(tl, -5), 'adhan');
});

test('followers lag the imam by 300 ms', () => {
  const tl = plan.buildTimeline(start('fajr'), 60_000);
  const ruku = tl.segments.find((s) => s.pose === 'ruku');
  assert.equal(plan.poseAt(tl, ruku.startMs, false), 'ruku');
  assert.equal(plan.poseAt(tl, ruku.startMs, true), 'qiyam');
  assert.equal(plan.poseAt(tl, ruku.startMs + 300, true), 'ruku');
});

test('poseAt is null outside praying', () => {
  const tl = plan.buildTimeline(start('fajr'), 60_000);
  assert.equal(plan.poseAt(tl, 10_000, false), null);
  assert.equal(plan.poseAt(tl, 70_000, true), null);
  assert.equal(plan.poseAt(tl, tl.totalMs + 1, false), null);
  // a follower's last pose still shows for its 300 ms
  const end = tl.adhanMs + tl.goingMs + tl.prayerMs;
  assert.equal(plan.poseAt(tl, end + 100, true), 'salamL');
  assert.equal(plan.poseAt(tl, end + 100, false), null);
});

const T = (x, y) => ({ x, y });
const SLOTS = {
  imam: T(40, 12),
  men: [T(38, 10), T(38, 11), T(38, 12), T(38, 13), T(36, 10), T(36, 11)],
  women: [T(32, 10), T(32, 11), T(32, 12)]
};
const man = (id, order, extra = {}) => ({ id, character: 'jim', recipe: null, isGod: false, order, ...extra });
const woman = (id, order) => ({ id, character: 'pam', recipe: null, isGod: false, order });

test('the god leads when present, else the earliest man, never a woman', () => {
  let r = plan.assignRows([man('a', 1), man('god', 5, { isGod: true }), woman('w', 0)], SLOTS);
  assert.equal(r.imamId, 'god');
  assert.deepEqual(r.seat.get('god'), SLOTS.imam);
  r = plan.assignRows([woman('w', 0), man('b', 3), man('a', 1)], SLOTS);
  assert.equal(r.imamId, 'a');
  assert.deepEqual(r.seat.get('b'), SLOTS.men[0]);
  r = plan.assignRows([woman('w', 0), woman('v', 1)], SLOTS);
  assert.equal(r.imamId, null);
  assert.equal(r.seat.has('w'), true);
});

test("women fill the women's rows", () => {
  assert.equal(plan.praysWithWomen('pam', null), true);
  assert.equal(plan.praysWithWomen('angela', null), true);
  assert.equal(plan.praysWithWomen('jim', null), false);
  assert.equal(plan.praysWithWomen('custom:x', { cloth: 'dress' }), true);
  assert.equal(plan.praysWithWomen('custom:x', { cloth: 'hoodie' }), false, 'a garment in both catalogues counts as men');
  assert.equal(plan.praysWithWomen('custom:x', { cloth: 'suit' }), false);
  const r = plan.assignRows([man('god', 0, { isGod: true }), woman('w1', 1), man('m1', 2), woman('w2', 3)], SLOTS);
  assert.deepEqual(r.seat.get('w1'), SLOTS.women[0]);
  assert.deepEqual(r.seat.get('w2'), SLOTS.women[1]);
  assert.deepEqual(r.seat.get('m1'), SLOTS.men[0]);
});

test('ghosts and blocked agents are seated like anyone', () => {
  // assignRows takes everyone it is given: the floor passes ghosts and blocked agents too.
  const people = [man('god', 0, { isGod: true }), man('ghost', 1), man('blocked', 2)];
  const r = plan.assignRows(people, SLOTS);
  assert.equal(r.seat.size, 3);
});

test('overflow wraps into spare tiles, never in front of the imam', () => {
  const people = [man('god', 0, { isGod: true })];
  for (let i = 1; i <= 8; i++) people.push(man(`m${i}`, i));
  const r = plan.assignRows(people, SLOTS);
  assert.equal(r.seat.size, 9);
  const tiles = [...r.seat.values()].map((t) => `${t.x},${t.y}`);
  assert.equal(new Set(tiles).size, 9, 'no two on one tile');
  for (const [id, t] of r.seat) if (id !== 'god') assert.ok(t.x < SLOTS.imam.x);
  // more people than tiles: the extra ones get no seat
  for (let i = 9; i <= 12; i++) people.push(man(`m${i}`, i));
  assert.equal(plan.assignRows(people, SLOTS).seat.size, 1 + SLOTS.men.length + SLOTS.women.length);
});

test('a late joiner goes to the last row', () => {
  const tl = plan.buildTimeline(start('dhuhr'), 60_000);
  const r = plan.assignRows([man('god', 0, { isGod: true }), man('m1', 1)], SLOTS);
  const tile = plan.joinLate(r, SLOTS, man('late', 9), tl.adhanMs + tl.goingMs + 5000, tl);
  assert.deepEqual(tile, SLOTS.men[SLOTS.men.length - 1]);
  assert.deepEqual(r.seat.get('late'), tile);
  const w = plan.joinLate(r, SLOTS, woman('wl', 10), tl.adhanMs + 1000, tl);
  assert.deepEqual(w, SLOTS.women[SLOTS.women.length - 1]);
});

test('no late join after the last rak\'ah starts', () => {
  const tl = plan.buildTimeline(start('dhuhr'), 60_000);
  const r = plan.assignRows([man('god', 0, { isGod: true })], SLOTS);
  assert.ok(tl.lastRakahStartMs > tl.adhanMs + tl.goingMs);
  assert.equal(plan.joinLate(r, SLOTS, man('late', 9), tl.lastRakahStartMs, tl), null);
  assert.equal(r.seat.has('late'), false);
});

test('an agent that leaves frees its slot', () => {
  const tl = plan.buildTimeline(start('dhuhr'), 60_000);
  const people = [man('god', 0, { isGod: true })];
  for (let i = 1; i <= 6; i++) people.push(man(`m${i}`, i));
  const small = { imam: SLOTS.imam, men: SLOTS.men, women: [] };
  const r = plan.assignRows(people, small);
  assert.equal(plan.joinLate(r, small, man('late', 9), tl.adhanMs, tl), null, 'full');
  const freed = r.seat.get('m3');
  plan.leaveRows(r, 'm3');
  assert.equal(r.seat.has('m3'), false);
  assert.deepEqual(plan.joinLate(r, small, man('late', 9), tl.adhanMs, tl), freed);
  plan.leaveRows(r, 'god');
  assert.equal(r.imamId, null, 'the imam left');
});

test('a second begin while running is ignored', () => {
  const { usePrayerStore } = require('./load-ts.cjs')('src/renderer/src/store/prayerStore.ts');
  const st = usePrayerStore.getState();
  st.end();
  usePrayerStore.getState().begin(start('asr'), 60_000);
  const first = usePrayerStore.getState().current;
  assert.equal(first.start.prayer, 'asr');
  assert.equal(first.timeline.adhanMs, 60_000);
  usePrayerStore.getState().begin(start('maghrib'), 60_000);
  assert.equal(usePrayerStore.getState().current, first);
  usePrayerStore.getState().setAdhanMs(130_000);
  assert.equal(usePrayerStore.getState().current.timeline.adhanMs, 130_000);
  usePrayerStore.getState().end();
  assert.equal(usePrayerStore.getState().current, null);
});
