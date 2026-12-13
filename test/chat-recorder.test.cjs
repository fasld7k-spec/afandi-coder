'use strict';

// The chat view's turn recorder (src/main/chatRecorder.ts): each agent turn,
// from its UserPromptSubmit to its Stop, becomes chat entries in the seat's
// log: who gave the work (or the owner's own words) and a finish with the
// agent's words and tool facts, read from the transcript's tail.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { ChatRecorder } = loadTs('src/main/chatRecorder.ts');
const { ChatLogStore } = loadTs('src/main/chatLogStore.ts');

const ORDER = 'WORK ORDER FROM HIVE\nFrom: mona\nSubject: fix the login\n\nPlease fix the login page.';
const NUDGE = 'You have new mail. Check your inbox.';

const item = (kind, text, offset, extra = {}) => ({ id: `${offset}.0`, kind, at: null, text, offset, ...extra });
const page = (items, end, fileId = 'f1') =>
  ({ ok: true, provider: 'claude', fileId, fileName: 'x.jsonl', items, start: 0, end, atStart: true, size: end });

/** A recorder on a temp folder, a fake clock, a fake transcript tail and an immediate `later`. */
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-chat-rec-'));
  const store = new ChatLogStore(() => path.join(root, 'chat'));
  const h = {
    t: 1000,
    tails: [],          // pages readTail returns in turn; the last one repeats
    reads: 0,
    emits: [],
    delays: [],
    older: [],          // pages readOlder returns in turn
    olderCalls: [],
    told: [],           // [agentId, entry] for every append, as written
    store
  };
  h.rec = new ChatRecorder({
    store,
    readTail: () => { h.reads++; return h.tails.length > 1 ? h.tails.shift() : h.tails[0]; },
    readOlder: (agentId, before) => { h.olderCalls.push(before); return h.older.shift() ?? { ok: false, reason: 'no-transcript' }; },
    emit: (agentId) => h.emits.push(agentId),
    now: () => h.t,
    later: (fn, ms) => { h.delays.push(ms); fn(); },
    told: (agentId, entry) => h.told.push([agentId, entry])
  });
  h.entries =(agentId = 'mona') => store.page(agentId).entries;
  h.kinds = (agentId = 'mona') => h.entries(agentId).map((e) => e.kind);
  h.done = () => fs.rmSync(root, { recursive: true, force: true });
  return h;
}

function withRec(fn) {
  const h = setup();
  try { return fn(h); } finally { h.done(); }
}

test('an order turn yields a start with the order and a finish with words, facts and locator', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.t = 1100;
  h.rec.onHook('mona', 'UserPromptSubmit');
  assert.equal(h.rec.turnOpenAt('mona'), 1100);
  h.t = 1200;
  h.tails = [page([
    item('user', 'an older prompt', 0),
    item('assistant', 'older reply', 50),
    item('user', ORDER, 100),
    item('tool', 'Edit: src/login.ts', 200),
    item('tool', 'Bash: npm test', 300),
    item('assistant', 'Fixed the login.\n\nMore detail here.', 400)
  ], 500)];
  h.rec.onHook('mona', 'Stop');
  assert.equal(h.rec.turnOpenAt('mona'), null);
  const [start, finish] = h.entries();
  assert.equal(h.entries().length, 2);
  assert.equal(start.kind, 'start');
  assert.deepEqual(start.origin, { kind: 'order', from: 'mona', subject: 'fix the login' });
  assert.equal(finish.kind, 'finish');
  assert.equal(finish.words, 'Fixed the login.');
  assert.deepEqual(finish.tools, { edits: 1, commands: 1, reads: 0, other: 0 });
  assert.deepEqual(finish.locator, { fileId: 'f1', start: 100, end: 500 });
  assert.equal(start.at, 1200);
  assert.equal(finish.at, 1200);
  assert.notEqual(start.id, finish.id);
  assert.deepEqual(h.emits, ['mona', 'mona']);
}));

test('every entry written is told (the notifier reads it), as written, after it is in the log', () => withRec((h) => {
  h.rec.noteMail('mona', { id: 'm-1', subject: 'Logo', body: 'Pick one\n\n```choices\nBlue\nRed\n```' });
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', ORDER, 100), item('assistant', 'Fixed the login.', 400)], 500)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.told.map(([id, e]) => [id, e.kind]), [['mona', 'mail'], ['mona', 'start'], ['mona', 'finish']]);
  assert.deepEqual(h.told.map(([, e]) => e), h.entries(), 'the entries as stored, `at` stamped');
  assert.deepEqual(h.told[0][1].options.map((o) => o.label), ['Blue', 'Red']);
}));

test('an owner queue turn yields only a finish after the owner entry from noteSend', () => withRec((h) => {
  h.rec.noteSend('mona', { id: 'send-1', text: 'please look at the bug', at: 900 });
  h.rec.noteTyped('mona', 'please look at the bug', { kind: 'owner' });
  h.t = 1100;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.t = 1200;
  h.tails = [page([item('user', 'please look at the bug', 0), item('assistant', 'Looked: it is fixed.', 80)], 120)];
  h.rec.onHook('mona', 'Stop');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['owner', 'finish']);
  assert.equal(entries[0].text, 'please look at the bug');
  assert.equal(entries[0].sendId, 'send-1');
  assert.equal(entries[0].at, 1000);
  assert.equal(entries[1].words, 'Looked: it is fixed.');
}));

test('unmatched prompt is the owner\'s: an owner entry typed in the terminal, then a finish', () => withRec((h) => {
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'what are you doing?', 0), item('assistant', 'Working on HMO-3.', 40)], 90)];
  h.rec.onHook('mona', 'Stop');
  const [owner, finish] = h.entries();
  assert.equal(h.entries().length, 2);
  assert.equal(owner.kind, 'owner');
  assert.equal(owner.typed, true);
  assert.equal(owner.text, 'what are you doing?');
  assert.equal(owner.sendId, undefined);
  assert.equal(finish.kind, 'finish');
  assert.equal(finish.words, 'Working on HMO-3.');
}));

test('a typed owner prompt is capped at 4,000 characters', () => withRec((h) => {
  const long = 'x'.repeat(5000);
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', long, 0), item('assistant', 'ok', 6000)], 6100)];
  h.rec.onHook('mona', 'Stop');
  assert.equal(h.entries()[0].text.length, 4000);
}));

test('finish without reply text: retried once after 600 ms, then a finish with no words and the tool facts, exactly once', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', ORDER, 0), item('tool', 'Read: a.ts', 100), item('tool', 'Grep: login', 200)], 300)];
  h.rec.onHook('mona', 'Stop');
  assert.equal(h.reads, 2);
  assert.deepEqual(h.delays, [600]);
  assert.deepEqual(h.kinds(), ['start', 'finish']);
  const finish = h.entries()[1];
  assert.equal(finish.words, '');
  assert.deepEqual(finish.tools, { edits: 0, commands: 0, reads: 2, other: 0 });
}));

test('the retry reads the reply that landed after the Stop', () => withRec((h) => {
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [
    page([item('user', 'hi', 0)], 20),
    page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40)
  ];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['owner', 'finish']);
  assert.equal(h.entries()[1].words, 'Hello.');
}));

