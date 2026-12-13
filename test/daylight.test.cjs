'use strict';

// Daylight from the real clock (src/renderer/src/scene/office/daylight.ts):
// how dark the office is, where shadows fall, the lamps, the setting.

const test = require('node:test');
const assert = require('node:assert/strict');
const dl = require('./load-ts.cjs')('src/renderer/src/scene/office/daylight.ts');

const FIELDS = ['dark', 'warmth', 'shadowLen', 'shadowAlpha', 'lampsOn'];

test('noon is bright, midnight is dark, dark never passes the cap', () => {
  assert.equal(dl.daylight(12).dark, 0);
  assert.equal(dl.daylight(12).phase, 'day');
  assert.ok(Math.abs(dl.daylight(0).dark - dl.MAX_DARK) < 1e-9);
  assert.equal(dl.daylight(0).phase, 'night');
  for (let m = 0; m < 24 * 60; m++) {
    for (const theme of ['light', 'dark']) {
      const d = dl.daylight(m / 60, theme);
      assert.ok(d.dark >= 0 && d.dark <= dl.MAX_DARK + 1e-9, `dark at ${m} min`);
      assert.ok(d.lampsOn >= 0 && d.lampsOn <= 1);
    }
  }
});

test('the light is continuous over the day: no jumps at phase edges', () => {
  let prev = dl.daylight(0);
  for (let m = 1; m <= 24 * 60; m++) {
    const d = dl.daylight(m / 60);
    for (const f of FIELDS) assert.ok(Math.abs(d[f] - prev[f]) < 0.05, `${f} jumps at ${m} min`);
    assert.ok(Math.abs(d.sunDir.x - prev.sunDir.x) < 0.05, `sunDir jumps at ${m} min`);
    prev = d;
  }
});

test('the same minute always gives the same light, from a Date or hours', () => {
  const a = new Date(2026, 11, 8, 18, 30, 0);
  assert.deepEqual(dl.daylight(a), dl.daylight(new Date(a.getTime())));
  assert.deepEqual(dl.daylight(a), dl.daylight(18.5));
  assert.deepEqual(dl.daylight(-6), dl.daylight(18));
});

test('the dark theme only nudges the room darker', () => {
  for (let h = 0; h < 24; h += 0.25) {
    const l = dl.daylight(h, 'light').dark;
    const d = dl.daylight(h, 'dark').dark;
    assert.ok(d >= l, `at ${h}h`);
    assert.ok(d - l <= dl.THEME_NUDGE + 1e-9);
  }
  assert.ok(Math.abs(dl.daylight(12, 'dark').dark - 0.06) < 1e-9, 'the old 6 % night tint at noon');
});

test('shadows: short at noon, long toward sunset, round at night', () => {
  const noon = dl.daylight(12), dusk = dl.daylight(17.5), night = dl.daylight(0);
  assert.equal(noon.shadowLen, 1);
  assert.ok(dusk.shadowLen > 1.5);
  assert.equal(night.shadowLen, 1);
  assert.equal(night.sunDir.x, 0);
  assert.ok(dl.daylight(8).sunDir.x < 0, 'morning shadows fall west');
  assert.ok(dl.daylight(16).sunDir.x > 0, 'afternoon shadows fall east');
  assert.ok(dusk.shadowAlpha < noon.shadowAlpha, 'fainter at dusk');
  assert.ok(Math.abs(noon.shadowAlpha - dl.NOON_SHADOW_ALPHA) < 1e-9);
});

test('lamps come on as the sun goes', () => {
  assert.equal(dl.daylight(12).lampsOn, 0);
  assert.equal(dl.daylight(23).lampsOn, 1);
});

test('the setting: clock or day, else the layout decides', () => {
  assert.equal(dl.daylightMode('clock', 'classic'), 'clock');
  assert.equal(dl.daylightMode('day', 'mission'), 'day');
  assert.equal(dl.daylightMode(undefined, 'mission'), 'clock');
  assert.equal(dl.daylightMode(undefined, 'classic'), 'day');
  assert.equal(dl.daylightMode('night', 'classic'), 'day');
});

test('the plain day is the old look: no darkness, white ambient', () => {
  assert.equal(dl.PLAIN_DAY.dark, 0);
  assert.equal(dl.ambientTint(dl.PLAIN_DAY), 0xffffff);
});

test('the tint is night blue at night and warmer at sunset', () => {
  assert.equal(dl.tintColor(dl.daylight(0)), dl.NIGHT_BLUE);
  const warm = dl.tintColor(dl.daylight(18));
  assert.ok(((warm >> 16) & 255) > ((dl.NIGHT_BLUE >> 16) & 255), 'more red at sunset');
});

test('ambient tint matches the multiply layer', () => {
  const d = dl.daylight(0);
  const tint = dl.tintColor(d);
  const amb = dl.ambientTint(d);
  for (const sh of [16, 8, 0]) {
    const want = 255 + (((tint >> sh) & 255) - 255) * d.dark;
    assert.ok(Math.abs(((amb >> sh) & 255) - want) <= 1);
  }
});

test('shadow pose follows the sun, and sits under the feet at night', () => {
  const p = dl.shadowPose(dl.daylight(16));
  assert.ok(p.dx > 0);
  assert.ok(p.sx > 1);
  const n = dl.shadowPose(dl.daylight(0));
  assert.equal(n.dx, 0);
  assert.equal(n.dy, 0);
  assert.equal(n.sx, 1);
});

test('screen spill grows with the dark', () => {
  assert.ok(Math.abs(dl.spillAlpha(0) - 0.1) < 1e-9);
  assert.ok(dl.spillAlpha(dl.MAX_DARK) > dl.spillAlpha(0.2));
  assert.ok(Math.abs(dl.spillAlpha(dl.MAX_DARK) - 0.35) < 1e-9);
  assert.ok(Math.abs(dl.spillAlpha(5) - 0.35) < 1e-9);
});

test('the key changes with the look and not with seconds', () => {
  assert.equal(dl.daylightKey(dl.daylight(12)), dl.daylightKey(dl.daylight(12 + 1 / 3600)));
  assert.notEqual(dl.daylightKey(dl.daylight(12)), dl.daylightKey(dl.daylight(19)));
});
