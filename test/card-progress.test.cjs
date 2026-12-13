'use strict';

// The work card above each employee on the floor (spec
// docs/superpowers/specs/2026-12-11-floor-work-card-design.md): which card each
// agent is on and roughly how far along it is. src/shared/cardProgress.ts is the
// pure part: the employee's own reported number when it is fresh, else an
// estimate from its model's record (turns on this card / median turns per
// finished card, capped while writing), 90% in review, the stage only with no record.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const cp = loadTs('src/shared/cardProgress.ts');

const T0 = Date.parse('2026-12-11T10:00:00Z');
const MIN = 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const NOW = T0 + 10 * 60 * MIN;

const tableWith = (cardTurns) => ({
  from: 0,
  now: NOW,
  models: new Map([['claude|sonnet', { usd: 1, turns: 40, cardTurns, reviewTurns: [] }]])
});
const TABLE = tableWith([8, 10, 12]); // median 10

/** n turns of `agentId`, one a minute starting a minute after `from`. */
const turnsAfter = (agentId, from, n) => Array.from({ length: n }, (_, i) => ({ agentId, ts: from + (i + 1) * MIN }));

const run = (cards, turns, table = TABLE) =>
  cp.workCards({ now: NOW, cards, turns, modelOf: () => 'claude|sonnet', table });

const card = (extra = {}) => ({ id: 'c1', title: 'Build the login', status: 'doing', coder: 'pam', startedAt: iso(T0), ...extra });
const only = (list, agentId) => {
  const mine = list.filter((w) => w.agentId === agentId);
  assert.equal(mine.length, 1, `one entry for ${agentId}: ${JSON.stringify(list)}`);
  return mine[0];
};

test('the constants', () => {
  assert.equal(cp.STALE_TURNS, 8);
  assert.equal(cp.ESTIMATE_CAP, 85);
  assert.equal(cp.REVIEW_PCT, 90);
});

test('readProgress: a number, a numeric string or a percent; clamped to 0..100; anything else is null', () => {
  assert.equal(cp.readProgress(40), 40);
  assert.equal(cp.readProgress('40'), 40);
  assert.equal(cp.readProgress('40%'), 40);
  assert.equal(cp.readProgress(150), 100);
  assert.equal(cp.readProgress(-5), 0);
  assert.equal(cp.readProgress('soon'), null);
  assert.equal(cp.readProgress(undefined), null);
  assert.equal(cp.readProgress(null), null);
  assert.equal(cp.readProgress(''), null);
  assert.equal(cp.readProgress(NaN), null);
});

test('estimate: the author\'s turns since start over its model\'s median turns per card', () => {
  const turns = [{ agentId: 'pam', ts: T0 - MIN }, ...turnsAfter('pam', T0, 6)]; // the turn before start does not count
  const w = only(run([card()], turns), 'pam');
  assert.deepEqual(w, {
    agentId: 'pam', cardId: 'c1', title: 'Build the login', role: 'author', stage: 'writing', pct: 60, reported: false, more: 0
  });
});

test('estimate is capped while writing', () => {
  const w = only(run([card()], turnsAfter('pam', T0, 20)), 'pam');
  assert.equal(w.pct, 85);
  assert.equal(w.reported, false);
});

test('a fresh reported number wins', () => {
  const turns = turnsAfter('pam', T0, 6);
  const w = only(run([card({ progress: 40, progressAt: iso(T0 + 7 * MIN) })], turns), 'pam');
  assert.equal(w.pct, 40);
  assert.equal(w.reported, true);
  assert.equal(w.stage, 'writing');
});

test('a reported 100 on a card still in work reads 99', () => {
  const w = only(run([card({ progress: 100, progressAt: iso(T0 + 7 * MIN) })], turnsAfter('pam', T0, 6)), 'pam');
  assert.equal(w.pct, 99);
  assert.equal(w.reported, true);
});

