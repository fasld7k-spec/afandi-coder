'use strict';

// The journal's model (views/journalModel.ts, blueprint 3.9): sentences for
// log lines, finished cards, orders and the inbox history; merging with the
// order winning over its own hive message; filters; day grouping; ages.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const j = loadTs('src/renderer/src/views/journalModel.ts');

const NAMES = { god: 'Eng. Sayed', a1: 'علي', a2: 'Karim' };
const nameOf = (id) => NAMES[id] ?? id;

test('a finished card reads as a sentence with the assignee and the id', () => {
  const [e] = j.taskEntries([
    { id: 'HES-112', title: 'Fix login', assignee: 'a1', status: 'done', completedAt: '2026-12-08T10:00:00.000Z' },
    { id: 'HES-113', assignee: 'a1', status: 'doing', updatedAt: '2026-12-08T10:00:00.000Z' }
  ], nameOf);
  assert.equal(e.sentence.key, 'journal.s.taskDone');
  assert.deepEqual(e.sentence.params, { name: 'علي', task: 'HES-112', title: 'Fix login' });
  assert.equal(e.at, Date.parse('2026-12-08T10:00:00.000Z'));
  assert.equal(e.agentId, 'a1');
});

test('a done card falls back to doneAt, then updatedAt, and is skipped without a time', () => {
  const list = j.taskEntries([
    { id: 'A', status: 'done', doneAt: '2026-12-01T00:00:00.000Z' },
    { id: 'B', status: 'done', updatedAt: '2026-12-02T00:00:00.000Z' },
    { id: 'C', status: 'done' }
  ], nameOf);
  assert.deepEqual(list.map((e) => e.id), ['t:A', 't:B']);
  assert.equal(list[0].sentence.key, 'journal.s.taskDoneNobody');
});

test('log lines get sentences and categories', () => {
  const ev = [
    { at: 1000, kind: 'spawn', agentId: 'a1', name: 'علي' },
    { at: 1001, kind: 'message', from: 'human', to: 'god', subject: 'Plan', id: 'm1' },
    { at: 1002, kind: 'message', from: 'a1', to: 'a2', act: 'done', subject: 'ok' },
    { at: 1003, kind: 'escalate', subject: 'Need a key' },
    { at: 1004, kind: 'compact-requested', agentId: 'a2' },
    { at: 1005, kind: 'pty-submit', agentId: 'a2' },
    { at: 1006, kind: 'agent-hold', id: 'a2', onHold: true },
    { at: 1007, kind: 'stopped', agentId: 'a1', stopped: true, hold: 'crash-loop' },
    { at: 1008, kind: 'something-new' },
    { at: 1009, kind: 'daily-budget-hit', agentId: 'a1' }
  ];
  const out = j.activityEntries(ev, nameOf);
  const by = Object.fromEntries(out.map((e) => [e.raw.kind + ':' + e.at, e]));
  assert.equal(by['spawn:1000'].sentence.key, 'journal.s.spawn');
  assert.equal(by['spawn:1000'].category, 'work');
  assert.equal(by['message:1001'].category, 'orders');
  assert.deepEqual(by['message:1001'].sentence, { key: 'journal.s.messageFromYou', params: { to: 'Eng. Sayed', subject: 'Plan' } });
  assert.equal(by['message:1001'].dedupeKey, 'msg:m1');
  assert.equal(by['message:1002'].sentence.key, 'journal.s.messageDone');
  assert.equal(by['escalate:1003'].category, 'alerts');
  assert.equal(by['compact-requested:1004'].category, 'cost');
  assert.equal(by['pty-submit:1005'].category, 'system');
  assert.equal(by['agent-hold:1006'].agentId, 'a2');
  assert.deepEqual(by['agent-hold:1006'].sentence.params, { name: 'Karim' });
  assert.equal(by['stopped:1007'].category, 'alerts');
  assert.equal(by['stopped:1007'].sentence.key, 'journal.s.stoppedHold');
  assert.equal(by['something-new:1008'].sentence.key, 'journal.s.other');
  assert.equal(by['daily-budget-hit:1009'].category, 'cost');
  assert.equal(by['daily-budget-hit:1009'].sentence.key, 'journal.s.costEvent');
});

test('activity ids stay apart for lines with the same time and kind', () => {
  const out = j.activityEntries([
    { at: 5, kind: 'drain', agentId: 'a1', count: 2 },
    { at: 5, kind: 'drain', agentId: 'a2', count: 1 }
  ], nameOf);
  assert.notEqual(out[0].id, out[1].id);
  assert.equal(out[0].sentence.params.count, 2);
});

