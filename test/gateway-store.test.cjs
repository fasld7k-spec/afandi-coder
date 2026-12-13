'use strict';

// The office gateway's store (src/main/gatewayStore.ts): requests a Claude Code
// session outside the office sends, the replies agents mail to "gateway", the
// statuses, the limits, expiry and retention, and the reload after a restart.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { GatewayStore, GATEWAY_ID, GATEWAY_LIMITS, isFinalStatus } = loadTs('src/main/gatewayStore.ts');

const HOUR = 3_600_000;

function makeFloor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'gateway', 'requests.json');
  const clock = { now: Date.UTC(2026, 11, 11, 12, 0) };
  const logs = [];
  const make = () => new GatewayStore({ file: () => file, now: () => clock.now, log: (e) => logs.push(e) });
  const store = make();
  store.load();
  return { dir, file, clock, logs, store, make };
}

let n = 0;
function mail(fields) {
  n++;
  return {
    id: `m-reply-${n}`, conversation: `conv-${n}`, in_reply_to: null, from: 'jim', to: GATEWAY_ID,
    act: 'inform', subject: 'progress', body: 'working on it', hops: 0, requires_reply: false,
    needs_human: false, created_at: new Date(Date.UTC(2026, 11, 11, 12, 5)).toISOString(), ...fields
  };
}

test('create gives a GW id and status sent', (t) => {
  const { store } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'say PONG', session: 's', cwd: 'C:/x' });
  assert.match(r.id, /^GW-[A-Z2-7]{6}$/);
  assert.equal(r.status, 'sent');
  assert.equal(r.rev, 1);
  assert.equal(r.to, 'god');
  assert.deepEqual(r.replies, []);
});

test('21st open request is refused', (t) => {
  const { store } = makeFloor(t);
  const ids = [];
  for (let i = 0; i < GATEWAY_LIMITS.maxOpen; i++) {
    const r = store.create({ to: 'god', title: `t${i}` });
    assert.ok(r.id, `create ${i}`);
    ids.push(r.id);
  }
  assert.deepEqual(store.create({ to: 'god', title: 'one too many' }), { error: 'too_many_open' });
  assert.equal(store.cancel(ids[0]), true);
  assert.ok(store.create({ to: 'god', title: 'room again' }).id);
});

test('accept ignores other mail', (t) => {
  const { store } = makeFloor(t);
  assert.equal(store.accept(mail({ to: 'god' })), false);
});

test('matches by in_reply_to, then conversation, then subject', (t) => {
  const { store } = makeFloor(t);
  const r = store.create({ to: 'jim', title: 'review this' });
  store.noteSent(r.id, 'm1');
  assert.equal(store.accept(mail({ in_reply_to: 'm1', body: 'first' })), true);
  assert.equal(store.accept(mail({ conversation: 'gw-' + r.id, body: 'second' })), true);
  assert.equal(store.accept(mail({ subject: 'Re ' + r.id + ' done', body: 'third' })), true);
  const got = store.get(r.id);
  assert.deepEqual(got.replies.map((x) => x.body), ['first', 'second', 'third']);
  const first = got.replies[0];
  assert.equal(first.from, 'jim');
  assert.equal(first.act, 'inform');
  assert.equal(first.subject, 'progress');
  assert.ok(first.msgId);
  assert.ok(first.at);
});

test('a reply to a reply files into the same request', (t) => {
  const { store } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'x' });
  store.noteSent(r.id, 'm1');
  store.accept(mail({ id: 'r-a', in_reply_to: 'm1' }));
  store.accept(mail({ id: 'r-b', in_reply_to: 'r-a', body: 'follow' }));
  assert.equal(store.get(r.id).replies.length, 2);
});

