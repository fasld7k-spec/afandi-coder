'use strict';

// Every literal key the renderer asks for exists in locales/en.json.
//
// English is the fallback for every other language, so a key missing from
// en.json shows the raw key (or a defaultValue that no translator ever sees)
// in every language. This scans src/renderer/src for t('a.b'), t("a.b"),
// i18n.t('a.b') and i18nKey="a.b" with a LITERAL key and checks each one.
// Dynamic keys (template literals, concatenation, variables) are skipped: the
// scan cannot know them. i18next plural and context forms count as present
// when the bare key is absent but a sibling `<key>_one`, `<key>_other` (or
// any `<key>_<suffix>`) is there; a key that names a whole object (used with
// returnObjects) counts too.
//
// A key added in code must be added to en.json in the same change. Do not
// loosen this test to make a missing key pass: add the key.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'src', 'renderer', 'src');
const EN = path.join(ROOT, 'i18n', 'locales', 'en.json');

/** Every .ts / .tsx file under a folder, d.ts excluded. */
function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

// `t(` not preceded by an identifier character or a dot (so `split(`, `at(`
// and `foo.t(` do not count), optionally as `i18n.t(`; then a quoted literal
// that is followed by `,` or `)`. A literal followed by `+` is a dynamic key
// and is skipped by the trailing check.
const CALL = /(?<![\w$.])(?:i18n\.)?t\(\s*(['"])([^'"\n\\]+)\1\s*[,)]/g;
const TRANS = /\bi18nKey=(['"])([^'"\n\\]+)\1/g;
const KEY_SHAPE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

function lineOf(src, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (src.charCodeAt(i) === 10) line++;
  return line;
}

/** The literal keys in one file, with their line numbers. */
function keysIn(src) {
  const found = [];
  for (const re of [CALL, TRANS]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      const key = m[2];
      if (!KEY_SHAPE.test(key)) continue;
      found.push({ key, line: lineOf(src, m.index) });
    }
  }
  return found;
}

/** Does en.json hold this dotted key (plural / context siblings included)? */
function hasKey(tree, key) {
  const parts = key.split('.');
  let node = tree;
  for (const part of parts.slice(0, -1)) {
    if (!node || typeof node !== 'object' || !Object.prototype.hasOwnProperty.call(node, part)) return false;
    node = node[part];
  }
  if (!node || typeof node !== 'object') return false;
  const last = parts[parts.length - 1];
  if (Object.prototype.hasOwnProperty.call(node, last)) return true;
  return Object.keys(node).some((k) => k.startsWith(`${last}_`));
}

test('the key scanner sees literal keys and skips dynamic ones', () => {
  const sample = [
    "t('a.b')",
    't("c.d", { count: 2 })',
    "i18n.t('e.f')",
    '<Trans i18nKey="g.h" />',
    't(`x.${y}`)',
    "t('pre.' + name)",
    "t(key)",
    "split('x.y')",
    "foo.t('not.this')"
  ].join('\n');
  assert.deepEqual(keysIn(sample).map((k) => k.key).sort(), ['a.b', 'c.d', 'e.f', 'g.h']);
});

test('plural and nested keys resolve the way i18next does', () => {
  const tree = { a: { b: 'x', n_one: '1', n_other: '2', obj: { deep: 'y' } } };
  assert.equal(hasKey(tree, 'a.b'), true);
  assert.equal(hasKey(tree, 'a.n'), true);
  assert.equal(hasKey(tree, 'a.obj'), true);
  assert.equal(hasKey(tree, 'a.obj.deep'), true);
  assert.equal(hasKey(tree, 'a.missing'), false);
  assert.equal(hasKey(tree, 'a.b.c'), false);
  assert.equal(hasKey(tree, 'z.b'), false);
});

test('every literal t() key in the renderer exists in en.json', () => {
  const en = JSON.parse(fs.readFileSync(EN, 'utf8'));
  const missing = [];
  let seen = 0;
  for (const file of sourceFiles(ROOT)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const { key, line } of keysIn(src)) {
      seen++;
      if (!hasKey(en, key)) missing.push(`${key}  (${path.relative(ROOT, file).split(path.sep).join('/')}:${line})`);
    }
  }
  assert.ok(seen > 100, `the scan found only ${seen} keys; the pattern has probably stopped matching`);
  assert.deepEqual(missing, [], `keys missing from locales/en.json:\n  ${missing.join('\n  ')}`);
});
