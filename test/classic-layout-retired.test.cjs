'use strict';

// Office cleanup (2026-12-10, audit F5a): the Appearance switch between the classic window and the mission shell
// is gone, and a config that still says 'classic' opens the mission shell. The classic tree itself is deleted in a
// later release. Also (audit F10) the default-model row offers the current models only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const cfg = loadTs('src/renderer/src/store/config.ts');

test('a stored classic layout reads as mission in the window', () => {
  assert.equal(cfg.configLayout({ layout: 'classic' }), 'mission');
  assert.equal(cfg.configLayout({ layout: 'mission' }), 'mission');
  assert.equal(cfg.configLayout({}), 'mission');
  assert.equal(cfg.configLayout(null), 'mission');
});

test('main reads and writes the layout as mission, whatever the file or the patch says', () => {
  const main = read('src/main/config.ts');
  assert.doesNotMatch(main, /if \(cfg\.layout !== 'classic'\)/, 'a stored classic is no longer kept');
  assert.match(main, /cfg\.layout = 'mission';/);
  const ipc = read('src/main/ipc/configIpc.ts');
  assert.match(ipc, /if \('layout' in patch\) patch\.layout = 'mission';/);
});

test('Settings has no layout switch left', () => {
  const modal = read('src/renderer/src/components/SettingsModal.tsx');
  for (const gone of ['settings.general.layout', 'chooseLayout', 'configLayout', 'layoutRow']) {
    assert.ok(!modal.includes(gone), `SettingsModal still has ${gone}`);
  }
  for (const loc of fs.readdirSync(path.resolve(__dirname, '../src/renderer/src/i18n/locales'))) {
    const d = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}`));
    for (const k of ['layout', 'layoutDesc', 'layoutClassic', 'layoutMission']) {
      assert.equal(d.settings?.general?.[k], undefined, `${loc}: settings.general.${k} is unused`);
    }
  }
});

test('current models: the newest version of each family, its variants too, and the picked one kept', () => {
  const labels = (list) => list.map((m) => m.label);
  // On the shipped catalog: per family, the newest version is offered and an older one is not. Computed from the
  // catalog itself, so adding a model does not break this test.
  const all = cfg.agentModels();
  const shown = cfg.currentModels(all);
  const fam = (label) => /^([^\d·]+?)\s+(\d+(?:\.\d+)*)/.exec(label);
  const num = (v) => v.split('.').map(Number);
  const newer = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); } return false; };
  const newest = new Map();
  for (const m of all) { const f = fam(m.label); if (f && (!newest.has(f[1]) || newer(f[2], newest.get(f[1])))) newest.set(f[1], f[2]); }
  assert.ok(newest.size >= 3, 'the catalog has several families');
  for (const m of all) {
    const f = fam(m.label);
    if (!f) continue;
    const isNewest = num(f[2]).join('.') === num(newest.get(f[1])).join('.');
    assert.equal(shown.includes(m), isNewest, `${m.label}: ${isNewest ? 'newest, must be offered' : 'older, must not be offered'}`);
  }
  assert.ok(shown.length < all.length, 'older models are left out');
  // The picked model stays on the list even when it is older, after the current ones, so the row shows what is set.
  const older = all.find((m) => !shown.includes(m));
  assert.deepEqual(cfg.currentModels(all, older.id), [...shown, older]);
  assert.deepEqual(cfg.currentModels(all, shown[0].id), shown);
  // A variant of the newest version is current; a label that is not "Family N.N" is kept as it is.
  const list = [
    { id: 'a-2', label: 'Alpha 2' }, { id: 'a-2-1m', label: 'Alpha 2 · 1M' }, { id: 'a-1-9', label: 'Alpha 1.9' },
    { id: 'b-10', label: 'Beta 10' }, { id: 'b-9-9', label: 'Beta 9.9' }, { label: 'CLI default' }
  ];
  assert.deepEqual(labels(cfg.currentModels(list)), ['Alpha 2', 'Alpha 2 · 1M', 'Beta 10', 'CLI default']);
  // An id no list knows is not invented.
  assert.deepEqual(labels(cfg.currentModels(list, 'zzz')), ['Alpha 2', 'Alpha 2 · 1M', 'Beta 10', 'CLI default']);
});
