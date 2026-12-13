'use strict';

// The manager's Plan tab after the office cleanup (Task 6, spec goal 14,
// audit F4): the plan itself (steps, each step's card, owner, reviewer,
// state, done-when count) and what waits for the owner's approval, not the
// old Command Center with ten tabs that repeat five views. The model is
// behaviour-tested in test/plan-page-model.test.cjs; here, the wiring.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const ws = read('src/renderer/src/shell/AgentWorkspace.tsx');
const page = read('src/renderer/src/shell/PlanPage.tsx');

/** Every .ts / .tsx file under src/renderer/src, as [relative path, source]. */
function rendererSources(dir = path.join(root, 'src/renderer/src')) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...rendererSources(full));
    else if (/\.tsx?$/.test(e.name)) out.push([path.relative(root, full).replace(/\\/g, '/'), fs.readFileSync(full, 'utf8')]);
  }
  return out;
}

test('the workspace no longer docks the Command Center; Plan shows the plan page', () => {
  assert.doesNotMatch(ws, /CommandCenterPanel/);
  assert.doesNotMatch(ws, /ccTabRequest|PLAN_CC_TABS|GodPlan/, 'no Command-Center tab plumbing is left in the workspace');
  assert.match(ws, /\{sub === 'plan' && isGod && \(\s*<div className="mc-ws-panel" \{\.\.\.tabPanelProps\(idBase, 'plan'\)\}>\s*<PlanPage god=\{agent\} \/>/);
  // Plan has no terminal of its own now, so the pooled terminal stays mounted under it like under every tab.
  assert.match(ws, /<TerminalPanel agent=\{agent\} shown=\{sub === 'terminal'\}/);
  assert.doesNotMatch(ws, /sub !== 'plan' && <TerminalPanel/);
});

test('only the classic tree still imports CommandCenterPanel', () => {
  const importers = rendererSources()
    .filter(([, src]) => /import\s*\{[^}]*\bCommandCenterPanel\b[^}]*\}\s*from/.test(src))
    .map(([p]) => p)
    .sort();
  assert.deepEqual(importers, ['src/renderer/src/App.tsx', 'src/renderer/src/components/FullscreenTerminal.tsx']);
});

test('the plan page: the ribbon\'s plan, the board\'s cards, the meetings and the Full Build plans', () => {
  assert.match(page, /const plan = useGodPlan\(\);/);
  assert.match(page, /planRows\(plan, tasks\)/);
  // Only the build the Full Build bar shows (shared/fullBuild shownBuild, the bar's own pick).
  assert.match(page, /const build = shownBuild\(builds\);/);
  assert.match(page, /waitingForOwner\(meetings, build, /);
  const bar = read('src/renderer/src/components/FullBuildBar.tsx');
  assert.match(bar, /const s = shownBuild\(list\);/);
  assert.doesNotMatch(bar, /function pick\(/);
  assert.match(page, /useMeetings\(\)/);
  assert.match(page, /window\.cth\.fullBuildList\(\)/);
  // A step's card opens its detail; its owner and reviewer are named.
  assert.match(page, /openTaskDetail\(row\.cardId\)/);
  assert.match(page, /shell\.workspace\.planPage\.owner/);
  assert.match(page, /shell\.workspace\.planPage\.reviewer/);
  assert.match(page, /shell\.workspace\.planPage\.checks/);
  assert.match(page, /shell\.workspace\.planPage\.coder/);
  // A build's project name is read again when a project id it does not know yet appears.
  assert.match(page, /const missing = ids\.filter\(\(id\) => !projects\.some\(\(p\) => p\.id === id\)\)/);
  assert.match(page, /\}, \[missing\]\);/);
});

test('board.md stays readable: a folded section at the end of the plan page', () => {
  assert.match(page, /<details className="mc-plan-board" onToggle=/);
  assert.match(page, /<summary>\{t\('shell\.workspace\.planPage\.board'\)\}<\/summary>/);
  // Read only while open (the board polls), shown as text in the reader's direction.
  assert.match(page, /\{boardOpen && <BoardText \/>\}/);
  assert.match(page, /const board = useHiveBoardText\(\);/);
  assert.match(page, /<pre className="mc-plan-board-text" dir="auto">\{board\}<\/pre>/);
  assert.ok(page.lastIndexOf('<details') > page.lastIndexOf('planPage.waitingTitle'), 'after the waiting list');
});

test('waiting items go where the owner approves; the page never approves anything itself', () => {
  assert.match(page, /navigate\(\{ view: 'chat', meetingId: w\.id \}\)/, 'a meeting opens its group');
  assert.match(page, /navigate\(\{ view: 'chat', agentId: god\.id \}\)/, 'a Full Build plan opens the manager\'s chat (its Build it bar)');
  assert.doesNotMatch(page, /meetingApprove|meetingPickOpinion|fullBuildBuild|fullBuildStart|hivePatchTask/);
});