test('a retry still waiting is closed by the next prompt, once', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-chat-rec-'));
  try {
    const store = new ChatLogStore(() => path.join(root, 'chat'));
    const waiting = [];
    let tail = page([item('user', 'hi', 0)], 20);
    const rec = new ChatRecorder({
      store, readTail: () => tail, readOlder: () => ({ ok: false, reason: 'no-transcript' }),
      emit: () => {}, now: () => 1000, later: (fn) => waiting.push(fn)
    });
    rec.onHook('mona', 'UserPromptSubmit');
    rec.onHook('mona', 'Stop');
    assert.deepEqual(store.page('mona').entries, []);
    rec.onHook('mona', 'UserPromptSubmit');
    assert.deepEqual(store.page('mona').entries.map((e) => e.kind), ['owner', 'finish']);
    waiting.forEach((fn) => fn());
    assert.deepEqual(store.page('mona').entries.map((e) => e.kind), ['owner', 'finish']);
    tail = page([item('user', 'hi', 0), item('user', 'again', 20), item('assistant', 'Yes.', 40)], 60);
    rec.onHook('mona', 'Stop');
    assert.deepEqual(store.page('mona').entries.map((e) => e.kind), ['owner', 'finish', 'owner', 'finish']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('open turn replaced: two UserPromptSubmit and one Stop yield two finishes', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.t = 1100;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [
    page([item('user', ORDER, 0), item('tool', 'Edit: a.ts', 100), item('assistant', 'Halfway there.', 200)], 300),
    page([
      item('user', ORDER, 0), item('tool', 'Edit: a.ts', 100), item('assistant', 'Halfway there.', 200),
      item('user', 'stop and do X', 300), item('assistant', 'Did X.', 400)
    ], 500)
  ];
  h.t = 1200;
  h.rec.onHook('mona', 'UserPromptSubmit');
  assert.equal(h.rec.turnOpenAt('mona'), 1200);
  h.t = 1300;
  h.rec.onHook('mona', 'Stop');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['start', 'finish', 'owner', 'finish']);
  assert.equal(entries[1].words, '');
  assert.deepEqual(entries[1].tools, { edits: 1, commands: 0, reads: 0, other: 0 });
  assert.deepEqual(entries[1].locator, { fileId: 'f1', start: 0, end: 300 });
  assert.equal(entries[2].text, 'stop and do X');
  assert.equal(entries[3].words, 'Did X.');
  assert.deepEqual(entries[3].locator, { fileId: 'f1', start: 300, end: 500 });
}));

test('a quiet nudge turn with no reply and no tools yields nothing', () => withRec((h) => {
  h.rec.noteTyped('mona', NUDGE, { kind: 'quiet' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', NUDGE, 0)], 40)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.entries(), []);
  assert.deepEqual(h.emits, []);
}));

test('a quiet turn with a reply yields only a finish', () => withRec((h) => {
  h.rec.noteTyped('mona', NUDGE, { kind: 'quiet' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', NUDGE, 0), item('assistant', 'Inbox is empty.', 40)], 80)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['finish']);
}));

test('a fileId change yields system new-session before the start', () => withRec((h) => {
  h.rec.noteTyped('mona', 'first', { kind: 'card', ticket: 'HMO-1', title: 'one' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'first', 0), item('assistant', 'One done.', 20)], 40, 'f1')];
  h.rec.onHook('mona', 'Stop');
  h.rec.noteTyped('mona', 'second', { kind: 'card', ticket: 'HMO-2', title: 'two' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'second', 0), item('assistant', 'Two done.', 20)], 40, 'f2')];
  h.rec.onHook('mona', 'Stop');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['start', 'finish', 'system', 'start', 'finish']);
  assert.equal(entries[2].what, 'new-session');
  assert.equal(entries[3].origin.ticket, 'HMO-2');
}));

test('a recorder started on an existing log sees a new session against its last finish', () => withRec((h) => {
  h.store.append('mona', { kind: 'finish', id: 'old', at: 5000, words: 'old', tools: { edits: 0, commands: 0, reads: 0, other: 0 }, locator: { fileId: 'f0', start: 0, end: 9 } });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40, 'f1')];
  h.rec.onHook('mona', 'Stop');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['finish', 'system', 'owner', 'finish']);
  // The clock (1000) is behind the log's last entry: no entry goes back in time.
  assert.ok(entries.every((e) => e.at >= 5000));
}));

test('the newest matching note at or before the turn opened gives the origin', () => withRec((h) => {
  h.rec.noteTyped('mona', 'same text', { kind: 'card', ticket: 'HMO-1', title: 'old' });
  h.t = 1050;
  h.rec.noteTyped('mona', 'same text', { kind: 'card', ticket: 'HMO-2', title: 'new' });
  h.t = 1100;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.t = 1150;
  h.rec.noteTyped('mona', 'same text', { kind: 'card', ticket: 'HMO-3', title: 'after' });
  h.tails = [page([item('user', 'same text', 0), item('assistant', 'Done.', 20)], 40)];
  h.rec.onHook('mona', 'Stop');
  assert.equal(h.entries()[0].origin.ticket, 'HMO-2');
}));

test('only the last 8 notes per agent are kept', () => withRec((h) => {
  h.rec.noteTyped('mona', 'the first', { kind: 'card', ticket: 'HMO-1', title: 'one' });
  for (let i = 0; i < 8; i++) h.rec.noteTyped('mona', `filler ${i}`, { kind: 'quiet' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'the first', 0), item('assistant', 'ok', 20)], 40)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['owner', 'finish']);
  assert.equal(h.entries()[0].typed, true);
}));

test('a long prompt the transcript cut short still matches its note', () => withRec((h) => {
  const long = `WORK ORDER FROM HIVE\nFrom: mona\nSubject: big\n\n${'word '.repeat(1200)}end`;
  h.rec.noteTyped('mona', long, { kind: 'order', from: 'mona', subject: 'big' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  const cut = `${long.slice(0, 4000).trimEnd()} …`;
  h.tails = [page([item('user', cut, 0, { truncated: true }), item('assistant', 'ok', 9000)], 9100)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['start', 'finish']);
}));

test('PostCompact writes a compacted line; SubagentStop and no agent do nothing', () => withRec((h) => {
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40)];
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.rec.onHook('mona', 'SubagentStop');
  h.rec.onHook(undefined, 'PostCompact');
  h.rec.onHook(undefined, 'Stop');
  assert.deepEqual(h.entries(), []);
  assert.equal(h.rec.turnOpenAt('mona'), h.t);
  h.rec.onHook('mona', 'PostCompact');
  const [sys] = h.entries();
  assert.equal(sys.kind, 'system');
  assert.equal(sys.what, 'compacted');
  assert.deepEqual(h.emits, ['mona']);
}));

test('a Stop whose transcript cannot be read writes nothing', () => withRec((h) => {
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [{ ok: false, reason: 'no-transcript' }];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.entries(), []);
  assert.equal(h.rec.turnOpenAt('mona'), null);
}));

test('a turn whose prompt is not in the transcript (a slash command) does not repeat the last one', () => withRec((h) => {
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40)];
  h.rec.onHook('mona', 'Stop');
  h.rec.noteTyped('mona', '/compact', { kind: 'quiet' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20), item('system', '/compact', 40)], 60)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['owner', 'finish']);
}));

