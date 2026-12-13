'use strict';

// The prayer on one floor (src/renderer/src/scene/office/prayerFloor.ts), with fake characters: the quiet
// floor, the walk to the rows, wudu, the imam at the minbar, poses from the timeline, release, and that it
// never writes an agent.

const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./load-ts.cjs');
const { createPrayerFloor } = load('src/renderer/src/scene/office/prayerFloor.ts');
const { usePrayerStore } = load('src/renderer/src/store/prayerStore.ts');
const plan = load('src/renderer/src/scene/office/prayerPlan.ts');

const T = (x, y) => ({ x, y });
const LAYOUT = {
  imam: T(41, 14), minbar: T(40, 17), door: T(34, 15),
  men: [T(39, 14), T(39, 13), T(39, 15), T(37, 14), T(37, 13)],
  women: [T(35, 14), T(35, 13)],
  wudu: [T(36, 24), T(38, 24)],
  zone: { x: 34, y: 3, w: 8, h: 23 }, facing: 'right'
};

function fakeChar() {
  const c = {
    log: [], praying: false, pose: null, muted: false, arrive: null, dir: null,
    prayAt(tile, dir, onArrive) { c.praying = true; c.log.push(['prayAt', tile.x, tile.y, dir]); c.target = tile; c.arrive = () => { c.dir = dir; onArrive?.(); }; },
    setPrayerPose(p, scarf) { c.pose = p; c.scarf = scarf; },
    endPrayer() { c.praying = false; c.pose = null; c.log.push(['end']); },
    isPraying() { return c.praying; },
    faceDirection(d) { c.dir = d; },
    setThoughtsMuted(m) { c.muted = m; }
  };
  return c;
}

function rig(agentsSpec, random = () => 0.9) {
  const agents = agentsSpec.map(([id, character, extra = {}]) => Object.freeze({ id, character, status: 'working', name: id, ...extra }));
  const chars = new Map(agents.map((a) => [a.id, fakeChar()]));
  let now = 1_000_000;
  const released = [];
  const floor = createPrayerFloor({
    layout: LAYOUT,
    agents: () => agents,
    runtime: (id) => (chars.has(id) ? { character: chars.get(id) } : undefined),
    recipeOf: () => null,
    now: () => now,
    random,
    onRelease: (id) => released.push(id)
  });
  return {
    floor, chars, released, agents,
    at(ms) { now = 1_000_000 + ms; floor.update(0.016); },
    arriveAll() { for (const c of chars.values()) if (c.arrive) { const f = c.arrive; c.arrive = null; f(); } }
  };
}

function begin(extra = {}) {
  usePrayerStore.getState().end();
  const start = { prayer: 'dhuhr', at: 0, friday: false, rakaat: 4, khutbah: false, adhan: true, ...extra };
  // begin at the rig's clock origin
  const realNow = Date.now;
  Date.now = () => 1_000_000;
  try { usePrayerStore.getState().begin(start, 60_000); } finally { Date.now = realNow; }
  return usePrayerStore.getState().current.timeline;
}

test('quiet from adhan until done', () => {
  const r = rig([['god', 'michael', { isGod: true }], ['a', 'jim']]);
  usePrayerStore.getState().end();
  r.at(0);
  assert.equal(r.floor.quiet(), false);
  const tl = begin();
  r.at(0);
  assert.equal(r.floor.quiet(), true);
  assert.equal(r.floor.holds('a'), false, 'nobody moves during the adhan');
  r.at(tl.totalMs - 1);
  assert.equal(r.floor.quiet(), true);
  r.at(tl.totalMs + 1);
  assert.equal(r.floor.quiet(), false);
  usePrayerStore.getState().end();
});

test('held agents walk to their seats in going', () => {
  const r = rig([['god', 'michael', { isGod: true }], ['a', 'jim'], ['b', 'kevin', { status: 'blocked' }], ['g', 'ryan', { status: 'ghost' }]]);
  const tl = begin();
  r.at(tl.adhanMs + 10);
  for (const id of ['god', 'a', 'b', 'g']) assert.equal(r.floor.holds(id), true, id);
  assert.deepEqual(r.chars.get('god').log[0], ['prayAt', 41, 14, 'right']);
  assert.deepEqual(r.chars.get('a').log[0], ['prayAt', 39, 14, 'right']);
  assert.equal(r.chars.get('a').muted, true, 'bubbles hidden while praying');
  usePrayerStore.getState().end();
});

test('about half visit a wudu tile first', () => {
  let i = 0;
  const seq = [0.1, 0.9, 0.2, 0.8];
  const r = rig([['god', 'michael', { isGod: true }], ['a', 'jim'], ['b', 'kevin'], ['c', 'oscar']], () => seq[i++ % seq.length]);
  const tl = begin();
  r.at(tl.adhanMs + 10);
  const firstStops = [...r.chars.values()].map((c) => c.log[0]);
  const toWudu = firstStops.filter((l) => l[2] === 24);
  assert.equal(toWudu.length, 2);
  for (const l of toWudu) assert.equal(l[3], 'down', 'facing the taps');
  // after the wudu pause they go on to their row
  r.arriveAll();
  r.at(tl.adhanMs + 10 + 5_000);
  for (const c of r.chars.values()) assert.notEqual(c.log[c.log.length - 1][2], 24);
  usePrayerStore.getState().end();
});

