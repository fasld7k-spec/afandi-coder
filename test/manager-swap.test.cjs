'use strict';

// Make another agent the manager (src/main/managerSwap.ts, owner 2026-12-08).
// The role stays on the seat "god"; the new manager takes it with a fresh
// session, the old manager gets a new id and folder with his memory and
// handoff, and the config names the new engine AND its command line.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { makeManager, swapWarnings } = loadTs('src/main/managerSwap.ts');
const { effectiveGodCommand } = loadTs('src/shared/godCommand.ts');

const NODE_LINE = 'node C:\\Users\\me\\HarnessAgents\\bin\\claude-account.cjs 1 --model claude-opus-5-5';

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-swap-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god', name: 'Eng. Sayed', provider: 'claude', cwd: home, isGod: true });
  for (const id of ['cx-1', 'pam-1', 'old-1', 'help-1', 'tmp-1', 'worker-9', 'kimi-1', 'cop-1', 'cus-1']) {
    await hive.ensureAgent({ id, name: id.toUpperCase(), provider: 'claude', cwd: home });
  }
  const root = hive.root();
  const regPath = path.join(root, 'registry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  reg.agents.god.sessionId = '8bcbdb16';
  reg.agents.god.sessionHistory = ['older-1'];
  reg.agents.god.refusedSessions = ['bad-1'];
  reg.agents['cx-1'].provider = 'codex';
  reg.agents['old-1'].archived = true;
  reg.agents['help-1'].isAssistant = true;
  reg.agents['tmp-1'].role = 'temp';
  reg.agents['kimi-1'].provider = 'kimi';
  reg.agents['cop-1'].provider = 'copilot';
  reg.agents['cus-1'].provider = 'custom';
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));
  const dir = (id) => path.join(root, 'agents', id);
  fs.writeFileSync(path.join(dir('god'), 'memory.md'), 'SAYED MEMORY');
  fs.writeFileSync(path.join(dir('god'), 'handoff.md'), 'SAYED HANDOFF');
  fs.writeFileSync(path.join(dir('god'), 'settings.json'), '{}');
  fs.writeFileSync(path.join(dir('god'), '.broker'), 'x');
  fs.writeFileSync(path.join(dir('cx-1'), 'memory.md'), 'CODEX MEMORY');
  fs.writeFileSync(path.join(dir('cx-1'), 'handoff.md'), 'CODEX HANDOFF');
  fs.writeFileSync(path.join(dir('cx-1'), 'inbox', 'm-1.json'), JSON.stringify({ id: 'm-1', from: 'pam-1', to: 'cx-1', act: 'request', subject: 's', body: 'b' }));
  fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks: [
    { id: 'T-1', title: 'open', assignee: 'cx-1', status: 'doing', dependsOn: [], priority: 1, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'T-2', title: 'done', assignee: 'cx-1', status: 'done', dependsOn: [], priority: 1, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'T-3', title: 'other', assignee: 'pam-1', status: 'todo', dependsOn: [], priority: 1, createdAt: '2026-12-01T00:00:00Z' }
  ] }, null, 2));
  let cfg = { godProvider: 'claude', godModel: 'claude-opus-5-5', godCommand: NODE_LINE };
  const deps = {
    hive,
    readConfig: () => ({ ...cfg }),
    writeConfig: (patch) => { cfg = { ...cfg, ...patch }; return cfg; },
    now: () => Date.UTC(2026, 11, 8, 12, 0, 0)
  };
  return { home, hive, root, dir, deps, config: () => cfg };
}

const swapCodex = (f) => makeManager(f.deps, 'cx-1', { model: 'gpt-5.5', command: 'codex --model gpt-5.5' });

test('a codex agent takes the god seat; the old manager gets a new id', async (t) => {
  const f = await floor(t);
  const res = swapCodex(f);
  assert.equal(res.ok, true, res.error);
  const reg = f.hive.registry();
  assert.equal(reg.godId, 'god');
  assert.equal(reg.agents.god.provider, 'codex');
  assert.equal(reg.agents.god.name, 'CX-1');
  for (const k of ['sessionId', 'sessionHistory', 'refusedSessions']) assert.equal(reg.agents.god[k], undefined, k);
  assert.match(res.sId, /^eng-sayed-[a-z0-9]+$/);
  const s = reg.agents[res.sId];
  assert.equal(s.provider, 'claude');
  assert.equal(s.role, 'Senior engineer');
  assert.equal(s.isGod, false);
  assert.equal(s.sessionId, '8bcbdb16');
  assert.equal(reg.agents['cx-1'].archived, true);
  assert.deepEqual(Object.keys(reg.agents).filter((k) => reg.agents[k].isGod), ['god']);
  // The node wrapper line is replaced, not trusted.
  assert.deepEqual(
    { p: f.config().godProvider, m: f.config().godModel, c: f.config().godCommand },
    { p: 'codex', m: 'gpt-5.5', c: 'codex --model gpt-5.5' }
  );
  assert.equal(f.hive.isGod(res.sId), false);
  assert.equal(f.hive.isGod('god'), true);
});