test('replaced while the new prompt is already in the transcript: the old turn ends at it, the new one keeps it', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.t = 1100;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.t = 1150;
  h.rec.noteTyped('mona', 'HMO-2: the next card', { kind: 'card', ticket: 'HMO-2', title: 'the next card' });
  h.tails = [
    page([
      item('user', ORDER, 0), item('tool', 'Edit: a.ts', 100), item('assistant', 'Halfway there.', 200),
      item('user', 'HMO-2: the next card', 300)
    ], 350),
    page([
      item('user', ORDER, 0), item('tool', 'Edit: a.ts', 100), item('assistant', 'Halfway there.', 200),
      item('user', 'HMO-2: the next card', 300), item('assistant', 'Card done.', 400)
    ], 500)
  ];
  h.t = 1200;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.t = 1300;
  h.rec.onHook('mona', 'Stop');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['start', 'finish', 'start', 'finish']);
  assert.equal(entries[0].origin.kind, 'order');
  assert.equal(entries[1].words, '');
  assert.deepEqual(entries[1].tools, { edits: 1, commands: 0, reads: 0, other: 0 });
  assert.deepEqual(entries[1].locator, { fileId: 'f1', start: 0, end: 300 });
  assert.equal(entries[2].origin.ticket, 'HMO-2');
  assert.equal(entries[3].words, 'Card done.');
  assert.deepEqual(entries[3].locator, { fileId: 'f1', start: 300, end: 500 });
}));

test('a person send whose prompt is already in the transcript when the waiting turn is flushed gets no second bubble', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-chat-rec-'));
  try {
    const store = new ChatLogStore(() => path.join(root, 'chat'));
    const waiting = [];
    let t = 1000;
    let tail = page([item('user', 'first ask', 0), item('tool', 'Edit: a.ts', 100)], 200);
    const rec = new ChatRecorder({
      store, readTail: () => tail, readOlder: () => ({ ok: false, reason: 'no-transcript' }),
      emit: () => {}, now: () => t, later: (fn) => waiting.push(fn)
    });
    rec.onHook('mona', 'UserPromptSubmit');
    t = 1100;
    rec.onHook('mona', 'Stop');           // no reply yet: waits
    t = 1200;
    rec.noteTyped('mona', 'second ask', { kind: 'owner' });
    tail = page([item('user', 'first ask', 0), item('tool', 'Edit: a.ts', 100), item('user', 'second ask', 200)], 260);
    rec.onHook('mona', 'UserPromptSubmit'); // flushes the waiting turn
    tail = page([item('user', 'first ask', 0), item('tool', 'Edit: a.ts', 100), item('user', 'second ask', 200), item('assistant', 'Sure.', 260)], 300);
    rec.onHook('mona', 'Stop');
    const entries = store.page('mona').entries;
    assert.deepEqual(entries.map((e) => e.kind), ['owner', 'finish', 'finish']);
    assert.equal(entries[0].text, 'first ask');
    assert.deepEqual(entries[1].locator, { fileId: 'f1', start: 0, end: 200 });
    assert.equal(entries[2].words, 'Sure.');
    assert.deepEqual(entries[2].locator, { fileId: 'f1', start: 200, end: 300 });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a reply before tool runs is not the final one: the Stop reads again and the finish carries the final reply', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [
    page([item('user', ORDER, 0), item('assistant', 'Let me look.', 100), item('tool', 'Edit: a.ts', 200)], 300),
    page([item('user', ORDER, 0), item('assistant', 'Let me look.', 100), item('tool', 'Edit: a.ts', 200), item('assistant', 'All fixed.', 300)], 400)
  ];
  h.rec.onHook('mona', 'Stop');
  assert.equal(h.reads, 2);
  assert.deepEqual(h.kinds(), ['start', 'finish']);
  assert.equal(h.entries()[1].words, 'All fixed.');
  assert.deepEqual(h.entries()[1].locator, { fileId: 'f1', start: 0, end: 400 });
}));

test('a Stop with no turn open records a finish only; a second Stop with nothing new records nothing', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.tails = [page([item('user', ORDER, 0), item('tool', 'Bash: npm test', 100), item('assistant', 'Tests pass.', 200)], 300)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['finish']);
  assert.equal(h.entries()[0].words, 'Tests pass.');
  assert.deepEqual(h.entries()[0].locator, { fileId: 'f1', start: 0, end: 300 });
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['finish']);
}));

test('after a restart the log\'s newest finish is covered: only new items are told', () => withRec((h) => {
  h.store.append('mona', { kind: 'finish', id: 'old', at: 900, words: 'Hello.', tools: { edits: 0, commands: 0, reads: 0, other: 0 }, locator: { fileId: 'f1', start: 0, end: 40 } });
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['finish']);
  // A Stop hook's continuation: the new reply is told, finish only.
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20), item('assistant', 'And more.', 40)], 60)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['finish', 'finish']);
  assert.equal(h.entries()[1].words, 'And more.');
  assert.deepEqual(h.entries()[1].locator, { fileId: 'f1', start: 40, end: 60 });
}));

test('a long turn whose prompt is only on an older page: read back, start and locator from that prompt', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [{ ...page([item('tool', 'Edit: b.ts', 1000), item('tool', 'Read: c.ts', 1100), item('assistant', 'Done.', 1200)], 1300), start: 1000, atStart: false }];
  h.older = [
    { ...page([item('tool', 'Read: x.ts', 700)], 1000), start: 700, atStart: false },
    { ...page([item('assistant', 'old reply', 300), item('user', ORDER, 500), item('tool', 'Grep: y', 600)], 700), start: 300, atStart: false }
  ];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.olderCalls, [1000, 700]);
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['start', 'finish']);
  assert.equal(entries[0].origin.kind, 'order');
  assert.equal(entries[1].words, 'Done.');
  assert.deepEqual(entries[1].tools, { edits: 1, commands: 0, reads: 3, other: 0 });
  assert.deepEqual(entries[1].locator, { fileId: 'f1', start: 500, end: 1300 });
}));

// ─── Fix wave (the whole-branch review) ─────────────────────────────────────

test('C1: an unnoted [recover] prompt is the app\'s, never an owner bubble', () => withRec((h) => {
  const recover = '[recover] You have been quiet for 12m on card HMO-3 "Pricing". Continue it now.';
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', recover, 0), item('tool', 'Edit: a.ts', 40), item('assistant', 'Back on it.', 80)], 120)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['finish']);
  assert.equal(h.entries()[0].words, 'Back on it.');
}));

test('C1: an unnoted roster with nothing done writes nothing at all', () => withRec((h) => {
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', '[LIVE ROSTER 12:00] MD-4 andy working', 0)], 40)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.entries(), []);
}));

test('C1: an unnoted work order is a start from its sender, not the owner\'s words', () => withRec((h) => {
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', ORDER, 0), item('assistant', 'On it.', 40)], 80)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['start', 'finish']);
  assert.deepEqual(h.entries()[0].origin, { kind: 'order', from: 'mona', subject: 'fix the login' });
}));

