'use strict';

// Saved layouts (shell/layouts.ts): presets, per-hive storage, capture and apply.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const lay = loadTs('src/renderer/src/shell/layouts.ts');

test('the three presets', () => {
  assert.deepEqual(lay.presetLayout(1), { view: 'floor', railCollapsed: false, inboxCollapsed: false });
  assert.deepEqual(lay.presetLayout(2), { view: 'workspace', railCollapsed: true, inboxCollapsed: 'auto' });
  assert.deepEqual(lay.presetLayout(3), { view: 'board', inboxCollapsed: false });
  assert.deepEqual(lay.LAYOUT_NAMES, { 1: 'watch', 2: 'work', 3: 'review' });
});

test('keys name a slot by the physical digit', () => {
  assert.equal(lay.slotOfKey('Digit1', '1'), 1);
  assert.equal(lay.slotOfKey('Digit3', '#'), 3);
  assert.equal(lay.slotOfKey('Numpad2', '2'), 2);
  assert.equal(lay.slotOfKey('Digit4', '4'), null);
  assert.equal(lay.slotOfKey('', '2'), 2);
  assert.equal(lay.slotOfKey('KeyA', 'a'), null);
});

test('each hive has its own key; the root is compared loosely', () => {
  assert.equal(lay.layoutsKey('C:\\Hives\\One\\'), lay.layoutsKey('c:\\hives\\one'));
  assert.notEqual(lay.layoutsKey('C:\\Hives\\One'), lay.layoutsKey('C:\\Hives\\Two'));
  assert.equal(lay.layoutsKey(null), 'mc.layouts:default');
  assert.equal(lay.layoutsKey('  '), 'mc.layouts:default');
});

test('stored slots parse field by field and drop what is broken', () => {
  assert.deepEqual(lay.parseLayouts(null), {});
  assert.deepEqual(lay.parseLayouts('not json'), {});
  assert.deepEqual(lay.parseLayouts('[1,2]'), {});
  const raw = JSON.stringify({
    1: { view: 'board', railCollapsed: true, inboxCollapsed: 'auto', railWidth: 300.4, inboxWidth: -1 },
    2: { view: 'nowhere' },
    3: { view: 'workspace', agentId: 'a1', sub: 'git', inboxCollapsed: 'maybe' },
    4: { view: 'floor' }
  });
  assert.deepEqual(lay.parseLayouts(raw), {
    1: { view: 'board', railCollapsed: true, inboxCollapsed: 'auto', railWidth: 300 },
    3: { view: 'workspace', agentId: 'a1', sub: 'git' }
  });
});

test('a slot saved on the old inbox view opens the floor with the inbox open', () => {
  const raw = JSON.stringify({ 2: { view: 'inbox', railCollapsed: true, inboxCollapsed: true, inboxWidth: 400 } });
  assert.deepEqual(lay.parseLayouts(raw), { 2: { view: 'floor', railCollapsed: true, inboxCollapsed: false, inboxWidth: 400 } });
});

test('a saved slot wins over its preset and round-trips', () => {
  const saved = lay.saveLayoutInto({}, 2, { view: 'fleet', railCollapsed: false });
  assert.deepEqual(lay.layoutFor(2, saved), { view: 'fleet', railCollapsed: false });
  assert.deepEqual(lay.layoutFor(1, saved), lay.presetLayout(1));
  assert.deepEqual(lay.parseLayouts(lay.serializeLayouts(saved)), saved);
});

test('capture keeps the agent and tab only for a workspace', () => {
  const base = { railCollapsed: false, inboxCollapsed: true, railWidth: 248.6, inboxWidth: 380 };
  assert.deepEqual(lay.captureLayout({ ...base, view: 'workspace', agentId: 'a1', sub: 'git' }), {
    view: 'workspace', agentId: 'a1', sub: 'git', railCollapsed: false, inboxCollapsed: true, railWidth: 249, inboxWidth: 380
  });
  const floor = lay.captureLayout({ ...base, view: 'floor', agentId: 'a1', sub: 'git' });
  assert.equal(floor.agentId, undefined);
  assert.equal(floor.sub, undefined);
});