test('the imam stands at the minbar during the khutbah, facing the people', () => {
  const r = rig([['god', 'michael', { isGod: true }], ['a', 'jim']]);
  const tl = begin({ friday: true, rakaat: 2, khutbah: true });
  r.at(tl.adhanMs + 10);
  r.arriveAll();
  r.at(tl.adhanMs + tl.goingMs + 1_000);
  const g = r.chars.get('god');
  assert.deepEqual(g.log[g.log.length - 1], ['prayAt', 40, 17, 'down']);
  r.arriveAll();
  r.at(tl.adhanMs + tl.goingMs + 2_000);
  assert.equal(g.pose, null, 'he stands and speaks, no prayer pose');
  assert.equal(r.chars.get('a').pose, 'jalsa', 'the rows sit and listen');
  r.at(tl.adhanMs + tl.goingMs + tl.khutbahMs + 500);
  assert.deepEqual(g.log[g.log.length - 1], ['prayAt', 41, 14, 'right'], 'back to the mihrab for the prayer');
  usePrayerStore.getState().end();
});

test('poses follow poseAt during praying', () => {
  const r = rig([['god', 'michael', { isGod: true }], ['a', 'jim'], ['w', 'pam']]);
  const tl = begin();
  r.at(tl.adhanMs + 10);
  r.arriveAll();
  const ruku = tl.segments.find((s) => s.pose === 'ruku');
  r.at(ruku.startMs + 100);
  assert.equal(r.chars.get('god').pose, 'ruku');
  assert.equal(r.chars.get('a').pose, 'qiyam', 'follower still 300 ms behind');
  r.at(ruku.startMs + 400);
  assert.equal(r.chars.get('a').pose, 'ruku');
  assert.equal(r.chars.get('w').pose, 'ruku');
  assert.equal(r.chars.get('w').scarf, true);
  assert.equal(r.chars.get('a').scarf, false);
  usePrayerStore.getState().end();
});

test('everyone is released in returning', () => {
  const r = rig([['god', 'michael', { isGod: true }], ['a', 'jim']]);
  const tl = begin();
  r.at(tl.adhanMs + 10);
  r.arriveAll();
  r.at(tl.adhanMs + tl.goingMs + tl.prayerMs + 10);
  assert.equal(r.floor.holds('a'), false);
  assert.deepEqual(r.released.sort(), ['a', 'god']);
  assert.equal(r.chars.get('a').praying, false);
  assert.equal(r.chars.get('a').muted, false);
  usePrayerStore.getState().end();
});

test('a late joiner and one who leaves', () => {
  const agents = [['god', 'michael', { isGod: true }], ['a', 'jim']];
  const r = rig(agents);
  const tl = begin();
  r.at(tl.adhanMs + 10);
  // a new agent appears on the floor
  r.agents.push(Object.freeze({ id: 'n', character: 'oscar', status: 'idle', name: 'n' }));
  r.chars.set('n', fakeChar());
  r.at(tl.adhanMs + tl.goingMs + 5_000);
  assert.equal(r.floor.holds('n'), true);
  // 'a' is archived: gone from the list
  r.agents.splice(1, 1);
  r.at(tl.adhanMs + tl.goingMs + 6_000);
  assert.equal(r.floor.holds('a'), false);
  assert.equal(usePrayerStore.getState().current.rows.seat.has('a'), false);
  usePrayerStore.getState().end();
});

test('agent status is never written', () => {
  // the agents are frozen objects: any write would throw in strict mode
  const r = rig([['god', 'michael', { isGod: true }], ['a', 'jim'], ['b', 'pam', { status: 'blocked' }]]);
  const tl = begin();
  for (let t = 0; t <= tl.totalMs + 2_000; t += 1_500) { r.at(t); r.arriveAll(); }
  assert.equal(r.agents[2].status, 'blocked');
  assert.equal(plan.stageAt(tl, tl.totalMs + 2_000), 'done');
});

test('a held agent who leaves the prayer for a meeting is let go', () => {
  const r = rig([['god', 'michael', { isGod: true }], ['a', 'jim'], ['b', 'kevin']]);
  const tl = begin();
  r.at(tl.adhanMs + 10);
  r.arriveAll();
  assert.equal(r.floor.holds('b'), true);
  // 'b' is pulled into a real meeting: it leaves the floor's list, its avatar stays
  r.agents.splice(2, 1);
  r.at(tl.adhanMs + tl.goingMs + 3_000);
  assert.equal(r.floor.holds('b'), false);
  assert.ok(r.released.includes('b'), 'the floor puts it back (to the meeting table)');
  assert.equal(r.chars.get('b').praying, false);
  usePrayerStore.getState().end();
});

test('prayerGlyph keeps the status mark live while praying', () => {
  const { prayerGlyph } = load('src/renderer/src/scene/office/prayerFloor.ts');
  assert.equal(prayerGlyph('blocked'), 'blocked');
  assert.equal(prayerGlyph('compacting'), 'compacting');
  assert.equal(prayerGlyph('success'), 'success');
  assert.equal(prayerGlyph('working'), 'none');
  assert.equal(prayerGlyph('ghost'), 'none');
});

test('board moves wait for the prayer, and held agents keep their status mark (OfficeFloor)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src/renderer/src/scene/office/OfficeFloor.tsx'), 'utf8');
  assert.match(src, /!busyActors\.has\(moveQueue\[i\]\.actorId\) && !prayer\?\.holds\(moveQueue\[i\]\.actorId\)/);
  assert.match(src, /setStatusGlyph\(prayerGlyph\(agent\.status\)\)/);
});
