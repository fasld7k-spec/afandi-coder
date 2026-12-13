'use strict';

// Settings «الصلاة» (components/settings/PrayerSection.tsx), in the Office life section since the office cleanup
// (2026-12-10): the row is indexed and reachable by name, and
// every string it shows exists in all 11 locales (city and method names in Arabic and English, the fallback).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const load = require('./load-ts.cjs');
const idx = load('src/renderer/src/components/settings/settingsIndex.ts');
const pt = load('src/shared/prayerTimes.ts');

const LOC_DIR = path.join(__dirname, '..', 'src/renderer/src/i18n/locales');
const locales = Object.fromEntries(fs.readdirSync(LOC_DIR).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(LOC_DIR, f), 'utf8'))]));
const get = (o, key) => key.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);
const section = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/settings/PrayerSection.tsx'), 'utf8');

test('prayer lives in «حياة المكتب / Office life», reachable by its old id and its names', () => {
  assert.ok(idx.SHEET_SECTIONS.includes('Office life'));
  assert.equal(idx.SECTION_LABEL_KEYS['Office life'], 'settings.nav.officeLife');
  for (const a of ['Prayer', 'prayer', 'adhan', 'salah', 'صلاة', 'أذان']) assert.equal(idx.resolveSettingsSection(a), 'Office life', a);
  assert.ok(idx.settingsIndex.some((e) => e.section === 'Office life' && e.field === 'prayer'));
});

test('every key the section uses is in all 11 locales', () => {
  const keys = [...section.matchAll(/t\('((?:prayer|settings)\.[a-zA-Z.]+)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 20, `${keys.length} keys found`);
  for (const [loc, d] of Object.entries(locales)) {
    for (const k of new Set(keys)) assert.equal(typeof get(d, k), 'string', `${loc}: ${k}`);
    for (const p of ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha', 'jumuah']) assert.equal(typeof get(d, `prayer.name.${p}`), 'string', `${loc}: prayer.name.${p}`);
  }
  assert.equal(Object.keys(locales).length, 11);
});

test('every city and method has a name in Arabic and English', () => {
  for (const loc of ['ar', 'en']) {
    for (const c of pt.CITIES) assert.equal(typeof get(locales[loc], `prayer.city.${c.id}`), 'string', `${loc}: ${c.id}`);
    for (const m of pt.METHODS) assert.equal(typeof get(locales[loc], `prayer.method.${m}`), 'string', `${loc}: ${m}`);
  }
});