test('the last agent: the open workspace, then history, then the selection, then the orchestrator', () => {
  const ids = ['g', 'a', 'b'];
  assert.equal(lay.lastAgentOf({ view: 'workspace', agentId: 'a', back: [], selectedId: 'b', godId: 'g', agentIds: ids }), 'a');
  assert.equal(lay.lastAgentOf({ view: 'floor', back: [{ view: 'workspace', agentId: 'gone' }, { view: 'workspace', agentId: 'b' }, { view: 'board' }], selectedId: 'a', godId: 'g', agentIds: ids }), 'b');
  assert.equal(lay.lastAgentOf({ view: 'floor', back: [], selectedId: 'a', godId: 'g', agentIds: ids }), 'a');
  assert.equal(lay.lastAgentOf({ view: 'floor', back: [], selectedId: null, godId: 'g', agentIds: ids }), 'g');
  assert.equal(lay.lastAgentOf({ view: 'floor', back: [], selectedId: null, godId: null, agentIds: [] }), null);
});

test('planning: Work opens the last agent, or the floor when nobody is there', () => {
  const work = lay.presetLayout(2);
  assert.deepEqual(lay.planLayout(work, { lastAgentId: 'a', agentIds: ['a'] }), {
    navigate: { view: 'workspace', agentId: 'a' }, railCollapsed: true, inboxCollapsed: 'auto'
  });
  assert.deepEqual(lay.planLayout(work, { lastAgentId: null, agentIds: [] }).navigate, { view: 'floor' });
  const savedWs = { view: 'workspace', agentId: 'b', sub: 'git', railWidth: 300 };
  assert.deepEqual(lay.planLayout(savedWs, { lastAgentId: 'a', agentIds: ['a', 'b'] }), {
    navigate: { view: 'workspace', agentId: 'b', sub: 'git' }, railWidth: 300
  });
  // The saved agent left: the last agent, on the tab they had.
  assert.deepEqual(lay.planLayout(savedWs, { lastAgentId: 'a', agentIds: ['a'] }).navigate, { view: 'workspace', agentId: 'a' });
  assert.deepEqual(lay.planLayout(lay.presetLayout(3), { lastAgentId: null, agentIds: [] }), {
    navigate: { view: 'board' }, inboxCollapsed: false
  });
});

test('a saved layout on an old workspace tab opens the nearest tab', () => {
  assert.equal(lay.parseLayout({ view: 'workspace', agentId: 'a1', sub: 'messages' }).sub, 'history');
  const tr = lay.parseLayout({ view: 'workspace', agentId: 'tr1', sub: 'traces' });
  assert.equal(tr.sub, 'history');
  assert.equal(tr.historyTraces, true);
  assert.equal(lay.parseLayout({ view: 'workspace', agentId: 'a1', sub: 'notes' }).sub, 'terminal');
  assert.equal(lay.parseLayout({ view: 'workspace', agentId: 'a1', sub: 'tools' }).sub, 'tools');
  assert.equal(lay.parseLayout({ view: 'workspace', agentId: 'a1', sub: 'bogus' }).sub, undefined);
});

test('a slot saved on Traces marks nothing while slots are read; its plan says so when it is applied', () => {
  const nav = loadTs('src/renderer/src/store/nav.ts');
  const raw = JSON.stringify({
    1: { view: 'floor' },
    2: { view: 'workspace', agentId: 'tr2', sub: 'traces' },
    3: { view: 'workspace', agentId: 'tr3', sub: 'git' }
  });
  const slots = lay.parseLayouts(raw);
  assert.equal(nav.opensOnTraces('tr2'), false, 'reading every slot must not mark an unused one');
  assert.equal(slots[2].historyTraces, true);
  // The round trip keeps it, so the slot opens on the traces every time it is applied.
  assert.equal(lay.parseLayouts(lay.serializeLayouts(slots))[2].historyTraces, true);
  assert.deepEqual(lay.planLayout(slots[2], { lastAgentId: null, agentIds: ['tr2'] }), {
    navigate: { view: 'workspace', agentId: 'tr2', sub: 'history' }, historyTraces: true
  });
  // The saved agent gone: the last agent opens on its own tab, no traces.
  assert.deepEqual(lay.planLayout(slots[2], { lastAgentId: 'x', agentIds: ['x'] }), {
    navigate: { view: 'workspace', agentId: 'x' }
  });
  assert.equal(lay.planLayout(slots[3], { lastAgentId: null, agentIds: ['tr3'] }).historyTraces, undefined);
  // MissionShell marks the agent from the plan, on apply only.
  const fs = require('node:fs');
  const path = require('node:path');
  const shell = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/shell/MissionShell.tsx'), 'utf8');
  assert.match(shell, /if \(plan\.historyTraces && plan\.navigate\.agentId\) markOpensOnTraces\(plan\.navigate\.agentId\);/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/shell/layouts.ts'), 'utf8'), /markOpensOnTraces/);
});
