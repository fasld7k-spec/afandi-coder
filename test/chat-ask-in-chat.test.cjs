'use strict';

// Task 8 of the chat channel: open ASK ME questions in the chat (askInChat.ts,
// pure), where a steered reply and a long reply sit (chatViewModel), and the
// chat UI's wiring (source checks): full replies, choices as buttons, mail and
// reply bubbles, ASK ME bubbles, the new strings in 11 locales.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const ask = loadTs('src/renderer/src/views/chat/askInChat.ts');
const vm = loadTs('src/renderer/src/views/chat/chatViewModel.ts');

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const roster = {
  godId: 'god',
  agents: { god: { name: 'Sayed' }, w1: { name: 'Pam' }, w2: { name: 'Jim', archived: true } }
};

test('asksForAgent: a worker\'s open ask shows in the worker\'s chat and in the manager\'s', () => {
  const q = { q: 'Ship it?', askedAt: iso(NOW - 3600_000), from: 'w1' };
  const tasks = [{ id: 'HAG-3', title: 'Deploy', status: 'blocked', humanQA: [q] }];
  const mine = ask.asksForAgent(tasks, 'w1', 'god', roster, NOW);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].task, tasks[0]);
  assert.equal(mine[0].open, q, 'the stored entry, by identity');
  assert.equal(mine[0].at, NOW - 3600_000);
  assert.equal(ask.asksForAgent(tasks, 'god', 'god', roster, NOW).length, 1, 'and the manager\'s');
  assert.equal(ask.asksForAgent(tasks, 'w9', 'god', roster, NOW).length, 0, 'nobody else\'s');
});

test('asksForAgent: the card\'s assignee owns an ask with no `from`; a name works as well as an id', () => {
  const tasks = [
    { id: 'A-1', title: 'a', status: 'doing', assignee: 'w1', humanQA: [{ q: 'one?' }] },
    { id: 'A-2', title: 'b', status: 'doing', humanQA: [{ q: 'two?', from: 'Pam' }] }
  ];
  assert.deepEqual(ask.asksForAgent(tasks, 'w1', 'god', roster, NOW).map((x) => x.task.id), ['A-1', 'A-2']);
});

test('asksForAgent: the manager\'s own ask shows once, in his chat only', () => {
  const tasks = [{ id: 'G-1', title: 'g', status: 'blocked', humanQA: [{ q: 'Budget?', from: 'god', askedAt: iso(NOW - 1000) }] }];
  assert.equal(ask.asksForAgent(tasks, 'god', 'god', roster, NOW).length, 1);
  assert.equal(ask.asksForAgent(tasks, 'w1', 'god', roster, NOW).length, 0);
  // A floor-wide ask (no asker at all) is his too.
  const wide = [{ id: 'G-2', title: 'g', status: 'blocked', humanQA: [{ q: 'Anyone?' }] }];
  assert.equal(ask.asksForAgent(wide, 'god', 'god', roster, NOW).length, 1);
  // An ask whose agent is archived goes to the manager (answerRecipient).
  const gone = [{ id: 'G-3', title: 'g', status: 'blocked', humanQA: [{ q: 'Jim?', from: 'w2' }] }];
  assert.equal(ask.asksForAgent(gone, 'w2', 'god', roster, NOW).length, 0);
  assert.equal(ask.asksForAgent(gone, 'god', 'god', roster, NOW).length, 1);
  // The roster unread: every ask is the manager's, as answerRecipient sends it.
  const q = [{ id: 'G-4', title: 'g', status: 'blocked', humanQA: [{ q: 'x', from: 'w1' }] }];
  assert.equal(ask.asksForAgent(q, 'w1', 'god', null, NOW).length, 0);
  assert.equal(ask.asksForAgent(q, 'god', 'god', null, NOW).length, 1);
});

