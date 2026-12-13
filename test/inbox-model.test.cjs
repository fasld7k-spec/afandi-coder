'use strict';

// The Mission Control Inbox model (phase 3): one ranked list of questions,
// alerts and minutes (mail is in the chat), with pin, snooze, archive and the newest-first
// alternative. Pure, so it is driven here with plain objects.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const M = loadTs('src/renderer/src/inbox/inboxModel.ts');
const { buildInbox, sortInbox, ageFactor, scoreOf, snoozeActive, pruneInboxState, inQuietHour, shouldNotify, AGE_FACTOR_CAP, HISTORY_MS } = M;

const NOW = Date.parse('2026-12-08T12:00:00Z');
const MIN = 60000;
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const EMPTY = () => ({ pinned: [], archived: [], snoozed: [] });

function task(id, over = {}) {
  return { id, title: id, status: 'todo', dependsOn: [], priority: 0, createdAt: iso(60 * MIN), ...over };
}
function ask(q, over = {}) {
  return { q, askedAt: iso(5 * MIN), ...over };
}
const agents = [
  { id: 'a1', name: 'Dwight', status: 'idle' },
  { id: 'a2', name: 'Jim', status: 'working' },
  { id: 'a3', name: 'Pam', status: 'waiting' }
];

test('an open question becomes a question entry with a stable id; closed and done ones do not', () => {
  const tasks = [
    task('t1', { assignee: 'a2', humanQA: [ask('old', { a: 'yes' }), ask('Which DB?')] }),
    task('t2', { humanQA: [ask('dismissed', { dismissedAt: iso(1) })] }),
    task('t3', { status: 'done', humanQA: [ask('history')] }),
    task('t4')
  ];
  const out = buildInbox({ tasks, agents, alerts: [] }, EMPTY(), NOW);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'q:t1:1');
  assert.equal(out[0].kind, 'question');
  assert.equal(out[0].taskId, 't1');
  assert.equal(out[0].agentId, 'a2');
  assert.deepEqual(out[0].source, { type: 'task', ref: 't1' });
  assert.equal(out[0].createdAt, NOW - 5 * MIN);
  // Same input, same ids.
  assert.equal(buildInbox({ tasks, agents, alerts: [] }, EMPTY(), NOW)[0].id, 'q:t1:1');
});

test('the asker comes from the entry `from` (by name or id), else the assignee', () => {
  const tasks = [
    task('t1', { assignee: 'a2', humanQA: [ask('q', { from: 'Dwight' })] }),
    task('t2', { assignee: 'a3', humanQA: [ask('q2')] })
  ];
  const out = buildInbox({ tasks, agents, alerts: [] }, EMPTY(), NOW);
  const byTask = Object.fromEntries(out.map((e) => [e.taskId, e]));
  assert.equal(byTask.t1.agentId, 'a1');
  assert.equal(byTask.t2.agentId, 'a3');
  assert.equal(byTask.t1.askerWaiting, true); // Dwight idle
  assert.equal(byTask.t2.askerWaiting, true); // Pam waiting
});

test('blocks counts open dependents and work queued for the asker, never done cards or itself', () => {
  const tasks = [
    task('t1', { assignee: 'a1', status: 'blocked', humanQA: [ask('go?')] }),
    task('d1', { dependsOn: ['t1'] }),
    task('d2', { dependsOn: ['t1'], status: 'doing' }),
    task('d3', { dependsOn: ['t1'], status: 'done' }),
    task('q1', { assignee: 'a1' }),          // queued behind Dwight
    task('q2', { assignee: 'Dwight', dependsOn: ['t1'] }), // counted once
    task('q3', { assignee: 'a1', status: 'doing' }), // in hand, not queued
    task('x', { assignee: 'a2' })
  ];
  const [e] = buildInbox({ tasks, agents, alerts: [] }, EMPTY(), NOW);
  assert.equal(e.blocks, 4); // d1, d2, q1, q2
  assert.deepEqual(e.reasons.find((r) => r.key === 'inbox.reason.blocks'), { key: 'inbox.reason.blocks', params: { n: 4 } });
});

