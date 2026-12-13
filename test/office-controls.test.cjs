'use strict';

// Office cleanup Task 4 (audit F2, F3): the command bar carries one labeled
// "Office: ..." chip that opens the Office controls (manager mode, savings,
// auto-delivery, Stop all), and no inbox bell. The chip's words come from a
// pure model (shell/officeChip.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const M = loadTs('src/renderer/src/shell/officeChip.ts');
const LOCALES = path.resolve(__dirname, '..', 'src/renderer/src/i18n/locales');
const get = (obj, dotted) => dotted.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);

const plain = { managerMode: 'normal', savingsMode: 'off', deliveryPaused: false, allStopped: false };

test('the chip names the manager mode and the savings level, then anything held', () => {
  assert.deepEqual(M.officeChipParts(plain), ['managerMode.mode.normal', 'officeControls.savingsOff']);
  assert.deepEqual(M.officeChipParts({ ...plain, managerMode: 'superPlus', savingsMode: 'super' }),
    ['managerMode.mode.superPlus', 'savingsMode.mode.super']);
  assert.deepEqual(M.officeChipParts({ ...plain, deliveryPaused: true, allStopped: true }),
    ['managerMode.mode.normal', 'officeControls.savingsOff', 'officeControls.deliveryPaused', 'officeControls.stopped']);
  // Unknown stored values read as the defaults, as config does.
  assert.deepEqual(M.officeChipParts({ managerMode: 'turbo', savingsMode: 7, deliveryPaused: false, allStopped: false }),
    ['managerMode.mode.normal', 'officeControls.savingsOff']);
});

test('the chip tone: plain as set up, changed when a mode is on, held when work is held', () => {
  assert.equal(M.officeChipTone(plain), 'plain');
  assert.equal(M.officeChipTone({ ...plain, managerMode: 'higher' }), 'changed');
  assert.equal(M.officeChipTone({ ...plain, savingsMode: 'save' }), 'changed');
  assert.equal(M.officeChipTone({ ...plain, savingsMode: 'save', deliveryPaused: true }), 'held');
  assert.equal(M.officeChipTone({ ...plain, allStopped: true }), 'held');
});

test('the full form is Settings, Manager & Budgets', () => {
  assert.deepEqual(M.OFFICE_SETTINGS_PLACE, { section: 'Manager & Budgets', field: 'managerMode' });
  const idx = read('src/renderer/src/components/settings/settingsIndex.ts');
  assert.match(idx, /section: 'Manager & Budgets', field: 'managerMode'/);
});

test('the command bar: one Office chip, no bell, no loose mode chips or Stop all', () => {
  const bar = read('src/renderer/src/shell/CommandBar.tsx');
  assert.match(bar, /<OfficeControls config=\{config\} \/>/);
  assert.ok(!/InboxBell|<ManagerModeSwitch|<SavingsSwitch|<StopButton|AutoDeliverySwitch/.test(bar));
  // Status stays in the bar: the fleet lights and the limits.
  assert.match(bar, /<FleetLights \/>/);
  assert.match(bar, /<LimitsChip \/>/);
});

