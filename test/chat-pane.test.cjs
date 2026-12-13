'use strict';

// The chat pane's wiring, read from the source (the renderer is not loaded in
// node). It pins what makes Arabic read right in the pane and what keeps every
// other caller as it was.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

test('MarkdownPreview: content mode follows the text and pins code LTR', () => {
  const src = read('src/renderer/src/markdown/MarkdownPreview.tsx');
  assert.match(src, /dir = 'app'/, 'the default must stay the app language');
  // Content mode always stamps a dir from the dominant script (an English reply
  // under an Arabic UI must read LTR too); every other caller follows the language.
  assert.match(src, /const autoDir = rtl;/);
  assert.match(src, /const rehypePlugins = content \? CONTENT_DIR_PLUGINS : autoDir \? AUTO_DIR_PLUGINS : NO_PLUGINS;/);
  assert.match(src, /const CONTENT_DIR_PLUGINS = \[rehypeContentDir\];/);
  // Inline code carries its own dir, so dir=auto on the block skips it and a
  // leading path cannot turn an Arabic line LTR.
  assert.match(src, /<code dir="ltr"/);
  assert.match(src, /<pre dir="ltr">/);
  assert.match(src, /content \? \{ code: LtrCode, pre: LtrPre \} : \{\}/,
    'code is pinned only in content mode');
  assert.ok(!src.includes('rehypeRaw'), 'rehype-raw must never be added here');
});

test('the auto-dir plugin still skips code blocks', () => {
  const src = read('src/renderer/src/markdown/rehypeAutoDir.ts');
  assert.match(src, /const SKIP = new Set\(\['pre', 'code'\]\)/);
  assert.match(src, /'ul', 'ol'/);
});

