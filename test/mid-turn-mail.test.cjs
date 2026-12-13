'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { ControlRegistry } = loadTs('src/main/control.ts');
const { WakeFiling } = loadTs('src/main/wakeFiling.ts');
const { MidTurnMail, MIDTURN_MAX_PER_TURN } = loadTs('src/main/midTurnMail.ts');
const { midTurnUrgency, midTurnMailText, isStopMail, isInboxNudge, MIDTURN_BODY_MAX } = loadTs('src/shared/hiveNudge.ts');

const msg = (over = {}) => ({
  id: `m-${Math.random().toString(36).slice(2, 8)}`, from: 'dwight', to: 'jim', act: 'inform', subject: 'hello',
  body: 'a body', conversation: 'c1', in_reply_to: null, requires_reply: false, ...over
});

function rig(opts = {}) {
  const control = new ControlRegistry();
  const filedCalls = [];
  const filing = new WakeFiling({ file: (a, ids) => filedCalls.push([a, ids]), promptSeen: () => false });
  const logs = [];
  const busy = new Set(opts.busy ?? ['jim', 'god']);
  const providers = opts.providers ?? {};
  const mid = new MidTurnMail({
    steer: (id, t) => control.steer(id, t),
    withdrawSteer: (id, t) => control.withdrawSteer(id, t),
    haltOnce: (id, r) => control.haltOnce(id, r),
    halted: (id) => control.shouldHalt(id),
    busy: (id) => busy.has(id),
    provider: (id) => providers[id],
    godId: () => 'god',
    inboxPath: (id) => `/hive/agents/${id}/inbox`,
    injected: (id, f, y) => filing.noteInjected(id, f, y),
    log: (e) => logs.push(e)
  });
  return { control, filing, filedCalls, logs, busy, mid };
}

test('urgency: who and what may cut into a turn', () => {
  const f = { to: 'jim', godId: 'god' };
  assert.equal(midTurnUrgency(msg({ from: 'god' }), f), 'sender');
  assert.equal(midTurnUrgency(msg({ from: 'human' }), f), 'sender');
  assert.equal(midTurnUrgency(msg({ from: 'system' }), f), 'sender');
  assert.equal(midTurnUrgency(msg({ act: 'request' }), f), 'ask');
  assert.equal(midTurnUrgency(msg({ act: 'query' }), f), 'ask');
  assert.equal(midTurnUrgency(msg(), { ...f, answersOwnQuestion: true }), 'answer');
  assert.equal(midTurnUrgency(msg(), f), null, 'a plain inform from a peer waits');
  assert.equal(midTurnUrgency(msg({ act: 'note', from: 'god' }), f), null, 'a note asks nothing');
  assert.equal(midTurnUrgency(msg({ subject: 'STOP the deploy' }), f), 'stop');
  assert.equal(midTurnUrgency(msg({ subject: 'stop now' }), f), 'stop');
  assert.equal(midTurnUrgency(msg({ from: 'god', subject: 'STOP' }), { to: 'god', godId: 'god' }), null, 'never god to himself');
  assert.equal(midTurnUrgency(msg({ from: 'jim', act: 'request' }), f), null, 'never to its own sender');
  assert.equal(midTurnUrgency(msg({ subject: '[cc] STOP', act: 'note' }), { to: 'god', godId: 'god' }), null);
  assert.equal(isStopMail({ subject: 'the bus stops here' }), false);
});

test('the note: short form, never a wake, body capped', () => {
  const m = msg({ from: 'god', act: 'request', requires_reply: true, subject: 'fix it', body: 'line one\nline two' });
  const { text, cut } = midTurnMailText(m, '/hive/agents/jim/inbox');
  assert.equal(cut, false);
  assert.equal(isInboxNudge(text), false);
  for (const s of [`id: ${m.id}`, 'from: god', 'type: request (reply expected)', 'subject: fix it', '> line one', '> line two', 'outbox']) {
    assert.ok(text.includes(s), s);
  }
  const long = midTurnMailText(msg({ body: 'x'.repeat(MIDTURN_BODY_MAX + 500) }), '/hive/agents/jim/inbox');
  assert.equal(long.cut, true);
  assert.ok(long.text.length < MIDTURN_BODY_MAX + 1500);
  assert.ok(long.text.includes('/hive/agents/jim/inbox/'));
});

test('urgent mail to a busy Claude agent is steered, lands, is not waked again, and is filed at the turn end', () => {
  const r = rig();
  const m = msg({ from: 'god', act: 'request' });
  assert.equal(r.mid.consider(m, 'jim'), 'steer');
  const text = r.control.takeSteer('jim');
  assert.ok(text.includes(m.id));
  r.mid.noteLanded('jim', text);
  assert.deepEqual(r.filing.pending('jim', [{ id: m.id }]), [], 'the turn-end wake does not print it again');
  r.filing.noteHook('jim', 'Stop');
  assert.deepEqual(r.filedCalls, [['jim', [m.id]]]);
  assert.deepEqual(r.logs.map((l) => l.outcome), ['queued', 'landed']);
  assert.ok(r.logs.every((l) => l.kind === 'mail-midturn'));
});

