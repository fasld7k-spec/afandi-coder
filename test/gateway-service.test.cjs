'use strict';

// The office gateway's service (src/main/gatewayService.ts): who a session may ask (the roster, paid ones
// marked, mail-only engines flagged), the refusals, the request mail from "gateway", follow-ups and cancel.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { GatewayStore } = loadTs('src/main/gatewayStore.ts');
const { createGatewayRoutes, gatewayTeam, askRefusal, requestBody, paidOf, editsOf, claudeAccountOf, folderRefusal } = loadTs('src/main/gatewayService.ts');

async function floor(t, opts = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-service-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Sayed', provider: 'claude', cwd: home, isGod: true });
  for (const [id, name, provider] of [['jim', 'Jim', 'claude'], ['pam', 'Pam', 'opencode'], ['oscar', 'Oscar', 'claude'], ['ryan', 'Ryan', 'claude'], ['kevin', 'Kevin', 'codex'], ['worker-r1', 'Temp', 'claude'], ['andy', 'Andy', 'codex']]) {
    await hive.ensureAgent({ id, name, provider, cwd: home });
  }
  await hive.ensureAgent({ id: 'prep', name: 'Prep', provider: 'claude', cwd: home, isAssistant: true });
  await hive.ensureAgent({ id: 'secretary', name: 'Angela', provider: 'claude', cwd: home, isSecretary: true });
  // A registry agent whose card is gone from the floor: mail could not wake him (localDemandAllowed).
  await hive.ensureAgent({ id: 'toby', name: 'Toby', provider: 'claude', cwd: home });
  const root = hive.root();
  // The asker's project, and a stand-in for the user's home folder: real folders outside the office.
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-proj-'));
  const userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-home-'));
  t.after(() => { fs.rmSync(proj, { recursive: true, force: true }); fs.rmSync(userHome, { recursive: true, force: true }); });
  const userData = path.join(home, 'userData');
  const regPath = path.join(root, 'registry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  reg.agents.oscar.onHold = true;
  reg.agents.ryan.archived = true;
  reg.agents.jim.status = 'working';
  reg.agents.andy.sleeping = true;
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));
  const store = new GatewayStore({ file: () => path.join(home, 'userData', 'gateway', 'requests.json') });
  store.load();
  hive.setGatewayIntercept((m) => store.accept(m));
  // This run's BYOK keys per agent (spawnAgent's notePaidKey): pam started on a saved key.
  const keys = new Map(Object.entries(opts.keys ?? { pam: 'paid' }));
  const paused = new Set(opts.paused ?? ['kevin']);
  const access = { full: false };
  // roster.json: cards of employees who never started here have no registry row.
  const roster = {
    agents: [
      { id: 'jim', name: 'Jim', description: 'Backend', command: 'node C:/HarnessAgents/bin/claude-account.cjs 1' },
      { id: 'pam', name: 'Pam', provider: 'opencode' },
      { id: 'kevin', name: 'Kevin', provider: 'codex', command: 'codex -a never -s workspace-write' },
      { id: 'andy', name: 'Andy', provider: 'codex' },
      { id: 'sonnet-api', name: 'Sonnet API', command: 'node C:/HarnessAgents/bin/claude-account.cjs 2' },
      { id: 'cody', name: 'Cody', command: 'codex -a never -s workspace-write' },
      { id: 'kim', name: 'Kim', command: 'kimi' },
      { id: 'angie', name: 'Angie', provider: 'claude', isSecretary: true },
      { id: 'opus-api', name: 'Opus API', description: 'Reviewer', provider: 'claude', command: 'node C:/HarnessAgents/bin/claude-account.cjs 3' },
      { id: 'nabil', name: 'Nabil', provider: 'codex', command: 'codex -a never -s workspace-write', neverStarted: true },
      { id: 'gemma', name: 'Gemma', command: 'gemini --approval-mode=yolo' },
      { id: 'olga', name: 'Olga', provider: 'opencode', command: 'opencode --auto' },
      { id: 'gone', name: 'Gone', provider: 'claude', archived: true },
      { id: 'retired', name: 'Retired', provider: 'claude', retiredOn: '2026-12-01' },
      { id: 'worker-x9', name: 'Temp card', provider: 'claude' },
      { id: 'held', name: 'Held', provider: 'claude', onHold: true },
      { id: 'helper', name: 'Helper', provider: 'claude', isAssistant: true }
    ],
    archived: [{ id: 'arch', name: 'Archived', provider: 'claude' }],
    restorable: [{ id: 'rest', name: 'Rest', provider: 'crush', command: 'crush --yolo' }]
  };
  const deps = {
    hive, store,
    token: () => 'tok',
    on: () => true,
    roster: () => roster,
    paidKeyState: (id) => keys.get(id) ?? 'unknown',
    fullAccess: () => access.full,
    deliveryPaused: (id) => paused.has(id),
    officeRoots: () => [root, home, userData],
    homeDir: () => userHome,
    platform: 'win32'
  };
  const routes = createGatewayRoutes(deps);
  const inbox = (id) => {
    const dir = path.join(root, 'agents', id, 'inbox');
    try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch { return []; }
  };
  return { home, hive, root, store, deps, routes, inbox, keys, paused, access, roster, proj, userHome, userData };
}