test('priority boundaries: P0 needs a waiting asker AND blocks; otherwise a question is P1', () => {
  const mk = (assignee, deps) => {
    const tasks = [task('t1', { assignee, humanQA: [ask('q')] })];
    if (deps) tasks.push(task('d1', { dependsOn: ['t1'] }));
    return buildInbox({ tasks, agents, alerts: [] }, EMPTY(), NOW)[0];
  };
  assert.equal(mk('a1', true).priority, 0);   // idle + blocks
  assert.equal(mk('a1', false).priority, 1);  // idle, blocks nothing
  assert.equal(mk('a2', true).priority, 1);   // busy asker
  assert.equal(mk('nobody', true).priority, 1); // unknown asker is not waiting
  const p0 = mk('a1', true);
  assert.ok(p0.reasons.some((r) => r.key === 'inbox.reason.waiting' && r.params.name === 'Dwight'));
});

test('alerts: error is P0, warn P1, info P3; id a:<type>:<ref>; minutes P2; mail is not an item', () => {
  const alerts = [
    { type: 'degraded', ref: 'a2', title: 'Jim stopped', at: NOW - 2 * MIN, severity: 'error', agentId: 'a2' },
    { type: 'stuck', ref: 'queue', title: 'Queue stuck', at: NOW, severity: 'warn' },
    { type: 'toolVersion', ref: 'claude@2', title: 'New version', at: NOW, severity: 'info' }
  ];
  const threads = [{ id: 'th1', from: 'Pam', subject: 'Hello', body: 'b', at: NOW, taskId: 't9' }];
  const minutes = [{ projectId: 'p1', path: 'meetings/1.md', title: 'Standup', at: NOW }];
  const tasks = [task('w1', { assignee: 'a2', status: 'doing' }), task('w2', { assignee: 'a2', status: 'done' })];
  const out = buildInbox({ tasks, agents, alerts, threads, minutes }, EMPTY(), NOW);
  const by = Object.fromEntries(out.map((e) => [e.id, e]));
  assert.equal(by['a:degraded:a2'].priority, 0);
  assert.equal(by['a:degraded:a2'].blocks, 1);
  assert.equal(by['a:degraded:a2'].agentId, 'a2');
  assert.equal(by['a:degraded:a2'].reasons[0].key, 'inbox.reason.error');
  assert.equal(by['a:stuck:queue'].priority, 1);
  assert.equal(by['a:toolVersion:claude@2'].priority, 3);
  // Mail to the person is in the chat now (chat channel, Task 5), not the Inbox.
  assert.equal(by['m:th1'], undefined);
  assert.equal(by['n:p1:meetings/1.md'].kind, 'minutes');
  assert.equal(by['n:p1:meetings/1.md'].projectId, 'p1');
  assert.equal(by['n:p1:meetings/1.md'].priority, 2);
  assert.deepEqual(out.map((e) => e.priority), [0, 1, 2, 3]);
});

test('score grows with blocks, age and a waiting asker; age is capped', () => {
  assert.equal(ageFactor(NOW, NOW), 1);
  assert.ok(ageFactor(NOW - 30 * MIN, NOW) > ageFactor(NOW - 5 * MIN, NOW));
  assert.equal(ageFactor(NOW - 365 * 24 * 60 * MIN, NOW), AGE_FACTOR_CAP);
  assert.equal(ageFactor(NOW + 10 * MIN, NOW), 1); // a clock in the future does not shrink it
  const base = scoreOf(0, NOW, NOW, false, 1);
  assert.equal(scoreOf(2, NOW, NOW, false, 1), base * 3);
  assert.equal(scoreOf(0, NOW, NOW, true, 1), base * 2);
  assert.ok(scoreOf(0, NOW, NOW, false, 0) > base);
});

