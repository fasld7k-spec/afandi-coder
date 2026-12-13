'use strict';

// Quick choices (design/plan-2026-12-09.md, Phase 4): every decision for the
// owner shows as buttons. An ASK ME entry with `approval: true` becomes an
// Inbox approval (Approve and continue / No); mail to the human may carry
// `options`. Since the chat channel (Task 5) that mail is no Inbox item: the
// person reads it and answers in the chat, typed into the session.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { buildInbox } = loadTs('src/renderer/src/inbox/inboxModel.ts');
const { parseTasks } = loadTs('src/renderer/src/store/taskLedger.ts');
const { mailOptions, mailChosen } = loadTs('src/shared/mailChoices.ts');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

const NOW = Date.parse('2026-12-09T12:00:00Z');
const EMPTY = () => ({ pinned: [], archived: [], snoozed: [] });
const card = (id, qa) => ({ id, title: id, status: 'blocked', dependsOn: [], priority: 0, createdAt: '2026-12-09T11:00:00Z', humanQA: qa });

test('an ask marked approval: true is an Inbox approval; any other ask stays a question', () => {
  const tasks = parseTasks({ tasks: [
    card('t1', [{ q: '**Deploy to production?**', askedAt: '2026-12-09T11:50:00Z', approval: true }]),
    card('t2', [{ q: 'Which DB?', askedAt: '2026-12-09T11:50:00Z' }]),
    card('t3', [{ q: 'Odd flag', askedAt: '2026-12-09T11:50:00Z', approval: 'yes' }])
  ] });
  const out = buildInbox({ tasks, agents: [], alerts: [] }, EMPTY(), NOW);
  const kind = Object.fromEntries(out.map((e) => [e.taskId, e.kind]));
  assert.deepEqual(kind, { t1: 'approval', t2: 'question', t3: 'question' });
});

test('parseTasks keeps approval only when it is true, so an answer write keeps it', () => {
  const [t] = parseTasks({ tasks: [card('t1', [{ q: 'a', approval: true }, { q: 'b', approval: 1 }, { q: 'c' }])] });
  assert.equal(t.humanQA[0].approval, true);
  assert.ok(!('approval' in t.humanQA[1]));
  assert.ok(!('approval' in t.humanQA[2]));
});

test('the approval row draws Approve and continue / No, and approving says go ahead', () => {
  const src = read('src/renderer/src/inbox/InboxItem.tsx');
  assert.match(src, /t\('inbox\.approveContinue'\)/);
  assert.match(src, /t\('inbox\.no'\)/);
  assert.match(src, /'Approved\. Go ahead and continue\.'/);
});

test('mail options are cleaned like ASK ME options; chosen is a clean index list', () => {
  assert.deepEqual(mailOptions(['Yes', { label: ' No ', detail: 'keep it' }, { label: '' }, 3]), [
    { label: 'Yes' }, { label: 'No', detail: 'keep it' }
  ]);
  assert.equal(mailOptions([]), undefined);
  assert.equal(mailOptions('Yes'), undefined);
  assert.equal(mailOptions(Array.from({ length: 12 }, (_, i) => `o${i}`)).length, 8);
  assert.deepEqual(mailChosen([2, 0, 2, -1, 1.5, 9, 'x']), [0, 2]);
  assert.equal(mailChosen([]), undefined);
  assert.equal(mailChosen('0'), undefined);
});

test('the router keeps valid options and chosen on a message, and nothing else', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-quick-choices-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { HiveManager } = loadTs('src/main/hive.ts');
  const hive = new HiveManager(() => home);
  const withOpts = hive.normalize({ to: 'human', subject: 's', body: 'b', options: ['Ship', { label: 'Hold', detail: 'until Monday' }] }, 'god');
  assert.deepEqual(withOpts.options, [{ label: 'Ship' }, { label: 'Hold', detail: 'until Monday' }]);
  const reply = hive.normalize({ to: 'god', subject: 'Re: s', body: 'Hold', chosen: [1] }, 'human');
  assert.deepEqual(reply.chosen, [1]);
  const plain = hive.normalize({ to: 'human', subject: 's', body: 'b', options: 'nope', chosen: ['x'] }, 'god');
  assert.ok(!('options' in plain));
  assert.ok(!('chosen' in plain));
});

test('mail to the human with choices is no Inbox item and no mail reply: the chat answers it', () => {
  // A source that still hands over mail (an older caller) adds nothing.
  const thread = { id: 'm1', from: 'god', subject: 'Pick one', body: 'b', at: NOW - 60000, options: ['Ship', 'Hold'] };
  assert.deepEqual(buildInbox({ tasks: [], agents: [], alerts: [], threads: [thread] }, EMPTY(), NOW), []);
  const item = read('src/renderer/src/inbox/InboxItem.tsx');
  assert.doesNotMatch(item, /data-mail-choices/);
  assert.doesNotMatch(item, /hiveSend\(/, 'a choice is not sent back as mail');
});

test('the manager is told: rule 8 and PROTOCOL.md document approval and the choices block, not mail options', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-quick-choices-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { HiveManager } = loadTs('src/main/hive.ts');
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  const p = hive.injectedPrompt({ id: 'god', name: 'M', provider: 'claude', cwd: home, isGod: true }, path.join(root, 'agents', 'god'), root, false, false);
  assert.match(p, /"approval": true/);
  assert.match(p, /Approve and continue \/ No/);
  assert.doesNotMatch(p, /Mail to "human" may carry the same "options"/);
  assert.match(p, /put the options LAST as a fenced block/);
  const { PROTOCOL_MD } = loadTs('src/main/hive/docs.ts');
  assert.match(PROTOCOL_MD, /"approval": true/);
  assert.doesNotMatch(PROTOCOL_MD, /Mail to `"human"` may carry quick choices/);
  assert.match(PROTOCOL_MD, /put the options LAST as a fenced block/);
});
