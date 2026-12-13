'use strict';

/**
 * G2 (office cleanup 2026-12-10): a card's "done when" checks. The manager writes
 * `doneWhen` (1-5 short, measurable lines) when he makes a card; the board card and
 * the task sheet show them; the author reports against each and the reviewer's
 * verdict names each. Cards without the field keep working.
 *
 * Pinned here: the tolerant reader (src/shared/doneWhen.ts), the board's preview,
 * the ledger parser keeping the field, the prompt and skill lines, the views that
 * draw it, its strings in every locale, and that a verdict going through the checks
 * still reads the same to the model record's review detection.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const dw = loadTs('src/shared/doneWhen.ts');
const { parseTasks } = loadTs('src/renderer/src/store/taskLedger.ts');
const { reviewVerdict } = loadTs('src/shared/modelRecord.ts');

test('a list of checks is kept, trimmed, blanks and non-text dropped', () => {
  assert.deepEqual(
    dw.parseDoneWhen(['  npm test passes on srv ', '', 7, null, 'the Save button\n  writes settings.json', '   ']),
    ['npm test passes on srv', 'the Save button writes settings.json']
  );
});

test('a card without checks reads as none, never a throw', () => {
  for (const raw of [undefined, null, 42, true, {}, [], [1, 2], '', '   ']) {
    assert.deepEqual(dw.parseDoneWhen(raw), [], `input ${JSON.stringify(raw)}`);
  }
});

test('one text instead of a list: one check per line, list marks dropped', () => {
  assert.deepEqual(dw.parseDoneWhen('npm test passes'), ['npm test passes']);
  assert.deepEqual(
    dw.parseDoneWhen('- tests pass\n* build is green\n2. the tab shows in Arabic\n\n[ ] no new warning'),
    ['tests pass', 'build is green', 'the tab shows in Arabic', 'no new warning']
  );
});

test('the same check twice is shown once', () => {
  assert.deepEqual(dw.parseDoneWhen(['tests pass', 'tests  pass', 'build is green']), ['tests pass', 'build is green']);
});

test('the board preview shows the first checks and counts the rest', () => {
  const five = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(dw.doneWhenPreview(five), { shown: ['a', 'b'], more: 3 });
  assert.deepEqual(dw.doneWhenPreview(['a']), { shown: ['a'], more: 0 });
  assert.deepEqual(dw.doneWhenPreview([]), { shown: [], more: 0 });
  assert.deepEqual(dw.doneWhenPreview(five, 4), { shown: ['a', 'b', 'c', 'd'], more: 1 });
  assert.equal(dw.DONE_WHEN_PREVIEW, 2);
});

test('parseTasks keeps a card\'s checks, reads done_when too, and leaves the key off when there are none', () => {
  const [a, b, c, d] = parseTasks({ tasks: [
    { id: 'a', doneWhen: ['tests pass', ' ', 'build is green'] },
    { id: 'b', done_when: '- the tab is RTL' },
    { id: 'c' },
    { id: 'd', doneWhen: [] }
  ] });
  assert.deepEqual(a.doneWhen, ['tests pass', 'build is green']);
  assert.deepEqual(b.doneWhen, ['the tab is RTL']);
  // Absent, not undefined: a key holding undefined would ride a spread over the on-disk card.
  assert.equal('doneWhen' in c, false);
  assert.equal('doneWhen' in d, false);
});

test('the manager makes every card with 1 to 5 measurable checks', () => {
  const prompt = read('src/main/hive/agentPrompt.ts');
  assert.match(prompt, /7\. TASKS\.JSON:[^']*"doneWhen": 1 to 5 short, measurable checks/);
  // Rule 12: the review goes through them, and "green" is the tests, not the checks.
  assert.match(prompt, /12\. REVIEW BEFORE DONE\.[^']*each "doneWhen" check/);
  assert.match(prompt, /12\. REVIEW BEFORE DONE\.[^']*the review passes and the tests are green/);
  assert.match(prompt, /12\. REVIEW BEFORE DONE\.[^']*starts with the line Verdict: passes, or Verdict: changes needed/);
  assert.doesNotMatch(prompt, /checks are green/);
});

test('the author reports against each check and the reviewer names each in the verdict', () => {
  const prompt = read('src/main/hive/agentPrompt.ts');
  assert.match(prompt, /report once to whoever gave it[^']*each "doneWhen" check of the card as met or not met/);
  assert.match(prompt, /When reviewing a card, start your verdict with the line Verdict: passes, or Verdict: changes needed, then name each "doneWhen" check as met or not met/);
  // Temps write and review cards too.
  assert.match(prompt, /YOU ARE A TEMP[^']*name each "doneWhen" check of your card as met or not met; a temp that reviews starts its verdict with the line Verdict: passes, or Verdict: changes needed\./);
  const docs = read('src/main/hive/docs.ts');
  assert.match(docs, /## Reviews: coder and reviewer talk directly[\s\S]*"doneWhen"[\s\S]*Verdict: passes[\s\S]*Verdict: changes needed/);
});

// The floor work card (2026-12-11): writers report how far their card is, and when it is in review.
// Final review: the writers get the sentence (worker and temp lines), not god's rule 7; a failed review puts
// "stage" back to "writing" (the sentence, rule 12 and the docs' Reviews section).
const WRITER_SENTENCE = 'While you write a card, set "progress" on it (a rough percent, 0 to 99) and "progressAt" (ISO time) each time you finish a real part of it; never 100 before it is done. When you hand it to its reviewer, set "stage": "review" on it; when the review comes back with changes needed, set "stage": "writing" again. The floor shows both above your head.';
const quoted = (src, head) => {
  const m = new RegExp(`'${head}([^'\\\\]|\\\\.)*'`).exec(src);
  assert.ok(m, `the line starting ${head}`);
  return m[0];
};

test('writers set "progress", "progressAt" and "stage" on their card: the worker and temp lines and the docs carry it', () => {
  const prompt = read('src/main/hive/agentPrompt.ts');
  assert.ok(quoted(prompt, 'Message "god" only when').includes(WRITER_SENTENCE), 'the worker line carries the writer sentence');
  assert.ok(quoted(prompt, 'YOU ARE A TEMP').includes(WRITER_SENTENCE), 'the temp line carries the writer sentence');
  const docs = read('src/main/hive/docs.ts');
  const section = docs.slice(docs.indexOf('## The work: board.md vs tasks.json'), docs.indexOf('## Compacting an agent'));
  assert.ok(section.replace(/\s+/g, ' ').includes(WRITER_SENTENCE), 'the tasks.json section of the docs carries it');
});

test('god\'s rule 7 says writers set the fields, not the writer sentence itself', () => {
  const r7 = quoted(read('src/main/hive/agentPrompt.ts'), '7\\. TASKS\\.JSON:');
  assert.ok(r7.includes('Writers set "progress", "progressAt" and "stage" on their own card; you do not.'), r7);
  assert.ok(!r7.includes('While you write a card'), 'rule 7 no longer carries the writer sentence');
});

test('a failed review sets "stage" back to "writing": rule 12 and the docs\' Reviews section', () => {
  const r12 = quoted(read('src/main/hive/agentPrompt.ts'), '12\\. REVIEW BEFORE DONE\\.');
  assert.match(r12, /When a review fails, set the card back to "doing" \(never leave it done\) and set its "stage" to "writing", send the findings/);
  const docs = read('src/main/hive/docs.ts');
  const reviews = docs.slice(docs.indexOf('## Reviews: coder and reviewer talk directly'), docs.indexOf('## Two solutions for a hard card'));
  assert.match(reviews.replace(/\s+/g, ' '), /When a review fails, set the card back to "doing" and set its "stage" to "writing"\./);
});

test('the team lead skill puts done on the card as doneWhen', () => {
  const skill = read('resources/skills/md-team-lead/SKILL.md');
  assert.match(skill, /"doneWhen"/);
  assert.match(skill, /each with "project", "kind", "doneWhen"/);
  // "Green" is the tests and CI, never the doneWhen checks.
  assert.match(skill, /its review passes and its tests are green/);
  assert.doesNotMatch(skill, /checks are green/);
});

test('a verdict that goes through each check reads the same to the review detection', () => {
  assert.equal(reviewVerdict('HAG-3: 1. npm test passes on srv: met. 2. Save writes settings.json: met. Verdict: passes.'), 'pass');
  assert.equal(reviewVerdict('HAG-3: 1. npm test passes on srv: met. 2. Save writes settings.json: not met. Verdict: changes needed.'), 'fail');
});

test('a Verdict line decides the review, whatever the echoed checks say', () => {
  // Subject, then the body as md-send writes it; the check text echoes words the whole-text rule reads.
  assert.equal(reviewVerdict('HAG-3 review\nVerdict: passes\n1. a rejected login shows the error: met'), 'pass');
  assert.equal(reviewVerdict('HAG-3 review\nVerdict: changes needed\n1. no changes needed to the API: met\n2. tests pass: not met'), 'fail');
  assert.equal(reviewVerdict('Verdict: passes'), 'pass');
  assert.equal(reviewVerdict('HAG-3\n**Verdict:** Changes needed.\n1. the form passes validation: met'), 'fail');
  // The first Verdict line counts; a later one is check text.
  assert.equal(reviewVerdict('HAG-3\nVerdict: passes\n1. "Verdict: changes needed" is shown on failure: met'), 'pass');
  // A Verdict line that says neither falls back to the whole text.
  assert.equal(reviewVerdict('HAG-3\nVerdict: see below\nchanges needed: the tab is LTR'), 'fail');
});

test('without a Verdict line the whole-text rule is unchanged', () => {
  assert.equal(reviewVerdict('Omar reviewed it: changes needed'), 'fail');
  assert.equal(reviewVerdict('Review: no changes needed, ship it'), 'pass');
  assert.equal(reviewVerdict('HAG-3 passes review\n1. a rejected login shows the error: met'), 'fail');
  assert.equal(reviewVerdict('started on it'), null);
  assert.equal(reviewVerdict(''), null);
});

test('the board card and the task sheet draw the checks', () => {
  const board = read('src/renderer/src/views/BoardView.tsx');
  assert.match(board, /doneWhenPreview\(task\.doneWhen/);
  assert.match(board, /t\('board\.doneWhenMore', \{ count:/);
  // Inside the card's button the list is presentational: no list roles there.
  assert.doesNotMatch(board, /role="list(item)?"/);
  const css = read('src/renderer/src/views/board.css');
  assert.match(css, /\.mc-board-card-checks\b/);
  // The card does not stretch its children: the checks and the two-writers line take the card's width themselves,
  // so a long check ellipsizes inside the card in both directions instead of running past it (visual check 1).
  for (const sel of ['.mc-board-card-checks', '.mc-board-card-twice']) {
    const rule = css.slice(css.indexOf(`${sel} {`), css.indexOf('}', css.indexOf(`${sel} {`)));
    assert.match(rule, /align-self: stretch;/, sel);
    assert.match(rule, /max-inline-size: 100%;/, sel);
  }
  const check = css.slice(css.indexOf('.mc-board-card-check {'), css.indexOf('}', css.indexOf('.mc-board-card-check {')));
  assert.match(check, /overflow: hidden;[\s\S]*text-overflow: ellipsis;[\s\S]*white-space: nowrap;/);
  const sheet = read('src/renderer/src/components/TasksKanban.tsx');
  assert.match(sheet, /task\.doneWhen/);
  assert.match(sheet, /t\('kanban\.doneWhen'\)/);
  // Visual check 4: in Arabic the marks sit at the inline start beside each check (a row in the page direction, the
  // text in <bdi>), not as list markers of a dir="auto" item at the sheet's far edge; and the label is readable.
  const list = sheet.slice(sheet.indexOf("t('kanban.doneWhen')"), sheet.indexOf("t('kanban.solveTwice')"));
  assert.match(list, /listStyle: 'none'/);
  assert.match(list, /<bdi style=\{\{ minWidth: 0, overflowWrap: 'anywhere' \}\}>\{check\}<\/bdi>/);
  assert.doesNotMatch(list, /<li key=\{i\} dir=/);
  assert.doesNotMatch(list, /listStyleType/);
  assert.match(sheet, /<div style=\{sheetLabelStyle\(rtl\)\}>\s*\{t\('kanban\.doneWhen'\)\}/);
  assert.match(sheet, /<div style=\{sheetLabelStyle\(rtl\)\}>\s*\{t\('kanban\.solveTwice'\)\}/);
  assert.match(sheet, /\? \{ fontSize: 12, lineHeight: '16px', fontWeight: 600, color: 'var\(--cth-ink-500\)' \}/);
});

test('every locale carries the done-when strings', () => {
  const dir = path.join(ROOT, 'src/renderer/src/i18n/locales');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    assert.equal(typeof j.kanban.doneWhen, 'string', `${file} kanban.doneWhen`);
    assert.equal('doneWhen' in j.board, false, `${file} board.doneWhen is unused`);
    assert.match(j.board.doneWhenMore, /\{\{count\}\}/, `${file} board.doneWhenMore`);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8'));
  assert.match(ar.kanban.doneWhen, /[؀-ۿ]/, 'Arabic is written in Arabic');
});