test('the Office controls hold manager mode, savings, auto-delivery and Stop all with its confirm', () => {
  const src = read('src/renderer/src/shell/OfficeControls.tsx');
  const mm = src.indexOf('<ManagerModeSwitch');
  const sv = src.indexOf('<SavingsSwitch');
  const ad = src.indexOf('<AutoDeliverySwitch');
  const stop = src.indexOf("<StopButton target={{ kind: 'all' }}");
  assert.ok(mm > 0 && sv > mm && ad > sv && stop > ad, 'in that order');
  assert.match(src, /OFFICE_SETTINGS_PLACE/);
  assert.match(src, /openOverlay\('settings'/);
  assert.match(src, /officeChipParts\(/);
  // StopButton asks first (StopConfirm), as everywhere else.
  assert.match(read('src/renderer/src/components/StopControl.tsx'), /asking && <StopConfirm/);
});

test('every locale carries the Office controls words; Arabic and English written properly', () => {
  const KEYS = ['chip', 'chipAria', 'title', 'savingsOff', 'deliveryPaused', 'stopped', 'deliveryHead', 'stopHead', 'allSettings'];
  for (const file of fs.readdirSync(LOCALES).filter((f) => f.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8'));
    for (const k of KEYS) assert.equal(typeof get(j, `officeControls.${k}`), 'string', `${file} officeControls.${k}`);
    assert.match(j.officeControls.chip, /\{\{parts\}\}/, `${file} chip`);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(LOCALES, 'ar.json'), 'utf8')).officeControls;
  const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en.json'), 'utf8')).officeControls;
  assert.equal(ar.chip, 'المكتب: {{parts}}');
  assert.equal(en.chip, 'Office: {{parts}}');
  assert.equal(en.title, 'Office controls');
  // The bell is gone: its words go with it.
  for (const file of ['ar.json', 'en.json']) {
    const bar = JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8')).mission.bar;
    for (const k of ['inboxShow', 'inboxHide', 'inboxAria']) assert.equal(bar[k], undefined, `${file} mission.bar.${k}`);
  }
});

// Fix round 1 (review of Task 4).

test('arrow keys in a radio group and a menu: one step, wrapping, Left/Right mirrored in Arabic', () => {
  const k = M.listKeyStep;
  assert.equal(k(0, 5, 'ArrowDown', false), 1);
  assert.equal(k(4, 5, 'ArrowDown', false), 0, 'wraps');
  assert.equal(k(0, 5, 'ArrowUp', false), 4);
  assert.equal(k(2, 5, 'Home', false), 0);
  assert.equal(k(2, 5, 'End', false), 4);
  assert.equal(k(1, 5, 'ArrowRight', false), 2, 'right is forward in English');
  assert.equal(k(1, 5, 'ArrowRight', true), 0, 'and back in Arabic');
  assert.equal(k(1, 5, 'ArrowLeft', true), 2);
  assert.equal(k(1, 5, 'Tab', false), null);
  assert.equal(k(-1, 3, 'ArrowDown', false), 0, 'from outside the list: the first');
  assert.equal(k(0, 0, 'ArrowDown', false), null);
});

test('the radio rows are one Tab stop per group (roving tabindex), moved by arrows', () => {
  const choice = read('src/renderer/src/shell/OfficeChoice.tsx');
  assert.match(choice, /tabIndex=\{tabbable \? 0 : -1\}/);
  assert.match(choice, /export function onChoiceKeys/);
  assert.match(choice, /listKeyStep\(/);
  for (const f of ['ManagerModeSwitch.tsx', 'SavingsSwitch.tsx']) {
    const src = read(`src/renderer/src/shell/${f}`);
    assert.match(src, /onKeyDown=\{\(e\) => onChoiceKeys\(e, rtl\)\}/, f);
    assert.match(src, /tabbable=\{/, f);
  }
});

test('the popover gives focus back to the chip, and from the keyboard opens on the picked mode', () => {
  const src = read('src/renderer/src/shell/OfficeControls.tsx');
  assert.match(src, /chipRef\.current\?\.focus\(\)/);
  assert.match(src, /\[data-manager-mode-choice\]\[aria-checked="true"\]/);
  assert.match(src, /e\.detail === 0/, 'a keyboard click (Enter/Space) is told apart');
});

test('the palette has Stop all (with its confirm), the manager modes and the savings levels', () => {
  const src = read('src/renderer/src/shell/palette/commands.ts');
  assert.match(src, /askStop\(\{ kind: 'all' \}\)/);
  assert.match(src, /MANAGER_MODES\.forEach|for \(const m of MANAGER_MODES\)/);
  assert.match(src, /SAVINGS_MODES\.forEach|for \(const m of SAVINGS_MODES\)/);
  assert.match(src, /updateConfig\(\{ managerMode: m \}\)/);
  assert.match(src, /updateConfig\(\{ savingsMode: m \}\)/);
  const stop = read('src/renderer/src/components/StopControl.tsx');
  assert.match(stop, /export function askStop/);
  assert.match(stop, /export function StopAskHost/);
  assert.match(read('src/renderer/src/shell/OfficeControls.tsx'), /<StopAskHost \/>/);
  for (const file of fs.readdirSync(LOCALES).filter((f) => f.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8'));
    for (const k of ['managerMode', 'savingsMode', 'stopAll', 'resumeAll']) assert.equal(typeof j.palette.cmd[k], 'string', `${file} palette.cmd.${k}`);
    assert.match(j.palette.cmd.managerMode, /\{\{mode\}\}/);
    assert.match(j.palette.cmd.savingsMode, /\{\{mode\}\}/);
  }
});
