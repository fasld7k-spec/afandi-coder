'use strict';

// The chat pane shows the agent's transcript as the true text. Claude Code's
// terminal paints Arabic reversed and drops spaces; the JSONL must come
// through here unchanged, code point for code point.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { normalizeClaude, normalizeCodex } = loadTs('src/main/historyNormalize.ts');
const { HISTORY_TEXT_MAX, HISTORY_TOOL_MAX, HISTORY_REPLY_MAX } = loadTs('src/shared/history.ts');

// Shadda and tanween, a space before each word with tashkeel, LTR paths mixed in.
const ARABIC = 'تمّ تعديلُ الملفِّ src/main/index.ts بنجاحٍ، وأضفتُ اختباراً جديداً في test/a.test.cjs.\n- بندٌ أوّل\n- بندٌ ثانٍ';

const claudeAssistant = (content, extra = {}) => ({
  type: 'assistant', timestamp: '2026-12-08T10:00:00Z', message: { role: 'assistant', content }, ...extra
});
const claudeUser = (content, extra = {}) => ({
  type: 'user', timestamp: '2026-12-08T10:00:00Z', message: { role: 'user', content }, ...extra
});

test('a Claude Arabic reply comes through exactly as written', () => {
  const items = normalizeClaude(claudeAssistant([{ type: 'text', text: ARABIC }]), 0);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'assistant');
  assert.equal(items[0].text, ARABIC);
  assert.deepEqual([...items[0].text].map((c) => c.codePointAt(0)), [...ARABIC].map((c) => c.codePointAt(0)));
  // No presentation forms crept in.
  assert.doesNotMatch(items[0].text, /[ﭐ-﷿ﹰ-﻿]/);
  assert.equal(items[0].truncated, undefined);
});

test('system reminders are stripped from user text', () => {
  const items = normalizeClaude(claudeUser('سؤالي هنا<system-reminder>hidden context</system-reminder>'), 0);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'user');
  assert.equal(items[0].text, 'سؤالي هنا');
});

test('thinking, tool output and sidechain turns give no items', () => {
  assert.deepEqual(normalizeClaude(claudeAssistant([{ type: 'thinking', thinking: 'secret' }]), 0), []);
  assert.deepEqual(normalizeClaude(claudeUser([{ type: 'tool_result', content: 'output' }]), 0), []);
  assert.deepEqual(normalizeClaude(claudeAssistant([{ type: 'text', text: 'hi' }], { isSidechain: true }), 0), []);
});

test('a long reply is kept whole; a long prompt is cut', () => {
  assert.ok(HISTORY_REPLY_MAX > HISTORY_TEXT_MAX);
  const reply = 'ب'.repeat(10000);
  const [r] = normalizeClaude(claudeAssistant([{ type: 'text', text: reply }]), 0);
  assert.equal(r.text, reply);
  assert.equal(r.truncated, undefined);

  const prompt = 'a'.repeat(5000);
  const [u] = normalizeClaude(claudeUser(prompt), 0);
  assert.equal(u.truncated, true);
  assert.ok(u.text.length <= HISTORY_TEXT_MAX + 2);
});

test('a reply past the reply cap is cut and marked', () => {
  const [r] = normalizeClaude(claudeAssistant([{ type: 'text', text: 'x'.repeat(HISTORY_REPLY_MAX + 100) }]), 0);
  assert.equal(r.truncated, true);
  assert.ok(r.text.length <= HISTORY_REPLY_MAX + 2);
});

test('a tool call is one line, capped', () => {
  const items = normalizeClaude(claudeAssistant([{ type: 'tool_use', name: 'Bash', input: { command: 'echo ' + 'z'.repeat(1000) } }]), 0);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'tool');
  assert.ok(items[0].text.length <= HISTORY_TOOL_MAX);
  assert.doesNotMatch(items[0].text, /\n/);
});

test('a Codex Arabic agent message comes through exactly as written', () => {
  const items = normalizeCodex({
    type: 'event_msg', timestamp: '2026-12-08T10:00:00Z', payload: { type: 'agent_message', message: ARABIC }
  }, 0);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'assistant');
  assert.equal(items[0].text, ARABIC);
});

// Claude Code types this into the session when a background Bash command ends. No person wrote it.
const TASK_NOTE = [
  '<task-notification>',
  '<task-id>bv3cn3gje</task-id>',
  '<tool-use-id>toolu_01TNgQLQjgF5N7kCcikXENBU</tool-use-id>',
  '<output-file>C:\\Users\\x\\tasks\\bv3cn3gje.output</output-file>',
  '<status>completed</status>',
  '<summary>Background command "ssh -o BatchMode=yes srv \\"powershell -File C:\\work\\tmp\\t.ps1\\"" completed (exit code 0)</summary>',
  '</task-notification>',
  'Read the output file to retrieve the result: C:\\Users\\x\\tasks\\bv3cn3gje.output'
].join('\n');

test('a background task notification is a system line with its summary, never the user\'s words', () => {
  const items = normalizeClaude(claudeUser(TASK_NOTE), 0);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'system');
  assert.match(items[0].text, /^Background command "ssh/);
  assert.match(items[0].text, /completed \(exit code 0\)$/);
  // In a text block too, and with no summary.
  const bare = normalizeClaude(claudeUser([{ type: 'text', text: '<task-notification>\n<status>failed</status>\n</task-notification>' }]), 0);
  assert.equal(bare.length, 1);
  assert.equal(bare[0].kind, 'system');
  assert.equal(bare[0].text, 'Background task finished');
});
