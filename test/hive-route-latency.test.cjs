'use strict';

/**
 * 9 Dec 2026: idle delivery latency and wake noise.
 *  - the router runs on fs.watch events (poll kept as fallback),
 *  - a half-written draft is retried by the router loop, not quarantined,
 *  - a "stand by" broadcast and a status-only reply to the manager are filed
 *    as quiet notes that never wake on their own.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { isOutboxDraftEvent } = loadTs('src/main/hive/router.ts');
const { isStandByBroadcast, isStatusOnlyReply, isQuietNote, STANDBY_PREFIX, STATUS_PREFIX } = loadTs('src/shared/broadcast.ts');
const { wakesReceiver } = loadTs('src/shared/hiveNudge.ts');

async function floor(t, workers = ['dev-1']) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-route-latency-'));
  const hive = new HiveManager(() => home);
  t.after(() => { hive.stopRouter(); try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* a late git write; temp dir */ } });
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const id of workers) await hive.ensureAgent({ id, name: id, provider: 'claude', cwd: home });
  const outbox = (id) => path.join(home, 'hive', 'agents', id, 'outbox');
  return { hive, home, outbox };
}

test('watch events: only outbox drafts trigger a pass', () => {
  assert.equal(isOutboxDraftEvent('dev-1\\outbox\\a.json'), true);
  assert.equal(isOutboxDraftEvent('dev-1/outbox/a.json'), true);
  assert.equal(isOutboxDraftEvent('dev-1/outbox'), true);
  assert.equal(isOutboxDraftEvent(null), true);
  assert.equal(isOutboxDraftEvent('dev-1/outbox/.sent/a.json'), false);
  assert.equal(isOutboxDraftEvent('dev-1/outbox/.sent'), false);
  assert.equal(isOutboxDraftEvent('dev-1/inbox/a.json'), false);
  assert.equal(isOutboxDraftEvent('dev-1/outbox/a.json.tmp'), false);
  assert.equal(isOutboxDraftEvent('dev-1'), false);
});

test('a young unparsable draft is left for the next pass; an old one is quarantined', async (t) => {
  const { hive, outbox } = await floor(t);
  const file = path.join(outbox('dev-1'), 'half.json');
  fs.writeFileSync(file, '{"to":"god","subject":"half', 'utf8');
  assert.equal(hive.routeOnce({ waitYoung: true }), 0);
  assert.equal(fs.existsSync(file), true, 'still in the outbox');
  assert.equal(fs.existsSync(path.join(outbox('dev-1'), '.sent', 'bad-half.json')), false);
  const old = new Date(Date.now() - 5000);
  fs.utimesSync(file, old, old);
  hive.routeOnce({ waitYoung: true });
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(path.join(outbox('dev-1'), '.sent', 'bad-half.json')), true);
});

test('a young draft finished by its writer is routed', async (t) => {
  const { hive, outbox } = await floor(t);
  const file = path.join(outbox('dev-1'), 'late.json');
  fs.writeFileSync(file, '{"to":"god","act":"inform","subj', 'utf8');
  assert.equal(hive.routeOnce({ waitYoung: true }), 0);
  fs.writeFileSync(file, JSON.stringify({ to: 'god', act: 'inform', subject: 'tests pass', body: 'PR ready' }), 'utf8');
  assert.equal(hive.routeOnce({ waitYoung: true }), 1);
  assert.equal(hive.inbox('god-1')[0].subject, 'tests pass');
});

test('the router delivers on a file event well before the poll', async (t) => {
  const { hive, outbox } = await floor(t);
  hive.startRouter(60_000); // poll far away: only the watcher can deliver in time
  const started = Date.now();
  fs.writeFileSync(path.join(outbox('dev-1'), 'fast.json'), JSON.stringify({ to: 'god', act: 'inform', subject: 'fast', body: 'x' }), 'utf8');
  while (Date.now() - started < 3000 && !hive.inbox('god-1').length) await new Promise((r) => setTimeout(r, 20));
  const took = Date.now() - started;
  assert.equal(hive.inbox('god-1').length, 1, 'delivered by the watcher');
  assert.ok(took < 1500, `delivered in ${took} ms`);
});

test('stand-by broadcasts are recognised narrowly', () => {
  const b = (subject, body = '', extra = {}) => ({ to: 'broadcast', act: 'inform', subject, body, ...extra });
  assert.equal(isStandByBroadcast(b('Stand by')), true);
  assert.equal(isStandByBroadcast(b('Everyone: stand by for further instructions.')), true);
  assert.equal(isStandByBroadcast(b('HOLD', 'Please wait for my next orders')), true);
  assert.equal(isStandByBroadcast(b('standby')), true);
  assert.equal(isStandByBroadcast(b('Stop all work now')), false);
  assert.equal(isStandByBroadcast(b('Pause')), false);
  assert.equal(isStandByBroadcast(b('Stand down')), false);
  assert.equal(isStandByBroadcast(b('Hold', 'the frontend merge until QA signs off')), false);
  assert.equal(isStandByBroadcast(b('Stand by?')), false);
  assert.equal(isStandByBroadcast(b('Stand by', '', { act: 'request' })), false);
  assert.equal(isStandByBroadcast(b('Stand by', '', { requires_reply: true })), false);
  assert.equal(isStandByBroadcast({ to: 'dev-1', act: 'inform', subject: 'Stand by', body: '' }), false);
});

