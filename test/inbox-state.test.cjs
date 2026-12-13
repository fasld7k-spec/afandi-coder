'use strict';

// The Inbox's own state (src/main/inboxState.ts): <hive>/inbox-state.json,
// parsed tolerantly, pruned and capped, written atomically, never throwing;
// and the meeting minutes listing (<hive>/projects/*/meetings/*.md).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const inbox = loadTs('src/main/inboxState.ts');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-08T10:00:00.000Z');

function tempHive() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cth-inbox-'));
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('no hive, no file, or a broken file reads as an empty state', () => {
  assert.deepEqual(inbox.readInboxState(null, NOW), { pinned: [], archived: [], snoozed: [] });
  assert.deepEqual(inbox.readInboxState(undefined, NOW), { pinned: [], archived: [], snoozed: [] });
  const h = tempHive();
  try {
    assert.deepEqual(inbox.readInboxState(h.dir, NOW), { pinned: [], archived: [], snoozed: [] });
    fs.writeFileSync(path.join(h.dir, 'inbox-state.json'), '{ not json');
    assert.deepEqual(inbox.readInboxState(h.dir, NOW), { pinned: [], archived: [], snoozed: [] });
    fs.writeFileSync(path.join(h.dir, 'inbox-state.json'), JSON.stringify([1, 2, 3]));
    assert.deepEqual(inbox.readInboxState(h.dir, NOW), { pinned: [], archived: [], snoozed: [] });
  } finally { h.done(); }
});

test('the parser drops bad entries one by one and keeps the good ones', () => {
  const s = inbox.parseInboxState({
    pinned: ['a', '', 7, null, 'b', 'a'],
    archived: [{ id: 'x', at: NOW }, { id: 'y' }, { at: NOW }, 'z', { id: 'x', at: NOW - 5 }, { id: 'w', at: 'yesterday' }, { id: 'v', at: NaN }],
    snoozed: [
      { id: 's1', until: NOW + 1000 },
      { id: 's2', untilAgentIdle: 'agent-1' },
      { id: 's3', untilTaskDone: 'T-9', until: 'soon' },
      { id: 's4' },
      { until: NOW + 1000 },
      'nope'
    ],
    quietUntil: 'later',
    extra: true
  });
  assert.deepEqual(s.pinned, ['a', 'b']);
  assert.deepEqual(s.archived, [{ id: 'x', at: NOW }]);
  assert.deepEqual(s.snoozed, [
    { id: 's1', until: NOW + 1000 },
    { id: 's2', untilAgentIdle: 'agent-1' },
    { id: 's3', untilTaskDone: 'T-9' }
  ]);
  assert.equal('quietUntil' in s, false);
  assert.equal('extra' in s, false);
  // Lists that are not lists read as empty.
  assert.deepEqual(inbox.parseInboxState({ pinned: 'a', archived: {}, snoozed: 3 }), { pinned: [], archived: [], snoozed: [] });
});

test('prune drops old archives, past snoozes and a finished quiet hour', () => {
  const s = inbox.pruneInboxState({
    pinned: ['p'],
    archived: [{ id: 'old', at: NOW - 31 * DAY }, { id: 'edge', at: NOW - 30 * DAY }, { id: 'new', at: NOW - DAY }],
    snoozed: [
      { id: 'past', until: NOW - 1 },
      { id: 'now', until: NOW },
      { id: 'later', until: NOW + 60000 },
      { id: 'idle', untilAgentIdle: 'a1' },
      { id: 'pastButTask', until: NOW - 1, untilTaskDone: 'T-1' }
    ],
    quietUntil: NOW - 1
  }, NOW);
  assert.deepEqual(s.archived.map((a) => a.id), ['edge', 'new']);
  assert.deepEqual(s.snoozed.map((z) => z.id), ['later', 'idle']);
  assert.equal('quietUntil' in s, false);
  assert.deepEqual(s.pinned, ['p']);
  const q = inbox.pruneInboxState({ pinned: [], archived: [], snoozed: [], quietUntil: NOW + 3600000 }, NOW);
  assert.equal(q.quietUntil, NOW + 3600000);
});

test('an archive snapshot survives the parser, bad fields dropped', () => {
  const s = inbox.parseInboxState({
    archived: [{
      id: 'q:T-1:0', at: NOW, kind: 'question', priority: 0, title: 'Ship it?', agentId: 'a1', taskId: 'T-1', createdAt: NOW - 1000,
      titleKey: '', junk: 1
    }, { id: 'n', at: NOW - 1, kind: 'bogus', priority: 9, title: 7, createdAt: 'then' }]
  });
  assert.deepEqual(s.archived, [
    { id: 'n', at: NOW - 1 },
    { id: 'q:T-1:0', at: NOW, kind: 'question', priority: 0, title: 'Ship it?', agentId: 'a1', taskId: 'T-1', createdAt: NOW - 1000 }
  ]);
});

test('archived is capped at the newest 2000', () => {
  const archived = [];
  for (let i = 0; i < 2100; i++) archived.push({ id: `a${i}`, at: NOW - 2100 + i });
  const s = inbox.pruneInboxState(inbox.parseInboxState({ archived }), NOW);
  assert.equal(s.archived.length, inbox.ARCHIVED_CAP);
  assert.equal(s.archived[0].id, 'a100');
  assert.equal(s.archived[s.archived.length - 1].id, 'a2099');
});

