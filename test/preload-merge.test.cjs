'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { mergeApi } = require('./load-ts.cjs')('src/preload/mergeApi.ts');

test('mergeApi joins the parts of the bridge into one object', () => {
  const a = { one: () => 1, nested: { x: 1 } };
  const b = { two: () => 2 };
  const api = mergeApi(a, b);
  assert.deepEqual(Object.keys(api), ['one', 'nested', 'two']);
  assert.equal(api.one, a.one);
  assert.equal(api.two(), 2);
  assert.equal(api.nested, a.nested);
});

test('mergeApi fails loudly when two parts define the same key', () => {
  assert.throws(() => mergeApi({ one: 1 }, { two: 2 }, { one: 3 }), /window\.cth\.one is defined in two parts/);
});

test('every part in src/preload/api is merged into window.cth', () => {
  const root = path.join(__dirname, '..');
  const index = fs.readFileSync(path.join(root, 'src/preload/index.ts'), 'utf8');
  const merged = index.slice(index.indexOf('mergeApi('));
  for (const file of fs.readdirSync(path.join(root, 'src/preload/api')).filter((f) => f.endsWith('.ts'))) {
    const part = fs.readFileSync(path.join(root, 'src/preload/api', file), 'utf8');
    const name = /export const (\w+) = \{/.exec(part)?.[1];
    assert.ok(name, `${file} exports one part object`);
    assert.match(index, new RegExp(`import \\{ ${name} \\} from './api/${file.replace(/\.ts$/, '')}';`), `${file} is imported`);
    assert.match(merged, new RegExp(`\\b${name}\\b`), `${name} is merged`);
  }
});