test('an order and the hive message it sent are one row: the order', () => {
  const orders = j.orderEntries([
    { id: 'o1', at: '2026-12-08T09:00:00.000Z', text: 'Ship it', target: { kind: 'god' }, intent: 'request', messageId: 'm1' },
    { id: 'o2', at: '2026-12-08T09:05:00.000Z', text: 'Status?', target: { kind: 'agent', id: 'a1' }, intent: 'query' }
  ], nameOf, 'Eng. Sayed');
  assert.deepEqual(orders[0].sentence, { key: 'journal.s.order.request', params: { name: 'Eng. Sayed', text: 'Ship it' } });
  assert.equal(orders[1].sentence.key, 'journal.s.order.query');
  assert.equal(orders[1].agentId, 'a1');
  const msg = j.activityEntries([{ at: Date.parse('2026-12-08T09:00:01.000Z'), kind: 'message', from: 'human', to: 'god', id: 'm1' }], nameOf);
  // Either order of the lists: the order's row stays, the message goes.
  for (const merged of [j.mergeEntries(msg, orders), j.mergeEntries(orders, msg)]) {
    assert.deepEqual(merged.map((e) => e.id), ['o:o2', 'o:o1']);
  }
});

test('inbox history rows: alerts, minutes and the rest', () => {
  const out = j.inboxEntries([
    { id: 'x1', at: 10, kind: 'alert', title: 'Disk full' },
    { id: 'x2', at: 11, kind: 'minutes', titleKey: 'inbox.minutes.title' },
    { id: 'x3', at: 12, kind: 'question', taskId: 'HES-9' }
  ]);
  assert.equal(out[0].category, 'alerts');
  assert.equal(out[1].category, 'meetings');
  assert.deepEqual(out[1].sentence.keyParams, { title: 'inbox.minutes.title' });
  assert.equal(out[2].category, 'orders');
  assert.equal(out[2].sentence.params.title, 'HES-9');
  const mins = j.minutesEntries([{ projectId: 'p1', path: '/m/1.md', title: 'Weekly', at: 20 }], () => 'Site');
  assert.deepEqual(mins[0].sentence.params, { project: 'Site', title: 'Weekly' });
  assert.equal(mins[0].category, 'meetings');
});

test('filters: All hides system rows unless asked; the others match their category', () => {
  const rows = [
    { id: '1', at: 1, category: 'orders' },
    { id: '2', at: 2, category: 'system' },
    { id: '3', at: 3, category: 'cost' }
  ];
  assert.deepEqual(rows.filter((e) => j.matchesJournalFilter(e, 'all', false)).map((e) => e.id), ['1', '3']);
  assert.deepEqual(rows.filter((e) => j.matchesJournalFilter(e, 'all', true)).map((e) => e.id), ['1', '2', '3']);
  assert.deepEqual(rows.filter((e) => j.matchesJournalFilter(e, 'cost', false)).map((e) => e.id), ['3']);
  assert.deepEqual([...j.JOURNAL_FILTERS], ['all', 'orders', 'alerts', 'meetings', 'cost']);
});

test('days: today, yesterday, then dates, newest first', () => {
  const now = new Date(2026, 11, 8, 15, 0, 0).getTime();
  const at = (d, h) => new Date(2026, 11, d, h, 0, 0).getTime();
  const rows = [
    { id: 'a', at: at(8, 9), category: 'work' },
    { id: 'b', at: at(7, 23), category: 'work' },
    { id: 'c', at: at(8, 14), category: 'work' },
    { id: 'd', at: at(3, 1), category: 'work' }
  ];
  const days = j.groupByDay(rows, now);
  assert.deepEqual(days.map((d) => d.label.kind), ['today', 'yesterday', 'date']);
  assert.deepEqual(days[0].entries.map((e) => e.id), ['c', 'a']);
  assert.equal(days[2].label.at, new Date(2026, 11, 3).getTime());
  assert.equal(j.dayStart(at(8, 14)), new Date(2026, 11, 8).getTime());
});

test('yesterday is right across a month edge', () => {
  const now = new Date(2026, 11, 1, 8, 0, 0).getTime();
  const days = j.groupByDay([{ id: 'x', at: new Date(2026, 10, 30, 20, 0, 0).getTime(), category: 'work' }], now);
  assert.equal(days[0].label.kind, 'yesterday');
});

test('ages use the rail keys', () => {
  const now = 10_000_000;
  assert.deepEqual(j.ageOf(now - 5_000, now), { key: 'mission.rail.ago.now' });
  assert.deepEqual(j.ageOf(now - 3 * 60_000, now), { key: 'mission.rail.ago.minutes', count: 3 });
  assert.deepEqual(j.ageOf(now - 2 * 3_600_000, now), { key: 'mission.rail.ago.hours', count: 2 });
  assert.deepEqual(j.ageOf(now - 50 * 3_600_000, now), { key: 'mission.rail.ago.days', count: 2 });
  assert.deepEqual(j.ageOf(now + 5_000, now), { key: 'mission.rail.ago.now' });
});

test('rawJson never throws', () => {
  const loop = {};
  loop.self = loop;
  assert.equal(typeof j.rawJson(loop), 'string');
  assert.equal(j.rawJson({ a: 1 }), '{\n  "a": 1\n}');
});
