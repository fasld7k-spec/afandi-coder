'use strict';

// Every field of Settings, indexed (src/renderer/src/components/settings/
// settingsIndex.ts, Mission Control redesign 2026-12, blueprint 3.10/3.12):
// each label key is a real English string, each section is one the sheet
// draws, each field id is unique and drawn by SettingsModal, and the search
// folds Arabic the way the palette does.
//
// Office cleanup (2026-12-10, audit F10): eleven sections became seven, and
// every old section id still opens the place its fields went to.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const root = path.resolve(__dirname, '..');
const idx = loadTs('src/renderer/src/components/settings/settingsIndex.ts');
const LOC_DIR = path.join(root, 'src/renderer/src/i18n/locales');
const locales = Object.fromEntries(fs.readdirSync(LOC_DIR).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(LOC_DIR, f), 'utf8'))]));
const en = locales.en;
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const modal = read('src/renderer/src/components/SettingsModal.tsx');

const get = (o, key) => key.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);
const lookup = (key) => get(en, key);

test('seven sections, in this order', () => {
  assert.deepEqual([...idx.SHEET_SECTIONS], [
    'General', 'Appearance', 'Engines & Models', 'Manager & Budgets', 'Connections', 'Office life', 'Memory & Maintenance'
  ]);
  assert.equal(idx.CLASSIC_SECTIONS, undefined, 'the classic nav is gone with the classic switch');
  assert.equal(idx.CLASSIC_FIELD_SECTION, undefined);
});

test('every entry has a label key that is a string in en.json', () => {
  assert.ok(idx.settingsIndex.length > 20, 'the index lists the fields');
  for (const e of idx.settingsIndex) {
    assert.equal(typeof lookup(e.labelKey), 'string', `${e.field}: ${e.labelKey} is missing from en.json`);
  }
});

test('every section is a real one, with a label in all 11 locales', () => {
  for (const e of idx.settingsIndex) {
    assert.ok(idx.SHEET_SECTIONS.includes(e.section), `${e.field}: unknown section ${e.section}`);
  }
  assert.equal(Object.keys(locales).length, 11);
  for (const [loc, d] of Object.entries(locales)) {
    for (const s of idx.SHEET_SECTIONS) assert.equal(typeof get(d, idx.SECTION_LABEL_KEYS[s]), 'string', `${loc}: section ${s} has no label`);
    for (const p of idx.CONNECTIONS_PARTS) assert.equal(typeof get(d, idx.CONNECTIONS_PART_LABEL_KEYS[p]), 'string', `${loc}: part ${p} has no label`);
    for (const k of ['settings.switch.on', 'settings.switch.off', 'settings.officeLife.rest']) assert.equal(typeof get(d, k), 'string', `${loc}: ${k}`);
  }
  // Arabic is written, not English left in place.
  assert.equal(get(locales.ar, 'settings.nav.connections'), 'الاتصالات');
  assert.equal(get(locales.ar, 'settings.switch.on'), 'مفعّل');
});

test('the fields sit where the cleanup put them', () => {
  const at = (field) => idx.settingsEntry(field)?.section;
  for (const f of ['keepAwake', 'idleMinutes', 'season', 'prayer']) assert.equal(at(f), 'Office life', f);
  for (const f of ['defaultModel', 'engines', 'prerequisites', 'codexFolders']) assert.equal(at(f), 'Engines & Models', f);
  for (const f of ['autoMode', 'managerMode', 'savingsMode', 'breaker', 'hygiene']) assert.equal(at(f), 'Manager & Budgets', f);
  for (const f of ['semanticMemory', 'knowledgeGraph', 'autoCompact', 'worktrees', 'reset']) assert.equal(at(f), 'Memory & Maintenance', f);
  for (const f of ['language', 'notifications', 'homeFolder']) assert.equal(at(f), 'General', f);
  for (const f of ['theme', 'density', 'arabicSize', 'digits']) assert.equal(at(f), 'Appearance', f);
  assert.equal(idx.settingsEntry('layout'), undefined, 'the layout switch is gone');
  // Connections has three parts (Integrations keeps its own draft and Save); every Connections field names its part.
  const parts = { integrations: 'integrations', mcpDefaults: 'mcp', mcpGrants: 'mcp', openaiKey: 'voice', devices: 'voice', idleDisconnect: 'voice' };
  for (const [f, p] of Object.entries(parts)) {
    assert.equal(at(f), 'Connections', f);
    assert.equal(idx.settingsEntry(f).part, p, f);
  }
  for (const e of idx.settingsIndex) if (e.section !== 'Connections') assert.equal(e.part, undefined, e.field);
});