test('asksForAgent: answered and dismissed entries of the last 7 days stay; older ones are gone', () => {
  const recent = { q: 'old?', a: 'Yes', askedAt: iso(NOW - 2 * DAY), answeredAt: iso(NOW - 2 * DAY), from: 'w1' };
  const old = { q: 'older?', a: 'No', askedAt: iso(NOW - 9 * DAY), answeredAt: iso(NOW - 8 * DAY), from: 'w1' };
  const dismissed = { q: 'drop?', askedAt: iso(NOW - DAY), dismissedAt: iso(NOW - DAY), from: 'w1' };
  const undated = { q: 'when?', a: 'never', from: 'w1' };
  const open = { q: 'now?', askedAt: iso(NOW - 60_000), from: 'w1' };
  const tasks = [{ id: 'H-1', title: 'h', status: 'blocked', humanQA: [old, recent, dismissed, undated, open] }];
  const shown = ask.asksForAgent(tasks, 'w1', 'god', roster, NOW).map((x) => x.open);
  assert.deepEqual(shown, [recent, dismissed, open]);
  // A done card has no open ask, but its recent answers still show.
  const done = [{ id: 'H-2', title: 'h', status: 'done', humanQA: [recent, { q: 'left?', from: 'w1' }] }];
  assert.deepEqual(ask.asksForAgent(done, 'w1', 'god', roster, NOW).map((x) => x.open), [recent]);
  // An older open entry the newer one replaced is not shown (openQuestion returns one per card).
  const twice = [{ id: 'H-3', title: 'h', status: 'blocked', humanQA: [{ q: 'first?', from: 'w1' }, { q: 'second?', from: 'w1' }] }];
  assert.deepEqual(ask.asksForAgent(twice, 'w1', 'god', roster, NOW).map((x) => x.open.q), ['second?']);
});

test('asksForAgent: askedAt missing or unreadable is at 0, after every dated ask', () => {
  const tasks = [
    { id: 'Z-1', title: 'z', status: 'blocked', humanQA: [{ q: 'no date', from: 'w1' }] },
    { id: 'Z-2', title: 'z', status: 'blocked', humanQA: [{ q: 'bad date', from: 'w1', askedAt: 'soon' }] },
    { id: 'Z-3', title: 'z', status: 'blocked', humanQA: [{ q: 'dated', from: 'w1', askedAt: iso(NOW - 5000) }] }
  ];
  const got = ask.asksForAgent(tasks, 'w1', 'god', roster, NOW);
  assert.deepEqual(got.map((x) => [x.open.q, x.at]), [['dated', NOW - 5000], ['no date', 0], ['bad date', 0]]);
});

test('withAsks: each ask sits before the first entry newer than it; undated ones at the bottom', () => {
  const e = (id, at) => ({ kind: 'owner', id, at, text: id });
  const a = (q, at) => ({ task: { id: q }, open: { q }, at });
  const rows = ask.withAsks([e('o1', 10), e('o2', 20), e('o3', 30)], [a('late', 25), a('none', 0), a('early', 5), a('tie', 20), a('after', 99)]);
  assert.deepEqual(rows.map((r) => (r.kind === 'entry' ? r.entry.id : `ask:${r.ask.open.q}`)),
    ['ask:early', 'o1', 'o2', 'ask:tie', 'ask:late', 'o3', 'ask:after', 'ask:none']);
  assert.deepEqual(ask.withAsks([e('o1', 10)], []).map((r) => r.kind), ['entry']);
});

test('askOutcome: gone keeps what he typed and says it was not sent (Review Focus 5)', () => {
  assert.deepEqual(ask.askOutcome('sent', 'Yes'), { clear: true, notSent: undefined });
  assert.deepEqual(ask.askOutcome('gone', 'Ship B'), { clear: true, notSent: { why: 'gone', kept: 'Ship B' } });
  // failed: the box keeps it, to try again.
  assert.deepEqual(ask.askOutcome('failed', 'Ship B'), { clear: false, notSent: { why: 'failed' } });
  assert.deepEqual(ask.askOutcome('failed', 'x', { why: 'failed', on: 'q' }), { clear: false, notSent: { why: 'failed', on: 'q' } });
});

