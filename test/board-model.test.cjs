'use strict';

// The board's pure model (src/renderer/src/views/boardModel.ts, Mission
// Control redesign 2026-12, blueprint 3.5): the filters, the "waiting on me"
// count, Arabic-aware search, the four columns and their order, the
// per-project swimlanes, the Done fold, moves and the L shortcut.

const test = require('node:test');
const assert = require('node:assert/strict');
const bm = require('./load-ts.cjs')('src/renderer/src/views/boardModel.ts');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-08T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

const card = (id, extra = {}) => ({
  id,
  title: id,
  status: 'todo',
  dependsOn: [],
  priority: 3,
  createdAt: iso(NOW - DAY),
  ...extra
});
const ask = (q = 'which db?') => [{ q }];

/** Cards map to projects by an explicit table here; the view hands in projectForTask. */
const projectTable = { a: 'web', b: 'web', c: 'app' };
const ctx = (extra = {}) => ({
  now: NOW,
  projectOf: (t) => projectTable[t.id],
  nameOf: (id) => ({ ali: 'علي', omar: 'Omar' })[id],
  ...extra
});
const filter = (extra = {}) => ({ ...bm.DEFAULT_FILTER, ...extra });
const ids = (list) => list.map((t) => t.id);

test('the default filter keeps every open card', () => {
  const tasks = [card('a'), card('b', { status: 'doing' }), card('x', { status: 'blocked' })];
  assert.deepEqual(ids(bm.filterTasks(tasks, filter(), ctx())), ['a', 'b', 'x']);
  assert.equal(bm.filterActive(bm.DEFAULT_FILTER), false);
});

test('project filter: one project, or only the cards without one', () => {
  const tasks = [card('a'), card('b'), card('c'), card('x')];
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ project: 'web' }), ctx())), ['a', 'b']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ project: 'app' }), ctx())), ['c']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ project: bm.NO_PROJECT }), ctx())), ['x']);
  assert.equal(bm.filterActive(filter({ project: 'web' })), true);
});

test('agent filter: one agent, or the cards nobody holds', () => {
  const tasks = [card('a', { assignee: 'ali' }), card('b', { assignee: 'omar' }), card('c')];
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ assignee: 'ali' }), ctx())), ['a']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ assignee: bm.UNASSIGNED }), ctx())), ['c']);
});

test('priority bands: 4-5 high, 3 normal, 1-2 low', () => {
  assert.equal(bm.priorityBand(5), 'high');
  assert.equal(bm.priorityBand(4), 'high');
  assert.equal(bm.priorityBand(3), 'normal');
  assert.equal(bm.priorityBand(2), 'low');
  assert.equal(bm.priorityBand(1), 'low');
  const tasks = [card('a', { priority: 5 }), card('b', { priority: 3 }), card('c', { priority: 1 })];
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ priority: 'high' }), ctx())), ['a']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ priority: 'normal' }), ctx())), ['b']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ priority: 'low' }), ctx())), ['c']);
});

test('waiting on me: only open asks, and a done card never waits', () => {
  const tasks = [
    card('a', { humanQA: ask() }),
    card('b', { status: 'doing', humanQA: ask() }),
    card('c', { humanQA: [{ q: 'x', a: 'y' }] }),
    card('d', { status: 'done', humanQA: ask(), doneAt: iso(NOW - DAY) }),
    card('e')
  ];
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ waitingOnly: true }), ctx())), ['a', 'b']);
  assert.equal(bm.countWaiting(tasks, filter(), ctx()), 2);
});

test('the waiting count follows the other filters, not itself', () => {
  const tasks = [card('a', { humanQA: ask() }), card('c', { humanQA: ask() }), card('b')];
  assert.equal(bm.countWaiting(tasks, filter({ project: 'web' }), ctx()), 1);
  assert.equal(bm.countWaiting(tasks, filter({ waitingOnly: true }), ctx()), 2);
});

test('done: last 7 days hides older finished cards, keeps undatable ones', () => {
  const tasks = [
    card('new', { status: 'done', doneAt: iso(NOW - 2 * DAY) }),
    card('old', { status: 'done', doneAt: iso(NOW - 9 * DAY) }),
    card('stamp', { status: 'done', completedAt: iso(NOW - 8 * DAY), updatedAt: iso(NOW - DAY) }),
    card('bad', { status: 'done', createdAt: 'not a date' }),
    card('open', { createdAt: iso(NOW - 90 * DAY) })
  ];
  assert.deepEqual(ids(bm.filterTasks(tasks, filter(), ctx())), ['new', 'bad', 'open']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ doneRecent: false }), ctx())), ['new', 'old', 'stamp', 'bad', 'open']);
});

test('doneTime prefers the sweep stamp, then completedAt, updatedAt, createdAt', () => {
  assert.equal(bm.doneTime(card('a', { doneAt: iso(1000), completedAt: iso(2000) })), 1000);
  assert.equal(bm.doneTime(card('a', { completedAt: iso(2000), updatedAt: iso(3000) })), 2000);
  assert.equal(bm.doneTime(card('a', { updatedAt: iso(3000), createdAt: iso(4000) })), 3000);
  assert.ok(Number.isNaN(bm.doneTime(card('a', { createdAt: 'nope' }))));
});

