'use strict';

// The work card above each employee on the floor (spec
// docs/superpowers/specs/2026-12-11-floor-work-card-design.md, Task 3). The
// pure part, src/renderer/src/scene/office/workCardView.ts, turns a WorkCard
// (src/shared/cardProgress.ts) into what the bubble draws: the title, " +N" for
// more cards, the card's key (in front only when the agent is selected), the
// title's own reading direction, the status line (the review word in review),
// and the number ("~" when it is an estimate, none when there is no number).
// The bubble itself cuts the title to two lines, keeping the " +N".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const wv = loadTs('src/renderer/src/scene/office/workCardView.ts');

const card = (extra = {}) => ({
  agentId: 'pam', cardId: 'HAG-12', title: 'Build the login', role: 'author', stage: 'writing',
  pct: 60, reported: false, more: 0, ...extra
});
const view = (c, selected = false, rtl = false) => wv.workCardView(c, 'Working', 'In review', rtl, selected);

test('an estimate reads "~60%", a reported number "40%", no number reads nothing', () => {
  assert.equal(view(card()).pctText, '~60%');
  assert.equal(view(card({ pct: 40, reported: true })).pctText, '40%');
  const none = view(card({ pct: null }));
  assert.equal(none.pctText, '');
  assert.equal(none.pct, null);
  assert.equal(view(card()).pct, 60);
});

// Ruling (final review): an estimate that rounds to 0 is "just started", so the stage stub shows, never "~0%".
test('an estimate of 0 shows the stage only; a reported 0 reads "0%"', () => {
  const est = view(card({ pct: 0 }));
  assert.equal(est.pctText, '');
  assert.equal(est.pct, null);
  const rep = view(card({ pct: 0, reported: true }));
  assert.equal(rep.pctText, '0%');
  assert.equal(rep.pct, 0);
  // An estimate that rounds to 0 is 0 too.
  assert.equal(view(card({ pct: 0.4 })).pctText, '');
  assert.equal(view(card({ pct: 1 })).pctText, '~1%');
});

test('the line is the status word while writing and the review word in review', () => {
  assert.equal(view(card()).line, 'Working');
  assert.equal(view(card({ stage: 'review', pct: 90 })).line, 'In review');
});

test('" +N" for more cards rides apart from the title (the bubble keeps it when it cuts); none for 0', () => {
  assert.equal(view(card({ more: 2 })).moreText, ' +2');
  assert.equal(view(card({ more: 2 })).title, 'Build the login');
  assert.equal(view(card()).moreText, '');
});

test('the card key leads the title only for the selected agent', () => {
  assert.equal(view(card(), true).key, 'HAG-12');
  assert.equal(view(card(), false).key, '');
  assert.equal(view(card({ more: 1 }), true).moreText, ' +1');
  // A card with no title shows its id once.
  const bare = view(card({ title: '  ' }), true);
  assert.equal(bare.title, 'HAG-12');
  assert.equal(bare.key, '');
});

test('the title reads in its own direction, the UI\'s when it has too few letters', () => {
  assert.equal(view(card({ title: 'إعادة كتابة صفحة الأسعار' })).titleRtl, true);
  assert.equal(view(card({ title: 'إصلاح login API' })).titleRtl, true);
  assert.equal(view(card(), false, true).titleRtl, false);
  assert.equal(view(card({ title: '12 / 3' }), false, true).titleRtl, true);
  assert.equal(view(card({ title: '12 / 3' }), false, false).titleRtl, false);
});

test('the view carries the card id and the reading direction', () => {
  const v = view(card(), false, true);
  assert.equal(v.cardId, 'HAG-12');
  assert.equal(v.rtl, true);
  assert.equal(view(card()).rtl, false);
});

test('every locale has a non-empty mission.floor.workCard.inReview', () => {
  const dir = path.join(__dirname, '..', 'src/renderer/src/i18n/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11, files.join(', '));
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const s = j?.mission?.floor?.workCard?.inReview;
    assert.equal(typeof s, 'string', f);
    assert.ok(s.trim().length > 0, f);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8'));
  assert.equal(ar.mission.floor.workCard.inReview, 'في المراجعة');
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8'));
  assert.equal(en.mission.floor.workCard.inReview, 'In review');
});

// Final review (5e): the bubble cuts a title by code point, so an emoji is never split into "\uFFFD".
test('headOf cuts by code point, never inside an emoji', () => {
  assert.equal(wv.headOf('ab\u{1F600}c', 3), 'ab\u{1F600}');
  assert.equal(wv.headOf('ab\u{1F600}c', 2), 'ab');
  assert.equal(wv.headOf('abc', 10), 'abc');
  assert.equal(wv.headOf('\u{1F600}\u{1F600}', 1), '\u{1F600}');
  const bubble = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/scene/office/ThoughtBubble.ts'), 'utf8');
  const fit = bubble.slice(bubble.indexOf('private fitTitle('), bubble.indexOf('if (!v.titleRtl)'));
  assert.match(fit, /headOf\(raw, W_TITLE_MAX_CHARS\)/);
  assert.match(fit, /last = headOf\(last, Array\.from\(last\)\.length - 1\)\.trimEnd\(\)/);
  assert.doesNotMatch(fit, /\.slice\(0, W_TITLE_MAX_CHARS\)|last\.slice\(0, -1\)/);
});

const src = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

// Final review (5c): a praying avatar's bubble is hidden frame by frame, so it gives the overlap pass no rect.
test('a praying character reports no thought layout to the overlap pass', () => {
  const ch = src('src/renderer/src/scene/office/Character.ts');
  const fn = ch.slice(ch.indexOf('getThoughtLayout()'), ch.indexOf('setThoughtLift('));
  assert.match(fn, /if \(this\.praying\) return null;/);
});

// Final review (5d): the work cards are asked for only on the mission layout; classic keeps its old poll.
test('the floor asks for the work cards only on the mission layout', () => {
  const floor = src('src/renderer/src/scene/office/OfficeFloor.tsx');
  assert.match(floor, /mission && typeof window\.cth\.hiveWorkCards === 'function'/);
});

// Final review (5a): a failing hive:workCards still answers [], and says why once in the main log.
test('hive:workCards logs its first failure and still answers []', () => {
  const ipc = src('src/main/ipc/hiveIpc.ts');
  const h = ipc.slice(ipc.indexOf("ipcMain.handle('hive:workCards'"), ipc.indexOf("ipcMain.handle('hive:log'"));
  assert.match(h, /catch \(e\) \{/);
  assert.match(h, /if \(!workCardsFailed\) \{ workCardsFailed = true; console\.error\('\[hive:workCards\]', e\); \}/);
  assert.match(h, /return \[\];/);
});
