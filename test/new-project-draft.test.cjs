'use strict';

// A new project straight from the meeting sheet (meeting groups spec, section 1):
// the project picker always ends with «+ مشروع جديد»; choosing it shows the name
// (required, trimmed, 1-80 chars) and the folder (optional, «اختار فولدر») inside
// the sheet, and Start saves the project then starts the meeting on it. An empty
// or whitespace name is refused before anything is saved.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const draft = loadTs('src/renderer/src/shell/newProjectDraft.ts');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the picker value and the name cap', () => {
  assert.equal(draft.NEW_PROJECT, '__new__');
  assert.equal(draft.PROJECT_NAME_MAX, 80);
});

test('an empty or whitespace name is refused', () => {
  assert.equal(draft.newProjectDraftError(''), 'empty');
  assert.equal(draft.newProjectDraftError('   '), 'empty');
  assert.equal(draft.newProjectDraftError('\n\t '), 'empty');
});

test('a name over 80 characters (after trimming) is too long; 80 is fine', () => {
  assert.equal(draft.newProjectDraftError('a'.repeat(81)), 'long');
  assert.equal(draft.newProjectDraftError('a'.repeat(80)), null);
  assert.equal(draft.newProjectDraftError(`  ${'a'.repeat(80)}  `), null, 'the spaces around do not count');
});

test('an ordinary name passes, Arabic included', () => {
  assert.equal(draft.newProjectDraftError('ورشة'), null);
  assert.equal(draft.newProjectDraftError(' Shop '), null);
});

test('every locale has the sheet\'s new-project words', () => {
  const dir = 'src/renderer/src/i18n/locales';
  const files = fs.readdirSync(path.join(__dirname, '..', dir)).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  const keys = ['newProject', 'newProjectName', 'newProjectFolder', 'chooseFolder', 'newProjectNameMissing', 'newProjectNameLong'];
  for (const f of files) {
    const m = JSON.parse(read(`${dir}/${f}`)).mission?.meeting ?? {};
    for (const k of keys) {
      assert.equal(typeof m[k], 'string', `${f}: mission.meeting.${k}`);
      assert.ok(m[k].trim(), `${f}: mission.meeting.${k} is empty`);
    }
    assert.match(m.newProjectNameLong, /\{\{max\}\}/, `${f}: newProjectNameLong names the cap`);
  }
  const ar = JSON.parse(read(`${dir}/ar.json`)).mission.meeting;
  for (const k of keys) assert.doesNotMatch(ar[k], /[ً-ْ]/, `ar: mission.meeting.${k} has no tashkeel`);
});

test('the sheet offers the new project in the picker and saves it before starting', () => {
  const src = read('src/renderer/src/shell/MeetingSheet.tsx');
  assert.match(src, /from '\.\/newProjectDraft'/);
  assert.match(src, /<option[^>]*value=\{NEW_PROJECT\}/, 'the picker ends with the new-project option');
  assert.match(src, /window\.cth\.chooseFolder\(\)/, 'the folder button uses the folder picker');
  assert.match(src, /newProjectDraftError\(/, 'Start validates the name first');
  assert.match(src, /goal: ''/, 'a new project is saved with an empty goal');
  assert.match(src, /requestNewProject\(\)/, 'today\'s empty-state button stays');
  // Both kinds go through the same door to the project.
  const ensure = src.match(/ensureProject\(\)/g) ?? [];
  assert.ok(ensure.length >= 2, 'both Start paths resolve the project through ensureProject()');
  // A refusal under the new-project fields is brought into sight; the minutes line keeps its height when blank.
  // Every refused Start brings it into sight again, the same words or not (a counter in the effect's deps).
  assert.match(src, /useEffect\(\(\) => \{ if \(note\) noteRef\.current\?\.scrollIntoView\(\{ block: 'nearest' \}\); \}, \[note, refusals\]\)/);
  assert.match(src, /const refuse = \(text: string\) => \{ setNote\(text\); setRefusals\(\(n\) => n \+ 1\); \};/);
  assert.doesNotMatch(src.slice(src.indexOf('const draftOk')), /\bsetNote\(t\(/, 'refusals go through refuse()');
  // An empty or too long name puts the caret in the name field (the note stays the one scrolled into sight).
  assert.match(src, /nameRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(src, /<input\s+ref=\{nameRef\}/);
  assert.match(src, /<div ref=\{noteRef\} role="alert"/);
  assert.match(src, /: '\\u00a0'\}/, 'the minutes box is not empty for a new project');
});
