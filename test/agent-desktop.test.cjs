'use strict';

// Per agent desktop switches (owner, 2026-12-09): Codex computer use
// (config.agentComputerUse) and Claude in Chrome (config.agentChrome). Both off
// unless the owner lists the agent on its Tools tab.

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
const CU = loadTs('src/shared/codexComputerUse.ts');

// The shape the Codex desktop app writes (values made up; the code copies whatever is there).
const OWNER = [
  'model = "gpt-x"',
  'notify = [ "C:\\\\App_9.9\\\\codex-computer-use.exe", "turn-ended" ]',
  '',
  '[marketplaces.openai-bundled]',
  'source_type = "local"',
  "source = '\\\\?\\C:\\Users\\me\\.codex\\.tmp\\bundled-marketplaces\\openai-bundled'",
  '',
  '[plugins."computer-use@openai-bundled"]',
  'enabled = true',
  '',
  '[plugins."browser@openai-bundled"]',
  'enabled = true',
  '',
  '[plugins."documents@openai-primary-runtime"]',
  'enabled = true',
  '',
  '[mcp_servers.node_repl]',
  "command = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_9.9_x64\\node_repl.exe'",
  'args = []',
  '',
  '[mcp_servers.node_repl.env]',
  "CODEX_HOME = 'C:\\Users\\me\\.codex'",
  "SKY_CUA_NATIVE_PIPE_DIRECTORY = '\\\\.\\pipe\\codex-computer-use-abc'",
  '',
  '[projects.\'I:\\x\']',
  'trust_level = "trusted"',
  ''
].join('\n');

test('key parts: quoted and bare dotted keys', () => {
  assert.deepEqual(CU.tomlKeyParts('plugins."computer-use@openai-bundled"'), ['plugins', 'computer-use@openai-bundled']);
  assert.deepEqual(CU.tomlKeyParts("projects.'I:\\x'"), ['projects', 'I:\\x']);
  assert.deepEqual(CU.tomlKeyParts('mcp_servers.node_repl.env'), ['mcp_servers', 'node_repl', 'env']);
});

test('the block carries the live marketplaces, computer-use plugins and node_repl, nothing else', () => {
  const agent = 'model = "gpt-x"\n\n[plugins."computer-use@openai-bundled"]\nenabled = false # munder-hive: plugins are off for hive agents\n\n[mcp_servers.node_repl]\ncommand = \'old\'\n\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ncommand = "x"\n';
  const r = CU.withComputerUse(agent, OWNER);
  assert.equal(r.ok, true);
  assert.deepEqual(r.tables, ['marketplaces.openai-bundled', 'plugins.computer-use@openai-bundled', 'plugins.browser@openai-bundled', 'mcp_servers.node_repl', 'mcp_servers.node_repl.env']);
  const block = r.text.slice(r.text.indexOf(CU.COMPUTER_USE_BEGIN));
  assert.ok(block.includes('OpenAI.Codex_9.9_x64'), 'values from the live file');
  assert.ok(block.includes('codex-computer-use-abc'), 'the pipe from the live file');
  assert.ok(!block.includes('documents@'), 'other plugins stay off');
  assert.ok(!r.text.includes('notify'), 'never the notify line');
  assert.ok(!r.text.includes("command = 'old'"), 'no table twice');
  assert.equal((r.text.match(/\[plugins\."computer-use@openai-bundled"\]/g) || []).length, 1);
  assert.equal((r.text.match(/\[mcp_servers\.node_repl\]/g) || []).length, 1);
  assert.ok(r.text.includes('[[hooks.Stop]]') && r.text.includes('[[hooks.Stop.hooks]]'), 'the rest is kept');
  assert.match(block, /\[plugins\."computer-use@openai-bundled"\]\nenabled = true/);
});

test('applying twice gives one block; the block comes out again', () => {
  const once = CU.withComputerUse('a = 1\n', OWNER).text;
  const twice = CU.withComputerUse(once, OWNER).text;
  assert.equal(twice, once);
  const off = CU.withoutComputerUse(once);
  assert.ok(!off.includes(CU.COMPUTER_USE_BEGIN) && !off.includes('node_repl'));
});

test('node_repl CODEX_HOME can be pointed at the agent (kept as the person\'s by default)', () => {
  assert.match(CU.withComputerUse('', OWNER).text, /CODEX_HOME = 'C:\\Users\\me\\.codex'/);
  assert.match(CU.withComputerUse('', OWNER, { nodeReplCodexHome: 'D:\\agent\\.codex' }).text, /CODEX_HOME = "D:\\\\agent\\\\.codex"/);
});

test('no Codex app sections: not available, and no block', () => {
  const r = CU.withComputerUse('a = 1\n', 'model = "x"\n');
  assert.equal(r.ok, false);
  assert.equal(r.why, 'no-node-repl');
  assert.ok(!r.text.includes(CU.COMPUTER_USE_BEGIN));
  const noPlugin = OWNER.replace('[plugins."computer-use@openai-bundled"]', '[plugins."other@openai-bundled"]');
  assert.equal(CU.withComputerUse('', noPlugin).why, 'no-plugin');
});

test('the per agent list: on adds once, off removes, junk is dropped', () => {
  assert.deepEqual(CU.withAgentInList(undefined, 'a', true), ['a']);
  assert.deepEqual(CU.withAgentInList(['a', 'a', 3, ''], 'a', true), ['a']);
  assert.deepEqual(CU.withAgentInList(['a', 'b'], 'a', false), ['b']);
  assert.deepEqual(CU.agentIdList('x'), []);
});

