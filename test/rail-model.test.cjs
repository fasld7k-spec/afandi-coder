'use strict';

// The project rail's pure model (src/renderer/src/shell/railModel.ts, Mission
// Control redesign 2026-12, blueprint 3.2): buckets and their order, the
// project grouping with the orchestrator pinned and a final General group, the
// fleet lights' counts, the natural status line and the G-chord table.

const test = require('node:test');
const assert = require('node:assert/strict');
const rm = require('./load-ts.cjs')('src/renderer/src/shell/railModel.ts');

/** A translate stub that shows the key and its options, so a test can read what was asked for. */
const t = (key, opts) => {
  const short = key.replace(/^mission\.rail\./, '');
  if (!opts || Object.keys(opts).length === 0) return short;
  return `${short}(${Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(',')})`;
};

const agent = (id, status, extra = {}) => ({ id, name: id, status, ...extra });

test('buckets: blocked is "needs you", a crash or a loop is broken, a stopped process sleeps', () => {
  assert.equal(rm.bucketOf(agent('a', 'blocked')), 'needsYou');
  assert.equal(rm.bucketOf(agent('a', 'working', { exit: { verdict: 'crashed', at: 1 } })), 'broken');
  assert.equal(rm.bucketOf(agent('a', 'blocked', { exit: { verdict: 'crashed', at: 1 } })), 'broken');
  assert.equal(rm.bucketOf(agent('a', 'idle', { exit: { verdict: 'stopped', at: 1 } })), 'sleeping');
  assert.equal(rm.bucketOf(agent('a', 'idle', { exit: { verdict: 'finished', at: 1 } })), 'sleeping');
  assert.equal(rm.bucketOf(agent('a', 'looping')), 'broken');
  for (const s of ['working', 'thinking', 'compacting', 'typing', 'waiting']) {
    assert.equal(rm.bucketOf(agent('a', s)), 'working', s);
  }
  for (const s of ['idle', 'success', 'ghost']) assert.equal(rm.bucketOf(agent('a', s)), 'available', s);
  assert.equal(rm.bucketOf(agent('a', 'idle', { sleeping: true })), 'sleeping');
  assert.equal(rm.bucketOf(agent('a', 'sleeping')), 'sleeping');
  assert.equal(rm.bucketOf(agent('a', 'idle', { neverStarted: true })), 'sleeping');
});

test('statusRank orders needs you, broken, working, available, sleeping', () => {
  const ranks = [
    agent('a', 'blocked'), agent('b', 'looping'), agent('c', 'working'), agent('d', 'idle'), agent('e', 'sleeping')
  ].map(rm.statusRank);
  assert.deepEqual(ranks, [0, 1, 2, 3, 4]);
  assert.deepEqual([...rm.BUCKET_ORDER], ['needsYou', 'broken', 'working', 'available', 'sleeping']);
});

test('sortTeam pins the orchestrator, then sorts by bucket, keeping roster order inside a bucket', () => {
  const team = [
    agent('sleepy', 'sleeping'), agent('w1', 'working'), agent('ask', 'blocked'),
    agent('w2', 'thinking'), agent('free', 'idle'), agent('god', 'idle', { isGod: true })
  ];
  assert.deepEqual(rm.sortTeam(team).map((a) => a.id), ['god', 'ask', 'w1', 'w2', 'free', 'sleepy']);
  // A rank handed in wins over the facts (the rail subscribes to ranks only).
  const ranked = [{ id: 'x', rank: 4 }, { id: 'y', rank: 0 }, { id: 'z', rank: 2 }];
  assert.deepEqual(rm.sortTeam(ranked).map((a) => a.id), ['y', 'z', 'x']);
});