test('non-urgent, idle, hookless or halted: the normal path', () => {
  const r = rig({ busy: ['jim', 'andy', 'kev'], providers: { andy: 'opencode', kev: 'antigravity' } });
  assert.equal(r.mid.consider(msg(), 'jim'), null, 'not urgent');
  assert.equal(r.mid.consider(msg({ from: 'god' }), 'pam'), null, 'not busy');
  assert.equal(r.mid.consider(msg({ from: 'god' }), 'andy'), null, 'OpenCode has no context return');
  assert.equal(r.mid.consider(msg({ from: 'god' }), 'kev'), null, 'Antigravity tool hooks inject nothing');
  r.control.halt('jim');
  assert.equal(r.mid.consider(msg({ from: 'god' }), 'jim'), null, 'already halted');
  assert.equal(r.control.snapshot('jim').pendingSteers, 0);
});

test('codex, gemini and grok take it too', () => {
  const r = rig({ busy: ['a', 'b', 'c'], providers: { a: 'codex', b: 'gemini', c: 'grok' } });
  for (const id of ['a', 'b', 'c']) assert.equal(r.mid.consider(msg({ from: 'human' }), id), 'steer', id);
});

test('a reply to the agent\'s own open question is urgent', () => {
  const r = rig();
  const q = msg({ from: 'jim', to: 'dwight', act: 'query' });
  r.mid.consider(q, 'dwight'); // jim asked dwight (dwight is idle here)
  assert.equal(r.mid.consider(msg({ from: 'dwight', act: 'inform', in_reply_to: q.id }), 'jim'), 'steer');
  assert.equal(r.mid.consider(msg({ from: 'dwight', act: 'inform', in_reply_to: 'someone-elses' }), 'jim'), null);
});

test('a turn that ends before any tool hook takes it back: the wake types it, once', () => {
  const r = rig();
  const m = msg({ from: 'god' });
  r.mid.consider(m, 'jim');
  r.mid.noteHook('jim', 'Stop');
  assert.equal(r.control.takeSteer('jim'), undefined, 'withdrawn');
  assert.equal(r.filing.pending('jim', [{ id: m.id }]).length, 1, 'still pending for the wake');
  assert.equal(r.logs.at(-1).outcome, 'withdrawn');
  // An operator steer queued alongside is left alone.
  r.control.steer('jim', 'operator note');
  r.mid.consider(msg({ from: 'god' }), 'jim');
  r.mid.noteHook('jim', 'UserPromptSubmit');
  assert.equal(r.control.takeSteer('jim'), 'operator note');
  assert.equal(r.control.takeSteer('jim'), undefined);
});

test('at most N per turn; the count resets at the turn boundary', () => {
  const r = rig();
  for (let i = 0; i < MIDTURN_MAX_PER_TURN; i++) assert.equal(r.mid.consider(msg({ from: 'god' }), 'jim'), 'steer');
  assert.equal(r.mid.consider(msg({ from: 'god' }), 'jim'), null);
  assert.equal(r.logs.at(-1).outcome, 'capped');
  r.mid.noteHook('jim', 'Stop');
  assert.equal(r.mid.consider(msg({ from: 'god' }), 'jim'), 'steer');
});

test('the same message twice is one steer', () => {
  const r = rig();
  const m = msg({ from: 'god' });
  r.mid.consider(m, 'jim');
  r.mid.consider(m, 'jim');
  assert.equal(r.control.snapshot('jim').pendingSteers, 1);
});

test('STOP from the person halts once, not steered; the mail keeps the wake', () => {
  const r = rig();
  const m = msg({ from: 'human', subject: 'STOP' });
  assert.equal(r.mid.consider(m, 'jim'), 'halt');
  assert.equal(r.control.snapshot('jim').pendingSteers, 0);
  assert.equal(r.control.haltPending('jim'), true);
  assert.equal(r.control.shouldHalt('jim'), false, 'not the operator\'s standing halt');
  assert.match(r.control.consumeHalt('jim'), /STOP/);
  assert.equal(r.control.haltPending('jim'), false, 'one-shot');
  assert.equal(r.filing.pending('jim', [{ id: m.id }]).length, 1);
  // A peer's STOP is urgent but cannot halt another agent: it is steered.
  assert.equal(r.mid.consider(msg({ from: 'dwight', subject: 'STOP pushing' }), 'jim'), 'steer');
});

test('control: haltOnce is cleared by resume and unhalt; withdrawSteer takes one exact text', () => {
  const c = new ControlRegistry();
  c.haltOnce('a', 'r');
  c.resume('a');
  assert.equal(c.haltPending('a'), false);
  c.haltOnce('a', 'r');
  c.unhalt('a');
  assert.equal(c.haltPending('a'), false);
  c.steer('a', 'x'); c.steer('a', 'y');
  assert.equal(c.withdrawSteer('a', 'y'), true);
  assert.equal(c.withdrawSteer('a', 'y'), false);
  assert.equal(c.takeSteer('a'), 'x');
});

test('wakeFiling.noteInjected: a cut message is named but the agent\'s to file', () => {
  const filed = [];
  const w = new WakeFiling({ file: (a, ids) => filed.push(...ids), promptSeen: () => false });
  w.noteInjected('jim', [], ['cut1']);
  assert.deepEqual(w.pending('jim', [{ id: 'cut1' }]), []);
  w.noteHook('jim', 'Stop');
  assert.deepEqual(filed, []);
});