test('stale: a reported number the author ended 8 or more turns after falls back to the estimate', () => {
  const t20 = tableWith([18, 20, 22]); // median 20
  const at = T0 + 30 * MIN;
  const c = card({ progress: 40, progressAt: iso(at) });
  const fresh = only(run([c], turnsAfter('pam', at, 7), t20), 'pam');
  assert.deepEqual([fresh.pct, fresh.reported], [40, true], '7 turns after: still fresh');
  const eight = only(run([c], turnsAfter('pam', at, 8), t20), 'pam');
  assert.deepEqual([eight.pct, eight.reported], [40, false], '8 turns after: stale (8 turns / 20 = 40%, the estimate)');
  const nine = only(run([c], turnsAfter('pam', at, 9), t20), 'pam');
  assert.deepEqual([nine.pct, nine.reported], [45, false], '9 turns after: the estimate');
});

test('stale is counted from updatedAt when progressAt is missing', () => {
  const t20 = tableWith([18, 20, 22]);
  const at = T0 + 30 * MIN;
  const c = card({ progress: 40, updatedAt: iso(at) });
  assert.equal(only(run([c], turnsAfter('pam', at, 3), t20), 'pam').reported, true);
  assert.equal(only(run([c], turnsAfter('pam', at, 9), t20), 'pam').reported, false);
});

test('review (a): a review status puts the card in review: authors 90, the reviewer gets the card', () => {
  for (const status of ['review', 'in-review', 'in_review', 'reviewing', ' Review ']) {
    const list = run([card({ status, reviewer: 'omar' })], turnsAfter('pam', T0, 3));
    const pam = only(list, 'pam');
    assert.deepEqual([pam.stage, pam.pct, pam.role, pam.reported], ['review', 90, 'author', false], status);
    const omar = only(list, 'omar');
    assert.deepEqual([omar.role, omar.stage, omar.cardId, omar.pct, omar.more], ['reviewer', 'review', 'c1', 90, 0], status);
  }
});

test('review (b): "stage": "review" on a doing card does the same', () => {
  const list = run([card({ stage: ' Review ', reviewer: 'omar' })], turnsAfter('pam', T0, 3));
  assert.deepEqual([only(list, 'pam').stage, only(list, 'pam').pct], ['review', 90]);
  assert.deepEqual([only(list, 'omar').role, only(list, 'omar').stage, only(list, 'omar').pct], ['reviewer', 'review', 90]);
});

test('review (c): a reviewer named on a doing card with no review flag gets no entry, even after a later turn', () => {
  const turns = [...turnsAfter('pam', T0, 3), { agentId: 'omar', ts: T0 + 5 * MIN }];
  const list = run([card({ reviewer: 'omar' })], turns);
  assert.equal(only(list, 'pam').stage, 'writing');
  assert.equal(only(list, 'pam').pct, 30);
  assert.equal(list.some((w) => w.agentId === 'omar'), false);
});

test('review keeps a fresh reported number above 90', () => {
  const c = card({ status: 'review', reviewer: 'omar', progress: 95, progressAt: iso(T0 + 4 * MIN) });
  const list = run([c], turnsAfter('pam', T0, 3));
  const pam = only(list, 'pam');
  assert.deepEqual([pam.stage, pam.pct, pam.reported], ['review', 95, true]);
  assert.deepEqual([only(list, 'omar').pct, only(list, 'omar').reported], [95, true]);
});

test('more: a reviewer named on two cards still being written holds neither', () => {
  const own = card({ id: 'O', title: 'Omar\'s own', coder: 'omar', startedAt: iso(T0) });
  const w1 = card({ id: 'W1', reviewer: 'omar', startedAt: iso(T0 + 60 * MIN) });
  const w2 = card({ id: 'W2', coder: 'zed', reviewer: 'omar', startedAt: iso(T0 + 90 * MIN) });
  const list = run([own, w1, w2], turnsAfter('omar', T0, 6));
  const omar = only(list, 'omar');
  assert.deepEqual([omar.cardId, omar.role, omar.more], ['O', 'author', 0]);
  assert.equal(omar.pct, 60, 'its turns are not split with the cards it only reviews later');
  // Once one of them is in review, it holds that one too.
  const later = only(run([own, { ...w1, status: 'review' }, w2], turnsAfter('omar', T0, 6)), 'omar');
  assert.deepEqual([later.cardId, later.role, later.more], ['W1', 'reviewer', 1]);
});