test('within one priority the higher score ranks first, and reasons carry the age in minutes', () => {
  const tasks = [
    task('fresh', { assignee: 'a2', humanQA: [ask('f', { askedAt: iso(1 * MIN) })] }),
    task('old', { assignee: 'a2', humanQA: [ask('o', { askedAt: iso(120 * MIN) })] })
  ];
  const out = buildInbox({ tasks, agents, alerts: [] }, EMPTY(), NOW);
  assert.deepEqual(out.map((e) => e.taskId), ['old', 'fresh']);
  assert.deepEqual(out[0].reasons.find((r) => r.key === 'inbox.reason.age'), { key: 'inbox.reason.age', params: { minutes: 120 } });
});

test('newest-first is the alternative order', () => {
  const tasks = [
    task('fresh', { assignee: 'a2', humanQA: [ask('f', { askedAt: iso(1 * MIN) })] }),
    task('old', { assignee: 'a2', humanQA: [ask('o', { askedAt: iso(120 * MIN) })] })
  ];
  const alerts = [{ type: 'integrity', ref: 'config.json', title: 'Damaged', at: NOW - 60 * MIN, severity: 'error' }];
  const items = buildInbox({ tasks, agents, alerts }, EMPTY(), NOW);
  assert.deepEqual(items.map((e) => e.id), ['a:integrity:config.json', 'q:old:0', 'q:fresh:0']);
  assert.deepEqual(sortInbox(items, 'newest', []).map((e) => e.id), ['q:fresh:0', 'a:integrity:config.json', 'q:old:0']);
});

test('pinned items come first in pin order, in both modes, and sortInbox does not mutate', () => {
  const alerts = [
    { type: 'stuck', ref: 'a', title: 'A', at: NOW - 3 * MIN, severity: 'error' },
    { type: 'stuck', ref: 'b', title: 'B', at: NOW - 2 * MIN, severity: 'info' },
    { type: 'stuck', ref: 'c', title: 'C', at: NOW - 1 * MIN, severity: 'info' }
  ];
  const items = buildInbox({ tasks: [], agents, alerts }, EMPTY(), NOW);
  const before = items.map((e) => e.id);
  const pinned = ['a:stuck:b', 'missing', 'a:stuck:c'];
  assert.deepEqual(sortInbox(items, 'priority', pinned).map((e) => e.id), ['a:stuck:b', 'a:stuck:c', 'a:stuck:a']);
  assert.deepEqual(sortInbox(items, 'newest', pinned).map((e) => e.id), ['a:stuck:b', 'a:stuck:c', 'a:stuck:a']);
  assert.deepEqual(items.map((e) => e.id), before);
  // buildInbox honours state.pinned too.
  const built = buildInbox({ tasks: [], agents, alerts }, { ...EMPTY(), pinned: ['a:stuck:c'] }, NOW);
  assert.equal(built[0].id, 'a:stuck:c');
});

test('archive hides the item; the same id raised again later returns', () => {
  const alert = (at) => ({ type: 'recovery', ref: 'r1', title: 'Recovered', at, severity: 'warn' });
  const state = { ...EMPTY(), archived: [{ id: 'a:recovery:r1', at: NOW - 10 * MIN }] };
  assert.equal(buildInbox({ tasks: [], agents, alerts: [alert(NOW - 20 * MIN)] }, state, NOW).length, 0);
  assert.equal(buildInbox({ tasks: [], agents, alerts: [alert(NOW - 5 * MIN)] }, state, NOW).length, 1);
});

test('snooze until a time hides it until then', () => {
  const alerts = [{ type: 'stuck', ref: 'q', title: 'Q', at: NOW - MIN, severity: 'warn' }];
  const s = (until) => ({ ...EMPTY(), snoozed: [{ id: 'a:stuck:q', until }] });
  assert.equal(buildInbox({ tasks: [], agents, alerts }, s(NOW + MIN), NOW).length, 0);
  assert.equal(buildInbox({ tasks: [], agents, alerts }, s(NOW), NOW).length, 1);
  assert.equal(buildInbox({ tasks: [], agents, alerts }, s(NOW - MIN), NOW).length, 1);
});

