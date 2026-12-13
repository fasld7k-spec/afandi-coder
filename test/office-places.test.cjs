'use strict';

// Office cleanup Task 5 (audit F1, F7, F8, F12, F14): the rail's five places and
// a folded More, Projects as a tab of the Team view, the same places in the
// palette, the G chords and the order line's /commands, the chat's one
// composer, the office's names, and the project card's three buttons and ⋯.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const LOCALES = path.join(root, 'src/renderer/src/i18n/locales');
const LOCALE_FILES = fs.readdirSync(LOCALES).filter((f) => f.endsWith('.json')).sort();
const locale = (f) => JSON.parse(fs.readFileSync(path.join(LOCALES, f), 'utf8'));
const get = (o, p) => p.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);

const nav = loadTs('src/renderer/src/store/nav.ts');
const rm = loadTs('src/renderer/src/shell/railModel.ts');
const grammar = loadTs('src/renderer/src/shell/orderGrammar.ts');
const fg = loadTs('src/renderer/src/scene/office/floorGlow.ts');

const PLACES = ['floor', 'chat', 'board', 'fleet', 'inbox', 'knowledge', 'journal', 'machines'];

test('the office has eight places: five on the rail, three under More', () => {
  assert.deepEqual([...rm.RAIL_PLACES], ['floor', 'chat', 'board', 'fleet', 'inbox']);
  assert.deepEqual([...rm.RAIL_MORE], ['knowledge', 'journal', 'machines']);
  assert.deepEqual([...rm.OFFICE_PLACES], PLACES);
});

test('every place has a G chord (machines gained M), and nothing else does', () => {
  assert.deepEqual(Object.keys(rm.VIEW_CHORDS).sort(), [...PLACES].sort());
  assert.equal(rm.viewForChord('m'), 'machines');
  assert.equal(rm.viewForChord('W'), 'fleet');
  const letters = Object.values(rm.VIEW_CHORDS);
  assert.equal(new Set(letters).size, letters.length, 'one letter per place');
});

test('the order line has a /command for every place (chat and machines added); /projects opens the Team tab', () => {
  assert.equal(grammar.commandFor('chat'), 'chat');
  assert.equal(grammar.commandFor('الشات'), 'chat');
  assert.equal(grammar.commandFor('machines'), 'machines');
  assert.equal(grammar.commandFor('الأجهزة'), 'machines');
  assert.equal(grammar.commandFor('team'), 'fleet');
  for (const p of PLACES) assert.ok(grammar.VIEW_COMMANDS.has(p), `/${p}`);
  const extra = [...grammar.VIEW_COMMANDS].filter((c) => !PLACES.includes(c));
  assert.deepEqual(extra, ['projects'], 'only /projects, a door to the Team view\'s Projects tab');
});

test('the palette\'s Go to lists the same places', () => {
  const cmds = read('src/renderer/src/shell/palette/commands.ts');
  assert.match(cmds, /export const GOTO_VIEWS: readonly NavView\[\] = OFFICE_PLACES;/);
});

test("'projects' stays a NavView but lands on the Team view", () => {
  assert.ok(nav.NAV_VIEWS.includes('projects'), 'kept for saved navs and doors');
  const n = nav.navigateNav(nav.initialNav(), { view: 'projects' });
  assert.equal(n.view, 'fleet');
  assert.deepEqual(n.back.map((s) => s.view), ['floor']);
  // Already on the Team view: no second history entry.
  assert.equal(nav.navigateNav(n, { view: 'projects' }), n);
  // The lens rides along, as on any place.
  assert.equal(nav.navigateNav(nav.initialNav(), { view: 'projects', lensProjectId: 'p1' }).lensProjectId, 'p1');
  // A nav saved on the old Projects view loads on the Team view.
  assert.equal(nav.parsePersistedNav(JSON.stringify({ view: 'projects' })).view, 'fleet');
  // The store opens the Projects tab for that door.
  const store = read('src/renderer/src/store/store.ts');
  assert.match(store, /if \(to\.view === 'projects'\) openFleetTab\('projects'\);/);
});

