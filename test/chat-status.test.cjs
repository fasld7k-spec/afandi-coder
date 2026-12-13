'use strict';

// The chat pane's status header (src/renderer/src/components/chatStatus.ts):
// the pill and its desk-light colour, the stage, the tool in plain words, and
// the bold status line agents open their updates with.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const m = loadTs('src/renderer/src/components/chatStatus.ts');
const glow = loadTs('src/renderer/src/scene/office/floorGlow.ts');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the pill takes the desk light colour', () => {
  const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
  assert.equal(m.statusColor('working'), hex(glow.LED_COLORS.working));
  assert.equal(m.statusColor('thinking'), hex(glow.LED_COLORS.working));
  assert.equal(m.statusColor('blocked'), hex(glow.LED_COLORS.blocked));
  assert.equal(m.statusColor('idle'), hex(glow.LED_COLORS.idle));
  assert.equal(m.statusColor('asleep'), hex(glow.LED_COLORS.idle));
  assert.ok(m.isLive('working') && m.isLive('thinking'));
  assert.ok(!m.isLive('blocked') && !m.isLive('idle'));
  // No waiting pill: agentHeaderStatus never gives it, so its colour, word and reason are gone too.
  assert.doesNotMatch(read('src/renderer/src/components/chatStatus.ts'), /'waiting'/);
  assert.doesNotMatch(read('src/renderer/src/components/ChatStatusHeader.tsx'), /'waiting'/);
  assert.doesNotMatch(read('src/renderer/src/views/chat/chatViewModel.ts'), /chat\.status\.waiting/);
});

test('tools in plain words', () => {
  assert.equal(m.toolWord('Edit'), 'edit');
  assert.equal(m.toolWord('Write'), 'edit');
  assert.equal(m.toolWord('apply_patch'), 'edit');
  assert.equal(m.toolWord('Bash'), 'command');
  assert.equal(m.toolWord('Grep'), 'search');
  assert.equal(m.toolWord('Glob'), 'search');
  assert.equal(m.toolWord('WebFetch'), 'web');
  assert.equal(m.toolWord('WebSearch'), 'web');
  assert.equal(m.toolWord('Read'), 'read');
  assert.equal(m.toolWord('TodoWrite'), 'plan');
  assert.equal(m.toolWord('update_plan'), 'plan');
  assert.equal(m.toolWord('MCP'), 'mcp');
  assert.equal(m.toolWord('mcp__github__x'), 'mcp');
  assert.equal(m.toolWord(undefined), null);
  assert.equal(m.toolWord('Unknown'), null);
});

test('stage: todo steps first, clamped; else the card and when it started', () => {
  assert.deepEqual(m.stageOf({ done: 2, total: 7 }, null), { kind: 'steps', step: 3, total: 7, allDone: false, pct: 29 });
  assert.deepEqual(m.stageOf({ done: 7, total: 7 }, null), { kind: 'steps', step: 7, total: 7, allDone: true, pct: 100 });
  assert.deepEqual(m.stageOf({ done: 9, total: 3 }, null), { kind: 'steps', step: 3, total: 3, allDone: true, pct: 100 });
  assert.equal(m.stageOf({ done: -1, total: 4 }, null).step, 1);
  const card = { status: 'doing', startedAt: '2026-12-09T10:00:00Z', updatedAt: '2026-12-09T11:00:00Z', createdAt: '2026-12-08T00:00:00Z' };
  assert.deepEqual(m.stageOf({ done: 0, total: 0 }, card), { kind: 'card', status: 'doing', since: Date.parse('2026-12-09T10:00:00Z') });
  assert.equal(m.stageOf(null, { status: 'todo', createdAt: '2026-12-08T00:00:00Z' }).since, Date.parse('2026-12-08T00:00:00Z'));
  assert.equal(m.stageOf(null, { status: 'todo', startedAt: 'nope' }).since, null);
  assert.equal(m.stageOf(null, null), null);
  assert.equal(m.stageOf(undefined, undefined), null);
});

test('status line: the bold stage and its parts become chips, the rest is the body', () => {
  const r = m.parseStatusLine('**Testing** · MD-12 Login page · 3/7\n\n### Done\n- wrote tests');
  assert.deepEqual(r, { stage: 'Testing', parts: ['MD-12 Login page', '3/7'], body: '### Done\n- wrote tests' });
  assert.deepEqual(m.parseStatusLine('\n**Blocked** · MD-3\nNeeds you').parts, ['MD-3']);
  // a bold heading alone is not a status line
  assert.equal(m.parseStatusLine('**Summary**\nAll good.'), null);
  assert.equal(m.parseStatusLine('Plain text · with dots'), null);
  assert.equal(m.parseStatusLine('**a** and **b** · c'), null);
  assert.equal(m.parseStatusLine(''), null);
});

test('the header is pinned in the chat pane and the chat shows the status line as chips', () => {
  const pane = read('src/renderer/src/components/ChatPane.tsx');
  const at = pane.indexOf('<ChatStatusHeader agentId={agentId} />');
  assert.ok(at > 0 && at < pane.indexOf('<HistoryView agentId={agentId} variant="chat" />'));
  const hdr = read('src/renderer/src/components/ChatStatusHeader.tsx');
  assert.match(hdr, /openTaskDetail\(card\.id\)/);
  assert.match(hdr, /useFmtNum\(\)/);
  assert.match(hdr, /from '\.\/chatStatus'/);
  const hv = read('src/renderer/src/components/HistoryView.tsx');
  assert.match(hv, /const head = mine \? null : parseStatusLine\(item\.text\);/);
  const css = read('src/renderer/src/shell/workspace.css');
  const block = css.slice(css.indexOf('.mc-chat-status {'), css.indexOf('.mc-chat-statusline {'));
  assert.match(block, /font-family: "Inter", var\(--mc-font-arabic\);/);
  assert.doesNotMatch(block, /(margin|padding)-(left|right)|[^-]text-align: (left|right)/);
});