test('snooze until an agent is idle hides it only while that agent is busy', () => {
  const tasks = [task('t1', { assignee: 'a1', humanQA: [ask('q')] })];
  const state = (who) => ({ ...EMPTY(), snoozed: [{ id: 'q:t1:0', untilAgentIdle: who }] });
  assert.equal(buildInbox({ tasks, agents, alerts: [] }, state('a2'), NOW).length, 0);    // Jim working
  assert.equal(buildInbox({ tasks, agents, alerts: [] }, state('Jim'), NOW).length, 0);   // by name too
  assert.equal(buildInbox({ tasks, agents, alerts: [] }, state('a1'), NOW).length, 1);    // Dwight idle
  assert.equal(buildInbox({ tasks, agents, alerts: [] }, state('gone'), NOW).length, 1);  // unknown agent
});

test('snooze until a task is done hides it until that task is done or gone', () => {
  const base = [task('t1', { humanQA: [ask('q')] })];
  const state = { ...EMPTY(), snoozed: [{ id: 'q:t1:0', untilTaskDone: 't2' }] };
  assert.equal(buildInbox({ tasks: [...base, task('t2', { status: 'doing' })], agents, alerts: [] }, state, NOW).length, 0);
  assert.equal(buildInbox({ tasks: [...base, task('t2', { status: 'done' })], agents, alerts: [] }, state, NOW).length, 1);
  assert.equal(buildInbox({ tasks: base, agents, alerts: [] }, state, NOW).length, 1);
});

test('a snooze with several conditions ends at the first that lets go; an empty one hides nothing', () => {
  const ctx = { tasks: [task('t2', { status: 'doing' })], agents };
  assert.equal(snoozeActive({ id: 'x', until: NOW + MIN, untilTaskDone: 't2' }, ctx, NOW), true);
  assert.equal(snoozeActive({ id: 'x', until: NOW - MIN, untilTaskDone: 't2' }, ctx, NOW), false);
  assert.equal(snoozeActive({ id: 'x', until: NOW + MIN, untilAgentIdle: 'a1' }, ctx, NOW), false);
  assert.equal(snoozeActive({ id: 'x' }, ctx, NOW), false);
});

test('options become choices with the recommended one marked; Arabic text is kept as written', () => {
  const q = 'أي قاعدة بيانات نستعمل؟\nالسطر الثاني فيه تفاصيل «مهمة».';
  const tasks = [task('t1', {
    assignee: 'a1',
    humanQA: [ask(q, { options: [{ label: 'بوستجريس' }, { label: '' }, { label: 'ماريا دي بي' }], recommended: 2 })]
  })];
  const [e] = buildInbox({ tasks, agents, alerts: [] }, EMPTY(), NOW);
  assert.equal(e.title, 'أي قاعدة بيانات نستعمل؟');
  assert.equal(e.body, 'السطر الثاني فيه تفاصيل «مهمة».');
  assert.deepEqual(e.choices, [{ label: 'بوستجريس' }, { label: 'ماريا دي بي', recommended: true }]);
  const alerts = [{ type: 'integrity', ref: 'f', title: 'ملف تالف: config.json', body: '  نص  كما هو  ', at: NOW, severity: 'error' }];
  const [a] = buildInbox({ tasks: [], agents, alerts }, EMPTY(), NOW);
  assert.equal(a.title, 'ملف تالف: config.json');
  assert.equal(a.body, '  نص  كما هو  ');
});

