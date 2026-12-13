'use strict';

// The manager's Plan tab (office cleanup Task 6, spec goal 14, audit F4):
// shell/planPageModel.ts joins the plan's steps (planModel, as the ribbon
// reads them) to the board's cards, and lists what waits for the owner's
// approval (opinion-meeting recommendations, Full Build plans).

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const pp = loadTs('src/renderer/src/shell/planPageModel.ts');
const fb = loadTs('src/shared/fullBuild.ts');

const card = (over) => ({ id: 'V1-1', title: 'Untitled card', status: 'todo', dependsOn: [], priority: 3, createdAt: '2026-12-01T00:00:00Z', ...over });

test('a step finds its card by key, then by alias, as a whole word', () => {
  const tasks = [
    card({ id: 'V53-29', title: 'Other' }),
    card({ id: 'V53-299', title: 'Login API' }),
    card({ id: 't-abc', alias: 'LOGIN-UI', title: 'Login screen' })
  ];
  assert.equal(pp.stepCard({ n: 1, text: 'Build the endpoints (V53-299) with Ali', done: false }, tasks).id, 'V53-299');
  assert.equal(pp.stepCard({ n: 2, text: 'v53-299: tests', done: false }, tasks).id, 'V53-299', 'case does not matter');
  assert.equal(pp.stepCard({ n: 3, text: 'Screen per login-ui', done: false }, tasks).id, 't-abc');
  assert.equal(pp.stepCard({ n: 4, text: 'V53-2990 is another key', done: false }, tasks), undefined, 'no part of a longer key');
});

test('a step with no key finds the card whose whole title it holds; short titles never match', () => {
  const tasks = [
    card({ id: 'A', title: 'Login API' }),
    card({ id: 'B', title: 'Login API rate limits' }),
    card({ id: 'C', title: 'Fix' })
  ];
  assert.equal(pp.stepCard({ n: 1, text: 'Ali: login api rate limits, then tests', done: false }, tasks).id, 'B', 'the longest title wins');
  assert.equal(pp.stepCard({ n: 2, text: 'The login API, first', done: false }, tasks).id, 'A');
  assert.equal(pp.stepCard({ n: 3, text: 'Fix the build', done: false }, tasks), undefined, 'a title under the minimum is noise');
  assert.equal(pp.stepCard({ n: 4, text: 'Deploy', done: false }, tasks), undefined);
});

test('between cards with the same title, the one the step owner holds wins, then the newest', () => {
  const tasks = [
    card({ id: 'A', title: 'Write the docs', assignee: 'a-omar', createdAt: '2026-12-01T00:00:00Z' }),
    card({ id: 'B', title: 'Write the docs', assignee: 'a-ali', createdAt: '2026-11-01T00:00:00Z' }),
    card({ id: 'C', title: 'Write the docs', createdAt: '2026-12-05T00:00:00Z' })
  ];
  assert.equal(pp.stepCard({ n: 1, text: 'Write the docs', done: false, ownerId: 'a-ali' }, tasks).id, 'B');
  assert.equal(pp.stepCard({ n: 1, text: 'Write the docs', done: false }, tasks).id, 'C');
});

test('planRows: owner, reviewer, writers, state and the done-when count of each step', () => {
  const tasks = [
    card({ id: 'V1-1', title: 'Login API', assignee: 'a-ali', coder: 'a-ali', reviewer: 'a-omar', status: 'doing', doneWhen: ['tests pass', 'docs'] }),
    card({ id: 'V1-2', title: 'Two ways', assignee: 'a-ali', solveTwice: true, coders: ['a-ali', 'a-karim'], reviewer: 'a-omar', status: 'blocked' })
  ];
  const plan = {
    source: 'message', at: 1, steps: [
      { n: 1, text: 'V1-1 login', done: false, ownerId: 'a-karim' },
      { n: 2, text: 'V1-2 the hard part', done: false },
      { n: 3, text: 'Ship it', done: true, ownerId: 'a-karim' },
      { n: 4, text: 'Tell the owner', done: false }
    ]
  };
  const rows = pp.planRows(plan, tasks);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], {
    n: 1, text: 'V1-1 login', state: 'doing', cardId: 'V1-1', cardTitle: 'Login API',
    ownerId: 'a-ali', reviewerId: 'a-omar', writers: [], checks: 2
  }, 'the card is the record: its assignee owns the step; a coder who is the assignee is not named twice');
  assert.equal(rows[1].state, 'blocked');
  assert.deepEqual(rows[1].writers, ['a-ali', 'a-karim']);
  assert.equal(rows[1].checks, 0);
  assert.deepEqual(rows[2], { n: 3, text: 'Ship it', state: 'done', ownerId: 'a-karim', writers: [], checks: 0 }, 'no card: the plan says done');
  assert.deepEqual(rows[3], { n: 4, text: 'Tell the owner', state: 'planned', writers: [], checks: 0 }, 'no card, not done: planned');
  assert.deepEqual(pp.planRows(plan, null).map((r) => r.state), ['planned', 'planned', 'done', 'planned'], 'no ledger yet');
});

