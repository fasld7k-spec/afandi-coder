'use strict';

// A held row the person crosses out or edits asks main first (chat:unsteer, store.ts unsteerFirst). When the steer
// lands while that ask is out, main holds nothing any more and says yes; the window has meanwhile heard `landed`,
// marked the send delivered and removed the row. The yes must not run the cross-out (or the edit) again: the send
// stays delivered, never `dropped`.
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

function memStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); }
  };
}

const row = (id, extra) => ({
  id, name: id, character: 'jim', accent: 'sky', description: 'worker', project: 'p', tmuxTarget: '',
  cwd: 'C:\\h', status: 'working', action: 'idle', progress: 0, ptyId: `pty-${id}`, command: 'claude', provider: 'claude', ...extra
});

let answer = null; // the pending chat:unsteer reply, resolved by each test
const withdrawn = [];
global.window = {
  localStorage: memStorage(),
  addEventListener: () => {},
  removeEventListener: () => {},
  innerWidth: 1600,
  cth: {
    rosterReadSync: () => ({
      version: 1, savedAt: '2026-12-10T00:00:00.000Z',
      agents: [row('boss', { name: 'Eng. Sayed', isGod: true }), row('karim')],
      archived: [], restorable: [], queues: {}, selectedId: 'boss'
    }),
    harnessHomeSync: () => 'C:\\h',
    rosterWrite: async () => ({ ok: true }),
    wakeAgent: async () => ({ ok: true }),
    chatNoteSend: async () => ({ ok: true }),
    withdrawPtySubmit: async (id) => { withdrawn.push(id); return true; },
    chatUnsteer: () => new Promise((resolve) => { answer = resolve; })
  }
};

const { useStore } = loadTs('src/renderer/src/store/store.ts');
const st = () => useStore.getState();
const sent = (agentId, id) => (st().sentLog[agentId] ?? []).find((e) => e.id === id);
const queued = (agentId, id) => (st().messageQueues[agentId] ?? []).find((m) => m.id === id);
const tick = () => new Promise((r) => setImmediate(r));

/** A person's send to karim, held by main as a steer (useHive's offer). */
function heldSend(text) {
  st().enqueueMessage('karim', text, { person: true });
  const m = st().messageQueues.karim.at(-1);
  st().setQueuedMessageSteer('karim', m.id, 'pending');
  return m.id;
}

/** What useHive does on `chat:steerSettled` landed. */
function landed(agentId, sendId) {
  st().settleHumanSend(agentId, sendId, 'delivered', Date.now());
  st().removeQueuedMessage(agentId, sendId);
}

test('a cross-out whose steer landed while main was asked: the send stays delivered', async () => {
  const id = heldSend('also check the tests');
  st().withdrawQueuedMessage('karim', id);
  assert.equal(queued('karim', id)?.steer, 'pending', 'held until main answers');
  landed('karim', id);
  answer(true); // main no longer holds it: "not held here"
  await tick();
  assert.equal(sent('karim', id).status, 'delivered', 'not overwritten with dropped');
  assert.equal(queued('karim', id), undefined);
  assert.ok(!withdrawn.includes(id), 'main is not told it was taken back');
});

test('an edit whose steer landed while main was asked: no row comes back', async () => {
  const id = heldSend('old words');
  st().updateQueuedMessage('karim', id, 'new words');
  landed('karim', id);
  answer(true);
  await tick();
  assert.equal(queued('karim', id), undefined);
  assert.equal(sent('karim', id).status, 'delivered');
});

test('a cross-out main takes back in time still drops the row', async () => {
  const id = heldSend('never mind');
  st().withdrawQueuedMessage('karim', id);
  answer(true);
  await tick();
  assert.equal(queued('karim', id), undefined);
  assert.equal(sent('karim', id).status, 'dropped');
  assert.ok(withdrawn.includes(id));
});
