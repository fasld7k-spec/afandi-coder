'use strict';

// The chat view's shared model (src/shared/chatLog.ts): where a turn came
// from, the facts of its tool runs, the agent's own words, unread and the
// order of the contact list. Pure; the main-process recorder and the renderer
// view build on these.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const m = loadTs('src/shared/chatLog.ts');
const { inboxNudgeText } = loadTs('src/shared/hiveNudge.ts');
const { terminalWorkOrderPrompt } = loadTs('src/shared/terminalWorkOrder.ts');

const none = { person: false, mail: [] };
const wake = (mail) => inboxNudgeText(mail.map((x, i) => ({ id: `m${i}`, body: 'b', ...x })), 'C:/a/inbox');

test('the caps', () => {
  assert.equal(m.CHAT_FINISH_MAX, 280);
  assert.equal(m.CHAT_LOG_CAP, 2000);
});

test('classifyTyped: a person\'s send is the owner\'s, whatever it says', () => {
  assert.deepEqual(m.classifyTyped('fix the login page', { person: true, mail: [] }), { kind: 'owner' });
  assert.deepEqual(m.classifyTyped('Start on HMO-3: x', { person: true, mail: [] }), { kind: 'owner' });
});

test('classifyTyped: a seed naming a ticket is a card', () => {
  assert.deepEqual(
    m.classifyTyped('Start on HMO-3: Pricing page copy\nRead the brief first.', none),
    { kind: 'card', ticket: 'HMO-3', title: 'Pricing page copy' }
  );
});

test('classifyTyped: a work order names its sender and subject', () => {
  const text = terminalWorkOrderPrompt({ id: 'm1', from: 'god', subject: 'Login page', act: 'request', requiresReply: true, createdAt: 'x', body: 'b' });
  assert.deepEqual(m.classifyTyped(text, none), { kind: 'order', from: 'god', subject: 'Login page' });
});

test('classifyTyped: a wake takes sender and subject from the mail it carried, +N for the rest', () => {
  const one = [{ from: 'mona', subject: 'API' }];
  assert.deepEqual(m.classifyTyped(wake(one), { person: false, mail: one }), { kind: 'mail', from: 'mona', subject: 'API' });
  const two = [{ from: 'mona', subject: 'API' }, { from: 'sam', subject: 'DB' }];
  assert.deepEqual(m.classifyTyped(wake(two), { person: false, mail: two }), { kind: 'mail', from: 'mona', subject: 'API (+1)' });
  // Never parsed from the wake text: the mail passed in is what counts.
  assert.deepEqual(m.classifyTyped(wake(one), { person: false, mail: [{ from: 'sam', subject: 'DB' }] }), { kind: 'mail', from: 'sam', subject: 'DB' });
});

test('classifyTyped: a wake carrying the person\'s mail is the owner\'s', () => {
  const mail = [{ from: 'mona', subject: 'API' }, { from: 'human', subject: 'hi' }];
  assert.deepEqual(m.classifyTyped(wake(mail), { person: false, mail }), { kind: 'owner' });
});

test('classifyTyped: a wake carrying an opinion meeting\'s ask is a start message from the owner, not his bubble', () => {
  const ask = [{ from: 'human', subject: 'Meeting MT-4KQ2: Which cache should the website use?' }];
  assert.deepEqual(m.classifyTyped(wake(ask), { person: false, mail: ask }),
    { kind: 'mail', from: 'human', subject: 'Meeting MT-4KQ2: Which cache should the website use?' });
  // With an agent's mail too: the meeting ask names the start, +1 for the rest.
  const mixed = [{ from: 'mona', subject: 'API' }, { from: 'human', subject: 'Meeting MT-4KQ2: Cache? — vote' }];
  assert.deepEqual(m.classifyTyped(wake(mixed), { person: false, mail: mixed }),
    { kind: 'mail', from: 'human', subject: 'Meeting MT-4KQ2: Cache? — vote (+1)' });
  // The person's own mail beside it still makes the turn his.
  const own = [{ from: 'human', subject: 'Meeting MT-4KQ2: Cache?' }, { from: 'human', subject: 'hi' }];
  assert.deepEqual(m.classifyTyped(wake(own), { person: false, mail: own }), { kind: 'owner' });
  // A subject that only looks like one is the person's.
  const like = [{ from: 'human', subject: 'Meeting tomorrow' }];
  assert.deepEqual(m.classifyTyped(wake(like), { person: false, mail: like }), { kind: 'owner' });
});

