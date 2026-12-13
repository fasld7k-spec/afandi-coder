'use strict';

// The chat pane's rows (src/renderer/src/components/chatModel.ts): tool runs
// grouped before the virtual window, with stable keys; long and app prompts.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const m = loadTs('src/renderer/src/components/chatModel.ts');

let n = 0;
const item = (kind, text, at = null) => ({ id: `${(n += 1)}.0`, kind, text, at, offset: n });

test('consecutive tool items fold into one row keyed by the first item', () => {
  const items = [
    item('user', 'fix it'),
    item('tool', 'Bash: npm test'), item('tool', 'Edit: a.ts'), item('tool', 'Bash: npm test'),
    item('assistant', 'done'),
    item('tool', 'Read: b.ts')
  ];
  const rows = m.groupChatRows(items);
  assert.deepEqual(rows.map((r) => r.kind), ['item', 'tools', 'item', 'tools']);
  assert.equal(rows[1].id, items[1].id);
  assert.equal(rows[1].items.length, 3);
  assert.equal(rows[3].items.length, 1);
});

test('a group that grows at its end keeps its key', () => {
  const a = [item('assistant', 'x'), item('tool', 'Bash: a')];
  const before = m.groupChatRows(a);
  const after = m.groupChatRows([...a, item('tool', 'Edit: b'), item('tool', 'Read: c')]);
  assert.equal(after[1].id, before[1].id);
  assert.equal(after[1].items.length, 3);
});

test('rowIndexOfItem finds a group by any of its items', () => {
  const items = [item('user', 'u'), item('tool', 'Bash: a'), item('tool', 'Bash: b')];
  const rows = m.groupChatRows(items);
  assert.equal(m.rowIndexOfItem(rows, items[2].id), 1);
  assert.equal(m.rowIndexOfItem(rows, items[0].id), 0);
  assert.equal(m.rowIndexOfItem(rows, 'nope'), -1);
});

test('the History tab keeps one row per item', () => {
  const items = [item('tool', 'Bash: a'), item('tool', 'Bash: b')];
  assert.deepEqual(m.singleRows(items).map((r) => r.id), items.map((i) => i.id));
});

test('tool names: distinct, in order, at most three', () => {
  assert.equal(m.toolName('Bash: npm test'), 'Bash');
  assert.equal(m.toolName('web search: x'), 'web search');
  assert.equal(m.toolName('Read'), 'Read');
  const items = ['Bash: a', 'Edit: b', 'Bash: c', 'Read: d', 'Grep: e'].map((t) => item('tool', t));
  assert.deepEqual(m.toolNames(items), { names: ['Bash', 'Edit', 'Read'], more: true });
  assert.deepEqual(m.toolNames(items.slice(0, 3)), { names: ['Bash', 'Edit'], more: false });
});

test('long prompts fold past twelve lines or a long unbroken text', () => {
  assert.equal(m.isLongPrompt('a\n'.repeat(12).trimEnd()), false);
  assert.equal(m.isLongPrompt('a\n'.repeat(13).trimEnd()), true);
  assert.equal(m.isLongPrompt('x'.repeat(m.PROMPT_CHARS + 1)), true);
  assert.equal(m.isLongPrompt('short'), false);
});

test('the app\'s own wakes and roster are told apart from the person', () => {
  assert.equal(m.isAppPrompt('You have new hive inbox message(s): 2, printed below.\n\n[1 of 2]'), true);
  assert.equal(m.isAppPrompt('Standing goal: ship it\n\nYou have new hive inbox message(s): 1, printed below.'), true);
  assert.equal(m.isAppPrompt('[LIVE ROSTER — auto-injected] a, b'), true);
  assert.equal(m.isAppPrompt('please read my inbox'), false);
  assert.equal(m.firstLine('\n  first line  \nsecond'), 'first line');
  assert.equal(m.firstLine('x'.repeat(200), 10).length, 10);
});

test('the chat clock is HH:MM, empty without a timestamp', () => {
  assert.match(m.clockHM(Date.UTC(2026, 0, 1, 12, 5)), /^\d{2}:\d{2}$/);
  assert.equal(m.clockHM(null), '');
  assert.equal(m.clockHM(Number.NaN), '');
});
