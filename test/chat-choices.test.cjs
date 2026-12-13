'use strict';

// The chat's tap-to-answer choices (src/shared/chatChoices.ts): a ```choices
// block at the end of an agent's reply becomes buttons, and the owner's next
// words say which one he picked. Also the new entry kinds' unread and which
// engines have a transcript the chat can read.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const c = loadTs('src/shared/chatChoices.ts');
const log = loadTs('src/shared/chatLog.ts');
const history = loadTs('src/shared/history.ts');

const FENCE = '```';

test('the caps', () => {
  assert.equal(c.CHOICES_MAX, 8);
  assert.equal(log.CHAT_TEXT_MAX, 20_000);
});

test('a block at the end becomes choices and leaves the body', () => {
  const got = c.splitChoices(`Ready.\n\n${FENCE}choices\n*Approve and continue | Copies to D:\\x\nHold\n${FENCE}\n`);
  assert.equal(got.body, 'Ready.');
  assert.deepEqual(got.choices, [
    { label: 'Approve and continue', detail: 'Copies to D:\\x', recommended: true },
    { label: 'Hold' }
  ]);
});

test('text after the block keeps it as text', () => {
  const text = `${FENCE}choices\nA\n${FENCE}\nmore`;
  assert.deepEqual(c.splitChoices(text), { body: text, choices: null });
});

test('only the last of two blocks counts', () => {
  const first = `${FENCE}choices\nA\nB\n${FENCE}`;
  const got = c.splitChoices(`Pick one.\n${first}\nOr rather:\n${FENCE}choices\nC\n\nD | the other\n${FENCE}  \n`);
  assert.equal(got.body, `Pick one.\n${first}\nOr rather:`);
  assert.deepEqual(got.choices, [{ label: 'C' }, { label: 'D', detail: 'the other' }]);
});

test('nine options keep eight', () => {
  const lines = Array.from({ length: 9 }, (_, i) => `Option ${i + 1}`).join('\n');
  const got = c.splitChoices(`Which?\n${FENCE}choices\n${lines}\n${FENCE}`);
  assert.equal(got.body, 'Which?');
  assert.equal(got.choices.length, 8);
  assert.equal(got.choices[7].label, 'Option 8');
});

test('an empty block is text', () => {
  const text = `Nothing to pick.\n${FENCE}choices\n\n   \n${FENCE}\n`;
  assert.deepEqual(c.splitChoices(text), { body: text, choices: null });
  const stars = `x\n${FENCE}choices\n*\n | only detail\n${FENCE}`;
  assert.deepEqual(c.splitChoices(stars), { body: stars, choices: null });
});

test('text with no block has no choices', () => {
  assert.deepEqual(c.splitChoices('just words'), { body: 'just words', choices: null });
});

test('choiceText: the label, with its detail in brackets', () => {
  assert.equal(c.choiceText({ label: 'Hold' }), 'Hold');
  assert.equal(c.choiceText({ label: 'Approve and continue', detail: 'Copies to D:\\x', recommended: true }),
    'Approve and continue (Copies to D:\\x)');
});

test('pickedChoice: the owner\'s next words name an option, else null', () => {
  const choices = [
    { label: 'Approve and continue', detail: 'Copies to D:\\x', recommended: true },
    { label: 'Hold' }
  ];
  assert.equal(c.pickedChoice(choices, 'Hold'), 1);
  assert.equal(c.pickedChoice(choices, '  Hold \n'), 1);
  assert.equal(c.pickedChoice(choices, 'Approve and continue (Copies to D:\\x)'), 0);
  assert.equal(c.pickedChoice(choices, 'Approve and continue'), 0);
  assert.equal(c.pickedChoice(choices, 'hold on, one question'), null);
  assert.equal(c.pickedChoice(choices, undefined), null);
});

test('unreadCount counts a reply and a mail after lastRead', () => {
  const entries = [
    { kind: 'owner', id: 'o', at: 5, text: 'hi' },
    { kind: 'reply', id: 'r0', at: 9, text: 'old', sendId: 's0' },
    { kind: 'reply', id: 'r', at: 20, text: 'done', sendId: 's1' },
    { kind: 'mail', id: 'm', at: 30, text: 'body', subject: 'Approve?', mailId: 'x1' },
    { kind: 'system', id: 'y', at: 40, what: 'background-done' }
  ];
  assert.equal(log.unreadCount(entries, 10), 2);
});

test('hasTranscript: the engines whose transcript the chat reads', () => {
  assert.equal(history.hasTranscript('claude'), true);
  assert.equal(history.hasTranscript('codex'), true);
  assert.equal(history.hasTranscript('antigravity'), true);
  assert.equal(history.hasTranscript('gemini'), false);
  assert.equal(history.hasTranscript(undefined), true);
});
