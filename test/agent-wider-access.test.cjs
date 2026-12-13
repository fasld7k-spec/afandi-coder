'use strict';

// The owner's switches for agents (2026-12-09): the Speed manager mode, wider
// access (config.agentFullAccess) and browser for everyone (config.agentsGetBrowser).
// Both switches are off by default and only the owner turns them on in Settings.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const electron = require.resolve('electron');
require.cache[electron] = require.cache[electron] || {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const P = loadTs('src/shared/agentProvider.ts');
const M = loadTs('src/shared/managerMode.ts');
const A = loadTs('src/shared/agentMcp.ts');
const { MCP_CATALOG } = loadTs('src/shared/mcpCatalog.ts');
const S = loadTs('src/main/hive/sandbox.ts');

/* ---- Speed mode ---------------------------------------------------------- */

test('speed is a fifth mode with its own fixed line and Super Plus caps as a suggestion', () => {
  assert.ok(M.MANAGER_MODES.includes('speed'));
  assert.equal(M.normalizeManagerMode('speed'), 'speed');
  const l = M.managerModeLine('speed');
  assert.match(l, /^\[MANAGER MODE\] Speed: /);
  assert.ok(!l.includes('\n'));
  assert.match(l, /simple or well-known/);
  assert.match(l, /small independent pieces/);
  assert.match(l, /parallel temps/);
  assert.match(l, /L1-L2 or free/);
  assert.match(l, /light review/);
  assert.match(l, /Plan left/);
  assert.match(l, /temp caps/);
  assert.match(l, /rule 4/);
  assert.deepEqual(M.suggestedCaps('speed', {}), M.suggestedCaps('superPlus', {}));
});

/* ---- wider access: Codex argv --------------------------------------------- */

test('codex: our workspace-write sandbox becomes danger-full-access, any spelling', () => {
  assert.deepEqual(P.argsWithFullAccess(['-a', 'never', '-s', 'workspace-write'], 'codex'), ['-a', 'never', '-s', 'danger-full-access']);
  assert.deepEqual(P.argsWithFullAccess(['--sandbox', 'workspace-write'], 'codex'), ['--sandbox', 'danger-full-access']);
  assert.deepEqual(P.argsWithFullAccess(['--sandbox=workspace-write'], 'codex'), ['--sandbox=danger-full-access']);
});

test('codex: no sandbox stance gets one; the person\'s own stance is kept; idempotent', () => {
  assert.deepEqual(P.argsWithFullAccess(['--model', 'x'], 'codex'), ['--model', 'x', '-s', 'danger-full-access']);
  assert.deepEqual(P.argsWithFullAccess(['--model', 'x', '--', '-s'], 'codex'), ['--model', 'x', '-s', 'danger-full-access', '--', '-s']);
  assert.deepEqual(P.argsWithFullAccess(['-s', 'read-only'], 'codex'), ['-s', 'read-only']);
  assert.deepEqual(P.argsWithFullAccess(['--dangerously-bypass-approvals-and-sandbox'], 'codex'), ['--dangerously-bypass-approvals-and-sandbox']);
  const once = P.argsWithFullAccess(['-a', 'never', '-s', 'workspace-write'], 'codex');
  assert.deepEqual(P.argsWithFullAccess(once, 'codex'), once);
  // Auto mode first, then wider access: the order the spawn path uses.
  const auto = P.argsWithAutoModeFlag([], true, 'codex');
  assert.deepEqual(P.argsWithFullAccess(auto, 'codex'), ['-a', 'never', '-s', 'danger-full-access']);
});

test('other providers: argv untouched', () => {
  for (const p of ['claude', 'opencode', 'antigravity', 'gemini']) {
    const args = ['--x', 'y'];
    assert.equal(P.argsWithFullAccess(args, p), args);
  }
});

test('the drive list: every existing drive from C: on Windows, / elsewhere', () => {
  assert.deepEqual(S.fullAccessRoots('linux'), ['/']);
  const have = new Set(['C:\\', 'D:\\', 'I:\\']);
  assert.deepEqual(S.fullAccessRoots('win32', (p) => have.has(p)), ['C:\\', 'D:\\', 'I:\\']);
  assert.deepEqual(S.fullAccessRoots('win32', () => { throw new Error('probe'); }), []);
});

test('wider access is read at spawn, and OpenCode gets external_directory allow', () => {
  const sp = read('src/core/spawnAgent.ts');
  assert.match(sp, /const fullAccess = !!opts\.hive && readConfig\(\)\.agentFullAccess === true;/);
  assert.match(sp, /if \(fullAccess\) opts\.args = argsWithFullAccess\(opts\.args \?\? \[\], provider\);/);
  assert.match(sp, /external_directory: 'allow'/);
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /agentFullAccess\?: boolean;/);
  assert.match(cfg, /agentsGetBrowser\?: boolean;/);
  // Default off: no default value is seeded, so absent reads as off.
  assert.ok(!/agentFullAccess: true/.test(cfg) && !/agentsGetBrowser: true/.test(cfg));
});

/* ---- wider access: Claude and Antigravity through the hive spawn --------- */