test('C2: a replaced turn whose last user line is the interrupt keeps its prompt and start, and no owner bubble', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.t = 1100;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([
    item('user', ORDER, 0), item('tool', 'Edit: a.ts', 100), item('user', '[Request interrupted by user]', 200)
  ], 300)];
  h.t = 1200;
  h.rec.onHook('mona', 'UserPromptSubmit');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['start', 'finish']);
  assert.equal(entries[0].origin.kind, 'order');
  assert.deepEqual(entries[1].locator, { fileId: 'f1', start: 0, end: 300 });
  assert.deepEqual(entries[1].tools, { edits: 1, commands: 0, reads: 0, other: 0 });
}));

test('C2: an interrupt line after the turn\'s prompt is skipped at a Stop too', () => withRec((h) => {
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([
    item('user', 'look at the bug', 0), item('tool', 'Read: a.ts', 50),
    item('user', '[Request interrupted by user for tool use]', 100), item('assistant', 'Stopped.', 150)
  ], 200)];
  h.rec.onHook('mona', 'Stop');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['owner', 'finish']);
  assert.equal(entries[0].text, 'look at the bug');
  assert.deepEqual(entries[1].locator, { fileId: 'f1', start: 0, end: 200 });
}));

test('I4: endTurn closes an open turn as a Stop would, once', () => withRec((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', ORDER, 0), item('tool', 'Edit: a.ts', 100), item('assistant', 'Done.', 200)], 300)];
  h.rec.endTurn('mona');
  assert.equal(h.rec.turnOpenAt('mona'), null);
  assert.deepEqual(h.kinds(), ['start', 'finish']);
  h.rec.endTurn('mona');
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['start', 'finish']);
  // No turn open: nothing to end, nothing read.
  const reads = h.reads;
  h.rec.endTurn('sam');
  assert.equal(h.reads, reads);
}));

test('I4: a temp worker released before its Stop (endTurn, then the kill) still records its turn', () => withRec((h) => {
  h.rec.noteTyped('temp-1', 'HMO-7: build the page', { kind: 'card', ticket: 'HMO-7', title: 'build the page' });
  h.rec.onHook('temp-1', 'UserPromptSubmit');
  // The done mail went out and no reply followed: the turn reads once more, then closes as it stands.
  h.tails = [page([item('user', 'HMO-7: build the page', 0), item('tool', 'Write: page.tsx', 100), item('tool', 'Bash: md-send done', 200)], 300)];
  h.rec.endTurn('temp-1');
  assert.deepEqual(h.delays, [600]);
  const entries = h.entries('temp-1');
  assert.deepEqual(entries.map((e) => e.kind), ['start', 'finish']);
  assert.equal(entries[0].origin.ticket, 'HMO-7');
  assert.deepEqual(entries[1].tools, { edits: 1, commands: 1, reads: 0, other: 0 });
  assert.equal(h.rec.turnOpenAt('temp-1'), null);
}));

test('I4: SessionEnd and a new session end the open turn; a compact\'s SessionStart does not', () => withRec((h) => {
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40)];
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.rec.onHook('mona', 'SessionStart', 'compact');
  assert.notEqual(h.rec.turnOpenAt('mona'), null);
  h.rec.onHook('mona', 'SessionEnd');
  assert.equal(h.rec.turnOpenAt('mona'), null);
  assert.deepEqual(h.kinds(), ['owner', 'finish']);
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.rec.onHook('mona', 'SessionStart', 'clear');
  assert.equal(h.rec.turnOpenAt('mona'), null);
}));

test('I8: the open turn\'s first output is its first PostToolUse, told once', () => withRec((h) => {
  assert.equal(h.rec.firstOutputAt('mona'), null);
  h.t = 1100;
  h.rec.onHook('mona', 'UserPromptSubmit');
  assert.equal(h.rec.firstOutputAt('mona'), null);
  h.t = 1150;
  h.rec.onHook('mona', 'PreToolUse');
  assert.equal(h.rec.firstOutputAt('mona'), null);
  h.t = 1200;
  h.rec.onHook('mona', 'PostToolUse');
  assert.equal(h.rec.firstOutputAt('mona'), 1200);
  assert.deepEqual(h.emits, ['mona'], 'the first output is told to the windows');
  h.t = 1300;
  h.rec.onHook('mona', 'PostToolUse');
  assert.equal(h.rec.firstOutputAt('mona'), 1200);
  assert.deepEqual(h.emits, ['mona']);
  // The turn closed: nothing is open; a PostToolUse with no turn open records nothing.
  h.tails = [page([item('user', 'hi', 0), item('tool', 'Read: a', 10), item('assistant', 'Hello.', 20)], 40)];
  h.rec.onHook('mona', 'Stop');
  assert.equal(h.rec.firstOutputAt('mona'), null);
  h.rec.onHook('mona', 'PostToolUse');
  assert.equal(h.rec.firstOutputAt('mona'), null);
}));

test('C1: a submit through PtySubmitter notes the final typed text once, and the recorder matches it', async () => {
  const { PtySubmitter } = loadTs('src/main/ptySubmit.ts');
  const h = setup();
  try {
    const noted = [];
    const proof = {
      promptSeen: () => true, activitySeen: () => true, eventSeen: () => false, askOpen: () => false,
      lastEventAt: () => 1, compactRunningSince: () => 0
    };
    let t = 1_000_000;
    const sub = new PtySubmitter({
      // Text too long to paste becomes a file instruction: the note is what is typed.
      messageText: (req) => (req.text.length > 50 ? `Read the file C:/x/msg.md: ${req.text.slice(0, 9)}` : req.text),
      write: () => ({ ok: true }),
      info: () => ({ pid: 7, cols: 120, rows: 40, hasOutput: true, startedAt: 0 }),
      probe: async () => undefined,
      proof,
      claudeVersion: async () => null,
      log: () => {},
      noteTyped: (req, typed) => {
        noted.push({ req, typed });
        h.rec.noteTyped(req.agentId, typed, { kind: 'card', ticket: 'HMO-9', title: 'recover me' });
      },
      now: () => t,
      sleep: async (ms) => { t += ms; }
    });
    const long = `[recover] ${'x'.repeat(80)}`;
    const res = await sub.submit({ ptyId: 'p1', agentId: 'mona', provider: 'claude', text: long, source: 'nudge' });
    assert.equal(res.outcome, 'submitted');
    assert.equal(noted.length, 1);
    assert.equal(noted[0].req.text, long, 'the request as sent, to tell who typed it');
    assert.equal(noted[0].typed, 'Read the file C:/x/msg.md: [recover]');
    // A press only pass types nothing new: no second note.
    await sub.submit({ ptyId: 'p1', agentId: 'mona', provider: 'claude', text: long, source: 'nudge', pressOnly: true });
    assert.equal(noted.length, 1);
    h.rec.onHook('mona', 'UserPromptSubmit');
    h.tails = [page([item('user', noted[0].typed, 0), item('assistant', 'On it.', 40)], 80)];
    h.rec.onHook('mona', 'Stop');
    assert.deepEqual(h.kinds(), ['start', 'finish']);
    assert.equal(h.entries()[0].origin.ticket, 'HMO-9');
  } finally { h.done(); }
});

// ─── Residual fixes (R1 blue only on real output, R2 the launch brief, R2b SessionStart order) ──────