test('a card without an assignee leaves the plan\'s owner', () => {
  const rows = pp.planRows({ source: 'board', at: 0, steps: [{ n: 1, text: 'V1-1 go', done: false, ownerId: 'a-ali' }] },
    [card({ id: 'V1-1', title: 'Go there' })]);
  assert.equal(rows[0].ownerId, 'a-ali');
  assert.equal(rows[0].reviewerId, undefined);
});

test('a coder other than the assignee is named; a card solved twice names its writers until the pick, then the winner only', () => {
  const tasks = [
    card({ id: 'V1-1', title: 'Login API', assignee: 'god', coder: 'a-ali' }),
    card({ id: 'V1-2', title: 'Two ways', assignee: 'a-ali', coder: 'a-ali' }),
    card({ id: 'V1-3', title: 'Hard part', assignee: 'a-ali', solveTwice: true, coders: ['a-ali', 'a-karim'] }),
    // Picked: "coder" and "assignee" are the winner; the loser is no longer named.
    card({ id: 'V1-4', title: 'Hard part two', assignee: 'a-karim', coder: 'a-karim', solveTwice: true, coders: ['a-ali', 'a-karim'] })
  ];
  const rows = pp.planRows({ source: 'board', at: 0, steps: [
    { n: 1, text: 'V1-1', done: false }, { n: 2, text: 'V1-2', done: false }, { n: 3, text: 'V1-3', done: false }, { n: 4, text: 'V1-4', done: false }
  ] }, tasks);
  assert.equal(rows[0].coderId, 'a-ali');
  assert.equal('coderId' in rows[1], false);
  assert.equal('coderId' in rows[2], false);
  assert.deepEqual(rows[2].writers, ['a-ali', 'a-karim']);
  assert.deepEqual(rows[3].writers, []);
  assert.equal(rows[3].ownerId, 'a-karim');
  assert.equal('coderId' in rows[3], false);
});

test('shownBuild: the build the Full Build bar shows (building, else discussing, else done; newest first)', () => {
  const b = (projectId, phase, createdAt, started) => ({ projectId, phase, createdAt, ...(started ? { started } : {}) });
  assert.equal(fb.shownBuild([]), null);
  assert.equal(fb.shownBuild([b('s', 'stopped', '2026-12-05')]), null);
  assert.equal(fb.shownBuild([b('d', 'done', '2026-12-09'), b('x', 'discuss', '2026-12-01'), b('y', 'discuss', '2026-12-03')]).projectId, 'y');
  assert.equal(fb.shownBuild([b('x', 'discuss', '2026-12-09'), b('w', 'building', '2026-12-01')]).projectId, 'w', 'a running build wins');
  assert.equal(fb.shownBuild([b('a', 'building', '2026-12-01', '2026-12-08'), b('c', 'building', '2026-12-05')]).projectId, 'a', 'started counts over created');
  assert.equal(fb.shownBuild([b('d1', 'done', '2026-12-01'), b('d2', 'done', '2026-12-02')]).projectId, 'd2');
});

test('waitingForOwner: meetings at the owner, then the shown Full Build plan when it has a checklist in discussion', () => {
  const meetings = [
    { id: 'MT-1', question: 'Which DB?', projectName: 'Shop', step: 'awaiting-owner', latestAt: 100 },
    { id: 'MT-2', question: 'Still voting', projectName: 'Shop', step: 'votes', latestAt: 300 },
    { id: 'MT-3', question: 'Cache or not?', projectName: 'Blog', step: 'awaiting-owner', latestAt: 200 },
    { id: 'MT-4', question: 'Done', projectName: 'Blog', step: 'approved', latestAt: 400 }
  ];
  const item = { id: 'c1', title: 'x', accept: '', status: 'todo', evidence: '' };
  const names = { p1: 'Shop', p2: 'Blog' };
  const name = (id) => names[id] ?? id;
  assert.deepEqual(pp.waitingForOwner(meetings, { projectId: 'p1', phase: 'discuss', agreed: true, checklist: [item, item, item] }, name), [
    { kind: 'meeting', id: 'MT-3', question: 'Cache or not?', projectName: 'Blog' },
    { kind: 'meeting', id: 'MT-1', question: 'Which DB?', projectName: 'Shop' },
    { kind: 'build', projectId: 'p1', projectName: 'Shop', items: 3, ready: true }
  ]);
  assert.deepEqual(pp.waitingForOwner([], { projectId: 'p2', phase: 'discuss', agreed: false, checklist: [item] }, name),
    [{ kind: 'build', projectId: 'p2', projectName: 'Blog', items: 1, ready: false }]);
  for (const build of [{ projectId: 'p3', phase: 'discuss', agreed: false, checklist: [] },
    { projectId: 'p4', phase: 'building', agreed: true, checklist: [item] },
    { projectId: 'p5', phase: 'done', agreed: true, checklist: [item] }, null]) {
    assert.deepEqual(pp.waitingForOwner([], build, name), [], JSON.stringify(build));
  }
  assert.deepEqual(pp.waitingForOwner(null, undefined, name), [], 'nothing read yet');
});