test('status-only replies are recognised narrowly', () => {
  const r = (subject, body = '', extra = {}) => ({ to: 'god', act: 'inform', subject, body, ...extra });
  assert.equal(isStatusOnlyReply(r('status: idle')), true);
  assert.equal(isStatusOnlyReply(r('ack')), true);
  assert.equal(isStatusOnlyReply(r('Re: stand by', 'Acknowledged, standing by.')), true);
  assert.equal(isStatusOnlyReply(r('Noted', 'I am idle and waiting for the next task')), true);
  assert.equal(isStatusOnlyReply(r('ready')), false, 'a ready signal still wakes');
  assert.equal(isStatusOnlyReply(r('ack', 'but the build fails on main')), false);
  assert.equal(isStatusOnlyReply(r('status: idle', '', { act: 'done' })), false);
  assert.equal(isStatusOnlyReply(r('status: idle', '', { act: 'query' })), false);
  assert.equal(isStatusOnlyReply(r('idle', '', { needs_human: true })), false);
  assert.equal(isStatusOnlyReply(r('ack?')), false);
  assert.equal(isStatusOnlyReply(r('status: idle', '', { in_reply_to: 'm-123' })), false, 'an answer still wakes');
  assert.equal(isStatusOnlyReply(r('status: idle', '', { in_reply_to: null })), true);
});

test('quiet notes never wake; other notes keep their rules', () => {
  const now = Date.now();
  const old = new Date(now - 24 * 3600_000).toISOString();
  assert.equal(isQuietNote({ act: 'note', subject: `${STANDBY_PREFIX} Stand by` }), true);
  assert.equal(isQuietNote({ act: 'inform', subject: `${STANDBY_PREFIX} Stand by` }), false);
  assert.equal(wakesReceiver({ act: 'note', from: 'god-1', subject: `${STANDBY_PREFIX} Stand by`, created_at: old }, now), false);
  assert.equal(wakesReceiver({ act: 'note', from: 'dev-1', subject: `${STATUS_PREFIX} ack`, created_at: old }, now), false);
  assert.equal(wakesReceiver({ act: 'note', from: 'dev-1', subject: 'plain note', created_at: old }, now), true);
  assert.equal(wakesReceiver({ act: 'inform', from: 'dev-1', subject: 'ack' }, now), true);
});

test('a stand-by broadcast is filed as a quiet note in every live inbox', async (t) => {
  const { hive, outbox } = await floor(t, ['dev-1', 'dev-2', 'dev-3']);
  const seen = [];
  hive.emit = (channel, payload) => { if (channel === 'hive:message') seen.push(payload); };
  fs.writeFileSync(path.join(outbox('god-1'), 'hold.json'), JSON.stringify({ to: 'broadcast', act: 'inform', subject: 'Stand by', body: 'Wait for further instructions.' }), 'utf8');
  assert.equal(hive.routeOnce(), 1);
  for (const id of ['dev-1', 'dev-2', 'dev-3']) {
    const inbox = hive.inbox(id);
    assert.equal(inbox.length, 1, id);
    assert.equal(inbox[0].act, 'note');
    assert.ok(inbox[0].subject.startsWith(STANDBY_PREFIX));
    assert.equal(wakesReceiver(inbox[0]), false);
  }
  assert.equal(hive.inbox('god-1').length, 0, 'never to the sender');
  assert.ok(hive.logTail(50).some((e) => e.kind === 'broadcast-standby'));
  assert.deepEqual(seen.at(-1).targets.sort(), ['dev-1', 'dev-2', 'dev-3']);
});

test('a status-only reply reaches god as a quiet note; real work still wakes', async (t) => {
  const { hive, outbox } = await floor(t);
  fs.writeFileSync(path.join(outbox('dev-1'), 'idle.json'), JSON.stringify({ to: 'god', act: 'inform', subject: 'status: idle', body: '' }), 'utf8');
  fs.writeFileSync(path.join(outbox('dev-1'), 'work.json'), JSON.stringify({ to: 'god', act: 'inform', subject: 'tests fail', body: 'auth spec red on main' }), 'utf8');
  assert.equal(hive.routeOnce(), 2);
  const inbox = hive.inbox('god-1');
  const quiet = inbox.find((m) => m.subject.startsWith(STATUS_PREFIX));
  const loud = inbox.find((m) => m.subject === 'tests fail');
  assert.ok(quiet && loud);
  assert.equal(quiet.act, 'note');
  assert.equal(wakesReceiver(quiet), false);
  assert.equal(wakesReceiver(loud), true);
});

test('a status-only answer to a message (in_reply_to) still wakes god', async (t) => {
  const { hive, outbox } = await floor(t);
  fs.writeFileSync(path.join(outbox('dev-1'), 'answer.json'), JSON.stringify({ to: 'god', act: 'inform', in_reply_to: 'q-1', subject: 'status: idle', body: '' }), 'utf8');
  assert.equal(hive.routeOnce(), 1);
  const [m] = hive.inbox('god-1');
  assert.equal(m.act, 'inform');
  assert.equal(m.subject, 'status: idle');
  assert.equal(wakesReceiver(m), true);
});

test('a broadcast with real content still fans out as usual', async (t) => {
  const { hive, outbox } = await floor(t, ['dev-1', 'dev-2']);
  fs.writeFileSync(path.join(outbox('god-1'), 'go.json'), JSON.stringify({ to: 'broadcast', act: 'inform', subject: 'Hold', body: 'the release branch is frozen until 5pm' }), 'utf8');
  assert.equal(hive.routeOnce(), 1);
  for (const id of ['dev-1', 'dev-2']) {
    const [m] = hive.inbox(id);
    assert.equal(m.act, 'inform');
    assert.equal(m.subject, 'Hold');
  }
});