test('files: memory and handoff move, the backup holds all four, nothing generated is copied', async (t) => {
  const f = await floor(t);
  const res = swapCodex(f);
  assert.equal(fs.readFileSync(path.join(f.dir('god'), 'memory.md'), 'utf8'), 'CODEX MEMORY');
  assert.equal(fs.readFileSync(path.join(f.dir('god'), 'handoff.md'), 'utf8'), 'CODEX HANDOFF');
  assert.equal(fs.readFileSync(path.join(f.dir(res.sId), 'memory.md'), 'utf8'), 'SAYED MEMORY');
  const handoff = fs.readFileSync(path.join(f.dir(res.sId), 'handoff.md'), 'utf8');
  assert.ok(handoff.startsWith('SAYED HANDOFF'));
  assert.match(handoff, /never write board\.md/);
  for (const name of ['registry.json', 'tasks.json', 'god-memory.md', 'god-handoff.md', 'cx-1-memory.md', 'cx-1-handoff.md', 'config-manager.json']) {
    assert.ok(fs.existsSync(path.join(res.backupDir, name)), name);
  }
  // The backup keeps the manager's config fields only.
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(res.backupDir, 'config-manager.json'), 'utf8'))).sort(), ['godCommand', 'godModel', 'godProvider']);
  for (const name of ['cursor.json', 'settings.json', '.broker', 'identity.md']) {
    assert.ok(!fs.existsSync(path.join(f.dir(res.sId), name)), name);
  }
});

test('mail and cards: X\'s inbox moves to god; open cards follow, done cards stay', async (t) => {
  const f = await floor(t);
  swapCodex(f);
  assert.ok(fs.existsSync(path.join(f.dir('god'), 'inbox', 'm-1.json')));
  assert.ok(!fs.existsSync(path.join(f.dir('cx-1'), 'inbox', 'm-1.json')));
  const tasks = JSON.parse(fs.readFileSync(path.join(f.root, 'tasks.json'), 'utf8')).tasks;
  const by = Object.fromEntries(tasks.map((c) => [c.title, c.assignee]));
  assert.deepEqual(by, { open: 'god', done: 'cx-1', other: 'pam-1' });
});

function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p, 'base64');
    }
  };
  walk(dir);
  return out;
}

test('refusals change nothing', async (t) => {
  const f = await floor(t);
  const before = snapshot(f.home);
  const cfgBefore = JSON.stringify(f.config());
  for (const id of ['nobody', 'god', 'old-1', 'help-1', 'tmp-1', 'worker-9', 'kimi-1', 'cop-1', 'cus-1']) {
    const res = makeManager(f.deps, id, {});
    assert.equal(res.ok, false, id);
  }
  // A dry run passes and still writes nothing.
  assert.equal(makeManager(f.deps, 'cx-1', { command: 'codex', dryRun: true }).ok, true);
  assert.deepEqual(snapshot(f.home), before);
  assert.equal(JSON.stringify(f.config()), cfgBefore);
});

test('router: god and human reach the seat, the old manager has his own inbox', async (t) => {
  const f = await floor(t);
  const res = swapCodex(f);
  const godBefore = f.hive.inbox('god').length;
  f.hive.send({ to: 'god', act: 'request', subject: 'a', body: 'a' }, 'pam-1');
  f.hive.send({ to: 'human', act: 'inform', subject: 'b', body: 'b' }, 'pam-1');
  f.hive.send({ to: res.sId, act: 'request', subject: 'c', body: 'c' }, 'pam-1');
  assert.equal(f.hive.inbox('god').length, godBefore + 2);
  assert.equal(f.hive.inbox(res.sId).length, 1);
});

test('agentSpawn: a second god clears the first one\'s flag', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-two-gods-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-a', name: 'A', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'god-b', name: 'B', provider: 'claude', cwd: home, isGod: true });
  const reg = hive.registry();
  assert.equal(reg.godId, 'god-b');
  assert.equal(reg.agents['god-a'].isGod, false);
  assert.equal(hive.isGod('god-a'), false);
  assert.equal(hive.isGod('god-b'), true);
});

test('godCommand: a node wrapper line is trusted for any engine (why a swap must write it)', () => {
  assert.equal(effectiveGodCommand(NODE_LINE, 'codex --model gpt-5.5', 'codex'), NODE_LINE);
  // The engine panel's Apply now writes the line it starts.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/views/fleet/CrewCards.tsx'), 'utf8');
  assert.match(src, /godCommand: line/);
});

test('agentPrompt: /remote-control only for a Claude manager with the switch on', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-swap-prompt-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  const dir = path.join(root, 'agents', 'god');
  const prompt = (provider) => hive.injectedPrompt({ id: 'god', name: 'M', provider, cwd: home, isGod: true }, dir, root, false, false);
  assert.ok(!prompt('codex').includes('/remote-control'));
  assert.ok(!prompt('claude').includes('/remote-control'), 'off by default');
  hive.setGodRemoteControl(true);
  assert.ok(prompt('claude').includes('/remote-control'));
  assert.ok(!prompt('codex').includes('/remote-control'));
});

test('warnings by engine', () => {
  assert.deepEqual(swapWarnings('claude', true), []);
  assert.deepEqual(swapWarnings('codex', false), []);
  assert.deepEqual(swapWarnings('codex', true), ['no-remote-control']);
  assert.ok(swapWarnings('crush').includes('type-into-tui'));
  assert.ok(swapWarnings('crush').includes('no-live-roster'));
  assert.ok(swapWarnings('qwen').includes('no-live-roster'));
});

test('i18n: the strings that name the manager use {{godName}}', () => {
  const get = (obj, key) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
  const keys = ['meeting.introGod', 'mission.projects.askWhyGod', 'mission.projects.orderHintGod', 'mission.meeting.howItGoesGod', 'board.emptyBodyGod'];
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'tr', 'zh-CN']) {
    const json = JSON.parse(fs.readFileSync(path.join(__dirname, '..', `src/renderer/src/i18n/locales/${lang}.json`), 'utf8'));
    for (const k of keys) {
      const v = get(json, k);
      assert.equal(typeof v, 'string', `${lang}: ${k}`);
      assert.ok(v.includes('{{godName}}'), `${lang}: ${k}`);
      assert.ok(!/Eng\. Sayed|سيد/.test(v), `${lang}: ${k}`);
    }
  }
});
