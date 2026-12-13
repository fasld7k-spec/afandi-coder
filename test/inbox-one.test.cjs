'use strict';

// Office cleanup Task 4 (audit F3, F11, F15): one inbox (the end-side region,
// a drawer over the floor), one count rule (urgent: P0 + P1) for every badge,
// and the opened question row without its repeated line and with fewer
// buttons.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const M = loadTs('src/renderer/src/inbox/inboxModel.ts');
const LOCALES = path.resolve(__dirname, '..', 'src/renderer/src/i18n/locales');

const entry = (kind, priority) => ({ kind, priority });

test('one count rule: urgent (P0 and P1), in total and per kind', () => {
  const items = [entry('question', 0), entry('question', 2), entry('approval', 1), entry('minutes', 2), entry('minutes', 1), entry('alert', 3)];
  const c = M.inboxCounts(items);
  assert.equal(c.urgent, 3);
  assert.equal(c.p0, 1);
  // No Messages chip (chat channel): minutes count under All only.
  assert.deepEqual(c.byFilter, { all: 6, question: 2, approval: 1, review: 0, alert: 1 });
  assert.deepEqual(c.urgentBy, { all: 3, question: 1, approval: 1, review: 0, alert: 0 });
  assert.deepEqual([...M.INBOX_FILTERS], ['all', 'question', 'approval', 'review', 'alert']);
});

test('every inbox badge counts urgent items: the rail row, the folded column, the header', () => {
  const rail = read('src/renderer/src/shell/ProjectRail.tsx');
  assert.ok(!/function useInboxCount/.test(rail), 'the old needs-you + asks count is gone');
  assert.match(rail, /inboxCounts\(.*\)\.urgent/);
  const panel = read('src/renderer/src/inbox/InboxPanel.tsx');
  assert.ok(!/counts\.byFilter\.all > 0 &&/.test(panel), 'no badge shows the all count');
  assert.match(panel, /counts\.urgentBy\[k\.filter\]/);
  // Kind chips with nothing in them are hidden (the one picked stays, so it can be left).
  assert.match(panel, /f === 'all' \|\| inbox\.filter === f \|\| counts\.byFilter\[f\] > 0/);
});

test('the opened question does not repeat its title', () => {
  // The title is the headline: only the rest shows.
  assert.equal(M.questionRest('How many tries?', 'How many tries?\n\nOne address, per hour.'), 'One address, per hour.');
  // The whole question is the title: nothing more to show.
  assert.equal(M.questionRest('How many tries?', 'How many tries?'), null);
  assert.equal(M.questionRest('How many  tries?', ' How many tries? \n'), null, 'spaces do not count');
  // A title that is not the question's headline: the whole question shows.
  assert.equal(M.questionRest('Pick a plan', 'Which of these?\nA or B'), 'Which of these?\nA or B');
});

