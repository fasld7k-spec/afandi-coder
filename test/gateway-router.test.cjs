'use strict';

// The router and the office gateway: mail an agent sends to "gateway" goes to the
// gateway store (hive.setGatewayIntercept) and is never delivered; a request from
// the sender "gateway" reaches its agent; "gateway" is a reserved id; PROTOCOL.md
// tells agents how to answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { GatewayStore } = loadTs('src/main/gatewayStore.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-router-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'jim', name: 'Jim', provider: 'claude', cwd: home });
  const root = hive.root();
  const store = new GatewayStore({ file: () => path.join(home, 'userData', 'gateway', 'requests.json') });
  store.load();
  hive.setGatewayIntercept((m) => store.accept(m));
  const agentDir = (id) => path.join(root, 'agents', id);
  const inboxFiles = (id) => {
    try { return fs.readdirSync(path.join(agentDir(id), 'inbox')).filter((f) => f.endsWith('.json')); } catch { return []; }
  };
  const logLines = () => fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  let n = 0;
  const draft = (id, msg) => {
    fs.writeFileSync(path.join(agentDir(id), 'outbox', `d${++n}.json`), JSON.stringify(msg), 'utf8');
    return hive.routeOnce();
  };
  return { home, hive, root, store, agentDir, inboxFiles, logLines, draft };
}

test('reply to gateway is filed and never delivered', async (t) => {
  const f = await floor(t);
  const r = f.store.create({ to: 'jim', title: 'say PONG' });
  const godBefore = f.inboxFiles('god-1').length;
  const jimBefore = f.inboxFiles('jim').length;
  await f.draft('jim', { to: 'gateway', act: 'done', conversation: 'gw-' + r.id, subject: 'x', body: 'PONG' });
  const got = f.store.get(r.id);
  assert.equal(got.replies.length, 1);
  assert.equal(got.replies[0].body, 'PONG');
  assert.equal(got.replies[0].from, 'jim');
  assert.equal(got.status, 'answered');
  assert.equal(f.inboxFiles('god-1').length, godBefore);
  assert.equal(f.inboxFiles('jim').length, jimBefore);
  assert.equal(fs.existsSync(f.agentDir('gateway')), false);
});

test('an unmatched reply to gateway reaches no one', async (t) => {
  const f = await floor(t);
  const godBefore = f.inboxFiles('god-1').length;
  await f.draft('jim', { to: 'gateway', act: 'done', subject: 'no id here', body: 'lost?' });
  assert.equal(f.store.unmatched().length, 1);
  assert.equal(f.inboxFiles('god-1').length, godBefore);
});

test('mail to gateway with no intercept is dropped and logged', async (t) => {
  const f = await floor(t);
  f.hive.setGatewayIntercept(null);
  const godBefore = f.inboxFiles('god-1').length;
  await f.draft('jim', { to: 'gateway', act: 'done', subject: 'x', body: 'y' });
  assert.ok(f.logLines().some((e) => e.kind === 'gateway-drop'));
  assert.equal(f.inboxFiles('god-1').length, godBefore);
  assert.equal(fs.existsSync(f.agentDir('gateway')), false);
});

test('request from gateway reaches god', async (t) => {
  const f = await floor(t);
  const godBefore = f.inboxFiles('god-1').length;
  const msg = f.hive.send({ to: 'god', act: 'request', subject: '[Claude Code] t', body: 'say PONG', conversation: 'gw-GW-AAAAAA' }, 'gateway');
  assert.equal(msg.from, 'gateway');
  const files = f.inboxFiles('god-1');
  assert.equal(files.length, godBefore + 1);
  const latest = files.map((x) => JSON.parse(fs.readFileSync(path.join(f.agentDir('god-1'), 'inbox', x), 'utf8'))).find((m) => m.id === msg.id);
  assert.ok(latest);
  assert.equal(latest.from, 'gateway');
  assert.equal(latest.subject, '[Claude Code] t');
});

test('gateway is reserved', async (t) => {
  const f = await floor(t);
  await assert.rejects(() => f.hive.ensureAgent({ id: 'gateway', name: 'x', provider: 'claude', cwd: f.home }), /reserved/);
});

test('PROTOCOL.md mentions the gateway rule', async (t) => {
  const f = await floor(t);
  const text = fs.readFileSync(path.join(f.root, 'PROTOCOL.md'), 'utf8');
  assert.match(text, /--to gateway/);
  assert.match(text, /never use the office gateway/);
});
