'use strict';

// The fleet view's pure model (src/renderer/src/views/fleet/fleetModel.ts,
// Mission Control redesign 2026-12, blueprint 3.7): number cells, the inline
// sparkline, the project guess, an agent's load split across projects, the
// contention rule, Shift+click selection and the bulk actions a selection allows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fm = require('./load-ts.cjs')('src/renderer/src/views/fleet/fleetModel.ts');

// Local noon, so "today" holds in any time zone.
const NOW = new Date(2026, 11, 8, 12, 0, 0).getTime();
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const MIN = 60_000;

const projects = [
  { id: 'hes', name: 'Acme', members: ['ali', 'mona'] },
  { id: 'kat', name: 'Katib', members: ['ali'] },
  { id: 'web', name: 'Web', members: ['sam'] }
];

const card = (id, assignee, status, extra = {}) => ({ id, title: id, assignee, status, ...extra });

test('fmtTokens: compact counts with the trailing .0 trimmed', () => {
  assert.equal(fm.fmtTokens(0), '0');
  assert.equal(fm.fmtTokens(999), '999');
  assert.equal(fm.fmtTokens(1000), '1K');
  assert.equal(fm.fmtTokens(12_345), '12.3K');
  assert.equal(fm.fmtTokens(2_000_000), '2M');
  assert.equal(fm.fmtTokens(1_234_000_000), '1.23B');
});

test('contextPct: clamped percent, null when the window is unknown', () => {
  assert.equal(fm.contextPct(50_000, 200_000), 25);
  assert.equal(fm.contextPct(300_000, 200_000), 100);
  assert.equal(fm.contextPct(undefined, 200_000), null);
  assert.equal(fm.contextPct(10, 0), null);
  assert.equal(fm.contextPct(10, undefined), null);
});

test('costToday: only a session heard from today counts', () => {
  assert.equal(fm.costToday({ usd: 1.5, ts: NOW - 5 * MIN }, NOW), 1.5);
  assert.equal(fm.costToday({ usd: 1.5, ts: NOW - 3 * 24 * 60 * MIN }, NOW), null);
  assert.equal(fm.costToday(undefined, NOW), null);
  assert.equal(fm.fmtUsd(0.004), '<$0.01');
  assert.equal(fm.fmtUsd(0), '$0.00');
  assert.equal(fm.fmtUsd(1.234), '$1.23');
});

test('sparkPoints: one point per value inside the box, empty for a flat zero series', () => {
  assert.equal(fm.sparkPoints([], 40, 12), '');
  assert.equal(fm.sparkPoints([0, 0, 0], 40, 12), '');
  const pts = fm.sparkPoints([0, 5, 10], 40, 12).split(' ').map((p) => p.split(',').map(Number));
  assert.equal(pts.length, 3);
  assert.deepEqual(pts[0], [0, 11]);
  assert.deepEqual(pts[2], [40, 1]);
  for (const [x, y] of pts) { assert.ok(x >= 0 && x <= 40); assert.ok(y >= 0 && y <= 12); }
});

test('guessProjectForTask: explicit field, then the title, then the only team', () => {
  assert.equal(fm.guessProjectForTask({ ...card('1', 'ali', 'todo'), projectId: 'kat' }, projects), 'kat');
  assert.equal(fm.guessProjectForTask({ ...card('1', 'ali', 'todo'), project: 'katib' }, projects), 'kat');
  assert.equal(fm.guessProjectForTask({ ...card('1', 'ali', 'todo'), title: '[Acme] fix login' }, projects), 'hes');
  assert.equal(fm.guessProjectForTask(card('1', 'sam', 'todo'), projects), 'web');
  // On two teams and nothing names one: undecided.
  assert.equal(fm.guessProjectForTask(card('1', 'ali', 'todo'), projects), null);
  assert.equal(fm.guessProjectForTask(card('1', 'ali', 'todo'), []), null);
});

test('taskWeightMs: todo is nothing, open work runs to now, a closed card to its close', () => {
  assert.equal(fm.taskWeightMs(card('a', 'x', 'todo', { startedAt: iso(10 * MIN) }), NOW), 0);
  assert.equal(fm.taskWeightMs(card('a', 'x', 'doing', { startedAt: iso(10 * MIN) }), NOW), 10 * MIN);
  assert.equal(fm.taskWeightMs(card('a', 'x', 'done', { startedAt: iso(60 * MIN), completedAt: iso(20 * MIN) }), NOW), 40 * MIN);
  assert.equal(fm.taskWeightMs(card('a', 'x', 'done', { startedAt: iso(60 * MIN), completedAt: iso(60 * MIN) }), NOW), fm.MIN_TASK_MS);
  assert.equal(fm.taskWeightMs(card('a', 'x', 'doing'), NOW), fm.DEFAULT_TASK_MS);
});

