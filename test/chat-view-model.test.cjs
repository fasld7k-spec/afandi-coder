'use strict';

// The chat view's pure model (src/renderer/src/views/chat/chatViewModel.ts):
// the ticks beside the owner's messages, the header's status word, the
// start-message keys, the tool-facts line, the day separators and the
// "replies show in its terminal" note.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const m = loadTs('src/renderer/src/views/chat/chatViewModel.ts');
const status = loadTs('src/renderer/src/components/chatStatus.ts');

const send = (s) => ({ id: 'q1', text: 'hi', ts: 1, status: s });

test('tickFor: every row of the mapping', () => {
  assert.equal(m.tickFor(send('queued'), false, false), 'clock');
  assert.equal(m.tickFor(send('sent'), false, false), 'one');
  assert.equal(m.tickFor(send('delivered'), false, false), 'two');
  assert.equal(m.tickFor(send('delivered'), false, true), 'blue');
  assert.equal(m.tickFor(send('failed'), false, false), 'failed');
  assert.equal(m.tickFor(send('dropped'), false, false), 'dropped');
  // typed straight into the terminal (the history ledger): it arrived
  assert.equal(m.tickFor(undefined, true, false), 'two');
  // the send entry was rotated out of the sent log: an old message, it arrived
  assert.equal(m.tickFor(undefined, false, false), 'two');
});

test('tickFor: blue only for a delivered send; failed/dropped/queued/sent ignore a later turn', () => {
  assert.equal(m.tickFor(send('sent'), false, true), 'one');
  assert.equal(m.tickFor(send('queued'), false, true), 'clock');
  assert.equal(m.tickFor(send('failed'), false, true), 'failed');
  assert.equal(m.tickFor(send('dropped'), false, true), 'dropped');
});

test('statusWord: all four words, asleep wins over working', () => {
  assert.equal(m.statusWord('idle'), 'chat.status.online');
  assert.equal(m.statusWord('working'), 'chat.status.typing');
  assert.equal(m.statusWord('thinking'), 'chat.status.typing');
  assert.equal(m.statusWord('blocked'), 'chat.status.blocked');
  assert.equal(m.statusWord('asleep'), 'chat.status.asleep');
  assert.equal(m.statusWord(status.agentHeaderStatus({ status: 'working', sleeping: true })), 'chat.status.asleep');
  assert.equal(m.statusWord(status.agentHeaderStatus({ status: 'sleeping' })), 'chat.status.asleep');
});

test('startKey: one key per origin kind', () => {
  assert.equal(m.startKey({ kind: 'mail', from: 'mona', subject: 's' }), 'chat.start.mail');
  assert.equal(m.startKey({ kind: 'order', from: 'hive', subject: 's' }), 'chat.start.order');
  assert.equal(m.startKey({ kind: 'card', ticket: 'MD-1', title: 't' }), 'chat.start.card');
});

test('toolFactsText: non-zero parts in order joined with " · ", "" when all zero', () => {
  const echo = (k, v) => `${k.split('.').pop()}:${v && v.count}`;
  assert.equal(m.toolFactsText({ edits: 3, commands: 2, reads: 0, other: 0 }, echo), 'edits:3 · commands:2');
  assert.equal(m.toolFactsText({ edits: 0, commands: 0, reads: 0, other: 0 }, echo), '');
  assert.equal(m.toolFactsText({ edits: 0, commands: 0, reads: 4, other: 1 }, echo), 'reads:4 · other:1');
  const keys = [];
  m.toolFactsText({ edits: 1, commands: 1, reads: 1, other: 1 }, (k, v) => { keys.push([k, v.count]); return k; });
  assert.deepEqual(keys, [['chat.facts.edits', 1], ['chat.facts.commands', 1], ['chat.facts.reads', 1], ['chat.facts.other', 1]]);
});