test('HistoryRow: chat mode renders markdown with content direction', () => {
  const src = read('src/renderer/src/components/HistoryView.tsx');
  assert.match(src, /<MarkdownPreview source=\{item\.text\} variant="card" dir="content" \/>/);
  assert.match(src, /export const HistoryRow = memo\(/, 'rows must be memoised');
  assert.match(src, /export const ChatRowView = memo\(/, 'chat rows must be memoised');
  // Plain mode: no dir for English text under an English UI, as before; else the dominant script.
  assert.match(src, /const dir = hasArabic\(item\.text\) \|\| rtl \? \(messageDir\(item\.text\) \?\? 'auto'\) : undefined;/);
  // No markdown, so no images from a root.
  assert.doesNotMatch(strip(src), /<MarkdownPreview[^>]*root=/);
});

test('HistoryView: chat variant hides the footer and the Load older bar', () => {
  const src = read('src/renderer/src/components/HistoryView.tsx');
  assert.match(src, /variant\?: 'tab' \| 'chat'/);
  assert.match(src, /\{!chat && \(\s*<div style=\{\{ display: 'flex', justifyContent: 'center', padding: 6 \}\}>/);
  assert.match(src, /\{!chat && win\.fileId && win\.provider && \(/);
  assert.match(src, /if \(chat && el\.scrollTop < OLDER_AT_PX/);
});

test('HistoryView wakes on this agent\'s hook events and cleans up', () => {
  const src = strip(read('src/renderer/src/components/HistoryView.tsx'));
  assert.match(src, /window\.cth\.onHiveHookEvent/);
  assert.match(src, /e\.agentId !== agentId \|\| !WAKE\.has\(e\.event\)/);
  for (const ev of ['Stop', 'SubagentStop', 'PostToolUse', 'UserPromptSubmit', 'PostCompact']) {
    assert.ok(src.includes(`'${ev}'`), `${ev} does not wake the view`);
  }
  assert.match(src, /off\?\.\(\);/, 'the hook listener is never removed');
  assert.match(src, /clearTimeout\(late\)/, 'the late read outlives the view');
  assert.match(src, /setInterval\(\(\) => tick\.current\(\), POLL_MS\)/, 'the poll fallback is gone');
});

test('«ع» toggles the pane only where a host passes onToggleChat', () => {
  const src = read('src/renderer/src/components/PtyTerminalView.tsx');
  assert.match(src, /onClick=\{onToggleChat \?\? toggleArabic\}/);
  assert.match(src, /aria-pressed=\{arabicPressed\}/);
  for (const host of ['src/renderer/src/shell/AgentWorkspace.tsx', 'src/renderer/src/components/FullscreenTerminal.tsx']) {
    const h = read(host);
    assert.match(h, /onToggleChat=\{\(\) => setChatPaneOn\(!chatOn\)\}/, `${host} does not pass onToggleChat`);
    assert.match(h, /<ChatSplit/, `${host} has no split`);
    assert.match(h, /chatOn[^\n]*<ChatPane agentId=\{agent\.id\} \/>/, `${host} does not gate the pane`);
  }
  // Hosts without a pane keep the DOM Arabic switch.
  for (const host of ['src/renderer/src/components/CommandCenterPanel.tsx', 'src/renderer/src/components/AgentDetailPanel.tsx']) {
    assert.doesNotMatch(read(host), /onToggleChat/, `${host} lost the Arabic-mode «ع»`);
  }
});

test('the split CSS keeps the terminal LTR and uses logical sides', () => {
  const css = read('src/renderer/src/shell/workspace.css');
  assert.match(css, /\.mc-ws-term \{[^}]*direction: ltr;/);
  assert.match(css, /\.mc-ws-split \{/);
  assert.match(css, /\.mc-ws-split\[data-compact="true"\] \{ flex-direction: column; \}/);
  const pane = css.slice(css.indexOf('.mc-chat-pane {'));
  assert.match(pane.slice(0, pane.indexOf('}')), /border-inline-start:/);
});

test('the chat pane i18n keys exist in every locale', () => {
  const dir = path.join(root, 'src/renderer/src/i18n/locales');
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const k of ['terminal.chatOn', 'terminal.chatOff', 'chat.title', 'chat.empty']) {
      const v = k.split('.').reduce((o, p) => (o ? o[p] : undefined), j);
      assert.equal(typeof v, 'string', `${f} is missing ${k}`);
    }
  }
});

test('chat rows: bubbles on the end, cards on the start, tools grouped before the virtual window', () => {
  const src = strip(read('src/renderer/src/components/HistoryView.tsx'));
  assert.match(src, /data-side=\{mine \? 'end' : 'start'\}/);
  assert.match(src, /className=\{mine \? 'mc-chat-bubble' : 'mc-chat-card'\}/);
  // Rows (not items) feed visibleRange, grouped first, keyed by row id.
  assert.match(src, /const rows = useMemo\(\(\) => \(chat \? groupChatRows\(win\.items\) : singleRows\(win\.items\)\), \[chat, win\.items\]\);/);
  assert.match(src, /const hs = rows\.map\(\(r\) => heights\.current\.get\(r\.id\) \?\? EST_ROW\);/);
  assert.match(src, /<div key=\{row\.id\} data-hid=\{row\.id\} style=\{\{ display: 'flow-root' \}\}>/);
  assert.match(src, /rowIndexOfItem\(list, a\.id\)/, 'the Load older anchor must survive a merged tool group');
  // The clock in the user's digits, isolated LTR.
  assert.match(src, /className="mc-chat-clock" dir="ltr"[^>]*>\{fmt\(clock\)\}/);
  assert.match(src, /aria-expanded=\{open\}/);
});

test('chat CSS: logical sides, the Arabic face, mirrored chevron, zebra tables', () => {
  const css = read('src/renderer/src/shell/workspace.css');
  const chat = css.slice(css.indexOf('.mc-chat-pane [data-history-view] {'));
  assert.match(chat, /font-family: "Inter", var\(--mc-font-arabic\);/);
  assert.match(chat, /\.mc-chat-msg\[data-side="end"\] \{ align-items: flex-end; \}/);
  assert.match(chat, /\.mc-chat-bubble \{[^}]*max-width: 85%;/);
  assert.match(chat, /\.mc-chat-chev:dir\(rtl\) \{ transform: scaleX\(-1\); \}/);
  assert.match(chat, /tbody tr:nth-child\(even\)/);
  assert.match(chat, /\.mc-chat-body\[data-clamped="true"\]/);
  // No physical left/right in the chat rules.
  const rules = chat.slice(0, chat.indexOf('.mc-ws-notes'));
  assert.doesNotMatch(strip(rules), /(margin|padding|border)-(left|right)|text-align: (left|right)/);
});