test('field ids are unique and each one is drawn by SettingsModal', () => {
  const seen = new Set();
  for (const e of idx.settingsIndex) {
    assert.ok(!seen.has(e.field), `duplicate field ${e.field}`);
    seen.add(e.field);
    assert.ok(modal.includes(`'${e.field}'`) || modal.includes(`"${e.field}"`), `SettingsModal draws no row for ${e.field}`);
  }
});

test('only the language applies at once', () => {
  const instant = idx.settingsIndex.filter((e) => e.instant).map((e) => e.field);
  assert.deepEqual(instant, ['language']);
});

test('the new ids and short aliases resolve', () => {
  for (const s of idx.SHEET_SECTIONS) {
    assert.equal(idx.resolveSettingsSection(s), s);
    assert.equal(idx.resolveSettingsSection(s.toLowerCase()), s);
  }
  assert.equal(idx.resolveSettingsSection('appearance'), 'Appearance');
  assert.equal(idx.resolveSettingsSection('mcp'), 'Connections');
  assert.equal(idx.resolveSettingsSection('voice'), 'Connections');
  assert.equal(idx.resolveSettingsSection('engines'), 'Engines & Models');
  assert.equal(idx.resolveSettingsSection('budget'), 'Manager & Budgets');
  assert.equal(idx.resolveSettingsSection('nope'), undefined);
  assert.equal(idx.resolveSettingsSection(3), undefined);
});

test('every old section id is an alias of the place its fields went to', () => {
  const old = {
    'Agents & Models': 'Engines & Models',
    'Prerequisites': 'Engines & Models',
    'Autonomy & Budgets': 'Manager & Budgets',
    'Integrations': 'Connections',
    'MCP Servers': 'Connections',
    'Voice': 'Connections',
    'Memory & Knowledge': 'Memory & Maintenance',
    'Maintenance': 'Memory & Maintenance',
    'Prayer': 'Office life'
  };
  for (const [from, to] of Object.entries(old)) {
    assert.equal(idx.resolveSettingsSection(from), to, from);
    assert.equal(idx.resolveSettingsSection(from.toLowerCase()), to, from.toLowerCase());
  }
});

test('a deep link lands on a place: section, the part of Connections, the row to show', () => {
  assert.deepEqual(idx.settingsPlace('Voice'), { section: 'Connections', part: 'voice' });
  assert.deepEqual(idx.settingsPlace('MCP Servers'), { section: 'Connections', part: 'mcp' });
  assert.deepEqual(idx.settingsPlace('Integrations'), { section: 'Connections', part: 'integrations' });
  // Folded into a longer section: the old one's first row is scrolled to.
  assert.deepEqual(idx.settingsPlace('Prerequisites'), { section: 'Engines & Models', field: 'prerequisites' });
  assert.deepEqual(idx.settingsPlace('Maintenance'), { section: 'Memory & Maintenance', field: 'autoCompact' });
  assert.deepEqual(idx.settingsPlace('Prayer'), { section: 'Office life' });
  assert.deepEqual(idx.settingsPlace('Office life'), { section: 'Office life' });
  // A field wins over the section, and carries its part.
  assert.deepEqual(idx.settingsPlace('General', 'devices'), { section: 'Connections', part: 'voice', field: 'devices' });
  assert.deepEqual(idx.settingsPlace(undefined, 'theme'), { section: 'Appearance', field: 'theme' });
  // Short aliases go through the old ids: «setup» was Prerequisites, «mcp» MCP Servers, «salah» Prayer.
  assert.deepEqual(idx.settingsPlace('setup'), { section: 'Engines & Models', field: 'prerequisites' });
  assert.deepEqual(idx.settingsPlace('mcp'), { section: 'Connections', part: 'mcp' });
  assert.deepEqual(idx.settingsPlace('salah'), { section: 'Office life' });
  // Only real keys: inherited names find nothing.
  for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.deepEqual(idx.settingsPlace(k), { section: 'General' }, k);
  // Anything unknown opens General.
  assert.deepEqual(idx.settingsPlace('nope', 'nope'), { section: 'General' });
  assert.deepEqual(idx.settingsPlace(undefined, undefined), { section: 'General' });
});