test('placeReplies: a steered reply is drawn right after the owner\'s bubble it answers', () => {
  const owner = (id, sendId, at) => ({ kind: 'owner', id, at, text: id, ...(sendId ? { sendId } : {}) });
  const reply = (id, sendId, at) => ({ kind: 'reply', id, at, text: id, sendId });
  const finish = (id, at) => ({ kind: 'finish', id, at, words: id, tools: { edits: 0, commands: 0, reads: 0, other: 0 } });
  const entries = [owner('o1', 's1', 1), owner('o2', 's2', 5), finish('f', 9), reply('r1', 's1', 9), reply('r2', 's2', 9), reply('r0', 'gone', 9)];
  assert.deepEqual(vm.placeReplies(entries).map((x) => x.id), ['o1', 'r1', 'o2', 'r2', 'f', 'r0']);
  // Two replies to one send keep their order.
  const two = [owner('o', 's', 1), finish('f', 3), reply('a', 's', 3), reply('b', 's', 4)];
  assert.deepEqual(vm.placeReplies(two).map((x) => x.id), ['o', 'a', 'b', 'f']);
  const plain = [owner('o', undefined, 1), finish('f', 2)];
  assert.deepEqual(vm.placeReplies(plain), plain);
});

test('nextOwnerText: the owner\'s first words after each bubble, in drawing order', () => {
  const owner = (id, text) => ({ kind: 'owner', id, at: 1, text });
  const finish = (id) => ({ kind: 'finish', id, at: 1, words: id, tools: { edits: 0, commands: 0, reads: 0, other: 0 } });
  const later = vm.nextOwnerText([finish('f1'), owner('o1', 'Hold'), finish('f2'), owner('o2', 'Go'), finish('f3')]);
  assert.equal(later.get('f1'), 'Hold');
  assert.equal(later.get('f2'), 'Go');
  assert.equal(later.has('f3'), false, 'nothing after the last one');
});

test('carriedFinishes: a finish with no text right after a steered reply does not repeat its words', () => {
  const tools = { edits: 0, commands: 0, reads: 0, other: 0 };
  const entries = [
    { kind: 'owner', id: 'o', at: 1, text: 'hi', sendId: 's' },
    { kind: 'reply', id: 'r', at: 2, text: 'Done.', sendId: 's' },
    { kind: 'finish', id: 'carried', at: 2, words: 'Done.', tools },
    { kind: 'finish', id: 'old', at: 3, words: 'An old finish', tools },
    { kind: 'reply', id: 'r2', at: 4, text: 'Yes', sendId: 's2' },
    { kind: 'finish', id: 'own', at: 4, words: 'More', text: 'More', tools }
  ];
  assert.deepEqual([...vm.carriedFinishes(entries)], ['carried']);
});

test('foldsLong: past about 18 lines a reply folds', () => {
  assert.equal(vm.FOLD_LINES, 18);
  assert.equal(vm.foldsLong(Array.from({ length: 18 }, (_, i) => `line ${i}`).join('\n')), false);
  assert.equal(vm.foldsLong(Array.from({ length: 19 }, (_, i) => `line ${i}`).join('\n')), true);
  assert.equal(vm.foldsLong('word '.repeat(500)), true, 'one long paragraph is many lines too');
  assert.equal(vm.foldsLong('short'), false);
});

test('noTurnsNote counts a steered reply and a mail as the agent\'s turns', () => {
  const owner = { kind: 'owner', id: 'o', at: 1, text: 'hi' };
  assert.equal(vm.noTurnsNote([owner, { kind: 'reply', id: 'r', at: 2, text: 'ok', sendId: 's' }], false), false);
  assert.equal(vm.noTurnsNote([owner, { kind: 'mail', id: 'm', at: 2, text: 'ok', subject: 's', mailId: 'x' }], false), false);
});