test('team is the roster, and leaves out the unofferable', async (t) => {
  const f = await floor(t);
  const r = f.routes.team();
  assert.equal(r.status, 200);
  const rows = r.body.team;
  assert.deepEqual(rows.map((x) => x.id).sort(), ['andy', 'cody', 'gemma', 'god-1', 'jim', 'kim', 'nabil', 'olga', 'opus-api', 'pam', 'rest', 'sonnet-api']);
  assert.equal(rows[0].id, 'god-1', 'the manager first');
  const god = rows.find((x) => x.id === 'god-1');
  assert.equal(god.isManager, true);
  assert.equal(god.name, 'Sayed');
  assert.equal(rows.find((x) => x.id === 'jim').state, 'working');
  assert.equal(rows.find((x) => x.id === 'jim').engine, 'claude');
  assert.equal(rows.find((x) => x.id === 'andy').state, 'asleep', 'a sleeping registry agent');
  for (const row of rows) for (const k of ['token', 'key', 'account', 'cwd', 'sessionId', 'command']) assert.equal(k in row, false);
});

test('roster-only employees are listed asleep', async (t) => {
  const f = await floor(t);
  const rows = gatewayTeam(f.hive.registry(), f.deps);
  const opus = rows.find((x) => x.id === 'opus-api');
  assert.deepEqual(opus, { id: 'opus-api', name: 'Opus API', role: 'Reviewer', engine: 'claude', isManager: false, state: 'asleep', paid: true, edits: 'folder' });
  const nabil = rows.find((x) => x.id === 'nabil');
  assert.equal(nabil.state, 'asleep', 'never started here');
  assert.equal(nabil.engine, 'codex');
  assert.equal(rows.find((x) => x.id === 'gemma').engine, 'gemini', 'engine from the command line');
  assert.equal(rows.find((x) => x.id === 'rest').engine, 'crush', 'a restorable card counts');
  for (const id of ['gone', 'retired', 'arch', 'worker-x9', 'held', 'helper', 'secretary', 'angie', 'toby']) assert.equal(rows.some((x) => x.id === id), false, id);
  // A card with no provider: the engine its start runs (its command; the Claude launcher is claude).
  assert.equal(rows.find((x) => x.id === 'cody').engine, 'codex', 'a provider-less codex card');
  assert.equal(rows.find((x) => x.id === 'sonnet-api').engine, 'claude', 'the launcher with no provider');
  assert.equal(rows.find((x) => x.id === 'kim').engine, 'kimi');
  assert.equal(askRefusal(f.hive.registry(), 'opus-api', f.deps), null);
  assert.equal(askRefusal(f.hive.registry(), 'nabil', f.deps), null);
});

