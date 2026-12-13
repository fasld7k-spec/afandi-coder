'use strict';

// The chat view's registration (Task 6): the view is a place in the nav, the
// layouts, the rail (G C) and the stage; a person's send notes its bubble in
// the chat log; every string is in all 11 locales; chat.css mirrors itself.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test("'chat' is a nav view, and the nav carries the open conversation", () => {
  const src = read('src/renderer/src/store/nav.ts');
  assert.match(src, /export type NavView = [^;]*'chat'/);
  assert.match(src, /export const NAV_VIEWS[^;]*'chat'/);
  const nav = loadTs('src/renderer/src/store/nav.ts');
  assert.ok(nav.NAV_VIEWS.includes('chat'));
  const one = nav.navigateNav(nav.initialNav(), { view: 'chat', agentId: 'a1' });
  assert.equal(one.view, 'chat');
  assert.equal(one.agentId, 'a1');
  assert.equal(one.sub, undefined);
  const list = nav.navigateNav(nav.initialNav(), { view: 'chat' });
  assert.equal(list.view, 'chat');
  assert.equal(list.agentId, undefined);
  // Another view still drops the agent.
  assert.equal(nav.navigateNav(one, { view: 'board' }).agentId, undefined);
  // A saved chat comes back with its conversation.
  assert.equal(nav.initialNav({ view: 'chat', agentId: 'a1' }).agentId, 'a1');
});

test("'chat' is a layout view, a G chord (C), and a rail entry right after the office", () => {
  assert.match(read('src/renderer/src/shell/layouts.ts'), /const VIEWS: readonly string\[\] = \[[^\]]*'chat'/);
  const rm = loadTs('src/renderer/src/shell/railModel.ts');
  assert.equal(rm.VIEW_CHORDS.chat, 'C');
  assert.equal(rm.viewForChord('c'), 'chat');
  const rail = read('src/renderer/src/shell/ProjectRail.tsx');
  assert.match(rail, /export type RailGlyphName = [^;]*'chat'/);
  assert.match(rail, /case 'chat':/);
  const office = rail.indexOf("{ view: 'floor'");
  const chat = rail.indexOf("{ view: 'chat', glyph: 'chat', labelKey: 'mission.rail.views.chat', chord: VIEW_CHORDS.chat }");
  assert.ok(office > 0 && chat > office, 'the chat entry follows the office (the floor)');
  assert.ok(rail.indexOf("{ view: 'board'") > chat, 'and comes before the board');
  assert.match(rail, /chat: chatUnread/, 'the rail shows the unread total');
});