test('the Team view: Employees, Projects, Temps, Timers, Archive; Projects holds the cards, the editor and the meeting door', () => {
  const tabs = loadTs('src/renderer/src/views/fleet/fleetTab.ts');
  assert.deepEqual([...tabs.FLEET_TABS], ['employees', 'projects', 'workers', 'triggers', 'archive']);
  const fleet = read('src/renderer/src/views/FleetView.tsx');
  assert.match(fleet, /\{tab === 'projects' && <ProjectsView \/>\}/);
  assert.match(fleet, /t\('fleet\.tabs\.projects'\)/);
  const stage = read('src/renderer/src/shell/Stage.tsx');
  assert.doesNotMatch(stage, /ProjectsView/, 'no Projects stage view of its own');
  const projects = read('src/renderer/src/views/ProjectsView.tsx');
  assert.match(projects, /openOverlay\('meeting', \{ projectId: p\.id \}\)/, 'the meeting door');
  assert.match(projects, /<ProjectEditor/, 'the editor');
});

test('the chat has one composer: the order line draws nothing under the Chat view', () => {
  const line = read('src/renderer/src/shell/OrderLine.tsx').replace(/\r\n/g, '\n');
  const body = line.slice(line.indexOf('export function OrderLine()'));
  const early = body.indexOf("if (view === 'chat') return null;");
  assert.ok(early > 0, 'nothing drawn in the chat');
  // After every hook, so its prefill listener still runs there.
  assert.ok(!/\buse[A-Z]\w*\(/.test(body.slice(early, body.indexOf('\n}\n', early))), 'no hook after the early return');
  // A prefill to read first leaves the chat for the office, where the line shows; a send goes out as it is.
  assert.match(line, /if \(!sendNow && st\.nav\.view === 'chat'\) st\.navigate\(\{ view: 'floor' \}\);/);
});

test('the rail: Office, Chat, Board, Team, Inbox, then a folded More; no window action in its footer', () => {
  const rail = read('src/renderer/src/shell/ProjectRail.tsx');
  const order = ['floor', 'chat', 'board', 'fleet', 'inbox'].map((v) => rail.indexOf(`{ view: '${v}', glyph:`));
  assert.ok(order.every((i) => i > 0), 'each place is a row');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in this order');
  const more = rail.indexOf('const MORE_VIEWS');
  assert.ok(more > order[4], 'More comes after the five');
  for (const v of ['knowledge', 'journal', 'machines']) assert.ok(rail.indexOf(`{ view: '${v}', glyph:`) > more, `${v} is under More`);
  assert.match(rail, /t\('mission\.rail\.more'\)/);
  assert.match(rail, /<MoreToggle open=\{moreShown\}/);
  assert.match(rail, /aria-expanded=\{open\}/);
  assert.doesNotMatch(rail, /newFloor/, 'Another office lives in the breadcrumb and the File menu only');
  assert.doesNotMatch(rail, /\{ view: 'projects'/, 'Projects is a Team tab');
});

test('the breadcrumb: no hive folder crumb; the focus menu and Another office', () => {
  const bar = read('src/renderer/src/shell/CommandBar.tsx');
  assert.doesNotMatch(bar, /hiveFolderName/);
  assert.match(bar, /t\('mission\.bar\.projectsHead'\)/);
  assert.match(bar, /window\.cth\.newFloor\(\)/);
  assert.match(bar, /t\('mission\.bar\.switchFloor'\)/);
  assert.match(read('src/main/windows.ts'), /label: 'Another Office…'/);
});

test('the floor colouring has no Project chip; the project focus dims the floor by itself', () => {
  assert.match(read('src/renderer/src/store/store.ts'), /export const FLOOR_LENSES: readonly FloorLens\[\] = \['status', 'cost', 'labels'\];/);
  const bar = read('src/renderer/src/shell/LensBar.tsx');
  assert.doesNotMatch(bar, /<select/);
  assert.doesNotMatch(bar, /pickProject/);
  assert.equal(fg.parseFloorLens('project'), null);
  assert.equal(fg.focusAlpha('p1', false, 1), fg.LENS_DIM_ALPHA);
  assert.equal(fg.focusAlpha('p1', true, 1), 1);
  assert.equal(fg.focusAlpha(undefined, false, 1), 1, 'no focus: nobody dims');
  assert.equal(fg.focusAlpha(null, false, 1), 1);
  // A project with no team on the floor: the office does not go dim (Ruling 20 review, minor 6).
  assert.equal(fg.focusAlpha('p1', false, 0), 1);
  const floor = read('src/renderer/src/scene/office/OfficeFloor.tsx');
  assert.match(floor, /const teamOnFloor = project \? st\.agents\.filter\(\(a\) => inTeam\(project\.members, a\.id, a\.name\)\)\.length : 0;/);
  assert.match(floor, /focusAlpha\(project\?\.id, member, teamOnFloor\)/);
});

test('the project card: Meeting, Order, Focus, and a ⋯ with Edit, Archive, Stop, Delete', () => {
  const src = read('src/renderer/src/views/ProjectsView.tsx');
  const card = src.slice(src.indexOf('function ProjectCard('), src.indexOf('function CardMenu('));
  assert.ok(card.length > 0);
  for (const k of ["t('shell.projects.meet')", "t('mission.projects.order')", "t('mission.projects.lens')"]) assert.ok(card.includes(k), k);
  assert.match(card, /<CardMenu /);
  assert.doesNotMatch(card, /t\('mission\.projects\.edit'\)/, 'Edit is in the ⋯');
  assert.doesNotMatch(src, /<StopButton/, 'Stop is in the ⋯, not a red button on the card');
  const menu = src.slice(src.indexOf('function CardMenu('));
  assert.match(menu, /aria-haspopup="menu"/);
  for (const k of ["t('mission.projects.edit')", "t('mission.projects.archive')", "t('stop.project')", "t('meeting.delete')"]) assert.ok(menu.includes(k), k);
  assert.match(menu, /<StopConfirm /, 'Stop asks first, as the button did');
});

test('Fleet names the manager «(المدير)» and draws the engine once', () => {
  const table = read('src/renderer/src/views/fleet/EmployeesTable.tsx');
  assert.doesNotMatch(table, /<AccountChip|import \{[^}]*\bAccountChip\b/);
  assert.match(table, /<AccountDot swatch=\{account\}/);
  // The chip is the legend's key now, nobody else's.
  assert.doesNotMatch(read('src/renderer/src/components/AccountChip.tsx'), /export function AccountChip\(/);
});

test('names in all 11 locales', () => {
  assert.equal(LOCALE_FILES.length, 11);
  const ar = locale('ar.json');
  const en = locale('en.json');
  assert.equal(get(ar, 'mission.rail.views.floor'), 'المكتب');
  assert.equal(get(en, 'mission.rail.views.floor'), 'Office');
  assert.equal(get(ar, 'mission.rail.views.fleet'), 'الفريق');
  assert.equal(get(en, 'mission.rail.views.fleet'), 'Team');
  assert.equal(get(ar, 'mission.rail.more'), 'المزيد');
  assert.equal(get(en, 'mission.rail.more'), 'More');
  assert.equal(get(ar, 'mission.bar.switchFloor'), 'مكتب تاني…');
  assert.equal(get(en, 'mission.bar.switchFloor'), 'Another office…');
  assert.equal(get(ar, 'mission.bar.projectsHead'), 'تركيز على مشروع');
  assert.equal(get(ar, 'mission.lens.toolbar'), 'تلوين المكتب');
  assert.equal(get(ar, 'commandCenter.godTag'), ' (المدير)');
  assert.equal(get(en, 'commandCenter.godTag'), ' (manager)');
  assert.doesNotMatch(JSON.stringify(ar.agentBuild), /Full Build/, 'البناء الشامل in Arabic');
  assert.match(get(ar, 'agentBuild.label'), /البناء الشامل/);
  for (const [f, v] of [['ar', get(ar, 'agentDetail.noPty')], ['en', get(en, 'agentDetail.noPty')]]) {
    assert.doesNotMatch(v, /PTY/, `${f}: a plain sentence for an empty terminal`);
  }
  for (const f of LOCALE_FILES) {
    const l = locale(f);
    for (const k of ['mission.rail.more', 'fleet.tabs.projects', 'mission.projects.more', 'shell.orderLine.command.chat', 'shell.orderLine.command.machines']) {
      assert.equal(typeof get(l, k), 'string', `${f}: ${k}`);
      assert.ok(get(l, k).trim(), `${f}: ${k} is empty`);
    }
    for (const k of ['mission.rail.newFloor', 'mission.rail.views.projects', 'shell.views.projects', 'mission.lens.project', 'mission.lens.pickProject']) {
      assert.equal(get(l, k), undefined, `${f}: ${k} is gone`);
    }
    // One word for the default intent: the badge says what the picked chip says.
    assert.equal(get(l, 'shell.orderLine.badgeIntent.request').toLowerCase(), get(l, 'shell.orderLine.chip.request').toLowerCase(), `${f}: badge = chip`);
    assert.doesNotMatch(get(l, 'commandCenter.godTag'), /god|الإله/i, `${f}: no god tag`);
  }
});

test('the narrow rail: a hot count sits on the glyph corner; an agent line is cut at its own end', () => {
  const rail = read('src/renderer/src/shell/ProjectRail.tsx');
  // Folded, only the hot counts show, outside the glyph's box.
  assert.match(rail, /\{collapsed && hot && count !== undefined && count > 0 && \(\s*<span data-rail-corner-badge/);
  assert.match(rail, /insetBlockStart: -7, insetInlineEnd: -11/);
  assert.match(rail, /\{!collapsed && count !== undefined && count > 0 && \(/);
  // An English action in the Arabic rail: dir="auto", so the ellipsis lands at the text's end.
  assert.match(rail, /<div data-rail-agent-line dir="auto" style=\{\{[^}]*textOverflow: 'ellipsis', textAlign: rtl \? 'right' : 'left'/);
});

test('Ruling 20: Another office is in the breadcrumb and the File menu only, not the palette', () => {
  const cmds = read('src/renderer/src/shell/palette/commands.ts');
  assert.doesNotMatch(cmds, /newFloor/);
  for (const f of LOCALE_FILES) assert.equal(get(locale(f), 'palette.cmd.newFloor'), undefined, `${f}: palette.cmd.newFloor is gone`);
});

test('Ruling 20: a nav saved on the old Projects view opens the Team view on its Projects tab', () => {
  nav.takeOpensOnProjects();
  assert.equal(nav.parsePersistedNav(JSON.stringify({ view: 'fleet' })).view, 'fleet');
  assert.equal(nav.takeOpensOnProjects(), false, 'a saved Team view keeps its last tab');
  assert.equal(nav.parsePersistedNav(JSON.stringify({ view: 'projects' })).view, 'fleet');
  assert.equal(nav.takeOpensOnProjects(), true, 'the old Projects view asks for its tab');
  assert.equal(nav.takeOpensOnProjects(), false, 'once');
  const tab = read('src/renderer/src/views/fleet/fleetTab.ts');
  assert.match(tab, /if \(takeOpensOnProjects\(\)\) \{\s*keepFleetTab\('projects'\);\s*return 'projects';/);
});

test('the hidden order line in the chat says how a send went in a toast', () => {
  const line = read('src/renderer/src/shell/OrderLine.tsx');
  assert.match(line, /if \(useStore\.getState\(\)\.nav\.view === 'chat'\) showToast\(msg, \{ tone: failed \? 'bad' : 'ok' \}\);/);
  assert.equal((line.match(/t\('commandCenter\.dispatchFailed', \{[^}]*\}\), true\)/g) ?? []).length, 2, 'both failures are marked failed');
});

test('the palette finds the Team row by "projects"; the Team tabs are named in all 11 locales', () => {
  const cmds = read('src/renderer/src/shell/palette/commands.ts');
  assert.match(cmds, /view === 'fleet' \? \['projects', en\('fleet\.tabs\.projects'\), t\('fleet\.tabs\.projects'\)\]/);
  assert.equal(get(locale('ar.json'), 'fleet.tabsLabel'), 'أقسام الفريق');
  assert.equal(get(locale('en.json'), 'fleet.tabsLabel'), 'Team sections');
  for (const f of LOCALE_FILES) assert.doesNotMatch(get(locale(f), 'fleet.tabsLabel'), /fleet|الأسطول/i, f);
});

test('the empty terminal speaks one register in Arabic and names today\'s door', () => {
  const ar = locale('ar.json').agentDetail;
  assert.equal(ar.noPty, 'مفيش جلسة شغّالة للموظف ده');
  assert.doesNotMatch(ar.noPtyDesc, /إضافة وكيل|لا توجد/);
  assert.match(ar.noPtyDesc, /«وظّف»/);
  assert.doesNotMatch(locale('en.json').agentDetail.noPtyDesc, /add agent/i);
});

test('More stays open on one of its places: disabled with a hint, not a dead click', () => {
  const rail = read('src/renderer/src/shell/ProjectRail.tsx');
  assert.match(rail, /onClick=\{pinned \? undefined : onToggle\}/);
  assert.match(rail, /aria-disabled=\{pinned \|\| undefined\}/);
  assert.match(rail, /title=\{pinned \? pinnedHint :/);
  assert.match(rail, /pinnedHint=\{t\('mission\.rail\.moreHere'\)\}/);
  for (const f of LOCALE_FILES) assert.ok(get(locale(f), 'mission.rail.moreHere'), `${f}: mission.rail.moreHere`);
});

// UI polish (visual check of main, new bugs 1, 2 and 4).
test('the Team tabs count in a neutral pill; the P0 red stays for urgent counts', () => {
  const css = read('src/renderer/src/components/ui/tabs.css');
  const badge = css.slice(css.indexOf('.mc-ui-tab-badge {'), css.indexOf('}', css.indexOf('.mc-ui-tab-badge {')));
  assert.doesNotMatch(badge, /--mc-p0|--mc-on-accent/);
  assert.match(badge, /background: var\(--mc-bg-sheet\);/);
  assert.match(badge, /color: var\(--mc-text-2\);/);
  // The Team view's counts are those quiet badges.
  const fleet = read('src/renderer/src/views/FleetView.tsx');
  assert.match(fleet, /key: 'employees', label: t\('fleet\.tabs\.employees'\), badge: <bdi>\{agentCount\}<\/bdi>/);
});

test('Timers: a closed schedule\'s prompt line keeps its own direction in Arabic, so the ellipsis cuts its end', () => {
  const src = read('src/renderer/src/components/triggers/SchedulesSection.tsx');
  const at = src.indexOf('<div data-mission-prompt');
  assert.ok(at > 0, 'the prompt line is marked');
  const line = src.slice(at, src.indexOf('</div>', at));
  assert.match(line, /^<div data-mission-prompt dir=\{rtl \? 'auto' : undefined\}/);
  assert.match(line, /textOverflow: 'ellipsis', whiteSpace: 'nowrap'/);
  assert.match(line, /mission\.body\.trim\(\) \|\| t\('schedulesSection\.noPrompt'\)/);
});

test('More\'s places sit indented under «More» on the wide rail, centred on the narrow one', () => {
  const rail = read('src/renderer/src/shell/ProjectRail.tsx');
  assert.match(rail, /<div id=\{MORE_LIST_ID\} role="group"[^>]*paddingInlineStart: collapsed \? 0 : MORE_INDENT \}\}>/);
  assert.match(rail, /const MORE_INDENT = 16;/);
  // Its rows are the same ViewRow as the five, so narrow they centre their glyph and draw no label.
  const list = rail.slice(rail.indexOf('<div id={MORE_LIST_ID}'), rail.indexOf('</div>', rail.indexOf('<div id={MORE_LIST_ID}')));
  assert.match(list, /<ViewRow[\s\S]*collapsed=\{collapsed\}/);
  assert.match(rail, /justifyContent: collapsed \? 'center' : 'flex-start'/);
});