test('paid employees are offered and marked paid', async (t) => {
  const f = await floor(t);
  const team = () => gatewayTeam(f.hive.registry(), f.deps);
  assert.equal(askRefusal(f.hive.registry(), 'pam', f.deps), null, 'a paid key is no reason to refuse');
  assert.equal(team().find((x) => x.id === 'pam').paid, true);
  assert.equal(team().find((x) => x.id === 'olga').paid, 'unknown', 'a BYOK engine not started this run');
  assert.equal(team().find((x) => x.id === 'opus-api').paid, true, 'Claude account 3 is the API key');
  assert.equal(team().find((x) => x.id === 'jim').paid, false, 'Claude account 1 is a subscription');
  assert.equal(team().find((x) => x.id === 'god-1').paid, false);
  f.keys.set('pam', 'free');
  assert.equal(team().find((x) => x.id === 'pam').paid, false);
  assert.equal(team().find((x) => x.id === 'sonnet-api').paid, false, 'Claude account 2 is a sign-in');
  const r = f.routes.ask({ to: 'opus-api', text: 'review it', cwd: f.proj });
  assert.equal(r.status, 200);
  assert.equal(r.body.to, 'opus-api');
  assert.equal(f.store.get(r.body.id).msgIds.length, 1);
});

test('paidOf by engine and launcher account', () => {
  assert.equal(claudeAccountOf('node C:/HarnessAgents/bin/claude-account.cjs 3'), '3');
  assert.equal(claudeAccountOf('"C:/Program Files/nodejs/node.exe" "I:/x y/claude-account.js" 2 --model opus'), '2');
  assert.equal(claudeAccountOf('claude --model opus'), null);
  assert.equal(paidOf('claude', 'node C:/b/claude-account.cjs 3', 'unknown'), true);
  assert.equal(paidOf('claude', 'node C:/b/claude-account.cjs 1', 'unknown'), false);
  assert.equal(paidOf('claude', 'node C:/b/claude-account.cjs 2', 'unknown'), false);
  assert.equal(paidOf('claude', 'node C:/b/claude-account.cjs 4', 'unknown'), true, 'any account without a login of its own');
  assert.equal(paidOf('claude', undefined, 'unknown'), false);
  for (const p of ['opencode', 'crush', 'pi', 'qwen']) {
    assert.equal(paidOf(p, undefined, 'unknown'), 'unknown', p);
    assert.equal(paidOf(p, undefined, 'paid'), true, p);
    assert.equal(paidOf(p, undefined, 'free'), false, p);
  }
  for (const p of ['codex', 'gemini', 'antigravity']) assert.equal(paidOf(p, undefined, 'unknown'), false, p);
});

test('mail-only engines are flagged', async (t) => {
  const f = await floor(t);
  f.paused.clear();
  const team = () => gatewayTeam(f.hive.registry(), f.deps);
  assert.equal(team().find((x) => x.id === 'kevin').edits, 'mail-only', 'codex in its workspace-write sandbox');
  assert.equal(team().find((x) => x.id === 'gemma').edits, 'mail-only');
  assert.equal(team().find((x) => x.id === 'jim').edits, 'folder');
  assert.equal(team().find((x) => x.id === 'olga').edits, 'folder');
  f.access.full = true;
  assert.equal(team().find((x) => x.id === 'kevin').edits, 'folder', 'wider access: danger-full-access');
  assert.equal(team().find((x) => x.id === 'gemma').edits, 'mail-only', 'wider access does not widen gemini');
  f.access.full = false;
  assert.equal(team().find((x) => x.id === 'kim').edits, 'mail-only', 'an engine not checked');
  const r = f.routes.ask({ to: 'kevin', text: 'write the parser', cwd: f.proj });
  assert.equal(r.status, 200);
  const m = f.inbox('kevin').find((x) => x.from === 'gateway');
  assert.match(m.body, /cannot write outside its own folder/);
  assert.ok(m.body.includes(f.proj));
  assert.doesNotMatch(m.body, /Work directly in/);
});

