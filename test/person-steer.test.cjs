'use strict';

// A person's message to a busy agent rides its next tool hook (main/personSteer.ts), the same path as urgent mail
// (midTurnMail.ts): landed once, or withdrawn at the turn's end and typed by the queue as usual. Never both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { ControlRegistry } = loadTs('src/main/control.ts');
const { PersonSteer, PERSON_STEER_MAX_PER_TURN, personSteerText } = loadTs('src/main/personSteer.ts');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function rig(opts = {}) {
  const control = new ControlRegistry();
  const busy = new Set(opts.busy ?? ['jim']);
  const halted = new Set(opts.halted ?? []);
  const providers = opts.providers ?? {};
  const settled = [];
  const logs = [];
  let clock = 1_000;
  let sweeper = null;
  const ps = new PersonSteer({
    steer: (id, t) => control.steer(id, t),
    withdrawSteer: (id, t) => control.withdrawSteer(id, t),
    busy: (id) => busy.has(id),
    provider: (id) => providers[id],
    halted: (id) => halted.has(id),
    settled: (agentId, sendId, outcome, groupId, again) => settled.push({ agentId, sendId, outcome, ...(groupId ? { groupId } : {}), ...(again ? { again } : {}) }),
    log: (e) => logs.push(e),
    now: () => clock,
    every: (fn, ms) => { sweeper = { fn, ms }; }
  });
  return { control, busy, halted, settled, logs, ps, tick: (ms) => { clock += ms; }, sweep: () => sweeper.fn(), sweeper: () => sweeper };
}

test('the steer text: the owner\'s words under one fixed line', () => {
  assert.equal(personSteerText('hi there'),
    '[The owner wrote to you in the chat, mid-turn. Read it, answer it on your screen first, then go on.]\nhi there');
  assert.equal(PERSON_STEER_MAX_PER_TURN, 3);
});

test('an engine with no readable transcript (Gemini, Grok) is told to mail its answer as well', () => {
  const mail = 'and send the answer with md-send --to human --act inform';
  for (const p of ['gemini', 'grok']) {
    assert.equal(personSteerText('hi', p),
      `[The owner wrote to you in the chat, mid-turn. Read it, answer it on your screen first ${mail}, then go on.]\nhi`);
  }
  for (const p of [undefined, 'claude', 'codex']) assert.ok(!personSteerText('hi', p).includes('md-send'), String(p));
  // The steer handed to a Grok agent is that text, and lands on it.
  const r = rig({ providers: { jim: 'grok' } });
  assert.equal(r.ps.offer('jim', 'q-1', 'status?'), 'steered');
  const text = r.control.takeSteer('jim');
  assert.equal(text, personSteerText('status?', 'grok'));
  assert.equal(r.ps.noteLanded('jim', text), true);
  // The standing prompt says the same thing in the same words.
  assert.match(read('src/main/hive/agentPrompt.ts'), /also send each answer with md-send --to human --act inform/);
});

test('a landed send offered again (a window reloaded before it heard landed): steered, settled landed again', () => {
  const r = rig();
  assert.equal(r.ps.offer('jim', 'q-1', 'reload me', 'GR-AB12'), 'steered');
  assert.equal(r.ps.noteLanded('jim', r.control.takeSteer('jim')), true);
  assert.equal(r.ps.offer('jim', 'q-1', 'reload me', 'GR-AB12'), 'steered', 'never typed a second time');
  assert.equal(r.control.takeSteer('jim'), undefined, 'and never steered a second time');
  assert.deepEqual(r.settled, [
    { agentId: 'jim', sendId: 'q-1', outcome: 'landed', groupId: 'GR-AB12' },
    { agentId: 'jim', sendId: 'q-1', outcome: 'landed', groupId: 'GR-AB12', again: true }
  ], 'the window hears landed again and removes the row; `again` keeps it out of the chat recorder');
  // A cross-out of it is refused (it landed) and the window is told so once more.
  assert.equal(r.ps.unsteer('jim', 'q-1'), false);
  assert.equal(r.settled.at(-1).again, true);
  assert.ok(r.logs.some((e) => e.outcome === 'landed-again' && e.sendId === 'q-1'));
  // Not counted against the turn's cap either.
  for (let i = 2; i <= PERSON_STEER_MAX_PER_TURN; i++) assert.equal(r.ps.offer('jim', `q-${i}`, `m${i}`), 'steered');
});

