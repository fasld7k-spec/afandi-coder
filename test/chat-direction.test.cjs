'use strict';

// The chat pane's reading direction (src/renderer/src/markdown/contentDir.ts):
// the script that DOMINATES a block decides it, not its first letter. The old
// dir="auto" laid "Claude Code يعمل…" out left to right and let an English reply
// inherit an Arabic UI's RTL.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const c = loadTs('src/renderer/src/markdown/contentDir.ts');

// Minimal hast builders (the shape rehype hands the plugin).
const text = (value) => ({ type: 'text', value });
const el = (tagName, ...children) => ({ type: 'element', tagName, properties: {}, children });
const root = (...children) => ({ type: 'root', children });

test('letters are counted per script; URLs, paths, file names and digits are not prose', () => {
  assert.deepEqual(c.countScripts('مرحبا hello'), { arabic: 5, latin: 5 });
  assert.deepEqual(c.countScripts('مُحَمَّد'), { arabic: 4, latin: 0 }, 'tashkeel are marks, not letters');
  assert.deepEqual(c.countScripts('https://example.com/a/b تم'), { arabic: 2, latin: 0 });
  assert.deepEqual(c.countScripts('src/main/hive.ts و C:\\work\\x'), { arabic: 1, latin: 0 });
  assert.deepEqual(c.countScripts('README.md تم'), { arabic: 2, latin: 0 });
  assert.deepEqual(c.countScripts('12345 ٣٤'), { arabic: 0, latin: 0 });
  assert.deepEqual(c.countScripts(''), { arabic: 0, latin: 0 });
});

test('the dominant script wins, not the first letter', () => {
  assert.equal(c.messageDir('Claude Code يعمل الآن على الملف'), 'rtl');
  assert.equal(c.messageDir('The word مرحبا means hello in Arabic'), 'ltr');
  assert.equal(c.messageDir('شغّل npm install ثم build'), 'rtl', 'Arabic letters weigh more: no short vowels');
  assert.equal(c.messageDir('Done. All tests pass.'), 'ltr');
  assert.equal(c.messageDir('12:30 ✓'), null, 'no letters: nothing to say');
});

test('code, link targets and link words are left out of the message', () => {
  assert.equal(c.messageDir('شغّل `npm install --save-dev typescript` ثم انتظر'), 'rtl');
  assert.equal(c.messageDir('```ts\nconst someLongIdentifier = anotherLongIdentifier();\n```\nتم'), 'rtl');
  assert.equal(c.messageDir('```\nunclosed fence with lots of english words in it\nتم'), null, 'an unclosed fence runs to the end');
  assert.equal(c.messageDir('راجع [the full documentation page here](https://x.y/z) الآن'), 'rtl');
});

test('blockDir is clear or null; overallDir always decides when there are letters', () => {
  assert.equal(c.blockDir({ arabic: 10, latin: 0 }), 'rtl');
  assert.equal(c.blockDir({ arabic: 0, latin: 10 }), 'ltr');
  assert.equal(c.blockDir({ arabic: 3, latin: 10 }), null, 'a close mix is unclear');
  assert.equal(c.blockDir({ arabic: 1, latin: 0 }), null, 'one letter decides nothing');
  assert.equal(c.overallDir({ arabic: 3, latin: 10 }), 'ltr');
  assert.equal(c.overallDir({ arabic: 4, latin: 10 }), 'rtl');
  assert.equal(c.overallDir({ arabic: 0, latin: 0 }), null);
});

test('each prose block gets an explicit dir from its own text', () => {
  const p1 = el('p', text('Claude Code يعمل الآن على الملف'));
  const p2 = el('p', text('This paragraph is entirely in English.'));
  const h = el('h2', text('Summary'));
  const tree = root(h, p1, p2);
  assert.equal(c.stampContentDir(tree), 'ltr');
  assert.equal(p1.properties.dir, 'rtl');
  assert.equal(p2.properties.dir, 'ltr');
  assert.equal(h.properties.dir, 'ltr');
});

test('an unclear block takes the message direction; no letters anywhere falls back to auto', () => {
  const unclear = el('p', el('code', text('npm test')));
  const tree = root(el('p', text('تم تشغيل الاختبارات كلها بنجاح')), unclear);
  assert.equal(c.stampContentDir(tree), 'rtl');
  assert.equal(unclear.properties.dir, 'rtl', 'a code-only paragraph follows the message');
  const lone = el('p', text('42'));
  c.stampContentDir(root(lone));
  assert.equal(lone.properties.dir, 'auto');
});

test('code and links are never stamped and never counted', () => {
  const code = el('code', text('a very long english identifier list here'));
  const pre = el('pre', el('code', text('more english code that would win')));
  const a = el('a', text('english link words that would otherwise win'));
  const p = el('p', text('تم '), code, text(' و '), a);
  c.stampContentDir(root(p, pre));
  assert.equal(p.properties.dir, 'rtl');
  assert.equal(code.properties.dir, undefined);
  assert.equal(pre.properties.dir, undefined);
  assert.equal(a.properties.dir, undefined);
});

test('lists: each item by its own text, the list by the majority', () => {
  const ar1 = el('li', text('العنصر الأول من القائمة'));
  const ar2 = el('li', text('العنصر الثاني من القائمة'));
  const en = el('li', text('third item in English'));
  const ul = el('ul', ar1, ar2, en);
  c.stampContentDir(root(ul));
  assert.equal(ar1.properties.dir, 'rtl');
  assert.equal(en.properties.dir, 'ltr');
  assert.equal(ul.properties.dir, 'rtl');
});

test('a nested list is not its parent item\'s own text', () => {
  const inner = el('ul', el('li', text('a long nested english item that would otherwise win the parent')));
  const li = el('li', el('p', text('بند')), inner);
  c.stampContentDir(root(el('ul', li)));
  assert.equal(li.properties.dir, 'rtl');
  assert.equal(inner.properties.dir, 'ltr');
});

test('tables: the table by the majority of its cells; cells follow the table', () => {
  const td = (s) => el('td', text(s));
  const cell = td('npm');
  const table = el('table',
    el('thead', el('tr', el('th', text('الملف')), el('th', text('الحالة')))),
    el('tbody', el('tr', td('تم التعديل'), cell), el('tr', td('قيد المراجعة'), td('جاهز'))));
  c.stampContentDir(root(table));
  assert.equal(table.properties.dir, 'rtl');
  assert.equal(cell.properties.dir, undefined, 'cells inherit the table');
});

test('the plugin is a rehype transformer', () => {
  const p = el('p', text('مرحبا بالعالم'));
  c.rehypeContentDir()(root(p));
  assert.equal(p.properties.dir, 'rtl');
});