test('daySeparator: local calendar days, across midnight', () => {
  // Built with local constructors so the result does not depend on the machine's time zone.
  const now = new Date(2026, 11, 9, 10).getTime();            // 9 Dec, 10:00
  const today = new Date(2026, 11, 9, 0, 5).getTime();        // 9 Dec, 00:05
  const lateYesterday = new Date(2026, 11, 8, 23, 55).getTime();
  const earlyYesterday = new Date(2026, 11, 8, 1).getTime();
  const older = new Date(2026, 11, 6, 15).getTime();

  // the first message always gets a line
  assert.equal(m.daySeparator(null, today, now), 'today');
  assert.equal(m.daySeparator(null, lateYesterday, now), 'yesterday');
  assert.deepEqual(m.daySeparator(null, older, now), { date: older });
  // across midnight: a line before the first message of the new day
  assert.equal(m.daySeparator(lateYesterday, today, now), 'today');
  assert.equal(m.daySeparator(older, earlyYesterday, now), 'yesterday');
  // the same local day: no line, even hours apart
  assert.equal(m.daySeparator(earlyYesterday, lateYesterday, now), null);
  assert.equal(m.daySeparator(today, now, now), null);
  // "yesterday" is the calendar day before, not 24 hours: 23:55 is yesterday seen from 00:10
  const justAfterMidnight = new Date(2026, 11, 9, 0, 10).getTime();
  assert.equal(m.daySeparator(null, lateYesterday, justAfterMidnight), 'yesterday');
  // across a month and a year boundary
  const jan1 = new Date(2027, 0, 1, 9).getTime();
  assert.equal(m.daySeparator(null, new Date(2026, 11, 31, 22).getTime(), jan1), 'yesterday');
  assert.deepEqual(m.daySeparator(null, new Date(2026, 11, 30, 22).getTime(), jan1), { date: new Date(2026, 11, 30, 22).getTime() });
});

test('noTurnsNote: only with no start/finish entry and no readable transcript', () => {
  const owner = { kind: 'owner', id: 'o', at: 1, text: 'hi' };
  const sys = { kind: 'system', id: 's', at: 2, what: 'compacted' };
  const start = { kind: 'start', id: 'a', at: 3, origin: { kind: 'card', ticket: 'MD-1', title: 't' } };
  const finish = { kind: 'finish', id: 'f', at: 4, words: 'done', tools: { edits: 0, commands: 0, reads: 0, other: 0 } };
  assert.equal(m.noTurnsNote([], false), true);
  assert.equal(m.noTurnsNote([owner, sys], false), true);
  assert.equal(m.noTurnsNote([owner, sys], true), false);
  assert.equal(m.noTurnsNote([owner, start], false), false);
  assert.equal(m.noTurnsNote([owner, finish], false), false);
  assert.equal(m.noTurnsNote([], true), false);
});

// ─── Fix wave (the whole-branch review) ─────────────────────────────────────

const ownerE = (id, at) => ({ kind: 'owner', id, at, text: 'hi' });
const startE = (id, at) => ({ kind: 'start', id, at, origin: { kind: 'card', ticket: 'MD-1', title: 't' } });
const finishE = (id, at, outputAt) => ({ kind: 'finish', id, at, words: 'done', tools: { edits: 0, commands: 0, reads: 0, other: 0 }, ...(outputAt === undefined ? {} : { outputAt }) });

test('I8 readAfterLeft: blue needs a readable transcript and the agent\'s output after the message left', () => {
  const entries = [ownerE('o', 100), startE('s', 300), finishE('f', 300, 280)];
  const last = m.lastOutputAt(entries);
  assert.equal(last, 280);
  assert.equal(m.lastOutputAt([ownerE('o', 100)]), -Infinity);
  // transcript:false is never blue, whatever happened
  assert.equal(m.readAfterLeft({ transcript: false, lastOutputAt: last, firstOutputAt: 500, leftAt: 200 }), false);
  // a finish whose output came after it left
  assert.equal(m.readAfterLeft({ transcript: true, lastOutputAt: last, firstOutputAt: null, leftAt: 200 }), true);
  // the turn his message opened has begun but nothing came out yet: grey ✓✓
  assert.equal(m.readAfterLeft({ transcript: true, lastOutputAt: last, firstOutputAt: null, leftAt: 400 }), false);
  // the first tool run of that turn: blue
  assert.equal(m.readAfterLeft({ transcript: true, lastOutputAt: last, firstOutputAt: 450, leftAt: 400 }), true);
  // output from before it left is not his message's
  assert.equal(m.readAfterLeft({ transcript: true, lastOutputAt: last, firstOutputAt: 350, leftAt: 400 }), false);
  // a message with no leave time is never blue
  assert.equal(m.readAfterLeft({ transcript: true, lastOutputAt: last, firstOutputAt: 450, leftAt: undefined }), false);
  // the tick model on top: a turn opened and no output stays grey
  assert.equal(m.tickFor(send('delivered'), false, m.readAfterLeft({ transcript: true, lastOutputAt: -Infinity, firstOutputAt: null, leftAt: 400 })), 'two');
});

