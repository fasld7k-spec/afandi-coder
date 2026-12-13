'use strict';

// The musalla on the office map (office.tmj, scene/office/prayerLayout.ts, framing.ts): the zone, the
// rows, the imam, the wudu tiles, reachable from every desk, nothing on a collision tile.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const layout = require('./load-ts.cjs')('src/renderer/src/scene/office/prayerLayout.ts');
const { findPath } = require('./load-ts.cjs')('src/renderer/src/scene/office/pathfinding.ts');
const framing = require('./load-ts.cjs')('src/renderer/src/scene/office/framing.ts');

const map = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/assets/maps/office.tmj'), 'utf8'));
const L = Object.fromEntries(map.layers.map((l) => [l.name, l]));
const W = map.width, H = map.height;
const gid = (name, x, y) => (L[name].data[y * W + x] || 0) & 0x1fffffff;
const spawns = Object.fromEntries(L['spawn-points'].objects.map((o) => [o.name, { x: Math.round(o.x / 16), y: Math.round(o.y / 16) }]));
const SEAT_PREFIXES = ['desk-', 'pc-', 'warroom-', 'entrance'];

/** The floor's own walkability: collision blocks, except seats (TiledMapRenderer.markWalkableSpawnPoints). */
const walk = {
  width: W, height: H,
  isWalkable(x, y) {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    if (Object.entries(spawns).some(([n, p]) => p.x === x && p.y === y && SEAT_PREFIXES.some((s) => n.startsWith(s)))) return true;
    return !gid('collision', x, y) && !gid('walls', x, y);
  }
};

const P = layout.readPrayerLayout(map);

test('the map has the musalla zone and its layout', () => {
  assert.ok(P, 'readPrayerLayout found the musalla');
  assert.ok(map.layers.find((l) => l.name === 'zones').objects.some((o) => o.name === 'musalla'));
  assert.equal(P.facing, 'right');
  assert.ok(P.wudu.length >= 2);
});

test('at least 24 row tiles, all inside the zone and distinct', () => {
  const all = [...P.men, ...P.women];
  assert.ok(all.length >= 24, `${all.length} row tiles`);
  const z = P.zone;
  const keys = new Set();
  for (const t of [...all, P.imam, P.minbar, ...P.wudu]) {
    assert.ok(t.x >= z.x && t.x < z.x + z.w && t.y >= z.y && t.y < z.y + z.h, `${t.x},${t.y} outside the zone`);
    const k = `${t.x},${t.y}`;
    assert.ok(!keys.has(k), `two places on ${k}`);
    keys.add(k);
  }
});

test('the imam stands right of every row tile, and the women behind the men', () => {
  for (const t of [...P.men, ...P.women]) assert.ok(P.imam.x > t.x, `${t.x},${t.y}`);
  const backMan = Math.min(...P.men.map((t) => t.x));
  for (const t of P.women) assert.ok(t.x < backMan, `woman tile ${t.x},${t.y} not behind the men`);
});

test('no prayer tile is a collision or wall tile', () => {
  for (const t of [...P.men, ...P.women, P.imam, P.minbar, ...P.wudu, P.door]) {
    assert.equal(gid('collision', t.x, t.y), 0, `collision on ${t.x},${t.y}`);
    assert.equal(gid('walls', t.x, t.y), 0, `wall on ${t.x},${t.y}`);
  }
});

test('every desk seat reaches the imam, the rows, the wudu and back', () => {
  const seats = Object.entries(spawns).filter(([n]) => SEAT_PREFIXES.some((s) => n.startsWith(s)) && n !== 'entrance');
  assert.ok(seats.length >= 20);
  const targets = [P.imam, P.minbar, P.men[0], P.men[P.men.length - 1], P.women[0], P.women[P.women.length - 1], ...P.wudu];
  for (const [name, s] of seats) {
    for (const t of targets) assert.ok(findPath(walk, s, t), `${name} cannot reach ${t.x},${t.y}`);
  }
});

test('the framing covers the grown map', () => {
  assert.equal(framing.OFFICE_ART.x + framing.OFFICE_ART.w + 4, W * 16);
  assert.equal(framing.OFFICE_FLOOR.x + framing.OFFICE_FLOOR.w + 16, W * 16);
  assert.ok(W >= 42, `map is ${W} wide`);
});