test('classifyTyped: nothing to tell is quiet', () => {
  assert.deepEqual(m.classifyTyped('/compact', none), { kind: 'quiet' });
  assert.deepEqual(m.classifyTyped('[LIVE ROSTER 12:00] MD-4 andy working', none), { kind: 'quiet' });
  assert.deepEqual(m.classifyTyped('/remote-control god', none), { kind: 'quiet' });
  assert.deepEqual(m.classifyTyped(wake([{ from: 'mona', subject: 'MD-9' }]), none), { kind: 'quiet' });
  assert.deepEqual(m.classifyTyped('carry on', none), { kind: 'quiet' });
});

test('toolFacts counts edits, commands and reads by the tool name', () => {
  const items = ['Edit: a.ts', 'Write: b.ts', 'Bash: npm test', 'Read: c.ts', 'Grep: x', 'WebFetch: u']
    .map((text) => ({ kind: 'tool', text }));
  assert.deepEqual(m.toolFacts(items), { edits: 2, commands: 1, reads: 2, other: 1 });
  const more = ['apply_patch: x', 'MultiEdit: y', 'shell: ls', 'bash', 'notebookedit: n.ipynb']
    .map((text) => ({ kind: 'tool', text }));
  assert.deepEqual(m.toolFacts(more), { edits: 3, commands: 2, reads: 0, other: 0 });
  // Only tool items count.
  assert.deepEqual(m.toolFacts([{ kind: 'assistant', text: 'Edit: a.ts' }, { kind: 'user', text: 'Bash: x' }]), { edits: 0, commands: 0, reads: 0, other: 0 });
});

test('finishWords: the status line, else the first paragraph of the last reply, capped', () => {
  const reply = (text) => [{ kind: 'user', text: 'go' }, { kind: 'assistant', text: 'earlier' }, { kind: 'tool', text: 'Bash: x' }, { kind: 'assistant', text }];
  assert.equal(m.finishWords(reply('**Done** · HMO-1 · 3/3\n\nlong text')), 'Done · HMO-1 · 3/3');
  assert.equal(m.finishWords(reply('First para.\n\nSecond.')), 'First para.');
  const long = m.finishWords(reply('x'.repeat(400)));
  assert.equal(long.length, 280);
  assert.ok(long.endsWith('…'));
  assert.equal(m.finishWords(reply('y'.repeat(280))), 'y'.repeat(280));
  assert.equal(m.finishWords([{ kind: 'user', text: 'go' }, { kind: 'tool', text: 'Bash: x' }]), '');
  assert.equal(m.finishWords([]), '');
});

test('unreadCount: start and finish messages newer than the last read', () => {
  const entries = [
    { kind: 'owner', id: 'a', at: 10, text: 'hi' },
    { kind: 'start', id: 'b', at: 20, origin: { kind: 'card', ticket: 'HMO-1', title: 't' } },
    { kind: 'finish', id: 'c', at: 30, words: 'done', tools: { edits: 0, commands: 0, reads: 0, other: 0 } },
    { kind: 'system', id: 'd', at: 40, what: 'compacted' }
  ];
  assert.equal(m.unreadCount(entries, 15), 2);
  assert.equal(m.unreadCount(entries, 30), 0);
  assert.equal(m.unreadCount([], 0), 0);
});

test('orderContacts: god first, then newest, then by id', () => {
  const rows = [
    { id: 'zed', lastAt: 50 },
    { id: 'andy', lastAt: 99 },
    { id: 'god', isGod: true, lastAt: 1 },
    { id: 'bea', lastAt: 50 }
  ];
  const out = m.orderContacts(rows);
  assert.deepEqual(out.map((r) => r.id), ['god', 'andy', 'bea', 'zed']);
  assert.equal(rows[0].id, 'zed', 'the input is not reordered');
});