test('no record: too few finished cards, or no table, shows the stage only', () => {
  const few = only(run([card()], turnsAfter('pam', T0, 6), tableWith([8, 10])), 'pam');
  assert.deepEqual([few.stage, few.pct, few.reported], ['writing', null, false]);
  const none = only(run([card()], turnsAfter('pam', T0, 6), null), 'pam');
  assert.deepEqual([none.stage, none.pct], ['writing', null]);
  const review = run([card({ status: 'review', reviewer: 'omar' })], turnsAfter('pam', T0, 2), null);
  assert.deepEqual([only(review, 'pam').stage, only(review, 'pam').pct], ['review', 90]);
  // A model nobody knows.
  const unknown = cp.workCards({ now: NOW, cards: [card()], turns: turnsAfter('pam', T0, 6), modelOf: () => undefined, table: TABLE });
  assert.equal(only(unknown, 'pam').pct, null);
});

test('two cards: the one started last, "more" counts the other, turns split between them', () => {
  const a = card({ id: 'A', title: 'A', startedAt: iso(T0) });
  const b = card({ id: 'B', title: 'B', startedAt: iso(T0 + 60 * MIN) });
  const turns = [{ agentId: 'pam', ts: T0 + 30 * MIN }, { agentId: 'pam', ts: T0 + 40 * MIN }, ...turnsAfter('pam', T0 + 60 * MIN, 4)];
  const list = run([a, b], turns);
  assert.equal(list.length, 1);
  const w = only(list, 'pam');
  assert.equal(w.cardId, 'B');
  assert.equal(w.more, 1);
  assert.equal(w.pct, 20, '4 turns after 11:00 count as 2 on B: 2 / 10');
});

test('the start: startedAt, else updatedAt, else createdAt; no date at all, no entry', () => {
  const noStart = card({ startedAt: undefined, updatedAt: iso(T0) });
  const turns = [{ agentId: 'pam', ts: T0 - MIN }, { agentId: 'pam', ts: T0 - 2 * MIN }, ...turnsAfter('pam', T0, 6)];
  assert.equal(only(run([noStart], turns), 'pam').pct, 60);
  const created = card({ startedAt: undefined, createdAt: iso(T0) });
  assert.equal(only(run([created], turns), 'pam').pct, 60);
  assert.deepEqual(run([card({ startedAt: undefined })], turns), []);
});

test('only cards in work: taskTimes DOING (doing, in-progress, in_progress, inprogress, active, wip) or a review status; trimmed, any case', () => {
  const turns = turnsAfter('pam', T0, 6);
  for (const status of ['done', 'todo', 'blocked', 'backlog', '', undefined]) {
    assert.deepEqual(run([card({ status })], turns), [], String(status));
  }
  for (const status of ['doing', 'in-progress', 'in_progress', 'inprogress', 'wip', ' Doing ', 'WIP', 'review', 'in-review', 'in_review', 'reviewing']) {
    assert.equal(run([card({ status })], turns).length, 1, status);
  }
  const active = only(run([card({ status: 'active' })], turns), 'pam');
  assert.deepEqual([active.cardId, active.stage, active.pct], ['c1', 'writing', 60], 'active is in work too');
});

test('authors: coders (solve-twice), else coder, else assignee', () => {
  const twice = run([card({ coder: undefined, coders: ['pam', 'zed'] })], [...turnsAfter('pam', T0, 6), ...turnsAfter('zed', T0, 2)]);
  assert.equal(only(twice, 'pam').pct, 60);
  assert.equal(only(twice, 'zed').pct, 20);
  const assignee = run([card({ coder: undefined, assignee: 'hoda' })], turnsAfter('hoda', T0, 6));
  assert.equal(only(assignee, 'hoda').pct, 60);
  assert.deepEqual(run([card({ coder: undefined })], turnsAfter('pam', T0, 6)), []);
});

test('junk in the input is skipped, never thrown on', () => {
  const list = run([null, 7, 'x', { status: 'doing' }, card()], [null, { agentId: 3, ts: T0 + MIN }, { agentId: 'pam', ts: 'x' }, ...turnsAfter('pam', T0, 6)]);
  assert.equal(only(list, 'pam').pct, 60);
});