/* ---- through the hive spawn, with a made-up home ------------------------- */

function withHome(fn) {
  return async () => {
    const userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'md-cu-user-'));
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = userHome;
    process.env.USERPROFILE = userHome;
    try { await fn(userHome); } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  };
}

function makeHive() {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-cu-'));
  const h = new HiveManager(() => home);
  const logs = [];
  const degraded = [];
  h.appendLog = (e) => logs.push(e);
  h.degraded = (d) => degraded.push(d);
  h.sockPath = () => path.join(home, 'hooks.sock');
  return { home, h, logs, degraded };
}

test('a codex agent with computer use gets the block, the plugin links and the prompt line', withHome(async (userHome) => {
  fs.mkdirSync(path.join(userHome, '.codex', 'plugins', 'cache'), { recursive: true });
  fs.mkdirSync(path.join(userHome, '.codex', '.tmp', 'bundled-marketplaces', 'openai-bundled'), { recursive: true });
  fs.writeFileSync(path.join(userHome, '.codex', 'config.toml'), OWNER);
  const { home, h, logs } = makeHive();
  const inj = await h.ensureAgent({ id: 'cx-1', name: 'Cx', provider: 'codex', cwd: home }, { computerUse: true });
  const cfg = fs.readFileSync(path.join(inj.env.CODEX_HOME, 'config.toml'), 'utf8');
  assert.ok(cfg.includes(CU.COMPUTER_USE_BEGIN));
  assert.ok(cfg.includes('[mcp_servers.node_repl.env]'));
  assert.ok(fs.existsSync(path.join(inj.env.CODEX_HOME, 'plugins', 'cache')), 'plugin cache linked');
  assert.ok(fs.existsSync(path.join(inj.env.CODEX_HOME, '.tmp', 'bundled-marketplaces', 'openai-bundled')), 'bundled marketplace linked');
  assert.ok(logs.some((e) => e.kind === 'computer-use-on'));
  assert.ok(inj.args[inj.args.length - 1].endsWith(CU.COMPUTER_USE_PROMPT_LINE));
  // The person's file is only read.
  assert.equal(fs.readFileSync(path.join(userHome, '.codex', 'config.toml'), 'utf8'), OWNER);

  // Turned off: the next start writes no block and no prompt line.
  const off = await h.ensureAgent({ id: 'cx-1', name: 'Cx', provider: 'codex', cwd: home }, {});
  const cfgOff = fs.readFileSync(path.join(off.env.CODEX_HOME, 'config.toml'), 'utf8');
  assert.ok(!cfgOff.includes(CU.COMPUTER_USE_BEGIN));
  assert.ok(!off.args[off.args.length - 1].includes(CU.COMPUTER_USE_PROMPT_LINE));
}));

test('computer use without the Codex app: skipped, logged and told', withHome(async (userHome) => {
  fs.mkdirSync(path.join(userHome, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(userHome, '.codex', 'config.toml'), 'model = "x"\n');
  const { home, h, logs, degraded } = makeHive();
  const inj = await h.ensureAgent({ id: 'cx-2', name: 'Cx2', provider: 'codex', cwd: home }, { computerUse: true });
  const cfg = fs.readFileSync(path.join(inj.env.CODEX_HOME, 'config.toml'), 'utf8');
  assert.ok(!cfg.includes(CU.COMPUTER_USE_BEGIN));
  assert.ok(logs.some((e) => e.kind === 'computer-use-unavailable' && e.why === 'no-node-repl'));
  assert.ok(degraded.some((d) => d.reason === 'computer-use-unavailable'));
  assert.ok(inj.degraded && /computer use/.test(inj.degraded));
}));

test('a Claude agent with Chrome starts with --chrome; without it, not', async () => {
  const { home, h } = makeHive();
  h.shimPath = () => path.join(home, 'shim.cjs');
  const on = await h.ensureAgent({ id: 'cl-1', name: 'Cl', provider: 'claude', cwd: home }, { chrome: true });
  assert.ok(on.args.includes('--chrome'));
  const off = await h.ensureAgent({ id: 'cl-2', name: 'Cl2', provider: 'claude', cwd: home }, {});
  assert.ok(!off.args.includes('--chrome'));
});

test('the spawn reads both lists per agent; the roster marks and the manager line', () => {
  const sp = read('src/core/spawnAgent.ts');
  assert.match(sp, /computerUse: provider === 'codex' && agentIdList\(readConfig\(\)\.agentComputerUse\)\.includes\(opts\.mcpAs \?\? hiveMeta.id\)/);
  assert.match(sp, /chrome: claudeProvider && agentIdList\(readConfig\(\)\.agentChrome\)\.includes\(opts\.mcpAs \?\? hiveMeta.id\)/);
  const ap = read('src/main/hive/agentPrompt.ts');
  assert.match(ap, /bits\.push\('computer use'\)/);
  assert.match(ap, /bits\.push\('browser'\)/);
  assert.match(ap, /Send desktop or GUI tasks .* to an agent marked `computer use`/);
  const tab = read('src/renderer/src/components/AgentToolsTab.tsx');
  assert.match(tab, /setAgentDesktop\(agentId, kind, on\)/);
  assert.match(tab, /data-computer-use-unavailable/);
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /agentComputerUse\?: string\[\];/);
  assert.match(cfg, /agentChrome\?: string\[\];/);
  assert.match(cfg, /export function setAgentDesktop\(/);
});
