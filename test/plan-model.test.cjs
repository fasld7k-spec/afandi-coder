'use strict';

// Eng. Sayed's plan as the plan ribbon reads it (shell/planModel.ts): numbered
// lists in his newest message, owners by name, done marks, the board fallback.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const pm = loadTs('src/renderer/src/shell/planModel.ts');

const AGENTS = [
  { id: 'god', name: 'Eng. Sayed' },
  { id: 'a-ali', name: 'Ali' },
  { id: 'a-ali2', name: 'Ali Hassan' },
  { id: 'a-omar', name: 'عمر' },
  { id: 'a-karim', name: 'Karim' }
];
const NOW = Date.parse('2026-12-08T12:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

test('parseStepLine reads the common shapes and done marks', () => {
  assert.deepEqual(pm.parseStepLine('1. Build the API'), { n: 1, text: 'Build the API', done: false });
  assert.deepEqual(pm.parseStepLine('2) Review'), { n: 2, text: 'Review', done: false });
  assert.deepEqual(pm.parseStepLine('**3.** Ship it'), { n: 3, text: 'Ship it', done: false });
  assert.deepEqual(pm.parseStepLine('١. نجهز الصفحة'), { n: 1, text: 'نجهز الصفحة', done: false });
  assert.deepEqual(pm.parseStepLine('Step 4: deploy'), { n: 4, text: 'deploy', done: false });
  assert.equal(pm.parseStepLine('4. [x] tests').done, true);
  assert.equal(pm.parseStepLine('4. [x] tests').text, 'tests');
  assert.equal(pm.parseStepLine('5. ✅ merged').done, true);
  assert.equal(pm.parseStepLine('6. ~~old thing~~').done, true);
  assert.equal(pm.parseStepLine('6. ~~old thing~~').text, 'old thing');
  assert.equal(pm.parseStepLine('7. docs (done)').done, true);
  assert.equal(pm.parseStepLine('7. docs (done)').text, 'docs');
  assert.equal(pm.parseStepLine('8. [ ] later').text, 'later');
  assert.equal(pm.parseStepLine('8. [ ] later').done, false);
  assert.equal(pm.parseStepLine('no number here'), null);
  assert.equal(pm.parseStepLine('- 1 bullet'), null);
  assert.equal(pm.parseStepLine('1.'), null);
});

test('numberedLists keeps runs of 1, 2, 3 with their sub-lines and drops lone steps', () => {
  const text = [
    'Here is the plan:',
    '1. Ali builds the API',
    '   - with tests',
    '',
    '2. Karim reviews',
    '3. Ship',
    'Thanks.',
    '1. lonely'
  ].join('\n');
  const lists = pm.numberedLists(text);
  assert.equal(lists.length, 1);
  assert.deepEqual(lists[0].map((s) => s.n), [1, 2, 3]);
  // A list that skips a number is cut there.
  assert.deepEqual(pm.numberedLists('1. a\n3. c').length, 0);
  // Two lists: both found, in order.
  assert.equal(pm.numberedLists('1. a\n2. b\nok\n1. c\n2. d\n3. e').length, 2);
  // Windows line ends.
  assert.equal(pm.numberedLists('1. a\r\n2. b\r\n').length, 1);
});

test('ownerOf finds the first named agent, as a whole word, the longer name winning', () => {
  assert.equal(pm.ownerOf('Ali builds the API', AGENTS), 'a-ali');
  assert.equal(pm.ownerOf('Ali Hassan builds it', AGENTS), 'a-ali2');
  assert.equal(pm.ownerOf('@a-karim reviews, then Ali', AGENTS), 'a-karim');
  assert.equal(pm.ownerOf('Karim then Ali', AGENTS), 'a-karim');
  assert.equal(pm.ownerOf('عمر يراجع الشغل', AGENTS), 'a-omar');
  assert.equal(pm.ownerOf('Alibaba is not Ali at the start', AGENTS), 'a-ali');
  assert.equal(pm.ownerOf('Nobody here', AGENTS), undefined);
});

test('pickPlan takes the newest message of the orchestrator with a list', () => {
  const messages = [
    { id: 'm1', from: 'god', to: 'human', subject: 'Old plan', body: '1. Ali a\n2. Karim b', created_at: iso(60 * 60 * 1000), direction: 'outbox' },
    { id: 'm2', from: 'god', to: 'human', subject: 'New payment build', body: 'Plan:\n1. Ali API\n2. [x] Karim review\n3. Ship', created_at: iso(5 * 60 * 1000), direction: 'outbox' },
    { id: 'm3', from: 'god', to: 'a-ali', subject: 'chat', body: 'no list here', created_at: iso(60 * 1000), direction: 'outbox' },
    { id: 'm4', from: 'a-ali', to: 'god', subject: 'mine', body: '1. x\n2. y', created_at: iso(1000), direction: 'inbox' }
  ];
  const plan = pm.pickPlan({ messages, godIds: ['god'], agents: AGENTS, now: NOW });
  assert.ok(plan);
  assert.equal(plan.source, 'message');
  assert.equal(plan.messageId, 'm2');
  assert.equal(plan.title, 'New payment build');
  assert.deepEqual(plan.steps.map((s) => s.ownerId), ['a-ali', 'a-karim', undefined]);
  assert.deepEqual(pm.planProgress(plan), { done: 1, total: 3 });
});

test('pickPlan gives unnamed steps to the agent the message went to', () => {
  const messages = [
    { id: 'm1', from: 'god', to: 'a-karim', subject: 'Do these', body: '1. fix build\n2. Ali checks it', created_at: iso(1000) }
  ];
  const plan = pm.pickPlan({ messages, godIds: ['god'], agents: AGENTS, now: NOW });
  assert.deepEqual(plan.steps.map((s) => s.ownerId), ['a-karim', 'a-ali']);
});

test('pickPlan ignores stale plans and falls back to the board plan section', () => {
  const messages = [
    { id: 'm1', from: 'god', to: 'human', subject: 's', body: '1. a\n2. b', created_at: iso(5 * 24 * 60 * 60 * 1000) }
  ];
  assert.equal(pm.pickPlan({ messages, godIds: ['god'], agents: AGENTS, now: NOW }), null);
  const board = [
    '# Hive board',
    '1. not a plan section',
    '2. still not',
    '## Current plan',
    '1. Ali API',
    '2. ✅ Karim review',
    '## Notes',
    '1. x',
    '2. y'
  ].join('\n');
  const plan = pm.pickPlan({ messages, godIds: ['god'], agents: AGENTS, now: NOW, board });
  assert.equal(plan.source, 'board');
  assert.deepEqual(plan.steps.map((s) => s.text), ['Ali API', 'Karim review']);
  assert.deepEqual(plan.steps.map((s) => s.done), [false, true]);
  assert.equal(pm.pickPlan({ messages: [], godIds: ['god'], agents: AGENTS, now: NOW, board: '# Hive board\n' }), null);
});

test('pickPlan reads an Arabic plan heading and Arabic numbers', () => {
  const board = '## الخطة\n١. عمر يكتب\n٢. Karim يراجع\n';
  const plan = pm.pickPlan({ messages: [], godIds: ['god'], agents: AGENTS, now: NOW, board });
  assert.deepEqual(plan.steps.map((s) => s.ownerId), ['a-omar', 'a-karim']);
});

test('planKey changes only with what is drawn', () => {
  const a = { source: 'message', messageId: 'm', steps: [{ n: 1, text: 'x', done: false }, { n: 2, text: 'y', done: false }], at: 1 };
  const b = { ...a, at: 2 };
  const c = { ...a, steps: [{ n: 1, text: 'x', done: true }, { n: 2, text: 'y', done: false }] };
  assert.equal(pm.planKey(a), pm.planKey(b));
  assert.notEqual(pm.planKey(a), pm.planKey(c));
  assert.equal(pm.planKey(null), '');
});

test('the manager\'s chat answers count as his messages to the human: the ribbon finds a plan there', () => {
  const tools = { edits: 0, commands: 0, reads: 0, other: 0 };
  const entries = [
    { kind: 'owner', id: 'o1', at: NOW - 10 * 60 * 1000, text: '1. not his\n2. words' },
    { kind: 'finish', id: 'f1', at: NOW - 9 * 60 * 1000, words: '**Planning** · cut', text: 'Plan:\n1. Ali API\n2. [x] Karim review\n3. Ship', tools },
    { kind: 'reply', id: 'r1', at: NOW - 8 * 60 * 1000, text: 'noted', sendId: 'q1' },
    { kind: 'finish', id: 'f2', at: NOW - 7 * 60 * 1000, words: '1. a\n2. cut sho…', tools },
    { kind: 'system', id: 's1', at: NOW - 6 * 60 * 1000, what: 'compacted' }
  ];
  const chat = pm.chatPlanMessages(entries, 'boss');
  assert.deepEqual(chat.map((m) => m.id), ['chat:f1', 'chat:r1'], 'his finish and reply only; a cut finish is not a plan');
  assert.ok(chat.every((m) => m.from === 'boss' && m.to === 'human' && m.direction === 'outbox'));
  assert.equal(chat[0].created_at, new Date(NOW - 9 * 60 * 1000).toISOString());
  assert.deepEqual(pm.chatPlanMessages([{ kind: 'finish', id: 'f9', at: 5, words: '1. a\n2. b', tools }], 'boss')[0].body,
    '1. a\n2. b', 'a finish whose words are whole and no text of its own');
  // An older mail plan loses to the newer chat plan; a newer mail without a list changes nothing.
  const mail = [
    { id: 'm1', from: 'boss', to: 'human', subject: 'Old plan', body: '1. Ali a\n2. Karim b', created_at: iso(60 * 60 * 1000), direction: 'outbox' },
    { id: 'm2', from: 'boss', to: 'human', subject: 'chat', body: 'no list', created_at: iso(60 * 1000), direction: 'outbox' }
  ];
  const plan = pm.pickPlan({ messages: [...mail, ...chat], godIds: ['boss', 'god'], agents: AGENTS, now: NOW });
  assert.equal(plan.messageId, 'chat:f1');
  assert.deepEqual(plan.steps.map((s) => s.ownerId), ['a-ali', 'a-karim', undefined], 'the human owns no step');
  assert.deepEqual(pm.planProgress(plan), { done: 1, total: 3 });
  // The ribbon and the Plan tab read his chat (through their one shared source).
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src/renderer/src/shell/godPlanSource.ts'), 'utf8');
  assert.match(src, /window\.cth\.chatList\(god\.id\)[\s\S]*?chatPlanMessages\(page\.entries, god\.id\)/);
});