const vm = loadTs('src/renderer/src/views/chat/chatViewModel.ts');
/** Blue for a message that left at `leftAt`, from the log and the open turn, as Conversation.tsx asks it. */
const blueAt = (h, leftAt, agentId = 'mona') => vm.readAfterLeft({
  transcript: true, lastOutputAt: vm.lastOutputAt(h.entries(agentId)), firstOutputAt: h.rec.firstOutputAt(agentId), leftAt
});

/** setup() with a `later` that holds its callbacks until h.runLater(). */
function withHeldLater(fn) {
  return withRec((h) => {
    const held = [];
    h.rec = new ChatRecorder({
      store: h.store,
      readTail: () => { h.reads++; return h.tails.length > 1 ? h.tails.shift() : h.tails[0]; },
      readOlder: () => ({ ok: false, reason: 'no-transcript' }),
      emit: (agentId) => h.emits.push(agentId),
      now: () => h.t,
      later: (f, ms) => { h.delays.push(ms); held.push(f); }
    });
    h.runLater = () => held.splice(0).forEach((f) => f());
    return fn(h);
  });
}

test('R1-a: a waiting finish flushed by the owner\'s queued message after it left stays grey ✓✓', () => withHeldLater((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.t = 1000;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.t = 1050;
  h.rec.onHook('mona', 'PostToolUse');
  h.tails = [page([item('user', ORDER, 0), item('tool', 'Edit: a.ts', 100)], 200)];
  h.t = 1100;
  h.rec.onHook('mona', 'Stop');            // no reply yet: the finish waits 600 ms
  assert.deepEqual(h.entries(), []);
  // His message leaves at 1200 and its prompt flushes the waiting finish at 1250.
  h.t = 1200;
  h.rec.noteTyped('mona', 'are you done?', { kind: 'owner' });
  h.t = 1250;
  h.tails = [page([item('user', ORDER, 0), item('tool', 'Edit: a.ts', 100), item('user', 'are you done?', 200)], 260)];
  h.rec.onHook('mona', 'UserPromptSubmit');
  const finish = h.entries().find((e) => e.kind === 'finish');
  assert.ok(finish, 'the previous turn is told');
  assert.ok(finish.at >= 1250, 'written after the message left');
  assert.equal(finish.outputAt, 1050, 'its output came at its first tool run, before the message left');
  assert.equal(blueAt(h, 1200), false, 'delivered, nothing put out since: grey ✓✓');
  h.runLater();
  assert.equal(blueAt(h, 1200), false);
}));

test('R1-a: the same wait with no tool hook: the finish\'s output time is its Stop, not when it was written', () => withHeldLater((h) => {
  h.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
  h.t = 1000;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', ORDER, 0), item('tool', 'Read: a.ts', 100)], 200)];
  h.t = 1100;
  h.rec.onHook('mona', 'Stop');
  h.t = 1200;
  h.rec.noteSend('mona', { id: 'send-1', text: 'are you done?', at: 1200 });   // the chat send flushes it too
  const finish = h.entries().find((e) => e.kind === 'finish');
  assert.equal(finish.outputAt, 1100);
  assert.equal(blueAt(h, 1150), false);
}));

test('R1-b: a crashed owner turn with no output closed by endTurn stays grey ✓✓', () => withRec((h) => {
  h.t = 1200;
  h.rec.noteSend('mona', { id: 'send-1', text: 'look at the bug', at: 1200 });
  h.rec.noteTyped('mona', 'look at the bug', { kind: 'owner' });
  h.t = 1250;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'look at the bug', 0)], 40)];
  h.t = 1300;
  h.rec.endTurn('mona');
  const finish = h.entries().find((e) => e.kind === 'finish');
  assert.ok(finish, 'the owner\'s turn is closed');
  assert.ok(finish.at > 1200);
  assert.equal(finish.outputAt, undefined, 'no words and no tool runs: no output');
  assert.equal(blueAt(h, 1200), false);
}));

test('R1: a real reply after the message left turns blue, by the Stop when nothing else dates it', () => withRec((h) => {
  h.t = 1200;
  h.rec.noteSend('mona', { id: 'send-1', text: 'hi', at: 1200 });
  h.rec.noteTyped('mona', 'hi', { kind: 'owner' });
  h.t = 1250;
  h.rec.onHook('mona', 'UserPromptSubmit');
  assert.equal(blueAt(h, 1200), false, 'his turn opened, nothing out yet');
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40)];
  h.t = 1300;
  h.rec.onHook('mona', 'Stop');
  assert.equal(h.entries().find((e) => e.kind === 'finish').outputAt, 1300);
  assert.equal(blueAt(h, 1200), true);
}));

test('R1: a reply the transcript dates is dated by it; a replaced turn has no Stop to date it', () => withRec((h) => {
  // A turn that replied before the message left and was replaced by its prompt: its output is from before.
  h.t = 1000;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'first', 0, { at: 1000 }), item('assistant', 'Done first.', 20, { at: 1100 })], 40)];
  h.t = 1300;
  h.rec.onHook('mona', 'UserPromptSubmit');
  const finish = h.entries().find((e) => e.kind === 'finish');
  assert.equal(finish.outputAt, 1100);
  assert.equal(blueAt(h, 1200), false);
  // Without dated items or a Stop, a replaced turn that replied has no output time: never blue by it.
  withRec((g) => {
    g.t = 1000;
    g.rec.onHook('mona', 'UserPromptSubmit');
    g.tails = [page([item('user', 'first', 0), item('assistant', 'Done first.', 20)], 40)];
    g.t = 1300;
    g.rec.onHook('mona', 'UserPromptSubmit');
    assert.equal(g.entries().find((e) => e.kind === 'finish').outputAt, undefined);
    assert.equal(blueAt(g, 1200), false);
  });
}));

test('R1: a PostToolUse after the message left turns blue while the turn is still open, and stays so when it closes', () => withRec((h) => {
  h.t = 1200;
  h.rec.noteSend('mona', { id: 'send-1', text: 'fix it', at: 1200 });
  h.rec.noteTyped('mona', 'fix it', { kind: 'owner' });
  h.t = 1250;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.t = 1280;
  h.rec.onHook('mona', 'PostToolUse');
  assert.equal(h.rec.turnOpenAt('mona'), 1250, 'still open');
  assert.equal(blueAt(h, 1200), true);
  h.tails = [page([item('user', 'fix it', 0), item('tool', 'Edit: a.ts', 20), item('assistant', 'Fixed.', 40)], 60)];
  h.t = 1400;
  h.rec.onHook('mona', 'Stop');
  assert.equal(h.entries().find((e) => e.kind === 'finish').outputAt, 1280);
  assert.equal(blueAt(h, 1200), true);
}));

/** The launch brief a non-Claude engine gets as its initial prompt, built by the app itself. */
function launchBrief(t, meta) {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-chat-brief-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  return hive.injectedPrompt({ cwd: home, ...meta }, path.join(root, 'agents', meta.id), root, false, false);
}