test('landed ids are remembered for a while only, and at most 200 per agent', () => {
  const r = rig();
  r.ps.offer('jim', 'q-old', 'old');
  r.ps.noteLanded('jim', r.control.takeSteer('jim'));
  r.tick(15 * 60_000);
  r.busy.add('jim');
  assert.equal(r.ps.offer('jim', 'q-old', 'old'), 'steered', 'too old to remember: offered afresh');
  assert.equal(r.control.takeSteer('jim'), personSteerText('old'), 'steered again as a new send');
  // The cap: 201 landed, the first is forgotten.
  const c = rig();
  for (let i = 0; i <= 200; i++) {
    c.ps.noteHook('jim', 'Stop'); // a new turn each time: the per-turn cap does not apply
    assert.equal(c.ps.offer('jim', `s-${i}`, `w${i}`), 'steered');
    assert.equal(c.ps.noteLanded('jim', c.control.takeSteer('jim')), true);
  }
  const before = c.settled.length;
  c.ps.offer('jim', 's-200', 'w200');
  assert.equal(c.settled.length, before + 1, 'the newest is remembered');
  c.ps.noteHook('jim', 'Stop');
  c.ps.offer('jim', 's-0', 'w0');
  assert.equal(c.control.takeSteer('jim'), personSteerText('w0'), 'the oldest was forgotten: a fresh steer');
});

test('a busy steerable agent: steered, landed once, settled landed', () => {
  const r = rig();
  assert.equal(r.ps.offer('jim', 'q-1', 'please also check the tests', 'GR-AB12'), 'steered');
  const text = personSteerText('please also check the tests');
  // The hook takes it as a hook reply would.
  assert.equal(r.control.takeSteer('jim'), text);
  assert.equal(r.ps.noteLanded('jim', text), true);
  assert.deepEqual(r.settled, [{ agentId: 'jim', sendId: 'q-1', outcome: 'landed', groupId: 'GR-AB12' }]);
  // Once: the same text again is not ours any more.
  assert.equal(r.ps.noteLanded('jim', text), false);
  // And the turn's end has nothing left to withdraw.
  r.ps.noteHook('jim', 'Stop');
  assert.equal(r.settled.length, 1);
  assert.ok(r.logs.some((e) => e.kind === 'person-steer' && e.outcome === 'landed' && e.sendId === 'q-1'));
});

test('a person\'s notice steered with its instruction lands on that same text (Ruling 10)', () => {
  const { steerText } = loadTs('src/renderer/src/hooks/queueDelivery.ts');
  const r = rig();
  const m = { text: 'I answered the question on HAG-3: yes', instruction: 'HUMAN ANSWER on task "t"\nA: yes' };
  assert.equal(r.ps.offer('jim', 'q-9', steerText(m)), 'steered');
  const steered = personSteerText(m.instruction);
  assert.equal(r.control.takeSteer('jim'), steered, 'the agent reads the protocol notice, not the bubble line');
  assert.equal(r.ps.noteLanded('jim', personSteerText(m.text)), false, 'the bubble line is not what landed');
  assert.equal(r.ps.noteLanded('jim', steered), true);
  assert.deepEqual(r.settled, [{ agentId: 'jim', sendId: 'q-9', outcome: 'landed' }]);
});

test('a landed text that is not ours (mail, the operator\'s steer) is left alone', () => {
  const r = rig();
  r.ps.offer('jim', 'q-1', 'one');
  assert.equal(r.ps.noteLanded('jim', 'some mail steer'), false);
  assert.equal(r.ps.noteLanded('dwight', personSteerText('one')), false);
  assert.equal(r.settled.length, 0);
});

test('idle or non-steerable or halted: not-now', () => {
  const r = rig({ busy: ['jim', 'oscar', 'kevin'], halted: ['kevin'], providers: { oscar: 'opencode' } });
  assert.equal(r.ps.offer('pam', 'q-1', 'idle one'), 'not-now', 'not busy');
  assert.equal(r.ps.offer('oscar', 'q-2', 'opencode'), 'not-now', 'its engine reads no hook context');
  assert.equal(r.ps.offer('kevin', 'q-3', 'halted'), 'not-now', 'stopped by the operator');
  assert.equal(r.ps.offer('jim', 'q-4', '   '), 'not-now', 'nothing to say');
  assert.equal(r.ps.offer('jim', 'q-5', 'x'.repeat(10_000)), 'not-now', 'longer than a hook reply carries');
  assert.equal(r.control.takeSteer('pam'), undefined);
  assert.equal(r.control.takeSteer('oscar'), undefined);
  assert.equal(r.control.takeSteer('kevin'), undefined);
  assert.equal(r.control.takeSteer('jim'), undefined);
  assert.equal(r.settled.length, 0);
});

