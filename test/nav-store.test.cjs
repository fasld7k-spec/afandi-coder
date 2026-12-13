'use strict';

// Mission Control navigation slice (store/nav.ts): history, per-agent tabs,
// the overlay stack, CC-tab mapping and the 'cth.nav' persistence.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const nav = loadTs('src/renderer/src/store/nav.ts');

function memStorage(initial) {
  const data = new Map(initial ? Object.entries(initial) : []);
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    data
  };
}

test('starts on the floor with nothing open', () => {
  const n = nav.initialNav();
  assert.equal(n.view, 'floor');
  assert.equal(n.agentId, undefined);
  assert.equal(n.railCollapsed, false);
  assert.equal(n.inboxCollapsed, 'auto');
  assert.deepEqual(n.overlays, []);
  assert.deepEqual(n.back, []);
  assert.deepEqual(n.forward, []);
});

test('navigate pushes history and clears forward', () => {
  let n = nav.initialNav();
  n = nav.navigateNav(n, { view: 'board' });
  n = nav.navigateNav(n, { view: 'fleet' });
  assert.equal(n.view, 'fleet');
  assert.deepEqual(n.back.map((s) => s.view), ['floor', 'board']);
  n = nav.navBackNav(n);
  assert.equal(n.view, 'board');
  assert.deepEqual(n.forward.map((s) => s.view), ['fleet']);
  n = nav.navigateNav(n, { view: 'journal' });
  assert.deepEqual(n.forward, []);
  assert.deepEqual(n.back.map((s) => s.view), ['floor', 'board']);
});

test('back and forward walk the same path', () => {
  let n = nav.initialNav();
  for (const view of ['board', 'fleet', 'knowledge']) n = nav.navigateNav(n, { view });
  n = nav.navBackNav(nav.navBackNav(n));
  assert.equal(n.view, 'board');
  n = nav.navForwardNav(n);
  assert.equal(n.view, 'fleet');
  n = nav.navForwardNav(n);
  assert.equal(n.view, 'knowledge');
  assert.equal(nav.navForwardNav(n), n, 'nothing ahead: same object');
  const start = nav.initialNav();
  assert.equal(nav.navBackNav(start), start, 'nothing behind: same object');
});

test('history is capped at 50', () => {
  let n = nav.initialNav();
  const views = ['board', 'fleet'];
  for (let i = 0; i < 120; i++) n = nav.navigateNav(n, { view: views[i % 2] });
  assert.equal(n.back.length, nav.NAV_HISTORY_CAP);
  assert.equal(nav.NAV_HISTORY_CAP, 50);
  for (let i = 0; i < 70; i++) n = nav.navBackNav(n);
  assert.equal(n.back.length, 0);
  assert.equal(n.forward.length, nav.NAV_HISTORY_CAP);
});

test('the same place twice adds no history', () => {
  let n = nav.navigateNav(nav.initialNav(), { view: 'board' });
  const again = nav.navigateNav(n, { view: 'board' });
  assert.equal(again, n);
});

test('workspace needs an agent; invalid targets are ignored', () => {
  const n = nav.initialNav();
  assert.equal(nav.navigateNav(n, { view: 'workspace' }), n);
  assert.equal(nav.navigateNav(n, { view: 'workspace', agentId: '' }), n);
  assert.equal(nav.navigateNav(n, { view: 'nowhere' }), n);
  assert.equal(nav.navigateNav(n, { view: 'workspace', agentId: 'a1', sub: 'bogus' }), n);
  const w = nav.navigateNav(n, { view: 'workspace', agentId: 'a1' });
  assert.equal(w.view, 'workspace');
  assert.equal(w.agentId, 'a1');
  assert.equal(w.sub, 'terminal');
  // Changing only the tab keeps the open agent.
  const g = nav.navigateNav(w, { sub: 'git' });
  assert.equal(g.agentId, 'a1');
  assert.equal(g.sub, 'git');
});

test('other views drop the agent fields', () => {
  let n = nav.navigateNav(nav.initialNav(), { view: 'workspace', agentId: 'a1', sub: 'git' });
  n = nav.navigateNav(n, { view: 'board' });
  assert.equal(n.agentId, undefined);
  assert.equal(n.sub, undefined);
});