test('the ribbon and the page share one reader of the plan: one poll, not two', () => {
  const ribbon = read('src/renderer/src/shell/PlanRibbon.tsx');
  const source = read('src/renderer/src/shell/godPlanSource.ts');
  assert.match(source, /export function useGodPlan\(\): Plan \| null \{\s*return useSyncExternalStore\(subscribe, snapshot, snapshot\);/);
  assert.equal((source.match(/setInterval\(/g) ?? []).length, 1);
  assert.match(source, /if \(listeners\.size === 1\) start\(\);/);
  for (const [name, src] of [['PlanRibbon', ribbon], ['PlanPage', page]]) {
    assert.match(src, /import \{ useGodPlan \} from '\.\/godPlanSource';/, name);
    assert.doesNotMatch(src, /hiveMessages|pickPlan\(/, `${name} reads the plan itself`);
  }
});

test('the manager names each plan step\'s card key (so the Plan tab finds the card)', () => {
  const prompt = read('src/main/hive/agentPrompt.ts');
  const rule = prompt.slice(prompt.indexOf("11. PLAN FIRST, REPORT LAST."), prompt.indexOf("'12. REVIEW BEFORE DONE."));
  // On his screen (the chat channel: he answers the person there, not by mail); the plan source reads his chat.
  // Once the card exists, else the piece's title: a meeting or Full Build plan has no cards before approval (rule 15).
  assert.match(rule, /Write the plan as a numbered list, one step per line, each naming its card key once the card exists, else the piece's title \(e\.g\. "2\. V53-299 login API, pam"\), on your screen and in the plan section of board\.md\./);
});

test('no copy points the owner at the Command Center any more', () => {
  const dir = path.join(root, 'src/renderer/src/i18n/locales');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.ok(j.queueComposer.pausedTitle.includes(j.mission.bar.autoDelivery), `${f} queueComposer.pausedTitle names the bar's switch`);
    assert.ok(j.editAgent.engineNote.includes(j.agentActions.restart), `${f} editAgent.engineNote names Restart & continue`);
    assert.ok(j.editAgent.engineNote.includes(j.shell.workspace.more), `${f} editAgent.engineNote names the ⋯ menu`);
  }
});

test('Command-Center requests reach the views: Fleet tabs, and the order line takes the dispatch seed', () => {
  const store = read('src/renderer/src/store/store.ts');
  const at = store.indexOf('requestCommandCenterTab: (tab) => {');
  assert.ok(at > 0);
  const body = store.slice(at, store.indexOf('\n  },', at));
  assert.match(body, /const fleetTab = ccTabFleetTab\(tab\);/);
  assert.match(body, /if \(fleetTab\) openFleetTab\(fleetTab\);/);
  const line = read('src/renderer/src/shell/OrderLine.tsx');
  assert.match(line, /const dispatchSeed = useStore\(\(s\) => s\.dispatchSeedRequest\);/);
  assert.match(line, /dispatchSeed\.seq <= seedTaken/);
  // FleetView's tab door lives in a module the store can import without a cycle.
  const fleetTab = read('src/renderer/src/views/fleet/fleetTab.ts');
  assert.match(fleetTab, /export function openFleetTab\(tab: FleetTab\): void/);
  assert.doesNotMatch(fleetTab, /from '@\/store\/store'|from 'react'/);
});

test('the plan page\'s words exist in every locale', () => {
  const dir = path.join(root, 'src/renderer/src/i18n/locales');
  const keys = ['label', 'fromMessage', 'fromBoard', 'emptyTitle', 'emptyBody', 'noCard', 'cardOpen', 'owner', 'noOwner',
    'reviewer', 'noReviewer', 'coder', 'writers', 'checks', 'planned', 'waitingTitle', 'waitingNone', 'meeting', 'buildReady',
    'buildDraft', 'openGroup', 'openChat', 'board', 'boardEmpty'];
  const files = fs.readdirSync(dir).filter((x) => x.endsWith('.json'));
  assert.equal(files.length, 11);
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const k of keys) assert.equal(typeof j.shell.workspace.planPage?.[k], 'string', `${f} shell.workspace.planPage.${k}`);
  }
});

// Fix wave 1 (visual check 10): on the manager's own Plan tab the ribbon would repeat the tab's count and link to itself.
test('the plan ribbon hides on the manager\'s Plan tab', () => {
  const ribbon = read('src/renderer/src/shell/PlanRibbon.tsx');
  assert.match(ribbon, /const onPlanTab = useStore\(\(s\) => s\.nav\.view === 'workspace'\s*&& workspaceTab\(s\.nav\.sub, !!s\.agents\.find\(\(a\) => a\.id === s\.nav\.agentId\)\?\.isGod\) === 'plan'\);/);
  assert.match(ribbon, /if \(!plan \|\| plan\.steps\.length === 0 \|\| onPlanTab\) return null;/);
});