test('the same send offered twice (a reloaded window) is one steer, still held', () => {
  const r = rig();
  assert.equal(r.ps.offer('jim', 'q-1', 'once'), 'steered');
  assert.equal(r.ps.offer('jim', 'q-1', 'once'), 'steered');
  assert.equal(r.control.takeSteer('jim'), personSteerText('once'));
  assert.equal(r.control.takeSteer('jim'), undefined);
});

test('turn ends before a tool hook: withdrawn and settled withdrawn, never landed after', () => {
  const r = rig();
  assert.equal(r.ps.offer('jim', 'q-1', 'late words'), 'steered');
  r.ps.noteHook('jim', 'PostToolUse');
  assert.equal(r.settled.length, 0, 'not a boundary');
  r.ps.noteHook('jim', 'Stop');
  assert.deepEqual(r.settled, [{ agentId: 'jim', sendId: 'q-1', outcome: 'withdrawn' }]);
  assert.equal(r.control.takeSteer('jim'), undefined, 'taken back from the control registry');
  assert.equal(r.ps.noteLanded('jim', personSteerText('late words')), false);
  assert.equal(r.settled.length, 1);
});

test('taken by a hook whose reply is still being written: left to land, not withdrawn', () => {
  const r = rig();
  r.ps.offer('jim', 'q-1', 'in flight');
  const text = r.control.takeSteer('jim');
  r.ps.noteHook('jim', 'Stop');
  assert.equal(r.settled.length, 0);
  assert.equal(r.ps.noteLanded('jim', text), true);
  assert.deepEqual(r.settled.map((s) => s.outcome), ['landed']);
});

test('taken and never landed: after a long while it goes back to the queue, never lost', () => {
  const r = rig();
  r.ps.offer('jim', 'q-1', 'lost reply');
  r.control.takeSteer('jim');
  r.ps.noteHook('jim', 'Stop');
  r.tick(16 * 60_000);
  r.ps.noteHook('jim', 'UserPromptSubmit');
  assert.deepEqual(r.settled, [{ agentId: 'jim', sendId: 'q-1', outcome: 'withdrawn' }]);
});

test('the fourth in one turn is not-now; a new turn resets', () => {
  const r = rig();
  for (let i = 1; i <= PERSON_STEER_MAX_PER_TURN; i++) assert.equal(r.ps.offer('jim', `q-${i}`, `m${i}`), 'steered');
  assert.equal(r.ps.offer('jim', 'q-4', 'm4'), 'not-now');
  r.ps.noteHook('jim', 'UserPromptSubmit');
  assert.equal(r.settled.filter((s) => s.outcome === 'withdrawn').length, 3);
  assert.equal(r.ps.offer('jim', 'q-4', 'm4'), 'steered');
});

test('unsteer before a hook took it: taken back, nothing settled, never lands', () => {
  const r = rig();
  r.ps.offer('jim', 'q-1', 'first words');
  assert.equal(r.ps.unsteer('jim', 'q-1'), true);
  assert.equal(r.control.takeSteer('jim'), undefined, 'out of the control registry');
  assert.equal(r.ps.noteLanded('jim', personSteerText('first words')), false);
  r.ps.noteHook('jim', 'Stop');
  assert.equal(r.settled.length, 0, 'the row is the queue\'s again: nothing to settle');
  assert.ok(r.logs.some((e) => e.outcome === 'unsteered' && e.sendId === 'q-1'));
  assert.equal(r.ps.unsteer('jim', 'q-9'), true, 'not held here: the queue goes on');
});

test('unsteer after a hook took it: refused, and it still lands', () => {
  const r = rig();
  r.ps.offer('jim', 'q-1', 'taken words');
  const text = r.control.takeSteer('jim');
  assert.equal(r.ps.unsteer('jim', 'q-1'), false);
  assert.ok(r.logs.some((e) => e.outcome === 'unsteer-refused'));
  assert.equal(r.ps.noteLanded('jim', text), true);
  assert.deepEqual(r.settled.map((x) => x.outcome), ['landed']);
});