test('editsOf per engine', () => {
  for (const p of ['opencode', 'crush', 'pi']) {
    assert.equal(editsOf(p, undefined, false), 'folder', p);
    assert.equal(editsOf(p, undefined, true), 'folder', p);
  }
  for (const p of ['gemini', 'qwen']) {
    assert.equal(editsOf(p, undefined, false), 'mail-only', p);
    assert.equal(editsOf(p, undefined, true), 'mail-only', p);
  }
  // Not checked: mail-only, wider access or not.
  for (const p of ['cursor', 'copilot', 'grok', 'kimi', 'custom']) {
    assert.equal(editsOf(p, undefined, false), 'mail-only', p);
    assert.equal(editsOf(p, undefined, true), 'mail-only', p);
  }
  // Claude: no Bash sandbox on Windows; elsewhere its sandbox writes only its own folders unless wider access.
  assert.equal(editsOf('claude', undefined, false, 'win32'), 'folder');
  assert.equal(editsOf('claude', undefined, true, 'win32'), 'folder');
  assert.equal(editsOf('claude', undefined, false, 'linux'), 'mail-only');
  assert.equal(editsOf('claude', undefined, false, 'darwin'), 'mail-only');
  assert.equal(editsOf('claude', undefined, true, 'darwin'), 'folder');
  assert.equal(editsOf('antigravity', 'agy --dangerously-skip-permissions', false), 'mail-only');
  assert.equal(editsOf('antigravity', 'agy', true), 'folder');
  assert.equal(editsOf('codex', 'codex -a never -s workspace-write', false), 'mail-only');
  assert.equal(editsOf('codex', 'codex -a never -s workspace-write', true), 'folder');
  assert.equal(editsOf('codex', 'codex -s danger-full-access', false), 'folder');
  assert.equal(editsOf('codex', 'codex --sandbox=danger-full-access', false), 'folder');
  assert.equal(editsOf('codex', 'codex --dangerously-bypass-approvals-and-sandbox', false), 'folder');
});

test('ask refuses with reasons', async (t) => {
  const f = await floor(t);
  const reg = f.hive.registry();
  assert.match(askRefusal(reg, 'nobody', f.deps), /no one/i);
  assert.match(askRefusal(reg, 'ryan', f.deps), /archived|stopped/i);
  assert.match(askRefusal(reg, 'oscar', f.deps), /1:1|held/i);
  assert.match(askRefusal(reg, 'kevin', f.deps), /paused/i);
  assert.match(askRefusal(reg, 'prep', f.deps), /assistant/i);
  assert.match(askRefusal(reg, 'worker-r1', f.deps), /temp/i);
  assert.match(askRefusal(reg, 'worker-x9', f.deps), /temp/i);
  assert.match(askRefusal(reg, 'gone', f.deps), /archived/i);
  assert.match(askRefusal(reg, 'retired', f.deps), /archived/i);
  assert.match(askRefusal(reg, 'held', f.deps), /1:1|held/i);
  assert.match(askRefusal(reg, 'helper', f.deps), /assistant/i);
  assert.match(askRefusal(reg, 'arch', f.deps), /no one/i, 'only the archived list has it');
  assert.match(askRefusal(reg, 'secretary', f.deps), /secretary/i);
  assert.match(askRefusal(reg, 'angie', f.deps), /secretary/i, 'a secretary card');
  assert.match(askRefusal(reg, 'toby', f.deps), /not on the current team/i, 'a registry row with no card on the floor');
  f.paused.add('nabil');
  assert.match(askRefusal(reg, 'nabil', f.deps), /paused/i);
  assert.equal(askRefusal(reg, 'pam', f.deps), null);
  assert.equal(askRefusal(reg, 'jim', f.deps), null);
  assert.equal(askRefusal(reg, 'god', f.deps), null);
  assert.equal(askRefusal(reg, 'manager', f.deps), null);
  const refused = f.routes.ask({ to: 'oscar', text: 'hi' });
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /Oscar/);
});