test('R1 lastOutputAt: only a finish\'s output time counts, never when an entry was written', () => {
  // Written after the message left (a waiting finish flushed, a crashed turn closed), output from before or none.
  const flushed = finishE('f1', 1250, 1050);
  const crashed = finishE('f2', 1300);
  const started = startE('s', 1300);
  assert.equal(m.lastOutputAt([flushed, crashed, started]), 1050);
  assert.equal(m.readAfterLeft({ transcript: true, lastOutputAt: m.lastOutputAt([flushed, crashed, started]), firstOutputAt: null, leftAt: 1200 }), false);
  // A log from before this change: finishes without an output time never turn a message blue.
  assert.equal(m.lastOutputAt([finishE('old', 9000)]), -Infinity);
  // The newest output wins, wherever it sits in the log.
  assert.equal(m.lastOutputAt([finishE('a', 100, 900), finishE('b', 200, 150)]), 900);
  // A real reply after it left: blue.
  assert.equal(m.readAfterLeft({ transcript: true, lastOutputAt: m.lastOutputAt([flushed, finishE('f3', 1400, 1380)]), firstOutputAt: null, leftAt: 1200 }), true);
});

test('I4 isTyping: an open turn and the agent working or thinking', () => {
  assert.equal(m.isTyping(1000, 'working'), true);
  assert.equal(m.isTyping(1000, 'thinking'), true);
  assert.equal(m.isTyping(1000, 'idle'), false, 'a turn never closed (a kill, a crash) does not type forever');
  assert.equal(m.isTyping(1000, 'asleep'), false);
  assert.equal(m.isTyping(1000, null), false);
  assert.equal(m.isTyping(null, 'working'), false);
});

test('withTail / withOlder: merging a new tail over loaded older pages keeps every entry once', () => {
  const a = ownerE('a', 10); const b = startE('b', 20); const c = finishE('c', 20); const d = ownerE('d', 30);
  const e = startE('e', 40); const f = finishE('f', 40);
  let log = m.withTail(m.EMPTY_LOG, { entries: [d, e], atStart: false, transcript: true });
  assert.equal(log.loaded, true);
  assert.equal(log.atStart, false);
  log = m.withOlder(log, { entries: [a, b, c], atStart: true, transcript: true });
  assert.deepEqual(log.entries.map((x) => x.id), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(log.atStart, true);
  // An older page read twice adds nothing twice.
  log = m.withOlder(log, { entries: [b, c], atStart: true, transcript: true });
  assert.deepEqual(log.entries.map((x) => x.id), ['a', 'b', 'c', 'd', 'e']);
  // The new tail overlaps what is shown: every entry once, the older pages kept, atStart kept.
  log = m.withTail(log, { entries: [d, e, f], atStart: false, transcript: false });
  assert.deepEqual(log.entries.map((x) => x.id), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(log.atStart, true);
  assert.equal(log.transcript, false);
  // A tail that is the whole log says so.
  const whole = m.withTail(m.EMPTY_LOG, { entries: [a, b], atStart: true, transcript: true });
  assert.equal(whole.atStart, true);
  // An empty tail keeps nothing older.
  assert.deepEqual(m.withTail(log, { entries: [], atStart: true, transcript: true }).entries, []);
});

test('I9 shouldMarkRead: only seen (visible and focused), at the bottom, and newer than the last read', () => {
  const base = { seen: true, atBottom: true, latestAt: 500, readAt: 100 };
  assert.equal(m.shouldMarkRead(base), true);
  assert.equal(m.shouldMarkRead({ ...base, seen: false }), false);
  assert.equal(m.shouldMarkRead({ ...base, atBottom: false }), false);
  assert.equal(m.shouldMarkRead({ ...base, latestAt: 0 }), false);
  assert.equal(m.shouldMarkRead({ ...base, readAt: 500 }), false);
});