test('the sweep returns an expired in-flight steer with no hook event at all', () => {
  const r = rig();
  assert.equal(r.sweeper().ms, 60_000);
  r.ps.offer('jim', 'q-1', 'quiet agent');
  r.control.takeSteer('jim');
  r.sweep();
  assert.equal(r.settled.length, 0, 'not yet expired');
  r.tick(15 * 60_000);
  r.sweep();
  assert.deepEqual(r.settled, [{ agentId: 'jim', sendId: 'q-1', outcome: 'withdrawn' }]);
  assert.equal(r.ps.noteLanded('jim', personSteerText('quiet agent')), false);
});

test('forget (terminal gone): every held send goes back to the queue', () => {
  const r = rig();
  r.ps.offer('jim', 'q-1', 'a');
  r.ps.offer('jim', 'q-2', 'b');
  r.control.takeSteer('jim');
  r.ps.forget('jim');
  assert.deepEqual(r.settled.map((s) => [s.sendId, s.outcome]), [['q-1', 'withdrawn'], ['q-2', 'withdrawn']]);
  assert.equal(r.control.takeSteer('jim'), undefined);
  assert.equal(r.ps.noteLanded('jim', personSteerText('a')), false);
});

test('which queued sends the window asks main to steer: a person\'s sends only', () => {
  const { steerablePersonSend, steerText } = loadTs('src/renderer/src/hooks/queueDelivery.ts');
  assert.equal(steerablePersonSend({ person: true, text: 'also run the tests' }), true);
  assert.equal(steerablePersonSend({ text: 'an inbox wake' }), false, 'not a person');
  assert.equal(steerablePersonSend({ person: true, text: '/compact' }), false, 'a CLI command');
  assert.equal(steerablePersonSend({ person: true, text: '!git status' }), false, 'a shell line');
  // Ruling 10: a person's send with an instruction (an ASK ME notice) is steered, with the instruction.
  const notice = { person: true, text: 'I answered the question on HAG-3: yes', instruction: 'HUMAN ANSWER on task "t"\nA: yes' };
  assert.equal(steerablePersonSend(notice), true, 'a person\'s notice reaches a busy agent mid-turn');
  assert.equal(steerText(notice), notice.instruction, 'what is steered is what would be typed');
  assert.equal(steerText({ text: 'plain' }), 'plain');
  // The app's own sends with an instruction (compaction, slash commands, nudges) are never offered.
  assert.equal(steerablePersonSend({ text: 'x', instruction: 'preamble\nx' }), false, 'not a person');
  assert.equal(steerablePersonSend({ text: '/compact', instruction: '/compact' }), false);
  assert.equal(steerablePersonSend({ person: true, text: 'x', instruction: '/compact' }), false, 'a typed CLI command stays out');
  assert.equal(steerablePersonSend({ person: true, text: 'x', instruction: '!rm -rf' }), false, 'a typed shell line stays out');
  assert.equal(steerablePersonSend({ person: true, text: 'x', editing: true }), false);
  assert.equal(steerablePersonSend({ person: true, text: 'x', now: true }), false, 'send now goes its own way');
  assert.equal(steerablePersonSend({ person: true, text: '   ' }), false);
});

