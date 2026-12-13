'use strict';

// The adhan player (src/renderer/src/shell/prayer/adhanPlayer.ts): which recording, one at a time,
// the fade at the end, stop.

const test = require('node:test');
const assert = require('node:assert/strict');
const ap = require('./load-ts.cjs')('src/renderer/src/shell/prayer/adhanPlayer.ts');

const start = (prayer) => ({ prayer, at: 0, friday: false, rakaat: 4, khutbah: false, adhan: true });

test('fajr uses the fajr recording when bundled', () => {
  assert.equal(ap.pickRecording('fajr', true), 'fajr');
});
test('fajr falls back to main without it', () => {
  assert.equal(ap.pickRecording('fajr', false), 'main');
});
test('other prayers use main', () => {
  for (const p of ['dhuhr', 'asr', 'maghrib', 'isha']) assert.equal(ap.pickRecording(p, true), 'main');
});

test('fade starts 300 ms before the end', () => {
  assert.equal(ap.fadeVolume(0.8, 100, 122), 0.8);
  assert.equal(ap.fadeVolume(0.8, 121.65, 122), 0.8, 'just before the last 300 ms');
  assert.ok(Math.abs(ap.fadeVolume(0.8, 121.85, 122) - 0.4) < 1e-9);
  assert.equal(ap.fadeVolume(0.8, 122, 122), 0);
  assert.equal(ap.fadeVolume(0.8, 5, Number.NaN), 0.8, 'unknown length: no fade');
});

function fakeAudio(made) {
  return (src) => {
    const a = { src, volume: 1, currentTime: 0, duration: 120, paused: true, ended: false, onended: null, onloadedmetadata: null, ontimeupdate: null,
      play() { a.paused = false; return Promise.resolve(); }, pause() { a.paused = true; } };
    made.push(a);
    return a;
  };
}

test('a second adhan while one plays is ignored', async () => {
  const made = [];
  const lengths = [];
  const p = ap.createAdhanPlayer({ makeAudio: fakeAudio(made), source: async (slot) => `blob:${slot}`, volume: () => 0.5, hasFajr: true, onLength: (ms) => lengths.push(ms) });
  assert.equal(await p.play(start('fajr')), true);
  assert.equal(made.length, 1);
  assert.equal(made[0].src, 'blob:fajr');
  assert.equal(made[0].volume, 0.5);
  assert.equal(await p.play(start('dhuhr')), false);
  assert.equal(made.length, 1);
  made[0].onloadedmetadata?.();
  assert.deepEqual(lengths, [120_000]);
  assert.equal(p.playing(), true);
  made[0].ended = true; made[0].paused = true; made[0].onended?.();
  assert.equal(p.playing(), false);
  assert.equal(await p.play(start('asr')), true);
  assert.equal(made[1].src, 'blob:main');
});

test('stop silences it at once', async () => {
  const made = [];
  const p = ap.createAdhanPlayer({ makeAudio: fakeAudio(made), source: async () => 'blob:x', volume: () => 0.8, hasFajr: false, onLength: () => {} });
  await p.play(start('maghrib'));
  p.stop();
  assert.equal(made[0].paused, true);
  assert.equal(p.playing(), false);
});

test('the volume ramps down on timeupdate near the end', async () => {
  const made = [];
  const p = ap.createAdhanPlayer({ makeAudio: fakeAudio(made), source: async () => 'blob:x', volume: () => 0.8, hasFajr: false, onLength: () => {} });
  await p.play(start('isha'));
  made[0].currentTime = 119.85;
  made[0].ontimeupdate?.();
  assert.ok(Math.abs(made[0].volume - 0.4) < 1e-9);
});

test('no source means no sound and no crash', async () => {
  const made = [];
  const p = ap.createAdhanPlayer({ makeAudio: fakeAudio(made), source: async () => null, volume: () => 0.8, hasFajr: false, onLength: () => {} });
  assert.equal(await p.play(start('isha')), false);
  assert.equal(made.length, 0);
});

test('a recording that resumes long after its time (sleep) is stopped', async () => {
  const made = [];
  let now = 0;
  const p = ap.createAdhanPlayer({ makeAudio: fakeAudio(made), source: async () => 'blob:x', volume: () => 0.8, hasFajr: false, onLength: () => {}, now: () => now });
  await p.play(start('isha'));
  made[0].currentTime = 30;
  now = 3 * 3600 * 1000;           // the PC slept for hours mid-adhan
  made[0].ontimeupdate?.();
  assert.equal(made[0].paused, true);
  assert.equal(p.playing(), false);
});