test('each agent remembers its own tab', () => {
  let n = nav.initialNav();
  n = nav.navigateNav(n, { view: 'workspace', agentId: 'a1', sub: 'git' });
  n = nav.navigateNav(n, { view: 'workspace', agentId: 'a2', sub: 'history' });
  n = nav.navigateNav(n, { view: 'board' });
  n = nav.navigateNav(n, { view: 'workspace', agentId: 'a1' });
  assert.equal(n.sub, 'git');
  n = nav.navigateNav(n, { view: 'workspace', agentId: 'a2' });
  assert.equal(n.sub, 'history');
  n = nav.navigateNav(n, { view: 'workspace', agentId: 'a3' });
  assert.equal(n.sub, 'terminal');
  assert.deepEqual(n.subByAgent, { a1: 'git', a2: 'history', a3: 'terminal' });
});

test('the Skills & MCP tab is a workspace tab of its own', () => {
  assert.deepEqual([...nav.NAV_SUBS], ['terminal', 'history', 'git', 'plan', 'tools']);
  assert.equal(nav.isNavSub('tools'), true);
  let n = nav.navigateNav(nav.initialNav(), { view: 'workspace', agentId: 'a1', sub: 'tools' });
  assert.equal(n.sub, 'tools');
  n = nav.navigateNav(n, { view: 'board' });
  n = nav.navigateNav(n, { view: 'workspace', agentId: 'a1' });
  assert.equal(n.sub, 'tools', 'remembered per agent like the others');
});

test('the lens carries across views and adds no history', () => {
  let n = nav.navigateNav(nav.initialNav(), { view: 'board' });
  const before = n.back.length;
  n = nav.setLensNav(n, 'p1');
  assert.equal(n.lensProjectId, 'p1');
  assert.equal(n.back.length, before);
  n = nav.navigateNav(n, { view: 'journal' });
  assert.equal(n.lensProjectId, 'p1');
  n = nav.setLensNav(n, undefined);
  assert.equal(n.lensProjectId, undefined);
  assert.equal(nav.setLensNav(n, undefined), n);
});

test('overlay stack: push, close top, close by id', () => {
  let n = nav.initialNav();
  n = nav.openOverlayNav(n, { id: 'o1', kind: 'task', props: { taskId: 't1' } });
  n = nav.openOverlayNav(n, { id: 'o2', kind: 'settings' });
  n = nav.openOverlayNav(n, { id: 'o3', kind: 'confirm' });
  assert.equal(nav.topOverlay(n).id, 'o3');
  n = nav.closeTopOverlayNav(n);
  assert.deepEqual(n.overlays.map((o) => o.id), ['o1', 'o2']);
  n = nav.closeOverlayNav(n, 'o1');
  assert.deepEqual(n.overlays.map((o) => o.id), ['o2']);
  assert.equal(nav.closeOverlayNav(n, 'missing'), n);
  n = nav.closeTopOverlayNav(n);
  assert.equal(nav.closeTopOverlayNav(n), n, 'empty stack: same object');
  assert.equal(nav.openOverlayNav(n, { id: 'x', kind: 'nope' }), n, 'unknown kind ignored');
});

test('overlays do not touch history', () => {
  let n = nav.navigateNav(nav.initialNav(), { view: 'board' });
  n = nav.openOverlayNav(n, { id: 'o1', kind: 'hire' });
  assert.equal(n.back.length, 1);
  n = nav.navigateNav(n, { view: 'journal' });
  assert.equal(n.overlays.length, 1, 'navigating keeps the overlay stack');
});

test('closeOverlaysOfKind removes only that kind', () => {
  let n = nav.initialNav();
  n = nav.openOverlayNav(n, { id: 'a', kind: 'task' });
  n = nav.openOverlayNav(n, { id: 'b', kind: 'settings' });
  n = nav.openOverlayNav(n, { id: 'c', kind: 'task' });
  n = nav.closeOverlaysOfKindNav(n, 'task');
  assert.deepEqual(n.overlays.map((o) => o.id), ['b']);
});