test('source: the drain holds a steered head beside the editing hold, and persistQueues strips steer', () => {
  const hive = read('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /if \(next\.editing\) return \{ sent: false \};\s*(\/\/[^\n]*\n\s*)*if \(next\.steer === 'pending'\) return \{ sent: false \};/);
  // Re-checked just before the hand over to main: a steer marked while this pass waited is never typed.
  assert.match(hive, /m\.id === next\.id && m\.steer !== 'pending'/);
  const store = read('src/renderer/src/store/store.ts');
  assert.match(store, /steer\?: 'pending';/);
  // The window asks once per new person send, holding the row before it asks; 'not-now' gives it back.
  assert.match(hive, /s\.setQueuedMessageSteer\(agentId, m\.id, 'pending'\);[\s\S]{0,300}window\.cth\.chatSteer\?\.\(agentId, m\.id, steerText\(m\), m\.groupId\)/);
  assert.match(hive, /if \(r !== 'steered'\) giveBack\(\);/);
  assert.match(hive, /e\.outcome === 'landed'\) \{\s*st\.settleHumanSend\(e\.agentId, e\.sendId, 'delivered', Date\.now\(\)\);\s*st\.removeQueuedMessage\(e\.agentId, e\.sendId\);/);
  // The pty submit request carries the send's id and group for the chat recorder.
  assert.match(hive, /person: true, sendId: next\.id, \.\.\.\(next\.groupId \? \{ groupId: next\.groupId \} : \{\}\)/);
  assert.match(store, /q\.map\(\(\{ editing: _editing, stuck: _stuck, steer: _steer, \.\.\.m \}\) => m\)/);
});

test('source: an edit or cross-out of a held row asks main first; an edit keeps the group', () => {
  const store = read('src/renderer/src/store/store.ts');
  const updAt = store.indexOf('updateQueuedMessage: (agentId, messageId, text) =>');
  assert.ok(updAt > 0);
  const upd = store.slice(updAt, store.indexOf('setQueuedMessageBehind: (agentId', updAt));
  assert.match(upd, /unsteerFirst\(get, agentId, messageId, \(\) => get\(\)\.updateQueuedMessage\(agentId, messageId, text\)\)/);
  assert.match(upd, /\.\.\.\(target\.groupId \? \{ groupId: target\.groupId \} : \{\}\)/);
  const wdAt = store.indexOf('withdrawQueuedMessage: (agentId, messageId) =>');
  assert.ok(wdAt > 0);
  const wd = store.slice(wdAt, updAt);
  assert.match(wd, /unsteerFirst\(get, agentId, messageId, \(\) => get\(\)\.withdrawQueuedMessage\(agentId, messageId\)\)\) return;\s*(\/\/[^\n]*\n\s*)*get\(\)\.settleHumanSend\(agentId, messageId, 'dropped'\)/);
  const helper = store.slice(store.indexOf('function unsteerFirst('));
  assert.match(helper, /window\.cth\?\.chatUnsteer/);
  assert.match(helper, /if \(!ok\) return;\s*get\(\)\.setQueuedMessageSteer\(agentId, messageId, null\);\s*then\(\);/);
  assert.match(read('src/main/ipc/chatIpc.ts'), /ipcMain\.handle\('chat:unsteer'[\s\S]*?deps\.personSteer\.unsteer\(agentId, sendId\)/);
  assert.match(read('src/preload/api/chat.ts'), /\bchatUnsteer:/);
  // A reloaded window asks again for what is queued (main says 'steered' for one it still holds).
  assert.match(read('src/renderer/src/hooks/useHive.ts'), /offer\(useStore\.getState\(\), true\);/);
  // One group-id pattern for every check.
  assert.match(read('src/shared/chatLog.ts'), /export const GROUP_ID_RE = \/\^GR-\[0-9A-Z\]\{4\}\$\/;/);
  for (const f of ['src/main/ipc/chatIpc.ts', 'src/main/ipc/ptyIpc.ts']) {
    assert.doesNotMatch(read(f), /\/\^GR-/, `${f} uses GROUP_ID_RE`);
    assert.match(read(f), /GROUP_ID_RE\.test\(/);
  }
  // The real sweep timer never keeps the process up.
  assert.match(read('src/main/personSteer.ts'), /setInterval\(sweep, SWEEP_MS\)\.unref\?\.\(\)/);
});

test('source: main wires PersonSteer beside MidTurnMail; one landed observer fans out to both', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /hookServer\.setSteerLandedObserver\(\(agentId, text\) => \{ midTurnMail\.noteLanded\(agentId, text\); personSteer\.noteLanded\(agentId, text\); \}\);/);
  assert.match(index, /midTurnMail\.noteHook\(agentId, event\); personSteer\.noteHook\(agentId, event\);/);
  assert.match(index, /chatRecorder\.noteSteerLanded\(agentId, sendId, groupId\)/);
  assert.match(index, /'chat:steerSettled'/);
  const ipc = read('src/main/ipc/chatIpc.ts');
  assert.match(ipc, /ipcMain\.handle\('chat:steer'/);
  const pre = read('src/preload/api/chat.ts');
  assert.match(pre, /\bchatSteer:/);
  assert.match(pre, /\bonChatSteerSettled:/);
  assert.match(pre, /ipcRenderer\.on\('chat:steerSettled'/);
  assert.match(read('src/main/workerTeardown.ts'), /personSteer\.forget\(agentId\)/);
});
