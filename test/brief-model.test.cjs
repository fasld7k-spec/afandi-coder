'use strict';

// The morning brief's model (shell/briefModel.ts): when "while you were away"
// shows, and what it counts.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const brief = loadTs('src/renderer/src/shell/briefModel.ts');

const H = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-08T09:00:00Z');
const SINCE = NOW - 11 * H;

test('the stored stamp parses only as a sane time', () => {
  assert.equal(brief.parseLastSeen(null), null);
  assert.equal(brief.parseLastSeen(''), null);
  assert.equal(brief.parseLastSeen('abc'), null);
  assert.equal(brief.parseLastSeen('-5'), null);
  assert.equal(brief.parseLastSeen(String(SINCE)), SINCE);
});

test('a launch shows the brief from the last look, but not right after a reload', () => {
  assert.equal(brief.briefSinceOnLaunch(null, NOW), null);
  assert.equal(brief.briefSinceOnLaunch(SINCE, NOW), SINCE);
  assert.equal(brief.briefSinceOnLaunch(NOW - 60 * 1000, NOW), null);
  assert.equal(brief.briefSinceOnLaunch(NOW + 1000, NOW), null);
});

test('coming back shows it only after more than two hours away', () => {
  assert.equal(brief.briefSinceOnReturn(NOW - H, NOW), null);
  assert.equal(brief.briefSinceOnReturn(NOW - 2 * H, NOW), null);
  assert.equal(brief.briefSinceOnReturn(NOW - 2 * H - 1, NOW), NOW - 2 * H - 1);
  assert.equal(brief.briefSinceOnReturn(null, NOW), null);
});

test('two absences read as one, from the older start', () => {
  assert.equal(brief.mergeSince(null, 5), 5);
  assert.equal(brief.mergeSince(5, null), 5);
  assert.equal(brief.mergeSince(5, 9), 5);
  assert.equal(brief.mergeSince(9, 5), 5);
});

test('the absence is told in its largest unit', () => {
  assert.deepEqual(brief.awayFor(NOW - 30 * 1000, NOW), { unit: 'minutes', count: 1 });
  assert.deepEqual(brief.awayFor(NOW - 45 * 60 * 1000, NOW), { unit: 'minutes', count: 45 });
  assert.deepEqual(brief.awayFor(SINCE, NOW), { unit: 'hours', count: 11 });
  assert.deepEqual(brief.awayFor(NOW - 72 * H, NOW), { unit: 'days', count: 3 });
});

test('a done card counts by its stamps, newest kind first', () => {
  assert.equal(brief.doneAtMs({ status: 'doing', updatedAt: new Date(NOW).toISOString() }), null);
  assert.equal(brief.doneAtMs({ status: 'done' }), null);
  const iso = (t) => new Date(t).toISOString();
  assert.equal(brief.doneAtMs({ status: 'done', doneAt: iso(NOW - H), completedAt: iso(NOW - 2 * H) }), NOW - H);
  assert.equal(brief.doneAtMs({ status: 'done', completedAt: iso(NOW - 2 * H), updatedAt: iso(NOW) }), NOW - 2 * H);
  assert.equal(brief.doneAtMs({ status: 'done', updatedAt: iso(NOW - 3 * H) }), NOW - 3 * H);
});

function entry(id, kind, priority, score, createdAt) {
  return { id, kind, priority, score, createdAt };
}

test('the brief counts what happened since, and the questions waiting now', () => {
  const iso = (t) => new Date(t).toISOString();
  const s = brief.buildBrief({
    since: SINCE,
    now: NOW,
    tasks: [
      { status: 'done', doneAt: iso(NOW - H) },
      { status: 'done', completedAt: iso(NOW - 5 * H) },
      { status: 'done', doneAt: iso(SINCE - H) },
      { status: 'doing', updatedAt: iso(NOW - H) }
    ],
    events: [
      { at: NOW - H, kind: 'agent-exit' },
      { at: NOW - 2 * H, kind: 'escalate' },
      { at: SINCE - H, kind: 'agent-exit' },
      { at: NOW - H, kind: 'spawn' },
      { at: 0, kind: 'drop' }
    ],
    entries: [
      entry('q1', 'question', 1, 10, SINCE - 5 * H),
      entry('q2', 'question', 2, 50, NOW - H),
      entry('m1', 'minutes', 3, 1, NOW - H),
      entry('m0', 'minutes', 3, 1, SINCE - H),
      entry('a1', 'alert', 0, 3, NOW - H)
    ],
    cost: [{ usd: 1.5, ts: NOW - H }, { usd: 2.7, ts: NOW - 3 * H }, { usd: 9, ts: SINCE - H }]
  });
  assert.equal(s.done, 2);
  assert.equal(s.failures, 2);
  assert.equal(s.questions, 2);
  assert.equal(s.minutes, 1);
  assert.ok(Math.abs(s.usd - 4.2) < 1e-9);
  assert.equal(s.topId, 'a1');
  assert.equal(s.empty, false);
});

test('no cost data, or none spent, shows no money line', () => {
  const base = { since: SINCE, now: NOW, tasks: [], events: [], entries: [] };
  assert.equal(brief.buildBrief(base).usd, null);
  assert.equal(brief.buildBrief({ ...base, cost: [] }).usd, null);
  assert.equal(brief.buildBrief({ ...base, cost: [{ usd: 0, ts: NOW - H }] }).usd, null);
  assert.equal(brief.buildBrief(base).empty, true);
  assert.equal(brief.buildBrief(base).topId, null);
});

test('the most important item: priority, then score, then the oldest; never minutes', () => {
  assert.equal(brief.topEntry([]), null);
  assert.equal(brief.topEntry([entry('m', 'minutes', 0, 99, 1)]), null);
  const top = brief.topEntry([
    entry('a', 'question', 1, 10, 5),
    entry('b', 'question', 1, 20, 9),
    entry('c', 'question', 1, 20, 3),
    entry('d', 'alert', 2, 99, 1)
  ]);
  assert.equal(top.id, 'c');
});