test('Command-Center tabs map to mission views', () => {
  const map = (tab) => nav.ccTabToNav(tab, 'god');
  assert.deepEqual(map('tasks'), { view: 'board' });
  assert.deepEqual(map('askme'), { view: 'inbox' });
  assert.deepEqual(map('human'), { view: 'inbox' });
  assert.deepEqual(map('activity'), { view: 'journal' });
  for (const t of ['memory', 'graph', 'skills']) assert.deepEqual(map(t), { view: 'knowledge' });
  assert.deepEqual(map('workers'), { view: 'fleet' });
  // Office cleanup Task 6: no Command Center is docked any more. The timers are
  // Fleet > Timers; the dispatch box is the order line, under the god's terminal.
  assert.deepEqual(map('triggers'), { view: 'fleet' });
  assert.deepEqual(nav.ccTabToNav('triggers', null), { view: 'fleet' });
  for (const t of ['floor', 'terminal']) assert.deepEqual(map(t), { view: 'workspace', agentId: 'god', sub: 'terminal' });
  assert.equal(nav.ccTabToNav('floor', null), null);
  assert.equal(nav.ccTabToNav('terminal', null), null);
  assert.equal(map('unknown'), null);
});

test('Command-Center tabs that are a Fleet tab name it', () => {
  assert.equal(nav.ccTabFleetTab('triggers'), 'triggers');
  assert.equal(nav.ccTabFleetTab('workers'), 'workers');
  for (const t of ['floor', 'tasks', 'terminal', 'memory', 'unknown']) assert.equal(nav.ccTabFleetTab(t), undefined);
});

test('persists the place, the tabs and the folds to cth.nav', () => {
  const storage = memStorage();
  let n = nav.initialNav();
  n = nav.navigateNav(n, { view: 'workspace', agentId: 'a1', sub: 'git' });
  n = { ...n, railCollapsed: true, inboxCollapsed: false };
  n = nav.openOverlayNav(n, { id: 'o1', kind: 'settings' });
  n = nav.setLensNav(n, 'p1');
  nav.saveNav(n, storage);
  const saved = JSON.parse(storage.data.get('cth.nav'));
  assert.deepEqual(saved, {
    view: 'workspace', agentId: 'a1', subByAgent: { a1: 'git' }, railCollapsed: true, inboxCollapsed: false
  });
  const back = nav.loadNav(storage);
  assert.equal(back.view, 'workspace');
  assert.equal(back.agentId, 'a1');
  assert.equal(back.sub, 'git', 'the tab comes back from subByAgent');
  assert.equal(back.railCollapsed, true);
  assert.equal(back.inboxCollapsed, false);
  assert.deepEqual(back.overlays, [], 'overlays are this session only');
  assert.deepEqual(back.back, []);
  assert.equal(back.lensProjectId, undefined);
});

test('corrupt or missing storage falls back to defaults', () => {
  assert.equal(nav.loadNav(null).view, 'floor');
  assert.equal(nav.loadNav(memStorage()).view, 'floor');
  assert.equal(nav.loadNav(memStorage({ 'cth.nav': '{not json' })).view, 'floor');
  assert.equal(nav.loadNav(memStorage({ 'cth.nav': '[1,2]' })).view, 'floor');
  assert.equal(nav.loadNav(memStorage({ 'cth.nav': 'null' })).view, 'floor');
  const odd = nav.loadNav(memStorage({ 'cth.nav': JSON.stringify({
    view: 'mars', agentId: 7, railCollapsed: 'yes', inboxCollapsed: 'sometimes', subByAgent: { a1: 'git', a2: 'bogus', '': 'git' }
  }) }));
  assert.equal(odd.view, 'floor');
  assert.equal(odd.agentId, undefined);
  assert.equal(odd.railCollapsed, false);
  assert.equal(odd.inboxCollapsed, 'auto');
  assert.deepEqual(odd.subByAgent, { a1: 'git' });
  // A saved workspace without an agent is not a place: back to the floor.
  assert.equal(nav.loadNav(memStorage({ 'cth.nav': JSON.stringify({ view: 'workspace' }) })).view, 'floor');
  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('full'); } };
  assert.equal(nav.loadNav(throwing).view, 'floor');
  assert.doesNotThrow(() => nav.saveNav(nav.initialNav(), throwing));
});

test('loadNav and saveNav are safe with no window', () => {
  assert.equal(typeof globalThis.window, 'undefined');
  assert.equal(nav.loadNav().view, 'floor');
  assert.doesNotThrow(() => nav.saveNav(nav.initialNav()));
});

