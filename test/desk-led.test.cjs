'use strict';

// The desk light (plan 2026-12-09, phase 6): floorGlow.deskLed, deskLedSpot and
// ledPulseAlpha. Green while working, thinking or compacting (a pulse unless the
// floor holds still), amber waiting or a question, coral blocked, grey idle,
// none asleep.

const test = require('node:test');
const assert = require('node:assert/strict');
const fg = require('./load-ts.cjs')('src/renderer/src/scene/office/floorGlow.ts');

test('the light follows the floor status', () => {
  const kind = (status, q) => fg.deskLed(fg.floorStatus(status, q))?.kind ?? null;
  assert.equal(kind('working'), 'working');
  assert.equal(kind('thinking'), 'working');
  assert.equal(kind('compacting'), 'working');
  assert.equal(kind('waiting'), 'waiting');
  assert.equal(kind('working', true), 'waiting');
  assert.equal(kind('blocked'), 'blocked');
  assert.equal(kind('blocked', true), 'blocked');
  assert.equal(kind('idle'), 'idle');
  assert.equal(kind('success'), 'idle');
  assert.equal(kind(undefined), 'idle');
  assert.equal(kind('sleeping'), null);
  assert.equal(kind('ghost'), null);
});

test('green, amber, coral and grey', () => {
  assert.equal(fg.deskLed('working').color, fg.LED_COLORS.working);
  assert.equal(fg.deskLed('waiting').color, fg.LED_COLORS.waiting);
  assert.equal(fg.deskLed('blocked').color, fg.LED_COLORS.blocked);
  assert.equal(fg.deskLed('idle').color, fg.LED_COLORS.idle);
  const g = (c) => (c >> 8) & 0xff, r = (c) => (c >> 16) & 0xff;
  assert.ok(g(fg.LED_COLORS.working) > r(fg.LED_COLORS.working), 'working is green');
  assert.ok(r(fg.LED_COLORS.blocked) > g(fg.LED_COLORS.blocked), 'blocked is red');
});

test('only a working light pulses, and only at full motion', () => {
  assert.equal(fg.deskLed('working', 'full').pulse, true);
  assert.equal(fg.deskLed('thinking', 'full').pulse, true);
  assert.equal(fg.deskLed('working', 'reduced').pulse, false);
  assert.equal(fg.deskLed('working', 'low').pulse, false);
  assert.equal(fg.deskLed('waiting', 'full').pulse, false);
  assert.equal(fg.deskLed('blocked', 'full').pulse, false);
  assert.equal(fg.deskLed('idle', 'full').pulse, false);
});

test('the light sits at the screen corner, or above a seat-only desk', () => {
  assert.deepEqual(fg.deskLedSpot({ x: 100, y: 50, w: 25, h: 12 }, true), { x: 122, y: 52 });
  const seat = fg.deskLedSpot({ x: 64, y: 96, w: 32, h: 32 }, false);
  assert.deepEqual(seat, { x: 92, y: 80 });
  assert.ok(seat.y < 96, 'above the seat tile, on the desk');
});

test('the pulse breathes between 0.55 and 1', () => {
  assert.equal(fg.ledPulseAlpha(0), 1);
  assert.ok(Math.abs(fg.ledPulseAlpha(fg.LED_PULSE_S / 2) - 0.55) < 1e-9);
  for (let t = 0; t < 4; t += 0.13) {
    const a = fg.ledPulseAlpha(t);
    assert.ok(a >= 0.55 - 1e-9 && a <= 1 + 1e-9);
  }
  assert.equal(fg.ledPulseAlpha(NaN), 1);
});
