'use strict';

// The command palette's matcher (src/renderer/src/shell/palette/match.ts):
// Arabic folding, fuzzy scoring, prefixes, ranking and the marked ranges.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const m = loadTs('src/renderer/src/shell/palette/match.ts');

test('normalize drops tashkeel and tatweel', () => {
  assert.equal(m.normalize('اللُّغَة'), 'اللغه');
  assert.equal(m.normalize('مـــرحبا'), 'مرحبا');
  assert.equal(m.normalize('مُحَمَّدٌ'), 'محمد');
});

test('normalize folds alef forms, teh marbuta and alef maqsura', () => {
  assert.equal(m.normalize('أحمد'), 'احمد');
  assert.equal(m.normalize('إسلام'), 'اسلام');
  assert.equal(m.normalize('آخر'), 'اخر');
  assert.equal(m.normalize('ٱلله'), 'الله');
  assert.equal(m.normalize('مدرسة'), 'مدرسه');
  assert.equal(m.normalize('مستشفى'), 'مستشفي');
});

test('normalize maps Arabic-Indic and Persian digits, folds case and spaces', () => {
  assert.equal(m.normalize('٣٤٥'), '345');
  assert.equal(m.normalize('۱۲'), '12');
  assert.equal(m.normalize('  Hello   WORLD  '), 'hello world');
  assert.equal(m.normalize('ＡＢＣ'), 'abc');
});

test('normalizeWithMap points every folded unit back at its source', () => {
  const n = m.normalizeWithMap('لُغة');
  assert.equal(n.text, 'لغه');
  assert.deepEqual(n.map, [0, 2, 3]);
  assert.deepEqual(n.ends, [1, 3, 4]);
});

test('parseQuery reads the prefixes', () => {
  assert.deepEqual(m.parseQuery('>hire'), { scope: 'commands', text: 'hire' });
  assert.deepEqual(m.parseQuery('@ علي'), { scope: 'agents', text: 'علي' });
  assert.deepEqual(m.parseQuery('#acme'), { scope: 'projects', text: 'acme' });
  assert.deepEqual(m.parseQuery('t:login'), { scope: 'tasks', text: 'login' });
  assert.deepEqual(m.parseQuery('T: bug'), { scope: 'tasks', text: 'bug' });
  assert.deepEqual(m.parseQuery(', لغة'), { scope: 'settings', text: 'لغة' });
  assert.deepEqual(m.parseQuery('، لغة'), { scope: 'settings', text: 'لغة' });
  assert.deepEqual(m.parseQuery('  plain text '), { scope: 'all', text: 'plain text' });
  assert.deepEqual(m.parseQuery(''), { scope: 'all', text: '' });
});

test('Arabic matches ignore marks and letter forms both ways', () => {
  assert.ok(m.matchText('لغة', 'اللُّغَة'));
  assert.ok(m.matchText('اللغه', 'اللغة'));
  assert.ok(m.matchText('احمد', 'أحمد'));
  assert.ok(m.matchText('أحمد', 'احمد'));
  assert.ok(m.matchText('٣', 'Room 3'));
  assert.equal(m.matchText('زز', 'اللغة'), null);
});

test('empty query matches everything with score 0', () => {
  assert.deepEqual(m.matchText('', 'anything'), { score: 0, ranges: [] });
});

test('fuzzy subsequence matches, a contiguous hit ranks higher', () => {
  const scattered = m.matchText('stg', 'settings');
  const contiguous = m.matchText('set', 'settings');
  assert.ok(scattered);
  assert.ok(contiguous);
  assert.ok(contiguous.score > scattered.score);
  assert.equal(m.matchText('xyz', 'settings'), null);
});

test('a word-start hit beats a mid-word hit', () => {
  const start = m.matchText('flo', 'new floor');
  const mid = m.matchText('flo', 'overflow');
  assert.ok(start.score > mid.score);
  const initials = m.matchText('nf', 'new floor');
  const inside = m.matchText('nf', 'manifest');
  assert.ok(initials.score > inside.score);
});

test('the Arabic article does not hide a word start', () => {
  const afterAl = m.matchText('لغه', 'اللغة');
  const midWord = m.matchText('لغه', 'بلغه');
  assert.ok(afterAl.score > midWord.score);
});

test('every word of a multi-word query must match', () => {
  assert.ok(m.matchText('task board', 'Go to the task board'));
  assert.ok(m.matchText('board task', 'Go to the task board'));
  assert.equal(m.matchText('board nothing', 'Go to the task board'), null);
  const phrase = m.matchText('task board', 'task board');
  const apart = m.matchText('board task', 'task board');
  assert.ok(phrase.score > apart.score);
});

test('ranges mark the matched text in the original string', () => {
  assert.deepEqual(m.matchText('set', 'Settings').ranges, [[0, 3]]);
  assert.deepEqual(m.matchText('nf', 'new floor').ranges, [[0, 1], [4, 5]]);
  // Marks inside the match are covered by the range.
  assert.deepEqual(m.matchText('لغه', 'لُغة').ranges, [[0, 4]]);
});

test('matchItem uses extra words at a discount and keeps label ranges', () => {
  const byLabel = m.matchItem('lang', 'Language', ['اللغة']);
  const byExtra = m.matchItem('لغه', 'Language', ['اللغة']);
  assert.ok(byLabel);
  assert.ok(byExtra);
  assert.deepEqual(byLabel.ranges, [[0, 4]]);
  assert.deepEqual(byExtra.ranges, []);
  assert.equal(m.matchItem('zzz', 'Language', ['اللغة']), null);
});

test('rankItems orders best first, keeps ties stable and respects the limit', () => {
  const items = ['overflow', 'new floor', 'floor', 'zebra', 'floor'];
  const ranked = m.rankItems(items, 'floor', (s) => ({ label: s }));
  assert.deepEqual(ranked.map((r) => r.item), ['floor', 'floor', 'new floor']);
  assert.equal(m.rankItems(items, 'floor', (s) => ({ label: s }), 1).length, 1);
  const all = m.rankItems(items, '', (s) => ({ label: s }));
  assert.deepEqual(all.map((r) => r.item), items);
});
