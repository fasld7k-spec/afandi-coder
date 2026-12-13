'use strict';

// General chat groups, the pure part (src/shared/chatGroups.ts): ids, the checks on a new group, the prompt each
// member gets (header, the others' replies to the previous group message, capped) and a group's replies in the logs.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  newGroupId, validGroup, groupPrompt, groupReplies, GROUP_NAME_MAX, DIGEST_EACH, DIGEST_TOTAL
} = loadTs('src/shared/chatGroups.ts');
const { GROUP_ID_RE } = loadTs('src/shared/chatLog.ts');

const base = { name: 'Team', to: 'Mona', others: ['Karim', 'Sara'], digest: [], text: 'hello all', mailFallback: false };

test('the caps are the spec\'s', () => {
  assert.equal(GROUP_NAME_MAX, 60);
  assert.equal(DIGEST_EACH, 600);
  assert.equal(DIGEST_TOTAL, 2400);
});

test('newGroupId: GR- and four of 0-9 A-Z, accepted by GROUP_ID_RE, whatever the random source gives', () => {
  for (const r of [0, 0.5, 0.999999, 1, Math.random(), Math.random()]) {
    const id = newGroupId(() => r);
    assert.match(id, /^GR-[0-9A-Z]{4}$/);
    assert.match(id, GROUP_ID_RE);
  }
  assert.equal(newGroupId(() => 0), 'GR-0000');
  assert.equal(newGroupId(() => 0.999999), 'GR-ZZZZ');
  // A source that goes out of range still gives a well formed id.
  assert.match(newGroupId(() => 7), GROUP_ID_RE);
  assert.match(newGroupId(() => -1), GROUP_ID_RE);
  assert.match(newGroupId(() => NaN), GROUP_ID_RE);
});

test('validGroup: a name of 1..60 characters and at least two different members', () => {
  assert.equal(validGroup('Team', ['a', 'b']), null);
  assert.equal(validGroup('', ['a', 'b']), 'chat.group.err.name');
  assert.equal(validGroup('   ', ['a', 'b']), 'chat.group.err.name');
  assert.equal(validGroup('x'.repeat(60), ['a', 'b']), null);
  assert.equal(validGroup('x'.repeat(61), ['a', 'b']), 'chat.group.err.name');
  assert.equal(validGroup('x', ['a']), 'chat.group.err.members');
  assert.equal(validGroup('x', []), 'chat.group.err.members');
  assert.equal(validGroup('x', ['a', 'a']), 'chat.group.err.members', 'one member twice is one member');
});

test('groupPrompt: the header, then the text; no digest when nothing to tell', () => {
  assert.equal(groupPrompt(base), '[Group "Team" · from the owner · also sent to: Karim, Sara]\nhello all');
});

test('groupPrompt: mailFallback adds the md-send line to the header', () => {
  assert.equal(
    groupPrompt({ ...base, mailFallback: true }).split('\n')[0],
    '[Group "Team" · from the owner · also sent to: Karim, Sara · answer with md-send --to human]'
  );
});

test('groupPrompt: the digest lists each other member\'s reply, or (no reply yet), then a blank line and the text', () => {
  const p = groupPrompt({ ...base, digest: [{ name: 'Karim', reply: 'done' }, { name: 'Sara', reply: null }] });
  assert.equal(p, [
    '[Group "Team" · from the owner · also sent to: Karim, Sara]',
    'What the others replied to my last group message:',
    '- Karim: done',
    '- Sara: (no reply yet)',
    '',
    'hello all'
  ].join('\n'));
});

test('groupPrompt: a 700-character reply is cut to 600 with «…»', () => {
  const p = groupPrompt({ ...base, digest: [{ name: 'Karim', reply: 'k'.repeat(700) }] });
  const line = p.split('\n').find((l) => l.startsWith('- Karim: '));
  const reply = line.slice('- Karim: '.length);
  assert.equal(reply.length, 600);
  assert.ok(reply.endsWith('…'));
  assert.equal(reply, 'k'.repeat(599) + '…');
});

test('groupPrompt: five 600-character replies stay within 2,400 in all, the oldest dropped first', () => {
  const names = ['A1', 'B2', 'C3', 'D4', 'E5'];
  const digest = names.map((name, i) => ({ name, reply: String(i).repeat(600) }));
  const p = groupPrompt({ ...base, others: names, digest });
  const lines = p.split('\n').filter((l) => l.startsWith('- '));
  assert.ok(lines.join('\n').length <= DIGEST_TOTAL, `digest is ${lines.join('\n').length} characters`);
  assert.ok(lines.length >= 1 && lines.length < 5);
  assert.ok(!p.includes('- A1: '), 'the oldest reply is the first one dropped');
  assert.ok(p.includes('- E5: '), 'the newest reply stays');
  // What stays is the newest run, in order.
  const kept = lines.map((l) => l.slice(2, 4));
  assert.deepEqual(kept, names.slice(names.length - kept.length));
  assert.ok(p.endsWith('\n\nhello all'));
});

test('groupPrompt: a member\'s own reply is never sent back to him; the function adds nothing about him', () => {
  const p = groupPrompt({ ...base, digest: [{ name: 'Karim', reply: 'ok' }] });
  assert.ok(!p.includes('Mona'), 'the addressee is not named anywhere');
  // Even when the caller slips him in, his own line and his name in the list are left out.
  const slipped = groupPrompt({ ...base, others: ['Karim', 'Mona'], digest: [{ name: 'Mona', reply: 'mine' }, { name: 'Karim', reply: 'ok' }] });
  assert.ok(!slipped.includes('Mona'));
  assert.ok(!slipped.includes('mine'));
});

test('groupReplies: the finish, reply and mail entries of this group, by time, across members', () => {
  const tools = { edits: 0, commands: 0, reads: 0, other: 0 };
  const logs = {
    mona: [
      { kind: 'owner', id: 'o1', at: 1, text: 'hi', groupId: 'GR-AAAA' },
      { kind: 'finish', id: 'f1', at: 30, words: 'w', tools, text: 'mona done', groupId: 'GR-AAAA', groupSendId: 's1' },
      { kind: 'finish', id: 'f2', at: 40, words: 'w', tools, text: 'other group', groupId: 'GR-BBBB', groupSendId: 's9' },
      { kind: 'finish', id: 'f3', at: 50, words: 'w', tools, text: 'own chat' }
    ],
    karim: [
      { kind: 'reply', id: 'r1', at: 20, text: 'karim steered', sendId: 'q1', groupId: 'GR-AAAA' },
      { kind: 'mail', id: 'm1', at: 35, text: 'by mail', subject: 's', mailId: 'x', groupId: 'GR-AAAA', groupSendId: 's1' },
      { kind: 'system', id: 'y1', at: 36, what: 'compacted' }
    ]
  };
  const got = groupReplies('GR-AAAA', logs);
  assert.deepEqual(got.map((r) => [r.agentId, r.entry.id]), [['karim', 'r1'], ['mona', 'f1'], ['karim', 'm1']]);
  assert.deepEqual(groupReplies('GR-CCCC', logs), []);
  assert.deepEqual(groupReplies('GR-AAAA', {}), []);
});