test('R2: a non-Claude engine\'s launch brief is the app\'s: no owner bubble, a finish only when it did something', (t) => {
  const { COMPUTER_USE_PROMPT_LINE } = loadTs('src/shared/codexComputerUse.ts');
  const briefs = [
    launchBrief(t, { id: 'kevin', name: 'Kevin', provider: 'codex' }),
    launchBrief(t, { id: 'temp-HMO-3', name: 'Pricing "temp" (2)', provider: 'antigravity', role: 'temp' }),
    `${launchBrief(t, { id: 'oscar', name: 'Oscar', provider: 'codex' })}\n\n${COMPUTER_USE_PROMPT_LINE}`
  ];
  for (const brief of briefs) {
    withRec((h) => {
      h.rec.onHook('mona', 'UserPromptSubmit');
      h.tails = [page([item('user', brief.slice(0, 4000), 0, { truncated: brief.length > 4000 }), item('tool', 'Read: PROTOCOL.md', 100), item('assistant', 'Ready.', 200)], 300)];
      h.rec.onHook('mona', 'Stop');
      assert.deepEqual(h.kinds(), ['finish'], `no owner bubble, no start: ${brief.slice(0, 60)}`);
      assert.equal(h.entries()[0].words, 'Ready.');
    });
    withRec((h) => {
      h.rec.onHook('mona', 'UserPromptSubmit');
      h.tails = [page([item('user', brief, 0)], 300)];
      h.rec.onHook('mona', 'Stop');
      assert.deepEqual(h.entries(), [], 'a launch that did nothing tells nothing');
    });
  }
});

test('R2b: Codex\'s SessionStart with its launch prompt, in either order, keeps the launch one turn', () => {
  const brief = 'You are "Kevin" (kevin), an autonomous agent in a collaborating office of AI agents.\nRest of the brief.';
  const tail = page([item('user', brief, 0), item('tool', 'Read: PROTOCOL.md', 100), item('assistant', 'Ready.', 200)], 300);
  // The prompt's hook first, then SessionStart of the same session.
  withRec((h) => {
    h.tails = [tail];
    h.rec.onHook('kevin', 'UserPromptSubmit', undefined, 's1');
    h.rec.onHook('kevin', 'SessionStart', 'startup', 's1');
    assert.notEqual(h.rec.turnOpenAt('kevin'), null, 'the launch turn is still open');
    assert.equal(h.reads, 0, 'nothing closed');
    h.rec.onHook('kevin', 'PostToolUse', undefined, 's1');
    h.rec.onHook('kevin', 'Stop', undefined, 's1');
    assert.deepEqual(h.kinds('kevin'), ['finish']);
    assert.equal(h.entries('kevin')[0].words, 'Ready.');
  });
  // SessionStart first, then the prompt.
  withRec((h) => {
    h.tails = [tail];
    h.rec.onHook('kevin', 'SessionStart', 'startup', 's1');
    h.rec.onHook('kevin', 'UserPromptSubmit', undefined, 's1');
    assert.notEqual(h.rec.turnOpenAt('kevin'), null);
    h.rec.onHook('kevin', 'Stop', undefined, 's1');
    assert.deepEqual(h.kinds('kevin'), ['finish']);
  });
  // A resumed launch reports `resume` with the same session: still one turn.
  withRec((h) => {
    h.tails = [tail];
    h.rec.onHook('kevin', 'UserPromptSubmit', undefined, 's1');
    h.rec.onHook('kevin', 'SessionStart', 'resume', 's1');
    assert.notEqual(h.rec.turnOpenAt('kevin'), null);
  });
});

test('R2b: a SessionStart of another session (a clear) still ends the open turn', () => withRec((h) => {
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40)];
  h.rec.onHook('mona', 'UserPromptSubmit', undefined, 's1');
  h.rec.onHook('mona', 'SessionStart', 'clear', 's2');
  assert.equal(h.rec.turnOpenAt('mona'), null);
  assert.deepEqual(h.kinds(), ['owner', 'finish']);
  // No session ids to compare: a clear ends it, as before.
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.rec.onHook('mona', 'SessionStart', 'clear');
  assert.equal(h.rec.turnOpenAt('mona'), null);
}));

test('a background task notification opening a turn is never the owner\'s bubble; a reply to it is a finish only', () => withRec((h) => {
  h.t = 1100;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.t = 1200;
  h.tails = [page([
    item('system', 'Background command "npm test" completed (exit code 0)', 100),
    item('assistant', 'The run passed.', 200)
  ], 300)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds().filter((k) => k !== 'system'), ['finish']);
  assert.equal(h.entries().find((e) => e.kind === 'finish').words, 'The run passed.');
}));

// ─── The chat as the one channel (Task 3): full text, background line, mail entries, group tags ──────

test('a finish keeps the whole last reply as text, capped at 20,000', () => withRec((h) => {
  const { CHAT_TEXT_MAX } = loadTs('src/shared/chatLog.ts');
  const long = `First paragraph.\n\n${'y'.repeat(25_000)}`;
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'hi', 0), item('assistant', 'Earlier words.', 20), item('tool', 'Read: a', 30), item('assistant', long, 40)], 26_000)];
  h.rec.onHook('mona', 'Stop');
  const finish = h.entries().find((e) => e.kind === 'finish');
  assert.equal(finish.words, 'First paragraph.', 'words unchanged');
  assert.equal(CHAT_TEXT_MAX, 20_000);
  assert.equal(finish.text.length, CHAT_TEXT_MAX);
  assert.ok(finish.text.endsWith('…'));
  assert.ok(finish.text.startsWith('First paragraph.\n\nyyy'));
  // A short reply is kept whole; a turn with no reply has no text.
  withRec((g) => {
    g.rec.onHook('mona', 'UserPromptSubmit');
    g.tails = [page([item('user', 'hi', 0), item('assistant', 'Line one.\n\nLine two.', 20)], 40)];
    g.rec.onHook('mona', 'Stop');
    assert.equal(g.entries().find((e) => e.kind === 'finish').text, 'Line one.\n\nLine two.');
  });
  withRec((g) => {
    g.rec.noteTyped('mona', ORDER, { kind: 'order', from: 'mona', subject: 'fix the login' });
    g.rec.onHook('mona', 'UserPromptSubmit');
    g.tails = [page([item('user', ORDER, 0), item('tool', 'Read: a.ts', 100)], 200)];
    g.rec.onHook('mona', 'Stop');
    assert.equal(g.entries().find((e) => e.kind === 'finish').text, undefined);
  });
}));

test('a background notification turn writes background-done before its finish', () => withRec((h) => {
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([
    item('system', 'Background command "npm test" completed (exit code 0)', 100),
    item('assistant', 'The run passed.', 200)
  ], 300)];
  h.rec.onHook('mona', 'Stop');
  assert.deepEqual(h.kinds(), ['system', 'finish']);
  assert.equal(h.entries()[0].what, 'background-done');
  // «Background task finished» too, by a Stop with no turn open; a notification turn that did nothing tells nothing.
  withRec((g) => {
    g.tails = [page([item('system', 'Background task finished', 0), item('tool', 'Read: log.txt', 50), item('assistant', 'Checked.', 80)], 100)];
    g.rec.onHook('mona', 'Stop');
    assert.deepEqual(g.kinds(), ['system', 'finish']);
    assert.equal(g.entries()[0].what, 'background-done');
  });
  withRec((g) => {
    g.rec.onHook('mona', 'UserPromptSubmit');
    g.tails = [page([item('system', 'Background task finished', 0)], 40)];
    g.rec.onHook('mona', 'Stop');
    assert.deepEqual(g.entries(), []);
  });
  // Another system line first is not a background notification.
  withRec((g) => {
    g.rec.onHook('mona', 'UserPromptSubmit');
    g.tails = [page([item('system', '/compact', 0), item('assistant', 'Compacted.', 40)], 80)];
    g.rec.onHook('mona', 'Stop');
    assert.deepEqual(g.kinds(), ['finish']);
  });
}));