test('ask delivers mail from gateway', async (t) => {
  const f = await floor(t);
  const before = f.inbox('god-1').length;
  const r = f.routes.ask({ to: 'god', text: 'say PONG', session: 's', cwd: f.proj });
  assert.equal(r.status, 200);
  assert.match(r.body.id, /^GW-[A-Z2-7]{6}$/);
  assert.equal(r.body.delivered, true);
  assert.equal(r.body.to, 'god');
  const mails = f.inbox('god-1');
  assert.equal(mails.length, before + 1);
  const m = mails.find((x) => x.from === 'gateway');
  assert.equal(m.subject, `[Claude Code ${r.body.id}] say PONG`);
  assert.equal(m.conversation, 'gw-' + r.body.id);
  assert.equal(m.act, 'request');
  assert.ok(m.body.startsWith('say PONG'));
  assert.ok(m.body.includes('md-send --to gateway --conversation gw-' + r.body.id));
  assert.equal(f.store.get(r.body.id).msgIds[0], m.id);
  const viaManager = f.routes.ask({ to: 'manager', text: 'again' });
  assert.equal(viaManager.body.to, 'god');
});

test('ask to an employee goes to that employee', async (t) => {
  const f = await floor(t);
  const r = f.routes.ask({ to: 'jim', text: 'review this diff', title: 'Review' });
  assert.equal(r.status, 200);
  assert.equal(r.body.to, 'jim');
  const m = f.inbox('jim').find((x) => x.from === 'gateway');
  assert.equal(m.subject, `[Claude Code ${r.body.id}] Review`);
});

test('text arrives unchanged', async (t) => {
  const f = await floor(t);
  const text = 'a "q" \\ C:\\Users\\x\\y.txt عربي';
  const r = f.routes.ask({ to: 'god', text });
  assert.equal(r.status, 200);
  const m = f.inbox('god-1').find((x) => x.from === 'gateway');
  assert.ok(m.body.startsWith(text));
});

test('title is the first line cut to 120', async (t) => {
  const f = await floor(t);
  const long = 'x'.repeat(200) + '\nsecond line';
  const r = f.routes.ask({ to: 'god', text: long });
  assert.equal(f.store.get(r.body.id).title, 'x'.repeat(120));
});

test('empty or oversized text', async (t) => {
  const f = await floor(t);
  assert.equal(f.routes.ask({ to: 'god', text: '' }).status, 400);
  assert.equal(f.routes.ask({ to: 'god', text: '   ' }).status, 400);
  assert.equal(f.routes.ask({ to: 'god' }).status, 400);
  assert.equal(f.routes.ask({ to: 'god', text: 'x'.repeat(65537) }).status, 413);
  assert.equal(f.routes.ask(null).status, 400);
});

test('cwd inside the office is refused', async (t) => {
  const f = await floor(t);
  const r = f.routes.ask({ to: 'god', text: 'hi', cwd: path.join(f.root, 'agents', 'jim') });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /office/);
});