test('groupByProject: teams in project order, the orchestrator atop each, General last for the rest', () => {
  const agents = [
    agent('god', 'idle', { isGod: true }),
    agent('ali', 'working'), agent('omar', 'blocked'), agent('karim', 'looping'),
    agent('mona', 'idle'), agent('hassan', 'sleeping')
  ];
  const projects = [
    { id: 'web', name: 'Website', members: ['ali', 'omar', 'karim', 'ghost-not-on-roster', 'ali'] },
    { id: 'app', name: 'App', members: ['mona', 'ali'] }
  ];
  const groups = rm.groupByProject(agents, projects);
  assert.deepEqual(groups.map((g) => g.key), ['project:web', 'project:app', 'general']);

  const web = groups[0];
  assert.equal(web.projectId, 'web');
  assert.equal(web.name, 'Website');
  assert.deepEqual(web.agentIds, ['god', 'omar', 'karim', 'ali']);
  assert.equal(web.memberCount, 3, 'only roster members count, once each, the orchestrator not among them');
  assert.equal(web.needsYouCount, 1);
  assert.equal(web.brokenCount, 1);

  // An agent may be on two teams and shows in both.
  assert.deepEqual(groups[1].agentIds, ['god', 'ali', 'mona']);

  const general = groups[2];
  assert.equal(general.projectId, null);
  assert.equal(general.name, null);
  assert.deepEqual(general.agentIds, ['god', 'hassan']);
  assert.equal(general.memberCount, 1);
});

test('groupByProject: no projects means one General group with the whole floor', () => {
  const agents = [agent('a', 'idle'), agent('god', 'working', { isGod: true }), agent('b', 'blocked')];
  const groups = rm.groupByProject(agents, []);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, rm.GENERAL_GROUP_KEY);
  assert.deepEqual(groups[0].agentIds, ['god', 'b', 'a']);
  // An empty floor still has its General group to show.
  assert.deepEqual(rm.groupByProject([], []).map((g) => g.agentIds), [[]]);
});

test('groupByProject: General is left out when everyone is on a team; the orchestrator listed on a team counts there', () => {
  const agents = [agent('god', 'idle', { isGod: true }), agent('a', 'idle')];
  const groups = rm.groupByProject(agents, [{ id: 'p', name: 'P', members: ['a', 'god'] }]);
  assert.deepEqual(groups.map((g) => g.key), ['project:p']);
  assert.deepEqual(groups[0].agentIds, ['god', 'a']);
  assert.equal(groups[0].memberCount, 2);
});

test('groupByProject tolerates a duplicate project id and a missing members list', () => {
  const groups = rm.groupByProject([agent('a', 'idle')], [
    { id: 'p', name: 'P', members: ['a'] },
    { id: 'p', name: 'dup', members: [] },
    { id: 'q', name: 'Q' }
  ]);
  assert.deepEqual(groups.map((g) => g.key), ['project:p', 'project:q']);
  assert.deepEqual(groups[1].agentIds, []);
});

test('fleetCounts and the filter: three lights, one toggle each', () => {
  const agents = [
    agent('a', 'working'), agent('b', 'thinking'), agent('c', 'blocked'),
    agent('d', 'idle', { exit: { verdict: 'crashed', at: 1 } }), agent('e', 'idle')
  ];
  assert.deepEqual(rm.fleetCounts(agents), { working: 2, needsYou: 1, broken: 1, total: 5 });
  assert.equal(rm.matchesFilter(agents[0], 'working'), true);
  assert.equal(rm.matchesFilter(agents[2], 'working'), false);
  assert.equal(rm.matchesFilter(agents[4], null), true);
  assert.equal(rm.rankMatchesFilter(0, 'needsYou'), true);
  assert.equal(rm.rankMatchesFilter(1, 'broken'), true);
  assert.equal(rm.rankMatchesFilter(2, 'broken'), false);

  const store = rm.railFilterStore;
  store.getState().clear();
  store.getState().toggle('broken');
  assert.equal(store.getState().filter, 'broken');
  store.getState().toggle('working');
  assert.equal(store.getState().filter, 'working');
  store.getState().toggle('working');
  assert.equal(store.getState().filter, null);
});