test('a question without a parseable askedAt falls back to the card time, and a bad ledger does not throw', () => {
  const tasks = [
    task('t1', { updatedAt: iso(30 * MIN), humanQA: [{ q: 'no time', askedAt: 'garbage' }] }),
    task('t2', { humanQA: 'not an array' }),
    task('t3', { humanQA: [null, { q: 5 }] })
  ];
  const out = buildInbox({ tasks, agents: [], alerts: [] }, EMPTY(), NOW);
  assert.equal(out.length, 1);
  assert.equal(out[0].createdAt, NOW - 30 * MIN);
  assert.deepEqual(out[0].reasons[0], { key: 'inbox.reason.questionAnon' });
  assert.equal(out[0].agentId, undefined);
});

test('duplicate alert ids keep the latest', () => {
  const alerts = [
    { type: 'degraded', ref: 'a2', title: 'old', at: NOW - 9 * MIN, severity: 'warn' },
    { type: 'degraded', ref: 'a2', title: 'new', at: NOW - 1 * MIN, severity: 'error' }
  ];
  const out = buildInbox({ tasks: [], agents, alerts }, EMPTY(), NOW);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, 'new');
});

test('quiet hour and pruning', () => {
  assert.equal(inQuietHour({ quietUntil: NOW + MIN }, NOW), true);
  assert.equal(inQuietHour({ quietUntil: NOW }, NOW), false);
  assert.equal(inQuietHour({}, NOW), false);
  assert.equal(shouldNotify({ priority: 0 }, { quietUntil: NOW + MIN }, NOW), true);
  assert.equal(shouldNotify({ priority: 1 }, { quietUntil: NOW + MIN }, NOW), false);
  assert.equal(shouldNotify({ priority: 3 }, {}, NOW), true);
  const pruned = pruneInboxState({
    pinned: ['x', 'x', 'y'],
    archived: [{ id: 'old', at: NOW - HISTORY_MS - 1 }, { id: 'new', at: NOW - MIN }],
    snoozed: [{ id: 's1', until: NOW - 1 }, { id: 's2', until: NOW + 1 }, { id: 's3', until: NOW - 1, untilTaskDone: 't' }],
    quietUntil: NOW - 1
  }, NOW);
  assert.deepEqual(pruned, {
    pinned: ['x', 'y'],
    archived: [{ id: 'new', at: NOW - MIN }],
    snoozed: [{ id: 's2', until: NOW + 1 }, { id: 's3', until: NOW - 1, untilTaskDone: 't' }]
  });
});

test('a condition snooze is spent once it lets go; a time one is left to pruning', () => {
  const { spentSnoozes } = M;
  const ctx = { tasks: [task('t1'), task('t2', { status: 'done' })], agents };
  const state = {
    snoozed: [
      { id: 'busy', untilAgentIdle: 'a2' },
      { id: 'idle', untilAgentIdle: 'a1' },
      { id: 'open', untilTaskDone: 't1' },
      { id: 'done', untilTaskDone: 't2' },
      { id: 'timed', until: NOW - MIN }
    ]
  };
  assert.deepEqual(spentSnoozes(state, ctx, NOW).map((s) => s.id), ['idle', 'done']);
  assert.equal(M.isAgentBusy('working'), true);
  assert.equal(M.isAgentBusy('idle'), false);
});

test('an archive record keeps a snapshot of the entry for the history', () => {
  const tasks = [task('t1', { humanQA: [ask('Ship it?')] })];
  const [e] = buildInbox({ tasks, agents, alerts: [] }, EMPTY(), NOW);
  const r = M.archiveRecord(e, NOW);
  assert.equal(r.id, e.id);
  assert.equal(r.at, NOW);
  assert.equal(r.kind, 'question');
  assert.equal(r.title, 'Ship it?');
  assert.equal(r.taskId, 't1');
  assert.equal(r.createdAt, e.createdAt);
  const long = M.archiveRecord({ ...e, title: 'x'.repeat(1000) }, NOW);
  assert.equal(long.title.length, M.SNAPSHOT_TITLE_MAX);
});
