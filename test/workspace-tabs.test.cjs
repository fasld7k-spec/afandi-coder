'use strict';

// The agent workspace after the office cleanup (spec goals 6 and 10, audit F6
// and F9): four tabs plus the manager's Plan, traces inside History, private
// notes in the header's ⋯, and the live floor tile only on the Terminal tab,
// in a bottom corner, foldable to a chip.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const ws = read('src/renderer/src/shell/AgentWorkspace.tsx');
const stage = read('src/renderer/src/shell/Stage.tsx');
const css = read('src/renderer/src/shell/workspace.css');

test('the tabs: Terminal, Plan (manager), History, Skills & MCP, Git; no Messages, Traces or Notes tab', () => {
  const at = ws.indexOf('const items: TabItem<NavSub>[] = [');
  assert.ok(at > 0);
  const block = ws.slice(at, ws.indexOf('];', at));
  const keys = [...block.matchAll(/key: '([a-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['terminal', 'plan', 'history', 'tools', 'git']);
  assert.doesNotMatch(ws, /ThreadsPanel/, 'Messages is the chat now (the header opens it)');
  assert.doesNotMatch(ws, /sub === '(messages|traces|notes)'/);
  assert.match(ws, /navigate\(\{ view: 'chat', agentId: agent\.id \}\)/, 'the header still opens the chat');
  assert.match(ws, /workspaceTab\(storedSub, isGod\)/);
});

test('History holds the traces behind a toggle', () => {
  const at = ws.indexOf('function HistoryPanel(');
  assert.ok(at > 0);
  const body = ws.slice(at, ws.indexOf('\n}\n', at));
  assert.match(body, /<HistoryView agentId=\{agent\.id\} \/>/);
  assert.match(body, /<ToolWaterfall agentId=\{agent\.id\} \/>/);
  assert.match(body, /aria-pressed=\{/);
  assert.match(body, /shell\.workspace\.historyMode\.conversation/);
  assert.match(body, /shell\.workspace\.historyMode\.traces/);
});

test('private notes open from the header ⋯', () => {
  assert.match(ws, /id: 'notes'/);
  assert.match(ws, /labelKey: 'shell\.workspace\.notesAction'/);
  assert.match(ws, /<NotesPopover /);
  assert.match(ws, /setAgentNote\(agent\.id, e\.target\.value\)/);
});

// The tile's rules are behaviour-tested in test/mini-tile.test.cjs; here, only
// that the stage and the workspace are wired to them.
test('the stage draws the floor tile from miniTile, placed in the terminal area, with fold and chip', () => {
  assert.match(stage, /const tile = miniTile\(\{ view, tab, folded, corner: storedCorner, area \}\);/);
  // The area is measured on the Terminal tab, so a short one turns the tile into the chip.
  assert.match(stage, /const measuring = tile\.onTerminal;/);
  assert.match(stage, /tile\.cramped \? navigateTo\(\{ view: 'floor' \}\) : fold\(false\)/);
  assert.match(stage, /data-hidden=\{onFloor \|\| tile\.show \? undefined : 'true'\}/);
  assert.match(stage, /data-mini=\{tile\.sized \? 'true' : undefined\}/);
  assert.match(stage, /\{tile\.chip && \(/);
  assert.match(stage, /const r = anchor\.getBoundingClientRect\(\);/);
  assert.match(stage, /areaInsets\(r, body\.getBoundingClientRect\(\), rtl\)/);
  assert.match(stage, /className="mc-mini-fold[ "]/);
  assert.match(stage, /className="mc-mini-chip"/);
  // Focus follows a fold: to the chip, and back to the fold button.
  assert.match(stage, /if \(want === 'chip'\) chipRef\.current\?\.focus\(\);/);
  assert.match(stage, /else if \(want === 'fold'\) foldRef\.current\?\.focus\(\);/);
  // The terminal publishes its area (the panel, with no session).
  assert.match(ws, /<div ref=\{termAnchor\} className="mc-ws-term">/);
  assert.match(ws, /ref=\{live \? undefined : panelAnchor\}/);
  // The corners sit in the terminal area: its insets plus the gap, the bottom clear of the engine's input.
  assert.match(css, /\.mc-stage-floor\[data-mini\]\[data-corner="bottom-end"\] \{ inset-block-end: calc\(var\(--mc-term-be\) \+ var\(--mc-mini-bottom\)\); inset-inline-end: calc\(var\(--mc-term-ie\) \+ var\(--mc-mini-gap\)\); \}/);
  assert.doesNotMatch(css.slice(css.indexOf('.mc-mini-fold'), css.indexOf('.mc-mini-fold') + 600), /(margin|padding)-(left|right)|[^-](left|right):/);
});

test('a saved Traces tab opens History on its traces', () => {
  assert.match(ws, /useState<HistoryMode>\(\(\) => \(opensOnTraces\(agent\.id\) \? 'traces' : 'conversation'\)\)/);
  assert.match(ws, /clearOpensOnTraces\(agent\.id\)/);
});

test('the new words exist in every locale', () => {
  const dir = path.join(__dirname, '..', 'src/renderer/src/i18n/locales');
  const keys = ['notesAction', 'miniFloorFold', 'miniFloorUnfold', 'historyMode.label', 'historyMode.conversation', 'historyMode.traces'];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const k of keys) {
      const v = k.split('.').reduce((o, p) => (o ? o[p] : undefined), j.shell.workspace);
      assert.equal(typeof v, 'string', `${f} shell.workspace.${k}`);
    }
    assert.equal(j.shell.workspace.tabs.messages, undefined, `${f} keeps a dead tab name`);
    assert.equal(j.shell.workspace.tabs.notes, undefined, `${f} keeps a dead tab name`);
    assert.equal(j.shell.workspace.tabs.traces, undefined, `${f} keeps a dead tab name`);
  }
});