test('naturalStatus: the live action, the ticket and how long ago', () => {
  const now = 1_000_000_000;
  const a = agent('ali', 'working', { action: '  Writing   tests ', recentTextTs: now - 3 * 60_000 });
  assert.equal(rm.naturalStatus(a, t, { ticketId: 'HES-118', now }), 'Writing tests · HES-118 · ago.minutes(count=3)');
  const parts = rm.naturalStatusParts(a, t, { ticketId: 'HES-118', now });
  assert.deepEqual(parts, { head: 'Writing tests', ticket: 'HES-118', ago: 'ago.minutes(count=3)' });
});

test('naturalStatus: needs you says what, else plainly; a sleeper shows no ticket', () => {
  const now = 10_000_000;
  assert.equal(
    rm.naturalStatus(agent('o', 'blocked', { blockReason: { summary: 'Which database?' } }), t, { ticketId: 'T-1', now }),
    'status.needsYouWhat(what=Which database?) · T-1'
  );
  assert.equal(rm.naturalStatus(agent('o', 'blocked'), t, { now }), 'status.needsYou');
  assert.equal(rm.naturalStatus(agent('h', 'sleeping', { recentTextTs: now - 2 * 3600_000 }), t, { ticketId: 'T-2', now }),
    'status.sleeping · ago.hours(count=2)');
});

test('naturalStatus: states without an action read as words, an exit dates from the exit', () => {
  const now = 5_000_000_000;
  assert.equal(rm.naturalStatus(agent('m', 'thinking'), t, { now }), 'status.thinking');
  assert.equal(rm.naturalStatus(agent('m', 'compacting'), t, { now }), 'status.compacting');
  assert.equal(rm.naturalStatus(agent('m', 'waiting', { action: 'Reading files' }), t, { now }), 'status.waitingTeammate');
  assert.equal(rm.naturalStatus(agent('m', 'working'), t, { now }), 'status.working');
  assert.equal(rm.naturalStatus(agent('m', 'idle', { recentTextTs: now - 10_000 }), t, { now }), 'status.available · ago.now');
  assert.equal(rm.naturalStatus(agent('m', 'looping'), t, { now }), 'status.looping');
  assert.equal(
    rm.naturalStatus(agent('k', 'working', { exit: { verdict: 'crashed', at: now - 3 * 86_400_000 }, recentTextTs: now }), t, { now }),
    'status.crashed · ago.days(count=3)'
  );
  assert.equal(rm.naturalStatus(agent('k', 'idle', { exit: { verdict: 'stopped', at: now } }), t, { now }), 'status.stopped · ago.now');
  assert.equal(rm.naturalStatus(agent('k', 'idle', { exit: { verdict: 'finished', at: now } }), t, { now }), 'status.finished · ago.now');
});

test('naturalStatus cuts a very long action and folds its whitespace', () => {
  const long = 'x'.repeat(200);
  const head = rm.naturalStatusParts(agent('a', 'working', { action: long }), t, { now: 1 }).head;
  assert.equal(head.length, 80);
  assert.ok(head.endsWith('…'));
});

test('agoText: nothing for no time or a time well in the future', () => {
  assert.equal(rm.agoText(undefined, 1000, t), '');
  assert.equal(rm.agoText(0, 1000, t), '');
  assert.equal(rm.agoText(10 * 60_000, 0, t), '');
  assert.equal(rm.agoText(1000, 1000 + 59_000, t), 'ago.now');
  assert.equal(rm.agoText(0 + 1, 60 * 60_000 + 1, t), 'ago.hours(count=1)');
});

test('the G chords: F B I C W K A M, case-insensitive, nothing else', () => {
  assert.deepEqual(
    ['f', 'B', 'i', 'c', 'W', 'k', 'a', 'm'].map(rm.viewForChord),
    ['floor', 'board', 'inbox', 'chat', 'fleet', 'knowledge', 'journal', 'machines']
  );
  assert.equal(rm.viewForChord('x'), null);
  assert.equal(rm.viewForChord('G'), null);
});
