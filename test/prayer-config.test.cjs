'use strict';

// The prayer settings (src/shared/prayerConfig.ts): defaults, cleaning junk, the place, rak'ahs.

const test = require('node:test');
const assert = require('node:assert/strict');
const pc = require('./load-ts.cjs')('src/shared/prayerConfig.ts');

test('defaults are on, Cairo, Egyptian, shafi, 0.8, all prayers', () => {
  const c = pc.cleanPrayerConfig(undefined);
  assert.equal(c.simulate, true);
  assert.equal(c.adhan, true);
  assert.equal(c.volume, 0.8);
  assert.equal(c.cityId, 'cairo');
  assert.equal(c.method, 'Egyptian');
  assert.equal(c.asr, 'shafi');
  assert.deepEqual(c.prayers, { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true });
  assert.equal(c.fajrFile, null);
  assert.equal(c.mainFile, null);
  assert.deepEqual(pc.placeOf(c), { lat: 30.0444, lng: 31.2357, tz: 'Africa/Cairo' });
});

test('junk is cleaned', () => {
  const c = pc.cleanPrayerConfig({ simulate: 'yes', volume: 7, method: 'x', cityId: 'mars', asr: 'maliki', prayers: { asr: false, zuhr: false }, fajrFile: '../../etc/passwd' });
  assert.equal(c.simulate, true);
  assert.equal(c.volume, 1);
  assert.equal(c.method, 'Egyptian');
  assert.equal(c.cityId, 'cairo');
  assert.equal(c.asr, 'shafi');
  assert.deepEqual(c.prayers, { fajr: true, dhuhr: true, asr: false, maghrib: true, isha: true });
  assert.equal(c.fajrFile, null, 'a path with folders is not a file name');
  assert.equal(pc.cleanPrayerConfig({ volume: -3 }).volume, 0);
  assert.equal(pc.cleanPrayerConfig({ volume: Number.NaN }).volume, 0.8);
  assert.equal(pc.cleanPrayerConfig({ cityId: 'custom', custom: { lat: 30, lng: 31 } }).cityId, 'cairo', 'custom without tz');
  assert.equal(pc.cleanPrayerConfig({ cityId: 'custom', custom: { lat: 300, lng: 31, tz: 'Africa/Cairo' } }).cityId, 'cairo', 'latitude out of range');
  assert.equal(pc.cleanPrayerConfig({ cityId: 'custom', custom: { lat: 30, lng: 31, tz: 'Mars/Olympus' } }).cityId, 'cairo', 'unknown zone');
});

test('custom place and a chosen file are kept when valid', () => {
  const c = pc.cleanPrayerConfig({ cityId: 'custom', custom: { lat: 21.4225, lng: 39.8262, tz: 'Asia/Riyadh' }, mainFile: 'adhan-main-1702.mp3', simulate: false, adhan: false });
  assert.equal(c.cityId, 'custom');
  assert.deepEqual(pc.placeOf(c), { lat: 21.4225, lng: 39.8262, tz: 'Asia/Riyadh' });
  assert.equal(c.mainFile, 'adhan-main-1702.mp3');
  assert.equal(c.simulate, false);
  assert.equal(c.adhan, false);
});

test('a built-in city gives its place', () => {
  const c = pc.cleanPrayerConfig({ cityId: 'alexandria' });
  const place = pc.placeOf(c);
  assert.equal(place.tz, 'Africa/Cairo');
  assert.ok(place.lat > 31 && place.lat < 31.5);
});

test('rakaatOf: friday dhuhr is 2, maghrib 3, fajr 2, the rest 4', () => {
  assert.equal(pc.rakaatOf('dhuhr', true), 2);
  assert.equal(pc.rakaatOf('dhuhr', false), 4);
  assert.equal(pc.rakaatOf('maghrib', true), 3);
  assert.equal(pc.rakaatOf('fajr', false), 2);
  assert.equal(pc.rakaatOf('asr', false), 4);
  assert.equal(pc.rakaatOf('isha', false), 4);
});