test('the inbox is not a stage view: going there opens the region where the person is', () => {
  let n = nav.navigateNav(nav.initialNav(), { view: 'board' });
  n = { ...n, inboxCollapsed: true };
  const open = nav.navigateNav(n, { view: 'inbox' });
  assert.equal(open.view, 'board', 'stays on the board');
  assert.equal(open.inboxCollapsed, false, 'the region opens');
  assert.deepEqual(open.back, n.back, 'no history');
  assert.equal(nav.navigateNav(open, { view: 'inbox' }), open, 'already open: same object');
  // From a workspace too, the agent and tab stay.
  let w = nav.navigateNav(nav.initialNav(), { view: 'workspace', agentId: 'a1', sub: 'git' });
  w = nav.navigateNav({ ...w, inboxCollapsed: 'auto' }, { view: 'inbox' });
  assert.equal(w.view, 'workspace');
  assert.equal(w.agentId, 'a1');
  assert.equal(w.sub, 'git');
  assert.equal(w.inboxCollapsed, false);
  // The Command Center's ask-me tab still names the inbox; navigating there opens the region.
  assert.equal(nav.navigateNav(n, nav.ccTabToNav('askme', 'god')).inboxCollapsed, false);
  assert.equal(open.drawerOpen, false, 'off the floor the drawer stays shut');
});

test('on the floor the inbox is a drawer with its own flag: going there opens it, leaving the floor closes it', () => {
  let n = { ...nav.initialNav(), inboxCollapsed: true };
  assert.equal(n.drawerOpen, false);
  const open = nav.navigateNav(n, { view: 'inbox' });
  assert.equal(open.view, 'floor');
  assert.equal(open.drawerOpen, true, 'the drawer opens');
  assert.equal(open.inboxCollapsed, true, "the region's own fold is not touched");
  assert.equal(nav.navigateNav(open, { view: 'inbox' }), open, 'already open: same object');
  // Leaving the floor closes the drawer; coming back does not reopen it.
  const board = nav.navigateNav(open, { view: 'board' });
  assert.equal(board.drawerOpen, false);
  assert.equal(board.inboxCollapsed, true, 'the region stays as it was');
  assert.equal(nav.navBackNav(board).drawerOpen, false);
  // Close: the drawer on the floor, the region elsewhere.
  assert.equal(nav.closeInboxNav(open).drawerOpen, false);
  assert.equal(nav.closeInboxNav(open).inboxCollapsed, true);
  const region = nav.openInboxNav({ ...board, inboxCollapsed: 'auto' });
  assert.equal(region.inboxCollapsed, false);
  assert.equal(region.drawerOpen, false);
  assert.equal(nav.closeInboxNav(region).inboxCollapsed, true);
  // Not saved: a reload starts with the drawer closed.
  assert.equal('drawerOpen' in nav.persistableNav(open), false);
});

test('a saved nav on the old inbox view loads on the floor with the drawer open', () => {
  const storage = memStorage({ [nav.NAV_STORAGE_KEY]: JSON.stringify({ view: 'inbox', railCollapsed: false, inboxCollapsed: true, subByAgent: {} }) });
  const n = nav.loadNav(storage);
  assert.equal(n.view, 'floor');
  assert.equal(n.drawerOpen, true);
  assert.equal(n.inboxCollapsed, true, "the region's saved fold keeps its meaning");
  assert.equal(nav.initialNav({ view: 'inbox' }).view, 'floor');
});

test('how the inbox shows: folded, a region beside the stage, or a drawer over the floor', () => {
  // Off the floor: the region, 'auto' following the window width; the drawer flag does not count there.
  assert.equal(nav.inboxShown('auto', 1920, 'board', false), 'region');
  assert.equal(nav.inboxShown('auto', 1366, 'board', false), 'folded');
  assert.equal(nav.inboxShown(false, 1366, 'workspace', false), 'region');
  assert.equal(nav.inboxShown(true, 1920, 'chat', true), 'folded');
  // On the floor only the drawer flag counts.
  assert.equal(nav.inboxShown('auto', 1920, 'floor', false), 'folded');
  assert.equal(nav.inboxShown(false, 1920, 'floor', false), 'folded', 'an open region does not cover the floor');
  assert.equal(nav.inboxShown(true, 1366, 'floor', true), 'drawer');
});

test('the rail folds to its narrow column under 1440 on the floor, under 1280 elsewhere', () => {
  assert.equal(nav.railNarrow('floor', 1366), true);
  assert.equal(nav.railNarrow('floor', 1439), true);
  assert.equal(nav.railNarrow('floor', 1440), false);
  assert.equal(nav.railNarrow('board', 1366), false);
  assert.equal(nav.railNarrow('board', 1279), true);
  assert.equal(nav.railNarrow('workspace', 1280), false);
});

