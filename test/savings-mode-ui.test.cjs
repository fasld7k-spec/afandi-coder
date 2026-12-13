'use strict';

// Savings mode: the switch in the Office controls (top bar) and the picker in Settings, with their words.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const KEYS = ['title', 'saveFailed', 'mode.off', 'mode.save', 'mode.super', 'hint.off', 'hint.save', 'hint.super', 'modeWins'];
const get = (obj, dotted) => dotted.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);

test('the Office controls render the savings switch right after the manager-mode switch', () => {
  const bar = read('src/renderer/src/shell/OfficeControls.tsx');
  const mm = bar.indexOf('<ManagerModeSwitch');
  const sv = bar.indexOf('<SavingsSwitch');
  assert.ok(mm > 0 && sv > mm, 'after ManagerModeSwitch');
});

test('the switch writes savingsMode at once and says when the manager mode wins', () => {
  const src = read('src/renderer/src/shell/SavingsSwitch.tsx');
  assert.match(src, /updateConfig\(\{ savingsMode/);
  assert.match(src, /<OfficeChoice/);
  assert.match(read('src/renderer/src/shell/OfficeChoice.tsx'), /role="radio"/);
  assert.match(src, /savingsMode\.modeWins/);
  assert.match(src, /normalizeManagerMode\(config\?\.managerMode\) !== 'normal'/);
  assert.match(src, /export function SavingsPicker/);
});

test('Settings has the savings picker, indexed for search', () => {
  assert.match(read('src/renderer/src/components/SettingsModal.tsx'), /data-setting-field="savingsMode"/);
  assert.match(read('src/renderer/src/components/settings/settingsIndex.ts'), /field: 'savingsMode'/);
});

test('English and Arabic carry every savings key, with the owner\'s Arabic names', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).savingsMode;
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json')).savingsMode;
  for (const k of KEYS) {
    assert.equal(typeof get(en, k), 'string', `en ${k}`);
    assert.equal(typeof get(ar, k), 'string', `ar ${k}`);
  }
  assert.equal(en.mode.save, 'Savings');
  assert.equal(en.mode.super, 'Super savings');
  assert.equal(ar.mode.save, 'وضع التوفير');
  assert.equal(ar.mode.super, 'التوفير الفائق');
  // The bar chips are gone (Office controls): their aria words go with them, in every locale.
  for (const file of fs.readdirSync(path.resolve(__dirname, '..', 'src/renderer/src/i18n/locales'))) {
    const j = JSON.parse(read(`src/renderer/src/i18n/locales/${file}`));
    assert.equal(j.savingsMode.barAria, undefined, `${file} savingsMode.barAria`);
    assert.equal(j.managerMode.barAria, undefined, `${file} managerMode.barAria`);
  }
  assert.match(en.modeWins, /\{\{mode\}\}/);
  assert.match(ar.modeWins, /\{\{mode\}\}/);
});