test('search folds Arabic letters, diacritics, case and Arabic-Indic digits', () => {
  assert.equal(bm.foldSearch('إصلاحُ'), bm.foldSearch('اصلاح'));
  assert.equal(bm.foldSearch('مدرسة'), bm.foldSearch('مدرسه'));
  assert.equal(bm.foldSearch('مستشفى'), bm.foldSearch('مستشفي'));
  assert.equal(bm.foldSearch('HES-١٢'), 'hes-12');
  assert.equal(bm.foldSearch('Café'), 'cafe');
  const tasks = [
    card('HES-12', { title: 'صفحة «نسيت كلمة السر»' }),
    card('HES-13', { title: 'Fix the build', description: 'node 22 fails' }),
    card('HES-14', { title: 'other', assignee: 'ali' })
  ];
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ query: 'صفحه' }), ctx())), ['HES-12']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ query: 'hes-١٢' }), ctx())), ['HES-12']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ query: 'BUILD node' }), ctx())), ['HES-13']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ query: 'build python' }), ctx())), []);
  // The assignee's display name is searched too.
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ query: 'علي' }), ctx())), ['HES-14']);
  assert.deepEqual(ids(bm.filterTasks(tasks, filter({ query: '   ' }), ctx())), ['HES-12', 'HES-13', 'HES-14']);
});

test('columns: waiting first, then priority, then ledger order; done newest first', () => {
  const tasks = [
    card('t1', { priority: 2 }),
    card('t2', { priority: 5 }),
    card('t3', { priority: 2, humanQA: ask() }),
    card('t4', { priority: 2 }),
    card('d1', { status: 'done', doneAt: iso(NOW - 3 * DAY) }),
    card('d2', { status: 'done', doneAt: iso(NOW - DAY) }),
    card('d3', { status: 'done', createdAt: 'bad' }),
    card('g', { status: 'doing' }),
    card('b', { status: 'blocked' })
  ];
  const cols = bm.groupByStatus(tasks);
  assert.deepEqual(ids(cols.todo), ['t3', 't2', 't1', 't4']);
  assert.deepEqual(ids(cols.doing), ['g']);
  assert.deepEqual(ids(cols.blocked), ['b']);
  assert.deepEqual(ids(cols.done), ['d2', 'd1', 'd3']);
  assert.deepEqual([...bm.BOARD_COLUMNS], ['todo', 'doing', 'blocked', 'done']);
});

test('lanes: projects in their own order, no-project last, empty lanes left out', () => {
  const tasks = [card('x'), card('c'), card('a', { status: 'doing' }), card('b')];
  const lanes = bm.groupLanes(tasks, ['web', 'app', 'empty'], (t) => projectTable[t.id]);
  assert.deepEqual(lanes.map((l) => l.key), ['web', 'app', bm.NO_PROJECT]);
  assert.deepEqual(lanes.map((l) => l.total), [2, 1, 1]);
  assert.deepEqual(ids(lanes[0].columns.todo), ['b']);
  assert.deepEqual(ids(lanes[0].columns.doing), ['a']);
});

test('lanes: a card whose project is no longer listed falls to no-project; a repeated id is one lane', () => {
  const lanes = bm.groupLanes([card('a'), card('c')], ['app', 'app'], (t) => projectTable[t.id]);
  assert.deepEqual(lanes.map((l) => l.key), ['app', bm.NO_PROJECT]);
  assert.deepEqual(ids(lanes[1].columns.todo), ['a']);
});

test('done folds to a count above 20 cards, until opened', () => {
  assert.equal(bm.DONE_FOLD_AT, 20);
  assert.equal(bm.doneFolded(20, false), false);
  assert.equal(bm.doneFolded(21, false), true);
  assert.equal(bm.doneFolded(21, true), false);
  assert.equal(bm.doneFolded(0, false), false);
});

test('moves: only a known card to another real column; applyMove changes that card alone', () => {
  const tasks = [card('a'), card('b', { status: 'doing' })];
  assert.equal(bm.canMove(tasks, 'a', 'doing'), true);
  assert.equal(bm.canMove(tasks, 'a', 'todo'), false);
  assert.equal(bm.canMove(tasks, 'zzz', 'done'), false);
  assert.equal(bm.canMove(tasks, 'a', 'archived'), false);
  const next = bm.applyMove(tasks, 'a', 'blocked');
  assert.equal(next[0].status, 'blocked');
  assert.equal(next[1], tasks[1]);
  assert.equal(tasks[0].status, 'todo', 'the input is not mutated');
});

test('the L key toggles lanes, never while typing or with a modifier', () => {
  assert.equal(bm.isLanesKey({ key: 'l' }, false), true);
  assert.equal(bm.isLanesKey({ key: 'L' }, false), true);
  assert.equal(bm.isLanesKey({ key: 'م', code: 'KeyL' }, false), true);
  assert.equal(bm.isLanesKey({ key: 'l' }, true), false);
  assert.equal(bm.isLanesKey({ key: 'l', ctrlKey: true }, false), false);
  assert.equal(bm.isLanesKey({ key: 'l', metaKey: true }, false), false);
  assert.equal(bm.isLanesKey({ key: 'k', code: 'KeyK' }, false), false);
});