test('search folds Arabic: diacritics, alef forms, ta marbuta, the article, digits', () => {
  assert.equal(idx.normalizeSearchText('اللُّغَة'), 'اللغه');
  assert.equal(idx.normalizeSearchText('أإآ'), 'ااا');
  assert.equal(idx.normalizeSearchText('مستوى'), 'مستوي');
  assert.equal(idx.normalizeSearchText('٣ ۴'), '3 4');
  const label = (e) => `${lookup(e.labelKey)} ${e.section}`;
  const fields = (q) => idx.searchSettings(q, label).map((e) => e.field);
  assert.ok(fields('لغة').includes('language'));
  assert.ok(fields('لغه').includes('language'));
  assert.ok(fields('language').includes('language'));
  assert.ok(fields('الأرقام').includes('digits'));
  assert.ok(fields('dark').includes('theme'));
  assert.deepEqual(fields('classic'), [], 'nothing left to find under the old layout switch');
  assert.deepEqual(fields('   '), []);
});

test('on/off rows are real switches that show their state, not On/Off buttons', () => {
  const sw = read('src/renderer/src/components/settings/SettingSwitch.tsx');
  assert.match(sw, /role="switch"/);
  assert.match(sw, /aria-checked=\{on\}/);
  assert.match(sw, /settings\.switch\.on/);
  const files = [
    'src/renderer/src/components/SettingsModal.tsx',
    'src/renderer/src/components/settings/classicBits.tsx',
    'src/renderer/src/components/settings/PrayerSection.tsx',
    'src/renderer/src/components/settings/PhoneAlertsSection.tsx',
    'src/renderer/src/components/settings/NotifySettings.tsx',
    'src/renderer/src/components/settings/CodexMemorySwitches.tsx',
    'src/renderer/src/components/McpDefaultsSettings.tsx'
  ];
  for (const f of files) assert.doesNotMatch(read(f), /\? t\('common\.on'\) : t\('common\.off'\)/, `${f} still draws an On/Off button`);
  // switchRow draws a SettingSwitch; the few rows with their own layout use it directly.
  assert.match(modal, /<SettingSwitch on=\{on\}/);
  assert.ok((modal.match(/switchRow\('/g) ?? []).length >= 12, 'the sheet\'s on/off rows use the switch');
});

test('the default model shows the current models only, as a dropdown', () => {
  const i = modal.indexOf('data-setting-field="defaultModel"');
  assert.ok(i > 0);
  const row = modal.slice(i, i + 1500);
  assert.match(row, /<select/);
  assert.match(row, /currentModels\(agentModels\(\), defaultModelSel\)/);
  assert.doesNotMatch(row, /agentModels\(\)\.map/);
});

test('Connections\' parts are real tabs: ids, a tab panel, arrow keys that follow the reading direction', () => {
  const i = modal.indexOf('role="tablist"');
  assert.ok(i > 0);
  const block = modal.slice(i, i + 2500);
  assert.match(block, /role="tab"/);
  assert.match(block, /id=\{`settings-part-tab-\$\{p\}`\}/);
  assert.match(block, /aria-controls="settings-part-panel"/);
  assert.match(block, /tabIndex=\{connPart === p \? 0 : -1\}/);
  assert.match(block, /role="tabpanel" id="settings-part-panel" aria-labelledby=\{`settings-part-tab-\$\{connPart\}`\}/);
  assert.match(modal, /onKeyDown=\{onPartKey\}/);
  const k = modal.slice(modal.indexOf('const onPartKey'), modal.indexOf('const onPartKey') + 800);
  assert.match(k, /direction === 'rtl'/);
  assert.match(k, /ArrowRight'\) next = rtl \? i - 1 : i \+ 1/);
  assert.match(k, /ArrowLeft'\) next = rtl \? i \+ 1 : i - 1/);
});

test('autonomy is set from the chip picked, not flipped', () => {
  assert.match(modal, /onPick=\{\(v\) => chooseAutoMode\(v === 'auto'\)\}/);
  assert.doesNotMatch(modal, /toggleAutoMode/);
});

test('no text left that names a section Settings no longer has', () => {
  const OLD_EN = /Settings[,\s>→]+(Agents & Models|Autonomy & Budgets|Memory & Knowledge|AI Engines|Voice\b|MCP\b|Integrations\b|Prayer|Maintenance|Prerequisites)/;
  const walk = (o, p, out) => { for (const [k, v] of Object.entries(o)) { const q = p ? `${p}.${k}` : k; if (typeof v === 'string') out.push([q, v]); else walk(v, q, out); } return out; };
  for (const [k, v] of walk(en, '', [])) assert.doesNotMatch(v, OLD_EN, `en ${k}`);
  for (const [k, v] of walk(locales.ar, '', [])) assert.doesNotMatch(v, /الوكلاء والنماذج|الاستقلالية والميزانيات|الذاكرة والمعرفة|الإعدادات ← (الصوت|MCP|التكاملات|محرّكات الذكاء الاصطناعي)/, `ar ${k}`);
  assert.equal(get(en, 'codexLayer.trust').includes('Settings, Engines & Models'), true);
  assert.equal(get(locales.ar, 'codexLayer.trust').includes('الإعدادات، المحركات والنماذج'), true);
  assert.equal(get(en, 'realtimeToggle.noKeyTitle').includes('Settings → Connections → '), true);
  for (const f of ['src/main/hive/agentPrompt.ts', 'src/main/hive/docs.ts']) {
    const src = read(f);
    assert.ok(src.includes('Settings, Manager & Budgets'), f);
    assert.ok(!src.includes('Autonomy & Budgets'), f);
  }
  // Strings for the old buttons are gone with them.
  for (const [loc, d] of Object.entries(locales)) {
    for (const k of ['settings.codexFolders.autoOn', 'settings.codexFolders.autoOff', 'settings.autonomy.lastingYes', 'settings.autonomy.lastingNo']) {
      assert.equal(get(d, k), undefined, `${loc}: ${k} is unused`);
    }
  }
});

test('no source file or the README names a section Settings no longer has', () => {
  // settingsIndex.ts keeps the old ids on purpose: they are the aliases that keep old links working.
  const OLD = /Autonomy (&|and) Budgets|Agents (&|and) Models|Memory (and|&) Knowledge|Settings → AI Engines|Settings → Voice|Settings, Voice|Settings → Realtime Michael|Orchestrator's voice/;
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'locales' && e.name !== 'node_modules') walk(rel); }
      else if (/\.(ts|tsx|cjs)$/.test(e.name) && !rel.endsWith('settings/settingsIndex.ts')) files.push(rel);
    }
  };
  walk('src');
  files.push('README.md');
  for (const f of files) {
    const lines = read(f).split('\n');
    lines.forEach((l, i) => assert.doesNotMatch(l, OLD, `${f}:${i + 1}`));
  }
  // The add-agent note names the tab as it is labelled.
  assert.equal(get(en, 'addAgent.mcpEnableInSettings'), '— enable in Settings → Connections → MCP Servers after reviewing');
  assert.ok(get(locales.ar, 'addAgent.mcpEnableInSettings').includes('الإعدادات ← الاتصالات ← خوادم MCP'));
});