test('the chat draws full replies, choices, replies, mail and ASK ME bubbles', () => {
  const bubbles = read('src/renderer/src/views/chat/ChatBubbles.tsx');
  assert.match(bubbles, /entry\.text \?\? \(carried \? '' : entry\.words\)/, 'a finish draws its full reply, else its words');
  assert.match(bubbles, /splitChoices\(/);
  assert.match(bubbles, /sendToAgent\(agentId, choiceText\(/);
  assert.match(bubbles, /pickedChoice\(/);
  assert.match(bubbles, /export const ReplyBubble = memo\(/);
  assert.match(bubbles, /export const MailBubble = memo\(/);
  assert.match(bubbles, /chat\.view\.byMail/);
  assert.match(bubbles, /chat\.view\.readMore/);
  assert.match(bubbles, /chat\.view\.readLess/);
  assert.match(bubbles, /foldsLong\(/);
  assert.match(bubbles, /chat\.view\.inGroup/);
  const conv = read('src/renderer/src/views/chat/Conversation.tsx');
  assert.match(conv, /import \{[^}]*\basksForAgent\b[^}]*\} from '\.\/askInChat'/);
  assert.match(conv, /withAsks\(/);
  assert.match(conv, /placeReplies\(/);
  assert.match(conv, /carriedFinishes\(/);
  assert.match(conv, /useTaskLedger\(/);
  assert.match(conv, /<ReplyBubble /);
  assert.match(conv, /<MailBubble /);
  assert.match(conv, /<AskBubble /);
  assert.match(conv, /groupName\?: \(id: string\) => string \| undefined/);
  const choices = read('src/renderer/src/views/chat/ChoiceButtons.tsx');
  assert.match(choices, /export const ChoiceButtons = memo\(/);
  assert.match(choices, /disabled=\{disabled\}/);
  const bubble = read('src/renderer/src/views/chat/AskBubble.tsx');
  assert.match(bubble, /answerOpenQuestion\(/);
  assert.match(bubble, /declineOpenQuestion\(/);
  // Visual check 13: a choice question answers as the inbox row does, take the recommended one, and has no Decline;
  // Decline stays for a free answer only.
  assert.match(bubble, /\{hasOptions \? \(\s*recommended !== null && \(\s*<button[^>]*data-take-recommended="true"[^>]*onClick=\{takeRecommended\}>\{tf\('inbox\.takeRecommended'\)\}<\/button>/);
  assert.match(bubble, /\) : \(\s*<button[^>]*onClick=\{decline\}>\{t\('chat\.ask\.decline'\)\}<\/button>\s*\)\}/);
  assert.match(bubble, /answer\(composeAnswer\(shown\.options, \[recommended\], ask\.note\) \?\? shown\.options\[recommended\]\.label, \[recommended\]\)/);
  assert.match(bubble, /askOutcome\(/, 'gone keeps the typed answer (askOutcome)');
  assert.match(bubble, /<AskNotSentRow /, 'and says it was not sent, as the board does');
  assert.match(bubble, /approval/);
  assert.match(bubble, /window\.cth\.hiveRegistry\(/);
  assert.match(read('src/renderer/src/views/chat/chat.css'), /\.mc-wa-choice\b/);
});

const KEYS = {
  'chat.view.readMore': [],
  'chat.view.readLess': [],
  'chat.view.byMail': [],
  'chat.view.inGroup': ['name'],
  'chat.ask.tag': [],
  'chat.ask.placeholder': [],
  'chat.ask.decline': [],
  'chat.ask.approve': [],
  'chat.ask.no': [],
  'chat.ask.dismissed': [],
  'chat.ask.openCard': []
};

test('the new chat strings are in all 11 locales, placeholders kept', () => {
  const dir = path.join(root, 'src/renderer/src/i18n/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  for (const f of files) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const [key, vars] of Object.entries(KEYS)) {
      const v = key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), data);
      assert.equal(typeof v, 'string', `${f}: ${key}`);
      assert.ok(v.trim(), `${f}: ${key} is not empty`);
      for (const name of vars) assert.ok(v.includes(`{{${name}}}`), `${f}: ${key} keeps {{${name}}}`);
    }
  }
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json'));
  assert.equal(ar.chat.view.readMore, 'اقرا الباقي');
  assert.equal(ar.chat.view.readLess, 'أقل');
  assert.equal(ar.chat.view.byMail, 'بالميل');
  assert.equal(ar.chat.view.inGroup, 'في جروب {{name}}');
});