test('acts set the status', (t) => {
  const { store } = makeFloor(t);
  const r = store.create({ to: 'jim', title: 'a' });
  const conv = 'gw-' + r.id;
  store.accept(mail({ conversation: conv, act: 'inform' }));
  assert.equal(store.get(r.id).status, 'working');
  store.accept(mail({ conversation: conv, act: 'query' }));
  assert.equal(store.get(r.id).status, 'question');
  store.accept(mail({ conversation: conv, act: 'done' }));
  assert.equal(store.get(r.id).status, 'answered');
  store.accept(mail({ conversation: conv, act: 'inform' }));
  assert.equal(store.get(r.id).status, 'answered');
  const r2 = store.create({ to: 'jim', title: 'b' });
  store.accept(mail({ conversation: 'gw-' + r2.id, act: 'refuse' }));
  assert.equal(store.get(r2.id).status, 'refused');
  assert.equal(isFinalStatus('answered'), true);
  assert.equal(isFinalStatus('working'), false);
});

test('unmatched reply is kept and consumed', (t) => {
  const { store, logs } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'x' });
  const before = JSON.stringify(store.get(r.id));
  assert.equal(store.accept(mail({ subject: 'nothing to match', body: 'secret words' })), true);
  assert.equal(JSON.stringify(store.get(r.id)), before);
  assert.equal(store.unmatched().length, 1);
  const line = logs.find((e) => e.kind === 'gateway-unmatched');
  assert.ok(line);
  assert.equal('body' in line, false);
});

test('late reply reopens an expired request', (t) => {
  const { store, clock } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'slow' });
  clock.now += GATEWAY_LIMITS.expireOpenMs + 1;
  store.sweep();
  assert.equal(store.get(r.id).status, 'expired');
  assert.equal(store.openCount(), 0);
  store.accept(mail({ conversation: 'gw-' + r.id, act: 'done', body: 'sorry, late' }));
  assert.equal(store.get(r.id).status, 'answered');
});

test('a request with a reply does not expire', (t) => {
  const { store, clock } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'busy' });
  clock.now += HOUR;
  store.accept(mail({ conversation: 'gw-' + r.id, act: 'inform' }));
  clock.now += GATEWAY_LIMITS.expireOpenMs - HOUR / 2;
  store.sweep();
  assert.equal(store.get(r.id).status, 'working');
});

test('retention keeps 500 and drops oldest final first', (t) => {
  const { store, clock } = makeFloor(t);
  const open = [];
  for (let i = 0; i < GATEWAY_LIMITS.maxKept + 2; i++) {
    const r = store.create({ to: 'god', title: `r${i}` });
    if (i === 0 || i === 1) open.push(r.id);
    else store.cancel(r.id);
    clock.now += 1000;
  }
  store.sweep();
  assert.equal(store.list(1000).length, GATEWAY_LIMITS.maxKept);
  for (const id of open) assert.ok(store.get(id), `open ${id} kept`);
});

test('records older than 30 days are dropped', (t) => {
  const { store, clock } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'old' });
  store.cancel(r.id);
  clock.now += GATEWAY_LIMITS.keepMs + 1;
  store.sweep();
  assert.equal(store.get(r.id), undefined);
});

test('reload keeps matching', (t) => {
  const { store, make } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'survive restart' });
  store.noteSent(r.id, 'm-first');
  const again = make();
  again.load();
  assert.equal(again.get(r.id).title, 'survive restart');
  assert.equal(again.accept(mail({ conversation: 'gw-' + r.id, act: 'done', body: 'PONG' })), true);
  assert.equal(again.get(r.id).status, 'answered');
  assert.equal(again.lastReplyMsgId(r.id), again.get(r.id).replies[0].msgId);
});