test('mail to human becomes one mail entry with its options; the same id twice is one entry', () => withRec((h) => {
  const msg = {
    id: 'm-1', subject: 'Deploy?', created_at: '2026-12-10T10:00:00Z',
    body: 'The build is ready.\n\n```choices\n*Ship it | to prod\nWait\n```\n',
    options: [{ label: 'Ship it', detail: 'to prod' }, 'Rollback', { label: '' }]
  };
  h.rec.noteMail('mona', msg);
  h.rec.noteMail('mona', msg);
  const entries = h.entries();
  assert.equal(entries.length, 1);
  const [mail] = entries;
  assert.equal(mail.kind, 'mail');
  assert.equal(mail.mailId, 'm-1');
  assert.equal(mail.subject, 'Deploy?');
  assert.equal(mail.text, 'The build is ready.', 'the choices block leaves the text');
  assert.deepEqual(mail.options, [
    { label: 'Ship it', detail: 'to prod' }, { label: 'Rollback' }, { label: 'Wait' }
  ]);
  assert.equal(mail.groupId, undefined);
  assert.equal(mail.at, 1000);
  assert.deepEqual(h.emits, ['mona']);
  // A long body is capped; no options: none.
  h.rec.noteMail('mona', { id: 'm-2', body: 'z'.repeat(30_000) });
  const long = h.entries()[1];
  assert.equal(long.text.length, 20_000);
  assert.ok(long.text.endsWith('…'));
  assert.equal(long.subject, '');
  assert.equal(long.options, undefined);
  // A recorder started later (after a restart) still sees the id in the log.
  const again = new ChatRecorder({
    store: h.store, readTail: () => ({ ok: false, reason: 'no-transcript' }), readOlder: () => ({ ok: false, reason: 'no-transcript' }),
    emit: () => {}, now: () => 2000, later: (fn) => fn()
  });
  again.noteMail('mona', msg);
  assert.equal(h.entries().length, 2);
}));

test('a group owner prompt tags its finish with groupId and groupSendId', () => withRec((h) => {
  const { classifyTyped } = loadTs('src/shared/chatLog.ts');
  assert.deepEqual(classifyTyped('hi all', { person: true, mail: [], groupId: 'GR-ab12', sendId: 's1' }), { kind: 'owner', groupId: 'GR-ab12', sendId: 's1' });
  assert.deepEqual(classifyTyped('hi', { person: true, mail: [] }), { kind: 'owner' });
  assert.deepEqual(classifyTyped('hi', { person: true, mail: [], sendId: 's2' }), { kind: 'owner', sendId: 's2' });
  h.rec.noteSend('mona', { id: 's1', text: 'hi all', at: 900, groupId: 'GR-ab12' });
  h.rec.noteTyped('mona', 'hi all', { kind: 'owner', groupId: 'GR-ab12', sendId: 's1' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'hi all', 0), item('assistant', 'Hello group.', 20)], 40)];
  h.rec.onHook('mona', 'Stop');
  const [owner, finish] = h.entries();
  assert.deepEqual(h.kinds(), ['owner', 'finish']);
  assert.equal(owner.groupId, 'GR-ab12');
  assert.equal(owner.sendId, 's1');
  assert.equal(finish.groupId, 'GR-ab12');
  assert.equal(finish.groupSendId, 's1');
  assert.equal(finish.text, 'Hello group.');
  // The finish answered the send: a later mail is not tagged with it.
  h.rec.noteMail('mona', { id: 'm-1', body: 'later' });
  assert.equal(h.entries()[2].groupId, undefined);
  // A plain owner turn is not tagged.
  withRec((g) => {
    g.rec.noteTyped('mona', 'hi', { kind: 'owner', sendId: 's9' });
    g.rec.onHook('mona', 'UserPromptSubmit');
    g.tails = [page([item('user', 'hi', 0), item('assistant', 'Hello.', 20)], 40)];
    g.rec.onHook('mona', 'Stop');
    const f = g.entries().find((e) => e.kind === 'finish');
    assert.equal(f.groupId, undefined);
    assert.equal(f.groupSendId, undefined);
  });
}));

test('a steered message gets a reply entry with the text right after it landed', () => withRec((h) => {
  h.rec.noteSend('mona', { id: 's0', text: 'build the page', at: 900 });
  h.rec.noteTyped('mona', 'build the page', { kind: 'owner', sendId: 's0' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  const items = [
    item('user', 'build the page', 0),
    item('tool', 'Bash: npm run build', 100),
    item('assistant', 'On it — yes, ship it.', 200),
    item('tool', 'Bash: npm test', 300),
    item('assistant', 'Done with the build.', 400)
  ];
  h.t = 1100;
  h.rec.noteSend('mona', { id: 's1', text: 'ship it when green', at: 1100, groupId: 'GR-ab12' });
  // It lands at the first tool call: the transcript holds the prompt and that tool so far.
  h.tails = [page(items.slice(0, 2), 200)];
  h.rec.noteSteerLanded('mona', 's1', 'GR-ab12');
  h.t = 1200;
  h.tails = [page(items, 500)];
  h.rec.onHook('mona', 'Stop');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['owner', 'owner', 'reply', 'finish']);
  const reply = entries[2];
  assert.equal(reply.text, 'On it — yes, ship it.');
  assert.equal(reply.sendId, 's1');
  assert.equal(reply.groupId, 'GR-ab12');
  assert.equal(entries[3].text, 'Done with the build.');
  assert.equal(entries[3].groupId, undefined, 'the turn was not opened by the group');
  // The reply answered the group send: a later mail is not tagged with it.
  h.rec.noteMail('mona', { id: 'm-1', body: 'later' });
  assert.equal(h.entries()[4].groupId, undefined);
  // No text between the landing and the next tool run: no reply entry.
  withRec((g) => {
    g.rec.onHook('mona', 'UserPromptSubmit');
    g.tails = [page(items.slice(0, 2), 200)];
    g.rec.noteSteerLanded('mona', 's1');
    g.tails = [page([items[0], items[1], item('tool', 'Read: a.ts', 200), item('assistant', 'Done.', 300)], 400)];
    g.rec.onHook('mona', 'Stop');
    assert.deepEqual(g.kinds(), ['owner', 'finish']);
  });
}));

test('a fallback member\'s mail answers its newest group send', () => withRec((h) => {
  h.tails = [{ ok: false, reason: 'no-transcript' }];    // an engine whose screen cannot be read
  h.rec.noteSend('gina', { id: 's1', text: 'first', at: 900, groupId: 'GR-old1' });
  h.rec.noteGroupSend('gina', 'GR-ab12', 's2');
  h.rec.noteMail('gina', { id: 'm-1', subject: 're', body: 'My answer.' });
  h.rec.noteMail('gina', { id: 'm-2', subject: 're', body: 'Another note.' });
  h.rec.noteMail('gina', { id: 'm-3', subject: 're', body: 'And one more.' });
  const mails = h.entries('gina').filter((e) => e.kind === 'mail');
  assert.equal(mails.length, 3);
  assert.equal(mails[0].groupId, 'GR-ab12');
  assert.equal(mails[0].groupSendId, 's2');
  assert.equal(mails[1].groupId, 'GR-old1', 'the older unanswered send is next');
  assert.equal(mails[1].groupSendId, 's1');
  assert.equal(mails[2].groupId, undefined);
  assert.equal(mails[2].groupSendId, undefined);
}));

// ─── Fix round 1 ─────────────────────────────────────────────────────────────

test('fix 1: a transcript member\'s mail is not its group reply; the finish tags the send', () => withRec((h) => {
  h.rec.noteSend('mona', { id: 's1', text: 'hi all', at: 900, groupId: 'GR-ab12' });
  h.rec.noteTyped('mona', 'hi all', { kind: 'owner', groupId: 'GR-ab12', sendId: 's1' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'hi all', 0)], 20)];          // its transcript reads
  h.rec.noteMail('mona', { id: 'm-1', subject: 'other work', body: 'About HMO-3.' });
  const mail = h.entries().find((e) => e.kind === 'mail');
  assert.equal(mail.groupId, undefined);
  assert.equal(mail.groupSendId, undefined);
  h.tails = [page([item('user', 'hi all', 0), item('assistant', 'Hello group.', 20)], 40)];
  h.rec.onHook('mona', 'Stop');
  const finish = h.entries().find((e) => e.kind === 'finish');
  assert.equal(finish.groupId, 'GR-ab12');
  assert.equal(finish.groupSendId, 's1');
}));