test("the rail's auto fold keeps the owner's own choice on the floor", () => {
  const step = (o) => nav.railAutoFold({ narrow: false, collapsed: false, autoFolded: false, onFloor: false, ownerOpenedOnFloor: false, ...o });
  assert.equal(step({ narrow: true }), 'fold');
  assert.equal(step({ narrow: true, onFloor: true }), 'fold');
  // The owner opened it on the floor: back on the floor it stays open.
  assert.equal(step({ narrow: true, onFloor: true, ownerOpenedOnFloor: true }), null);
  // That choice is the floor's only: under 1280 elsewhere it still folds.
  assert.equal(step({ narrow: true, onFloor: false, ownerOpenedOnFloor: true }), 'fold');
  assert.equal(step({ narrow: true, collapsed: true }), null, 'already folded');
  // Wide again: what folded by itself comes back; an open rail just drops the mark.
  assert.equal(step({ collapsed: true, autoFolded: true }), 'open');
  assert.equal(step({ collapsed: false, autoFolded: true }), 'clearMark');
  assert.equal(step({ collapsed: true }), null, 'the owner folded it: it stays');
});

test('inbox auto fold follows the window width', () => {
  assert.equal(nav.inboxFolded('auto', 1439), true);
  assert.equal(nav.inboxFolded('auto', 1440), false);
  assert.equal(nav.inboxFolded(true, 2000), true);
  assert.equal(nav.inboxFolded(false, 800), false);
});

// Office cleanup (spec goal 10, audit F9): the workspace keeps Terminal, History
// (with traces inside), Skills & MCP, Git, and Plan for the manager. Messages,
// Traces and Notes are no longer tabs; a saved or requested one lands on the
// nearest tab that is left.
test('the old Messages, Traces and Notes tabs map to the nearest tab', () => {
  assert.equal(nav.normalizeSub('messages'), 'history');
  assert.equal(nav.normalizeSub('traces'), 'history');
  assert.equal(nav.normalizeSub('notes'), 'terminal');
  for (const s of ['terminal', 'history', 'git', 'plan', 'tools']) assert.equal(nav.normalizeSub(s), s);
  for (const s of ['', 'chat', 42, null, undefined]) assert.equal(nav.normalizeSub(s), undefined, String(s));
  assert.equal(nav.isNavSub('messages'), false);
  assert.equal(nav.isNavSub('notes'), false);
});

test('a saved nav with an old tab loads on the nearest tab', () => {
  const raw = JSON.stringify({
    view: 'workspace', agentId: 'a1', railCollapsed: false, inboxCollapsed: 'auto',
    subByAgent: { a1: 'messages', a2: 'traces', a3: 'notes', a4: 'git', a5: 'bogus' }
  });
  const parsed = nav.parsePersistedNav(raw);
  assert.deepEqual(parsed.subByAgent, { a1: 'history', a2: 'history', a3: 'terminal', a4: 'git' });
  const n = nav.initialNav(parsed);
  assert.equal(n.view, 'workspace');
  assert.equal(n.sub, 'history');
  // The old Traces tab opens History on its traces; the others do not.
  assert.equal(nav.opensOnTraces('a2'), true);
  assert.equal(nav.opensOnTraces('a1'), false);
  nav.clearOpensOnTraces('a2');
  assert.equal(nav.opensOnTraces('a2'), false);
  // A seed that still carries an old sub directly is mapped too.
  assert.equal(nav.initialNav({ view: 'workspace', agentId: 'a1', sub: 'notes' }).sub, 'terminal');
});

test('navigating to an old tab lands on the nearest one', () => {
  let n = nav.navigateNav(nav.initialNav(), { view: 'workspace', agentId: 'a1', sub: 'traces' });
  assert.equal(n.sub, 'history');
  n = nav.navigateNav(n, { view: 'workspace', agentId: 'a1', sub: 'notes' });
  assert.equal(n.sub, 'terminal');
  assert.deepEqual(n.subByAgent, { a1: 'terminal' });
});

test("workspaceTab: Plan is the manager's only; anything else unknown is the terminal", () => {
  assert.equal(nav.workspaceTab('plan', true), 'plan');
  assert.equal(nav.workspaceTab('plan', false), 'terminal');
  assert.equal(nav.workspaceTab(undefined, false), 'terminal');
  assert.equal(nav.workspaceTab('git', false), 'git');
  assert.equal(nav.workspaceTab('messages', false), 'history');
  assert.equal(nav.workspaceTab('notes', true), 'terminal');
});
