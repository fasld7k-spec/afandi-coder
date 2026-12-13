'use strict';

// The manager's wall and the manager's seat
// (src/renderer/src/scene/office/bossWall.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const bw = require('./load-ts.cjs')('src/renderer/src/scene/office/bossWall.ts');

const agents = [
  { id: 'god', isGod: true, status: 'working' },
  { id: 'a', status: 'idle' },
  { id: 'b', status: 'blocked' },
  { id: 'c', status: 'working' }
];

test('one tile per agent except the manager, in roster order', () => {
  const tiles = bw.bossWall(agents);
  assert.deepEqual(tiles.map((t) => t.id), ['a', 'b', 'c']);
  assert.deepEqual(tiles.map((t) => t.status), ['idle', 'blocked', 'working']);
  assert.deepEqual(tiles.map((t) => [t.x, t.y]), [[0, 0], [4, 0], [8, 0]]);
});

test('tiles wrap into rows', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ id: `x${i}`, status: 'idle' }));
  const tiles = bw.bossWall(many, 6);
  assert.deepEqual([tiles[6].x, tiles[6].y], [0, 4]);
  assert.deepEqual(bw.wallSize(8, 6), { w: 23, h: 7 });
  assert.deepEqual(bw.wallSize(2, 6), { w: 7, h: 3 });
});

test('the wall changes hands when isGod moves', () => {
  const moved = agents.map((a) => ({ ...a, isGod: a.id === 'b' }));
  assert.deepEqual(bw.bossWall(moved).map((t) => t.id), ['god', 'a', 'c']);
});

test('manager swap: the new manager gets seat 0, the old one the first free seat', () => {
  // seats 0 (old manager), 1, 2, 4 taken; the new manager sits at 2
  const plan = bw.planManagerSwap([0, 1, 2, 4], 10, true, 2);
  assert.equal(plan.newGodSeat, 0);
  assert.equal(plan.holderSeat, 2, 'the seat the new manager left is free first');
  assert.deepEqual(plan.claims, [0, 1, 2, 4]);
});

test('manager swap when the new manager is not on the floor yet', () => {
  const plan = bw.planManagerSwap([0, 1], 10, true, undefined);
  assert.equal(plan.holderSeat, 2);
  assert.equal(plan.newGodSeat, null);
  assert.deepEqual(plan.claims, [1, 2], 'seat 0 stays free for the arriving manager');
});

test('manager swap with nobody in the chair', () => {
  const plan = bw.planManagerSwap([3], 10, false, 3);
  assert.equal(plan.holderSeat, null);
  assert.equal(plan.newGodSeat, 0);
  assert.deepEqual(plan.claims, [0]);
});

test('manager swap with every seat taken leaves the old manager seatless', () => {
  const plan = bw.planManagerSwap([0, 1, 2], 3, true, undefined);
  assert.equal(plan.holderSeat, null);
  assert.deepEqual(plan.claims, [1, 2]);
});