test('classifyTyped: a work order quoting a wake is still an order (the head is checked first)', () => {
  const quoted = wake([{ from: 'mona', subject: 'API' }]);
  const text = `WORK ORDER FROM HIVE\nFrom: god\nSubject: Answer the mail\n\nThe wake you missed:\n\n${quoted}`;
  assert.deepEqual(m.classifyTyped(text, { person: false, mail: [{ from: 'mona', subject: 'API' }] }),
    { kind: 'order', from: 'god', subject: 'Answer the mail' });
});

test('classifyTyped: the app\'s recovery re-prompt and an interrupt line are quiet, never a card', () => {
  assert.deepEqual(m.classifyTyped('[recover] You have been quiet for 12m on card HMO-3 "Pricing". Continue it now.', none), { kind: 'quiet' });
  assert.deepEqual(m.classifyTyped('[Request interrupted by user]', none), { kind: 'quiet' });
});

test('isAppPrompt lives in shared: the wake and the roster; appTyped adds recovery and interrupt lines', () => {
  assert.equal(m.isAppPrompt('You have new hive inbox message(s): 2, printed below.\n\n[1 of 2]'), true);
  assert.equal(m.isAppPrompt('Standing goal: ship it\n\nYou have new hive inbox message(s): 1, printed below.'), true);
  assert.equal(m.isAppPrompt('[LIVE ROSTER — auto-injected] a, b'), true);
  assert.equal(m.isAppPrompt('please read my inbox'), false);
  assert.equal(m.looksAppTyped('[recover] Your last step was stopped because nothing moved.'), true);
  assert.equal(m.looksAppTyped('  [Request interrupted by user for tool use]'), true);
  assert.equal(m.looksAppTyped('[LIVE ROSTER 12:00] MD-4 andy working'), true);
  assert.equal(m.looksAppTyped(wake([{ from: 'mona', subject: 'API' }])), true);
  assert.equal(m.looksAppTyped('WORK ORDER FROM HIVE\nFrom: god\nSubject: x\n\nbody'), true);
  assert.equal(m.looksAppTyped('what are you doing?'), false);
  assert.equal(m.isInterruptLine('[Request interrupted by user]'), true);
  assert.equal(m.isInterruptLine('please stop'), false);
  // The renderer's chat pane keeps importing it from chatModel.
  const chatModel = loadTs('src/renderer/src/components/chatModel.ts');
  assert.equal(chatModel.isAppPrompt('[LIVE ROSTER — auto-injected] a, b'), true);
});

test('R2: an agent\'s launch brief is the app\'s text: looksAppTyped, quiet, its head shared with the brief', () => {
  const { briefHeadLine, isAgentBrief } = loadTs('src/shared/agentBrief.ts');
  const brief = `${briefHeadLine('Pricing "temp" (2)', 'temp-HMO-3')}\nYour private workspace is C:/h/agents/temp-HMO-3.\n\nHIVE PROTOCOL, follow it every task:`;
  assert.equal(isAgentBrief(brief), true);
  assert.equal(isAgentBrief(`  ${brief}`), true, 'leading space from the transcript');
  assert.equal(m.looksAppTyped(brief), true);
  // A ticket-like id on its first line is not a card; a person's send stays the person's.
  assert.deepEqual(m.classifyTyped(brief, none), { kind: 'quiet' });
  assert.deepEqual(m.classifyTyped(brief, { person: true, mail: [] }), { kind: 'owner' });
  // A person's own words that mention it are not it.
  assert.equal(isAgentBrief('why does it say You are "Kevin" (kevin), an autonomous agent in a collaborating office of AI agents.'), false);
  assert.equal(m.looksAppTyped('You are "Kevin" (kevin). Please fix the login.'), false);
  // The brief builds its first line from the same function (main/hive/agentPrompt.ts).
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src/main/hive/agentPrompt.ts'), 'utf8');
  assert.match(src, /return \[\s*(?:\/\/[^\n]*\n\s*)?briefHeadLine\(meta\.name, meta\.id\),/);
});