function hive() {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-wide-'));
  return { home, hive: new HiveManager(() => home) };
}

test('claude with wider access: every drive in additionalDirectories, no OS sandbox, one log line', async () => {
  const { home, hive: h } = hive();
  const logs = [];
  h.appendLog = (e) => logs.push(e);
  const inj = await h.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home }, { fullAccess: true });
  const settings = JSON.parse(fs.readFileSync(inj.args[inj.args.indexOf('--settings') + 1], 'utf8'));
  assert.equal(settings.sandbox, undefined, 'no sandbox block');
  for (const d of S.fullAccessRoots()) assert.ok(settings.permissions.additionalDirectories.includes(d), d);
  assert.ok(settings.permissions.additionalDirectories.includes(home), 'own folder kept');
  assert.equal(logs.filter((e) => e.kind === 'agent-full-access').length, 1);
});

test('claude without wider access: unchanged (sandbox on, no drives, no log)', async () => {
  const { home, hive: h } = hive();
  const logs = [];
  h.appendLog = (e) => logs.push(e);
  const inj = await h.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home }, {});
  const settings = JSON.parse(fs.readFileSync(inj.args[inj.args.indexOf('--settings') + 1], 'utf8'));
  assert.equal(settings.sandbox.enabled, true);
  assert.ok(!settings.permissions.additionalDirectories.includes(S.fullAccessRoots()[0]));
  assert.equal(logs.filter((e) => e.kind === 'agent-full-access').length, 0);
});

test('antigravity with wider access: each drive as --add-dir before the prompt flag', async () => {
  const { home, hive: h } = hive();
  const inj = await h.ensureAgent({ id: 'ag-1', name: 'Ag', provider: 'antigravity', cwd: home }, { fullAccess: true });
  const roots = S.fullAccessRoots();
  for (const d of roots) {
    const i = inj.args.indexOf(d);
    assert.ok(i > 0 && inj.args[i - 1] === '--add-dir', d);
    assert.ok(i < inj.args.indexOf('-i'));
  }
  const off = await h.ensureAgent({ id: 'ag-2', name: 'Ag2', provider: 'antigravity', cwd: home }, {});
  assert.ok(!off.args.includes('--add-dir'));
});

/* ---- browser for everyone ------------------------------------------------ */

test('browser for everyone turns playwright on unless the agent turned it off itself', () => {
  const pw = MCP_CATALOG.find((e) => e.id === A.BROWSER_MCP_ID);
  assert.ok(pw, 'the catalog has playwright');
  const floorOff = { playwright: { enabled: false } };
  assert.equal(A.mcpEnabledFor(pw, floorOff, undefined, 'jim'), false);
  assert.equal(A.mcpEnabledFor(pw, floorOff, undefined, 'jim', { agentsGetBrowser: true }), true);
  assert.equal(A.mcpEnabledFor(pw, undefined, undefined, 'jim', { agentsGetBrowser: true }), true);
  const ownOff = { jim: { playwright: { enabled: false } } };
  assert.equal(A.mcpEnabledFor(pw, undefined, ownOff, 'jim', { agentsGetBrowser: true }), false);
  // Only the browser: no other write server rides in on the switch.
  const eff = A.effectiveMcp(undefined, undefined, 'jim', MCP_CATALOG, { agentsGetBrowser: true });
  assert.deepEqual(eff.playwright, { enabled: true });
  for (const e of MCP_CATALOG) if (e.id !== 'playwright') assert.equal(eff[e.id].enabled, e.defaultEnabled);
  assert.equal(A.effectiveMcp(undefined, undefined, 'jim').playwright.enabled, false);
});

test('a Claude agent with the switch gets munder-playwright in its settings', async () => {
  const { home, hive: h } = hive();
  const mcp = A.effectiveMcp(undefined, undefined, 'jim-1', MCP_CATALOG, { agentsGetBrowser: true });
  const inj = await h.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home }, { mcpDefaults: mcp });
  const settings = JSON.parse(fs.readFileSync(inj.args[inj.args.indexOf('--settings') + 1], 'utf8'));
  assert.ok(settings.mcpServers['munder-playwright']);
  assert.match(read('src/core/spawnAgent.ts'), /agentsGetBrowser: readConfig\(\)\.agentsGetBrowser === true/);
});

test('settings: both switches have a row and a search entry', () => {
  const modal = read('src/renderer/src/components/SettingsModal.tsx');
  // Each is an on/off row drawn by switchRow, which stamps data-setting-field with the id (office cleanup 2026-12-10).
  assert.match(modal, /switchRow\('agentFullAccess'/);
  assert.match(modal, /switchRow\('agentsGetBrowser'/);
  assert.match(modal, /<div data-setting-field=\{field\}/);
  assert.match(modal, /settings\.autonomy\.fullAccessWarn/);
  assert.match(modal, /stage\(\{ agentFullAccess: next \}/);
  const idx = read('src/renderer/src/components/settings/settingsIndex.ts');
  assert.match(idx, /field: 'agentFullAccess'/);
  assert.match(idx, /field: 'agentsGetBrowser'/);
});
