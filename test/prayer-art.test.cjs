'use strict';

// The prayer poses (src/renderer/src/scene/office/prayerArt.ts): six poses in a fixed order, two rows of
// frames (plain and with the prayer scarf), frames wider than the walk frames with the feet centred.

const test = require('node:test');
const assert = require('node:assert/strict');
const art = require('./load-ts.cjs')('src/renderer/src/scene/office/prayerArt.ts');

test('POSE_ORDER has six poses', () => {
  assert.deepEqual([...art.POSE_ORDER], ['qiyam', 'ruku', 'sujud', 'jalsa', 'salamR', 'salamL']);
});

test('prayerRows builds a plain row and a scarf row of six', () => {
  const calls = [];
  const rows = art.prayerRows((pose, scarf) => { calls.push(`${pose}:${scarf}`); return `${pose}${scarf ? '+' : ''}`; });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], ['qiyam', 'ruku', 'sujud', 'jalsa', 'salamR', 'salamL']);
  assert.deepEqual(rows[1], ['qiyam+', 'ruku+', 'sujud+', 'jalsa+', 'salamR+', 'salamL+']);
  assert.equal(calls.length, 12);
});

test('poseFrame picks the row and column', () => {
  assert.deepEqual(art.poseFrame('sujud', false), { row: art.PRAYER_ROW, col: 2 });
  assert.deepEqual(art.poseFrame('salamL', true), { row: art.PRAYER_ROW + 1, col: 5 });
  assert.equal(art.PRAYER_ROW, 3, 'after the down, up and right walk rows');
});

test('the pose canvas is twice the walk frame wide, same height, feet centred', () => {
  assert.equal(art.PRAYER_W, 2 * 72);
  assert.equal(art.PRAYER_H, 128);
  assert.equal(art.PRAYER_FEET_X, art.PRAYER_W / 2);
});