test('fix 1: a send a mail already answered is not tagged again by the finish', () => withRec((h) => {
  h.rec.noteSend('gina', { id: 's1', text: 'hi all', at: 900, groupId: 'GR-ab12' });
  h.rec.noteTyped('gina', 'hi all', { kind: 'owner', groupId: 'GR-ab12', sendId: 's1' });
  h.rec.onHook('gina', 'UserPromptSubmit');
  // No transcript when the mail comes: the mail is the answer. Later a transcript reads after all.
  h.tails = [
    { ok: false, reason: 'no-transcript' },
    page([item('user', 'hi all', 0), item('assistant', 'Sent you a mail.', 20)], 40)
  ];
  h.rec.noteMail('gina', { id: 'm-1', subject: 're', body: 'My answer.' });
  assert.equal(h.entries('gina').find((e) => e.kind === 'mail').groupSendId, 's1');
  h.rec.onHook('gina', 'Stop');
  const finish = h.entries('gina').find((e) => e.kind === 'finish');
  assert.ok(finish);
  assert.equal(finish.groupId, undefined);
  assert.equal(finish.groupSendId, undefined);
}));

test('fix 2: a steered reply that is also the last reply shows once (the finish has no text)', () => withRec((h) => {
  h.rec.noteSend('mona', { id: 's0', text: 'build the page', at: 900 });
  h.rec.noteTyped('mona', 'build the page', { kind: 'owner', sendId: 's0' });
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'build the page', 0), item('tool', 'Bash: npm run build', 100)], 200)];
  h.rec.noteSteerLanded('mona', 's1');
  h.tails = [page([
    item('user', 'build the page', 0), item('tool', 'Bash: npm run build', 100), item('assistant', 'Yes, shipping it.', 200)
  ], 300)];
  h.rec.onHook('mona', 'Stop');
  const entries = h.entries();
  assert.deepEqual(entries.map((e) => e.kind), ['owner', 'reply', 'finish']);
  assert.equal(entries[1].text, 'Yes, shipping it.');
  const finish = entries[2];
  assert.equal(finish.text, undefined);
  assert.equal(finish.words, 'Yes, shipping it.', 'words, tools and locator stay');
  assert.deepEqual(finish.tools, { edits: 0, commands: 1, reads: 0, other: 0 });
  assert.deepEqual(finish.locator, { fileId: 'f1', start: 0, end: 300 });
}));

test('fix 3: a steered reply with no group id still answers its group send', () => withRec((h) => {
  h.rec.noteGroupSend('mona', 'GR-ab12', 's1');
  h.rec.onHook('mona', 'UserPromptSubmit');
  h.tails = [page([item('user', 'work', 0), item('tool', 'Read: a', 100)], 200)];
  h.rec.noteSteerLanded('mona', 's1');
  h.tails = [page([item('user', 'work', 0), item('tool', 'Read: a', 100), item('assistant', 'Got it.', 200), item('tool', 'Read: b', 300), item('assistant', 'Done.', 400)], 500)];
  h.rec.onHook('mona', 'Stop');
  assert.ok(h.entries().some((e) => e.kind === 'reply' && e.sendId === 's1'));
  // Later, with no transcript to read, a mail finds no unanswered send.
  h.tails = [{ ok: false, reason: 'no-transcript' }];
  h.rec.noteMail('mona', { id: 'm-1', body: 'later' });
  assert.equal(h.entries().find((e) => e.kind === 'mail').groupSendId, undefined);
}));

test('a worker\'s mail to human is one chat entry', async (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const { mailSender } = loadTs('src/main/chatRecorder.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-chat-mail-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  withRec((h) => {
    let routed = 0;
    // As main/index.ts wires it.
    hive.onRouted = (msg) => {
      routed++;
      if (msg.to !== 'human') return;
      const from = mailSender(msg.from, hive.registry());
      if (from) h.rec.noteMail(from, msg);
    };
    hive.send({ to: 'human', act: 'inform', subject: 'Done?', body: 'Pick one.', options: [{ label: 'Yes' }, { label: 'No' }] }, 'jim-1');
    assert.equal(routed, 1, 'onRouted once per routed message');
    const entries = h.entries('jim-1');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, 'mail');
    assert.equal(entries[0].text, 'Pick one.');
    assert.deepEqual(entries[0].options, [{ label: 'Yes' }, { label: 'No' }]);
    // Still routed to god, the human's proxy, as before.
    assert.equal(hive.inbox('god-1').filter((m) => m.subject === 'Done?').length, 1);
    // God's own mail to human is its chat entry; 'system' and 'human' are never senders.
    hive.send({ to: 'human', act: 'inform', subject: 'From the boss', body: 'Status.' }, 'god-1');
    assert.equal(h.entries('god-1').filter((e) => e.kind === 'mail').length, 1);
    hive.send({ to: 'human', act: 'inform', subject: 'sys', body: 'x' }, 'system');
    assert.equal(h.entries('system').length, 0);
    // Mail between agents is not a chat entry.
    hive.send({ to: 'god-1', act: 'inform', subject: 'peer', body: 'x' }, 'jim-1');
    assert.equal(h.entries('jim-1').length, 1);
  });
  const reg = { godId: 'god-1', agents: { 'god-1': {}, 'jim-1': {} } };
  assert.equal(mailSender('god', reg), 'god-1');
  assert.equal(mailSender('jim-1', reg), 'jim-1');
  assert.equal(mailSender('human', reg), null);
  assert.equal(mailSender('system', reg), null);
  assert.equal(mailSender('nobody', reg), null);
  assert.equal(mailSender('god', { godId: null, agents: {} }), null);
});