test('a corrupt file loads as empty', (t) => {
  const { file, make } = makeFloor(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{not json');
  const s = make();
  s.load();
  assert.equal(s.list(10).length, 0);
});

test('turn-ended needs a pickup after delivery', (t) => {
  const { store, clock } = makeFloor(t);
  clock.now = 100;
  const r = store.create({ to: 'jim', title: 'x' });
  store.noteHook('jim', 'Stop', 150);
  assert.equal(store.get(r.id).status, 'sent');
  store.noteHook('jim', 'UserPromptSubmit', 200);
  store.noteHook('jim', 'Stop', 300);
  assert.equal(store.get(r.id).status, 'turn-ended');

  clock.now = 400;
  const r2 = store.create({ to: 'jim', title: 'y' });
  store.noteHook('jim', 'UserPromptSubmit', 500);
  clock.now = 550;
  store.accept(mail({ conversation: 'gw-' + r2.id, act: 'done' }));
  store.noteHook('jim', 'Stop', 600);
  assert.equal(store.get(r2.id).status, 'answered');
  store.noteHook('pam', 'Stop', 700);
});

test('cancel closes and unknown cancel is false', (t) => {
  const { store } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'x' });
  assert.equal(store.cancel(r.id), true);
  assert.equal(store.get(r.id).status, 'cancelled');
  assert.equal(store.cancel('GW-ZZZZZZ'), false);
  store.reopen(r.id);
  assert.equal(store.get(r.id).status, 'sent');
});

test('list is newest first without bodies', (t) => {
  const { store, clock } = makeFloor(t);
  const a = store.create({ to: 'god', title: 'a' });
  clock.now += 1000;
  const b = store.create({ to: 'god', title: 'b' });
  store.accept(mail({ conversation: 'gw-' + b.id, body: 'x' }));
  const rows = store.list(10);
  assert.deepEqual(rows.map((r) => r.id), [b.id, a.id]);
  assert.equal(rows[0].replyCount, 1);
  assert.equal('replies' in rows[0], false);
  assert.equal('msgIds' in rows[0], false);
});

test('waitForChange resolves on change or timeout', async (t) => {
  const { store } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'x' });
  const waiting = store.waitForChange(r.id, r.rev, 5000);
  setTimeout(() => store.accept(mail({ conversation: 'gw-' + r.id })), 20);
  const t0 = Date.now();
  await waiting;
  assert.ok(Date.now() - t0 < 2000);
  assert.ok(store.get(r.id).rev > 1);
  const t1 = Date.now();
  await store.waitForChange(r.id, store.get(r.id).rev, 50);
  assert.ok(Date.now() - t1 >= 40);
  const t2 = Date.now();
  await store.waitForChange(r.id, 0, 5000);
  assert.ok(Date.now() - t2 < 100, 'an old rev resolves at once');
});

test('log never carries text', (t) => {
  const { store, logs } = makeFloor(t);
  const r = store.create({ to: 'god', title: 'private title', session: 's' });
  store.accept(mail({ conversation: 'gw-' + r.id, act: 'done', body: 'private body' }));
  store.accept(mail({ subject: 'orphan', body: 'orphan body' }));
  store.cancel(r.id);
  assert.ok(logs.length >= 3);
  for (const e of logs) {
    for (const k of ['body', 'text', 'title', 'subject']) assert.equal(k in e, false, `${e.kind} has ${k}`);
  }
});

test('a reply with no id from the only agent with one open request files there', (t) => {
  const { store } = makeFloor(t);
  const r = store.create({ to: 'jim', title: 'x' });
  store.create({ to: 'pam', title: 'y' });
  assert.equal(store.accept(mail({ from: 'jim', subject: 'Re: x', act: 'done', body: 'A' })), true);
  assert.equal(store.get(r.id).replies.length, 1);
  assert.equal(store.unmatched().length, 0);
});

test('with two open requests to that agent a reply with no id stays unmatched', (t) => {
  const { store } = makeFloor(t);
  const a = store.create({ to: 'jim', title: 'x' });
  const b = store.create({ to: 'jim', title: 'y' });
  store.accept(mail({ from: 'jim', subject: 'Re: something', act: 'done', body: 'A' }));
  assert.equal(store.get(a.id).replies.length + store.get(b.id).replies.length, 0);
  assert.equal(store.unmatched().length, 1);
});