test('agentLoad: time split by project, shares sum to one, no-project work last', () => {
  const projectOf = (t) => t.project ?? null;
  const tasks = [
    { ...card('1', 'ali', 'done', { startedAt: iso(90 * MIN), completedAt: iso(60 * MIN) }), project: 'hes' },
    { ...card('2', 'ali', 'doing', { startedAt: iso(10 * MIN) }), project: 'kat' },
    { ...card('3', 'ali', 'done', { startedAt: iso(30 * MIN), completedAt: iso(20 * MIN) }) },
    { ...card('4', 'mona', 'doing', { startedAt: iso(10 * MIN) }), project: 'hes' }
  ];
  const load = fm.agentLoad('ali', tasks, projectOf, NOW);
  assert.equal(load.totalMs, 50 * MIN);
  assert.deepEqual(load.slices.map((s) => s.projectId), ['hes', 'kat', null]);
  assert.ok(Math.abs(load.slices.reduce((s, x) => s + x.share, 0) - 1) < 1e-9);
  assert.equal(load.slices[0].share, 30 / 50);
  // Only kat has open work: no contention.
  assert.equal(load.contention, null);
  const none = fm.agentLoad('nobody', tasks, projectOf, NOW);
  assert.equal(none.totalMs, 0);
  assert.deepEqual(none.slices, []);
});

test('contention: open work in two projects with one in progress', () => {
  const projectOf = (t) => t.project ?? null;
  const tasks = [
    { ...card('h1', 'ali', 'todo'), project: 'hes' },
    { ...card('k1', 'ali', 'doing', { startedAt: iso(5 * MIN) }), project: 'kat' }
  ];
  const load = fm.agentLoad('ali', tasks, projectOf, NOW);
  assert.ok(load.contention);
  assert.deepEqual(load.contention.projects, ['kat', 'hes']);
  assert.equal(load.contention.waiting, 'hes');
  assert.deepEqual(load.contention.current, { id: 'k1', title: 'k1', projectId: 'kat' });

  // Two projects queued but nothing in progress: no contention yet.
  const queued = fm.agentLoad('ali', tasks.map((t) => ({ ...t, status: 'todo' })), projectOf, NOW);
  assert.equal(queued.contention, null);
  // Work with no project does not contend.
  const loose = fm.agentLoad('ali', [tasks[1], { ...card('n', 'ali', 'todo') }], projectOf, NOW);
  assert.equal(loose.contention, null);
  // Done work does not contend.
  const closed = fm.agentLoad('ali', [{ ...tasks[0], status: 'done' }, tasks[1]], projectOf, NOW);
  assert.equal(closed.contention, null);
});

test('fleetLoads and projectsOfAgent', () => {
  const loads = fm.fleetLoads(['ali', 'sam'], [card('1', 'sam', 'doing', { startedAt: iso(MIN) })], () => 'web', NOW);
  assert.deepEqual(Object.keys(loads), ['ali', 'sam']);
  assert.equal(loads.sam.slices[0].projectId, 'web');
  assert.deepEqual(fm.projectsOfAgent('ali', projects).map((p) => p.id), ['hes', 'kat']);
  assert.deepEqual(fm.projectsOfAgent('zed', projects), []);
});

test('nextSelection: click toggles one, Shift+click adds the range from the anchor', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  let s = { selected: [], anchor: null };
  s = fm.nextSelection(s, 'b', order, false);
  assert.deepEqual(s, { selected: ['b'], anchor: 'b' });
  s = fm.nextSelection(s, 'd', order, true);
  assert.deepEqual(s, { selected: ['b', 'c', 'd'], anchor: 'b' });
  s = fm.nextSelection(s, 'c', order, false);
  assert.deepEqual(s, { selected: ['b', 'd'], anchor: 'c' });
  // Shift without an anchor acts as a plain click.
  assert.deepEqual(fm.nextSelection({ selected: [], anchor: null }, 'e', order, true), { selected: ['e'], anchor: 'e' });
  // Backwards range.
  assert.deepEqual(fm.nextSelection({ selected: ['d'], anchor: 'd' }, 'a', order, true).selected, ['a', 'b', 'c', 'd']);
});

test('commonActions: only what every selected agent can take, in candidate order', () => {
  const allowed = { a: ['hold', 'halt', 'archive'], b: ['halt', 'archive'], g: ['halt'] };
  assert.deepEqual(fm.commonActions(['a', 'b'], ['hold', 'halt', 'restart', 'archive'], (id) => allowed[id]), ['halt', 'archive']);
  assert.deepEqual(fm.commonActions(['a', 'b', 'g'], ['hold', 'halt', 'archive'], (id) => allowed[id]), ['halt']);
  assert.deepEqual(fm.commonActions([], ['halt'], () => ['halt']), []);
});