test("the stage draws the chat view, and its parts exist", () => {
  const stage = read('src/renderer/src/shell/Stage.tsx');
  assert.match(stage, /case 'chat': return [^\n]*<ChatView \/>/);
  assert.match(stage, /import \{ ChatView \} from '@\/views\/chat\/ChatView';/);
  for (const f of ['ChatView.tsx', 'ContactList.tsx', 'Conversation.tsx', 'ChatComposer.tsx', 'chat.css']) {
    assert.ok(fs.existsSync(path.join(root, 'src/renderer/src/views/chat', f)), `${f} exists`);
  }
  assert.match(read('src/renderer/src/views/chat/ChatView.tsx'), /export function ChatView\(\)/);
  const history = read('src/renderer/src/components/HistoryView.tsx');
  assert.match(history, /export const ChatRowView = memo\(/);
});

test("the conversation follows the controller's rulings", () => {
  const conv = read('src/renderer/src/views/chat/Conversation.tsx');
  assert.match(conv, /chatMarkRead\(/);
  assert.match(conv, /onChatChanged\(/);
  assert.match(conv, /tickFor\(/);
  // No transcript, never blue; blue is the agent's output after it left (chatViewModel.readAfterLeft).
  assert.match(conv, /readAfterLeft\(\{ transcript: log\.transcript, lastOutputAt: outputAt, firstOutputAt, leftAt: send\?\.leftAt \}\)/);
  assert.match(conv, /const outputAt = useMemo\(\(\) => lastOutputAt\(log\.entries\), \[log\.entries\]\);/);
  assert.doesNotMatch(conv, /function withTail|function withOlder/, 'the merges live in chatViewModel, tested');
  // I4: «بيكتب…» only while a turn is open and the agent is at work.
  assert.match(conv, /isTyping\(turnOpenAt, /);
  assert.match(read('src/renderer/src/views/chat/ChatView.tsx'), /typing: isTyping\(c\?\.turnOpenAt \?\? null, status\)/);
  // I9: read only while the window is seen, and only once main has it.
  assert.match(conv, /document\.visibilityState === 'visible' && document\.hasFocus\(\)/);
  assert.match(conv, /addEventListener\('visibilitychange'/);
  assert.match(conv, /addEventListener\('focus'/);
  assert.match(conv, /chatMarkRead\(agentId, at\)\.then\(\(\) => \{\s*if \(at > readAt\.current\) readAt\.current = at;/);
  // T6-3: a failed message retried once shows no second «ابعت تاني», and a second confirm sends nothing.
  assert.match(conv, /if \(retriedIds\.has\(entry\.id\)\) return;/);
  const bubbles = read('src/renderer/src/views/chat/ChatBubbles.tsx');
  assert.match(bubbles, /tick === 'failed' && !retried/);
  assert.match(bubbles, /window\.cth\.chatDetails\(/);
  assert.match(bubbles, /groupChatRows\(/);
  // C3: the details are HistoryView's own rows (the app's wake folds as «From the app»), not a copy.
  assert.match(bubbles, /<ChatRowView /);
  assert.doesNotMatch(bubbles, /<ChatMessage |<ToolGroup /);
  assert.match(bubbles, /chat\.view\.detailsGone/);
  assert.match(conv, /noTurnsNote\(/);
  assert.match(conv, /atStart && noTurnsNote\(/, 'the note waits for the start of the log');
  assert.match(conv, /chat\.view\.retryConfirm/);
  // Visual check 3: the header's Full Build bar arrives after the entries and shrinks the scroller with no scroll
  // event; a ResizeObserver on the scroller and its list keeps a reader at the bottom there.
  assert.match(conv, /const ro = new ResizeObserver\(\(\) => \{\s*if \(stick\.current && older\.current\.fromBottom === null\) el\.scrollTop = el\.scrollHeight;/);
  assert.match(conv, /ro\.observe\(el\);\s*if \(el\.firstElementChild\) ro\.observe\(el\.firstElementChild\);/);
  const composer = read('src/renderer/src/views/chat/ChatComposer.tsx');
  assert.match(composer, /isComposingKey\(/);
  assert.match(composer, /enqueueMessage\([^)]*\{ person: true \}\)/);
  assert.match(composer, /window\.cth\.attachFiles\(/);
});

test('a person\'s send notes its bubble in the chat log', () => {
  const store = read('src/renderer/src/store/store.ts');
  const at = store.indexOf('enqueueMessage: (agentId, text, meta) =>');
  assert.ok(at > 0);
  const body = store.slice(at, store.indexOf('noteHumanSend:', at));
  assert.match(body, /meta\?\.fromHuman \|\| meta\?\.person/);
  assert.match(body, /chatNoteSend(\?\.)?\(agentId, \{ id: msg\.id, text: msg\.text, at: msg\.ts, \.\.\.\(msg\.groupId \? \{ groupId: msg\.groupId \} : \{\}\) \}\)/);
});

test("an agent's desk and its menu open the chat on that agent", () => {
  // The workspace header: a button of its own, beside the registry's actions.
  const ws = read('src/renderer/src/shell/AgentWorkspace.tsx');
  assert.match(ws, /navigate\(\{ view: 'chat', agentId: agent\.id \}\)/);
  assert.match(ws, /chat\.view\.openChat/);
  // The agent's menu: a registry action, so the workspace's ⋯ and the fleet rows draw it.
  const src = read('src/renderer/src/shell/agentActions.ts');
  assert.match(src, /navigate\(\{ view: 'chat', agentId: id \}\)/);
  const aa = loadTs('src/renderer/src/shell/agentActions.ts');
  const chat = aa.agentAction('chat');
  assert.equal(chat.group, 'menu');
  assert.equal(chat.labelKey, 'chat.view.openChat');
  assert.equal(chat.icon, 'chat');
  assert.equal(chat.enabled({ id: 'w1', name: 'Pam' }, aa.actionState()), true);
  assert.equal(chat.enabled({ id: 'w1', name: 'Pam', archived: true }, aa.actionState()), false, 'the chat lists no archived agent');
});

const KEYS = {
  'mission.rail.views.chat': [],
  'chat.view.search': [],
  'chat.view.placeholder': [],
  'chat.view.send': [],
  'chat.view.attach': [],
  'chat.view.details': [],
  'chat.view.detailsGone': [],
  'chat.view.retry': [],
  'chat.view.retryConfirm': [],
  'chat.view.today': [],
  'chat.view.yesterday': [],
  'chat.view.noTurns': [],
  'chat.view.compacted': [],
  'chat.view.newSession': [],
  'chat.view.backgroundDone': [],
  'chat.view.openWorkspace': [],
  'chat.view.openChat': [],
  'chat.view.pick': [],
  'chat.view.manager': [],
  'chat.status.online': [],
  'chat.status.typing': [],
  'chat.status.blocked': [],
  'chat.status.asleep': [],
  'chat.start.mail': ['from', 'subject'],
  'chat.start.order': ['from', 'subject'],
  'chat.start.card': ['ticket', 'title'],
  'chat.facts.edits': ['count'],
  'chat.facts.commands': ['count'],
  'chat.facts.reads': ['count'],
  'chat.facts.other': ['count'],
  'chat.facts.openTurn': []
};

test('every chat string is in all 11 locales, placeholders kept', () => {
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
  assert.equal(ar.mission.rail.views.chat, 'الشات');
  assert.equal(ar.chat.view.retryConfirm, 'ممكن توصله مرتين. تبعت تاني؟');
  assert.equal(ar.chat.start.mail, '{{from}} بعتلي: {{subject}}');
  assert.equal(ar.chat.view.openChat, 'افتح الشات');
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  assert.equal(en.chat.view.openChat, 'Open chat');
});

test('chat.css uses logical properties only', () => {
  const css = read('src/renderer/src/views/chat/chat.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /(^|[\s;{])(left|right)\s*:/m);
  assert.doesNotMatch(css, /(margin|padding|border)-(left|right)\b/);
  assert.doesNotMatch(css, /text-align:\s*(left|right)/);
});