test('the inbox is not a stage view any more; on the floor it opens as a drawer', () => {
  const stage = read('src/renderer/src/shell/Stage.tsx');
  assert.ok(!/case 'inbox'/.test(stage));
  assert.ok(!/InboxPanel/.test(stage));
  const shell = read('src/renderer/src/shell/MissionShell.tsx');
  assert.match(shell, /inboxShown\(/);
  assert.match(shell, /railNarrow\(/);
  assert.match(shell, /mc-inbox-drawer/);
  assert.ok(!/inboxIsStage/.test(shell));
  const panel = read('src/renderer/src/inbox/InboxPanel.tsx');
  assert.ok(!/'stage'/.test(panel), 'no stage variant');
  // The rail's Inbox row opens (and focuses) the region; it is "current" while the inbox shows.
  assert.match(read('src/renderer/src/store/store.ts'), /requestInboxFocus\(\)/);
  assert.match(read('src/renderer/src/shell/ProjectRail.tsx'), /inboxShown\(/);
});

test('the question row: take the recommended, no Reject on a choice question, the rest under ⋯', () => {
  const item = read('src/renderer/src/inbox/InboxItem.tsx');
  assert.match(item, /inbox\.takeRecommended/);
  assert.match(item, /questionRest\(/);
  // Reject shows only on a question with no choices.
  assert.match(item, /!ask\.hasOptions && \(/);
  // Archive, pin and why-here sit in the row's ⋯ menu.
  assert.match(item, /function RowMenu/);
  assert.match(item, /data-inbox-more/);
  for (const file of fs.readdirSync(LOCALES).filter((f) => f.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8'));
    for (const k of ['takeRecommended', 'more']) assert.equal(typeof j.inbox[k], 'string', `${file} inbox.${k}`);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(LOCALES, 'ar.json'), 'utf8')).inbox;
  assert.equal(ar.takeRecommended, 'خد الموصى به');
});

// Fix round 1 (review of Task 4).

test("the row's ⋯ is a valid menu: only menu items in it, the reasons beside it, focus inside, arrow keys", () => {
  const item = read('src/renderer/src/inbox/InboxItem.tsx');
  const start = item.indexOf('function RowMenu');
  const menu = item.slice(start, item.indexOf('\nfunction ', start + 10));
  assert.match(menu, /role="menu"/);
  assert.match(menu, /listKeyStep\(/);
  assert.match(menu, /\.focus\(\)/);
  // The reasons list is not inside the role="menu" element.
  const open = menu.indexOf('role="menu"');
  const close = menu.indexOf('</div>', open);
  const reasons = menu.indexOf('mc-inbox-menu-why');
  assert.ok(reasons > close, 'the reasons sit after the menu');
});

test('the rail Inbox row is a true toggle, reading the shell width', () => {
  const rail = read('src/renderer/src/shell/ProjectRail.tsx');
  assert.match(rail, /toggleInbox\(\)/);
  assert.ok(!/addEventListener\('resize'/.test(rail), 'no second resize listener');
  assert.match(rail, /viewportWidth/);
  assert.match(read('src/renderer/src/shell/MissionShell.tsx'), /<ProjectRail config=\{config\} viewportWidth=\{vpWidth\} \/>/);
  const store = read('src/renderer/src/store/store.ts');
  assert.match(store, /toggleInbox: \(\) =>/);
});

test('the drawer: under the bar by its token, focus to the list when opened, back to the opener when closed', () => {
  const css = read('src/renderer/src/shell/shell.css');
  const drawer = css.slice(css.indexOf('.mc-inbox-drawer {'), css.indexOf('}', css.indexOf('.mc-inbox-drawer {')));
  // Visual check 6: it ends above the order line, so the order line's Send stays in reach while it is open.
  assert.match(drawer, /inset-block: var\(--mc-bar-h\) calc\(var\(--mc-order-h\) \+ var\(--mc-gap-zone\)\)/);
  assert.match(read('src/renderer/src/design/tokens.css'), /--mc-bar-h:\s*44px/);
  assert.match(read('src/renderer/src/design/tokens.css'), /--mc-order-h:\s*52px/);
  const order = css.slice(css.indexOf('.mc-order-line {'), css.indexOf('}', css.indexOf('.mc-order-line {')));
  assert.match(order, /height: var\(--mc-order-h\);/);
  const shell = read('src/renderer/src/shell/MissionShell.tsx');
  assert.match(shell, /requestInboxFocus\(\)/);
  assert.match(shell, /opener\.current/);
  assert.match(shell, /data-inbox-open/);
});

// Fix wave 1 (visual check of main, low items).
test('the note box reads the UI direction while empty, so the Arabic placeholder is not scrambled', () => {
  const item = read('src/renderer/src/inbox/InboxItem.tsx');
  assert.match(item, /className="mc-inbox-note"[\s\S]{0,300}dir=\{rtl \? \(ask\.note\.trim\(\) \? 'auto' : 'rtl'\) : undefined\}/);
});

test('the folded column: a question is "?", never the info "i", and each count sits inside its button', () => {
  const panel = read('src/renderer/src/inbox/InboxPanel.tsx');
  assert.match(panel, /\{ filter: 'question', glyph: '\?' \}/);
  assert.doesNotMatch(panel, /icon: 'info'/);
  const css = read('src/renderer/src/inbox/inbox.css');
  const pill = css.slice(css.indexOf('.mc-inbox-folded-kind em {'), css.indexOf('}', css.indexOf('.mc-inbox-folded-kind em {')));
  assert.doesNotMatch(pill, /position: absolute|inset-/);
});

test('day counts and the snooze time go through the digits setting, never written into a locale', () => {
  const ar = fs.readFileSync(path.join(LOCALES, 'ar.json'), 'utf8');
  assert.doesNotMatch(ar, /[٠-٩]/, 'no Arabic-Indic digit hard-coded in ar.json');
  for (const f of fs.readdirSync(LOCALES).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(LOCALES, f), 'utf8'));
    assert.match(j.inbox.history, /\{\{days\}\}/, `${f} inbox.history`);
    assert.match(j.inbox.historyEmpty, /\{\{days\}\}/, `${f} inbox.historyEmpty`);
    assert.match(j.board.filter.doneRecent, /\{\{days\}\}/, `${f} board.filter.doneRecent`);
    assert.match(j.inbox.snoozeChoice.tomorrow, /\{\{time\}\}/, `${f} inbox.snoozeChoice.tomorrow`);
  }
  assert.equal(M.HISTORY_MS, M.HISTORY_DAYS * 24 * 60 * 60 * 1000);
  const panel = read('src/renderer/src/inbox/InboxPanel.tsx');
  assert.match(panel, /t\('inbox\.history', \{ days: fmt\(HISTORY_DAYS\) \}\)/);
  assert.match(panel, /t\('inbox\.historyEmpty', \{ days \}\)/);
  assert.match(read('src/renderer/src/inbox/InboxItem.tsx'), /t\(`inbox\.snoozeChoice\.\$\{c\}`, \{ time: fmt\(TOMORROW_TIME\) \}\)/);
  assert.match(read('src/renderer/src/views/BoardView.tsx'), /t\('board\.filter\.doneRecent', \{ days: fmt\(DONE_RECENT_DAYS\) \}\)/);
});

test('no setting names the Classic layout any more; auto-compact points at Team › Timers', () => {
  for (const f of fs.readdirSync(LOCALES).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(LOCALES, f), 'utf8'));
    const d = j.settings.general.autoCompactDesc;
    assert.doesNotMatch(d, /Classic|Klasik|클래식/, f);
    assert.ok(d.includes(`${j.mission.rail.views.fleet} › ${j.fleet.tabs.triggers}`), `${f} names Team › Timers in its own words`);
  }
});

// UI polish (visual check of main, new bug 3).
test('while the plan ribbon shows, the drawer ends above it too, so «Open the plan» stays in reach', () => {
  const css = read('src/renderer/src/shell/shell.css');
  const sel = '.mc-shell:has(.mc-plan-ribbon) ~ .mc-inbox-drawer {';
  assert.ok(css.includes(sel), 'the drawer is a sibling after .mc-shell and reads the ribbon through it');
  const rule = css.slice(css.indexOf(sel), css.indexOf('}', css.indexOf(sel)));
  assert.match(rule, /inset-block-end: calc\(var\(--mc-order-h\) \+ var\(--mc-gap-zone\) \+ var\(--mc-ribbon-h\)\);/);
  assert.match(read('src/renderer/src/design/tokens.css'), /--mc-ribbon-h:\s*28px/);
  const ribbon = css.slice(css.indexOf('.mc-plan-ribbon {'), css.indexOf('}', css.indexOf('.mc-plan-ribbon {')));
  assert.match(ribbon, /height: var\(--mc-ribbon-h\);/);
  // The DOM the selector relies on: the drawer renders right after the shell's grid, the ribbon inside it.
  const shell = read('src/renderer/src/shell/MissionShell.tsx');
  assert.ok(shell.indexOf('className="mc-shell"') < shell.indexOf("{inboxShows === 'drawer' && ("));
  assert.match(read('src/renderer/src/shell/PlanRibbon.tsx'), /className="mc-plan-ribbon mc-plan"/);
  assert.match(read('src/renderer/src/shell/Stage.tsx'), /<PlanRibbon \/>/);
});