test('write stores the pruned state atomically and reads it back', () => {
  const h = tempHive();
  try {
    const res = inbox.writeInboxState(h.dir, {
      pinned: ['t1'],
      archived: [{ id: 'gone', at: NOW - 40 * DAY }, { id: 'kept', at: NOW - DAY }, { id: 'bad' }],
      snoozed: [{ id: 'z1', until: NOW - 10 }, { id: 'z2', until: NOW + 10 * 60000 }],
      quietUntil: NOW + 3600000
    }, NOW);
    assert.equal(res.ok, true);
    const want = {
      pinned: ['t1'],
      archived: [{ id: 'kept', at: NOW - DAY }],
      snoozed: [{ id: 'z2', until: NOW + 10 * 60000 }],
      quietUntil: NOW + 3600000
    };
    assert.deepEqual(res.state, want);
    assert.deepEqual(inbox.readInboxState(h.dir, NOW), want);
    // No temp file is left beside it.
    assert.deepEqual(fs.readdirSync(h.dir), ['inbox-state.json']);
    // A second write replaces the first whole.
    assert.equal(inbox.writeInboxState(h.dir, { pinned: [], archived: [], snoozed: [] }, NOW).ok, true);
    assert.deepEqual(inbox.readInboxState(h.dir, NOW), { pinned: [], archived: [], snoozed: [] });
    assert.deepEqual(fs.readdirSync(h.dir), ['inbox-state.json']);
  } finally { h.done(); }
});

test('write never throws: no hive, bad input, or an unwritable place answer { ok: false }', () => {
  assert.equal(inbox.writeInboxState(null, { pinned: [] }, NOW).ok, false);
  const h = tempHive();
  try {
    assert.equal(inbox.writeInboxState(h.dir, 'nope', NOW).ok, false);
    assert.equal(inbox.writeInboxState(h.dir, [], NOW).ok, false);
    // A directory where the file should be: the rename fails, the temp file is cleaned up.
    fs.mkdirSync(path.join(h.dir, 'inbox-state.json'));
    fs.writeFileSync(path.join(h.dir, 'inbox-state.json', 'x'), 'x');
    const res = inbox.writeInboxState(h.dir, { pinned: ['a'] }, NOW);
    assert.equal(res.ok, false);
    assert.equal(typeof res.error, 'string');
    assert.deepEqual(fs.readdirSync(h.dir), ['inbox-state.json']);
    // The hive root is a file: still no throw.
    const asFile = path.join(h.dir, 'file-root');
    fs.writeFileSync(asFile, 'x');
    assert.equal(inbox.writeInboxState(asFile, { pinned: [] }, NOW).ok, false);
  } finally { h.done(); }
});

test('firstHeading finds the first markdown heading', () => {
  assert.equal(inbox.firstHeading('﻿# Weekly sync\nbody'), 'Weekly sync');
  assert.equal(inbox.firstHeading('intro\n\n## Decisions ##\n# Later'), 'Decisions');
  assert.equal(inbox.firstHeading('#hashtag\nno heading here'), null);
  assert.equal(inbox.firstHeading(''), null);
});

test('minutes: recent .md files under projects/*/meetings, newest first, titled by heading or name', () => {
  assert.deepEqual(inbox.listMinutes(null, NOW), []);
  const h = tempHive();
  try {
    assert.deepEqual(inbox.listMinutes(h.dir, NOW), []);
    const meet = (pid) => {
      const d = path.join(h.dir, 'projects', pid, 'meetings');
      fs.mkdirSync(d, { recursive: true });
      return d;
    };
    const a = meet('p-alpha');
    const b = meet('p-beta');
    fs.mkdirSync(path.join(h.dir, 'projects', 'p-empty'), { recursive: true });
    const put = (dir, name, text, at) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, text);
      fs.utimesSync(f, new Date(at), new Date(at));
      return f;
    };
    const f1 = put(a, '2026-12-07T09-00.md', 'notes first\n# Kickoff meeting\n- decided X', NOW - DAY);
    const f2 = put(b, '2026-12-08T08-00.md', 'no heading at all', NOW - 3600000);
    put(a, '2026-10-01T09-00.md', '# Too old', NOW - 40 * DAY);
    put(a, 'notes.txt', '# Not markdown', NOW - DAY);
    put(a, '.hidden.md', '# Hidden', NOW - DAY);
    const list = inbox.listMinutes(h.dir, NOW);
    assert.equal(list.length, 2);
    assert.deepEqual(list[0], { projectId: 'p-beta', path: f2, title: '2026-12-08T08-00', at: list[0].at });
    assert.deepEqual(list[1], { projectId: 'p-alpha', path: f1, title: 'Kickoff meeting', at: list[1].at });
    assert.ok(Math.abs(list[0].at - (NOW - 3600000)) < 2000);
    assert.ok(Math.abs(list[1].at - (NOW - DAY)) < 2000);
  } finally { h.done(); }
});