// Review 2026-12-12 (HIGH): only a cwd INSIDE the hive was refused, so harnessHome itself (roster.json, the manager's
// folder), a folder above it, the user's home or a drive root passed, and an employee was told to edit there.
test('the asker folder must be a real project folder: office folders, their parents, home and drive roots are refused', async (t) => {
  const f = await floor(t);
  const ask = (cwd) => f.routes.ask({ to: 'jim', text: 'fix it', cwd });
  const refused = (cwd, status, re, what) => {
    const r = ask(cwd);
    assert.equal(r.status, status, `${what}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, re, what);
  };
  fs.mkdirSync(f.userData, { recursive: true });
  refused(f.home, 403, /office/, 'harnessHome itself');
  refused(f.root, 403, /office/, 'the hive root');
  refused(f.userData, 403, /office/, "the app's data folder");
  refused(path.join(f.home, 'some', '..'), 403, /office/, 'harnessHome spelled another way');
  refused(path.dirname(f.home), 403, /holds the office/, 'a parent of harnessHome');
  refused(f.userHome, 403, /home folder/, 'the home folder');
  refused(path.parse(f.proj).root, 403, /drive root/, 'a drive root');
  refused('proj/sub', 400, /not an absolute path/, 'a relative folder');
  refused(path.join(f.proj, 'no-such-dir'), 400, /does not exist/, 'a folder that does not exist');
  const file = path.join(f.proj, 'a.txt');
  fs.writeFileSync(file, 'x');
  refused(file, 400, /not a folder/, 'a file');
  // A link in a project folder that leads into the office is the office.
  const link = path.join(f.proj, 'link-to-office');
  let linked = false;
  try { fs.symlinkSync(f.root, link, 'junction'); linked = true; } catch { /* links not allowed here */ }
  if (linked) refused(link, 403, /office/, 'a junction into the office');
  // Nothing was sent for any of them.
  assert.equal(f.inbox('jim').filter((x) => x.from === 'gateway').length, 0);
  // A project folder, and one inside the home folder, are fine; no folder at all answers by mail.
  const sub = path.join(f.proj, 'pkg');
  fs.mkdirSync(sub);
  assert.equal(ask(f.proj).status, 200);
  assert.equal(ask(sub).status, 200);
  const inHome = path.join(f.userHome, 'code');
  fs.mkdirSync(inHome);
  assert.equal(ask(inHome).status, 200, 'a project inside the home folder');
  const none = f.routes.ask({ to: 'jim', text: 'just tell me' });
  assert.equal(none.status, 200);
  const mail = f.inbox('jim').find((x) => x.from === 'gateway' && x.body.startsWith('just tell me'));
  assert.match(mail.body, /no folder: answer in the mail itself/);
});

test('folderRefusal on its own', (t) => {
  const office = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-office-'));
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-p-'));
  t.after(() => { fs.rmSync(office, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true }); });
  assert.equal(folderRefusal(proj, [office], ''), null);
  assert.equal(folderRefusal(proj, ['', office], os.homedir()), null, 'an empty root is skipped');
  assert.equal(folderRefusal(office, [office], '').status, 403);
  assert.equal(folderRefusal(path.dirname(office), [office], '').status, 403);
  assert.equal(folderRefusal(os.homedir(), [], os.homedir()).status, 403);
});

test('too many open requests', async (t) => {
  const f = await floor(t);
  for (let i = 0; i < 20; i++) assert.equal(f.routes.ask({ to: 'god', text: `t${i}` }).status, 200);
  const r = f.routes.ask({ to: 'god', text: 'one more' });
  assert.equal(r.status, 429);
});

test('get answers the record, and waits for a change', async (t) => {
  const f = await floor(t);
  const { id } = f.routes.ask({ to: 'jim', text: 'say PONG' }).body;
  const now = await f.routes.get(id, 0);
  assert.equal(now.status, 200);
  assert.equal(now.body.status, 'sent');
  assert.equal('msgIds' in now.body, false);
  const waiting = f.routes.get(id, 5);
  setTimeout(() => f.store.accept({ id: 'r1', to: 'gateway', from: 'jim', act: 'done', subject: 's', body: 'PONG', conversation: 'gw-' + id, in_reply_to: null }), 30);
  const after = await waiting;
  assert.equal(after.body.status, 'answered');
  assert.equal(after.body.replies[0].body, 'PONG');
  assert.equal((await f.routes.get('GW-ZZZZZZ', 0)).status, 404);
});

test('reply reopens and threads', async (t) => {
  const f = await floor(t);
  const { id } = f.routes.ask({ to: 'jim', text: 'q' }).body;
  f.store.accept({ id: 'r-done', to: 'gateway', from: 'jim', act: 'done', subject: 's', body: 'A', conversation: 'gw-' + id, in_reply_to: null });
  assert.equal(f.store.get(id).status, 'answered');
  const r = f.routes.reply(id, { text: 'one more' });
  assert.equal(r.status, 200);
  assert.equal(f.store.get(id).status, 'sent');
  const follow = f.inbox('jim').filter((x) => x.from === 'gateway').find((x) => x.in_reply_to === 'r-done');
  assert.ok(follow);
  assert.equal(follow.conversation, 'gw-' + id);
  assert.ok(follow.body.startsWith('one more'));
  assert.equal(f.store.get(id).msgIds.length, 2);
  assert.equal(f.routes.reply(id, { text: '' }).status, 400);
  assert.equal(f.routes.reply('GW-ZZZZZZ', { text: 'x' }).status, 404);
});

test('cancel', async (t) => {
  const f = await floor(t);
  const { id } = f.routes.ask({ to: 'god', text: 'q' }).body;
  const r = f.routes.cancel(id);
  assert.equal(r.status, 200);
  assert.equal(f.store.get(id).status, 'cancelled');
  assert.equal(f.routes.cancel('GW-ZZZZZZ').status, 404);
});

test('list answers recent requests', async (t) => {
  const f = await floor(t);
  f.routes.ask({ to: 'god', text: 'a' });
  const r = f.routes.list(5);
  assert.equal(r.status, 200);
  assert.equal(r.body.asks.length, 1);
});

test('requestBody names the folder and the work-there rules', () => {
  const body = requestBody('do X', { id: 'GW-ABCDEF', session: 'proj', cwd: 'I:/proj' });
  assert.ok(body.startsWith('do X'));
  assert.match(body, /proj/);
  assert.match(body, /GW-ABCDEF/);
  assert.match(body, /md-send --to gateway --conversation gw-GW-ABCDEF --act done/);
  assert.match(body, /--act query/);
  assert.match(body, /Work directly in the asker's folder «I:\/proj»/);
  assert.match(body, /edit its files/);
  assert.match(body, /Do not commit, push, or delete anything outside the task unless the request says so/);
  assert.match(body, /own checks/);
  assert.match(body, /what changed \(the files\) and what is left/);
  assert.doesNotMatch(body, /do not edit the asker's folder/i);
  assert.doesNotMatch(body, /paid API keys/, 'paid employees may take it');
  assert.match(body, /hire or start a temp/);
  const mail = requestBody('do X', { id: 'GW-ABCDEF', session: 'proj', cwd: 'I:/proj' }, 'mail-only');
  assert.match(mail, /cannot write outside its own folder/);
  assert.match(mail, /I:\/proj/);
  assert.doesNotMatch(mail, /Work directly/);
  const none = requestBody('do X', { id: 'GW-ABCDEF' });
  assert.match(none, /no folder: answer in the mail itself/);
});

test('ask carries the asker folder into the mail', async (t) => {
  const f = await floor(t);
  const r = f.routes.ask({ to: 'jim', text: 'fix the bug', session: 'app', cwd: f.proj });
  assert.equal(r.status, 200);
  const m = f.inbox('jim').find((x) => x.from === 'gateway');
  assert.ok(m.body.includes(`Work directly in the asker's folder «${f.proj}»`));
  const follow = f.routes.reply(r.body.id, { text: 'and the test' });
  assert.equal(follow.status, 200);
  const again = f.inbox('jim').filter((x) => x.from === 'gateway').find((x) => x.body.startsWith('and the test'));
  assert.ok(again.body.includes(f.proj));
});

test('list carries unmatched replies', async (t) => {
  const f = await floor(t);
  f.store.accept({ id: 'lost-1', to: 'gateway', from: 'jim', act: 'done', subject: 'no id', body: 'here is the answer', conversation: 'conv-x', in_reply_to: null });
  const r = f.routes.list(5);
  assert.equal(r.body.unmatched.length, 1);
  assert.equal(r.body.unmatched[0].body, 'here is the answer');
  assert.equal(r.body.unmatched[0].from, 'jim');
});
