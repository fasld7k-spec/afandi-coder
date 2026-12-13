'use strict';
/** What each floor model is good at (src/shared/modelBlurb.ts). */

const assert = require('node:assert');
const mb = require('./load-ts.cjs')('src/shared/modelBlurb.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}

const FLOOR = [
  'claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'gpt-6.2-sol', 'gpt-6-luna',
  'opencode/deepseek-v4.1-flash-free', 'opencode/tinsel-alpha-free', 'gemini-4-hydrogen-high',
  'opencode/mimo-v2.6-flash-free', 'opencode/big-pickle', 'opencode/flint-40b-free', 'opencode/hy4-flash-free',
  'opencode/iceman-free', 'opencode/nemotron-3.5-lightning-free', 'opencode/nemotron-3.5-super-vl-free',
  'opencode/seaglass-alpha-free', 'opencode/subq-savant-1.4-free', 'opencode/tidepool-alpha-free'
];

test('every model on the floor has a written blurb in both languages', () => {
  for (const m of FLOOR) {
    const en = mb.modelBlurb(m, 'en');
    const ar = mb.modelBlurb(m, 'ar');
    assert.ok(en && !en.fromModelsDev && en.can && en.bestFor, `en ${m}`);
    assert.ok(ar && !ar.fromModelsDev && /[؀-ۿ]/.test(ar.can), `ar ${m}`);
  }
});

test('ids lose their provider, -free and effort suffix', () => {
  assert.strictEqual(mb.blurbKey('opencode/deepseek-v4.1-flash-free'), 'deepseek-v4.1-flash');
  assert.strictEqual(mb.blurbKey('gemini-4-hydrogen-high'), 'gemini-4-hydrogen');
  assert.strictEqual(mb.blurbKey('Claude-Fable-5-2'), 'claude-fable-5-2');
});

test('levels: Fable and Opus on top, stealth models unknown', () => {
  assert.strictEqual(mb.modelBlurb('claude-fable-5-2', 'en').level, 4);
  assert.strictEqual(mb.modelBlurb('claude-sonnet-5-5', 'en').level, 3);
  assert.strictEqual(mb.modelBlurb('opencode/iceman-free', 'en').level, null);
});

test('a model with no blurb falls back to the models.dev description, else nothing', () => {
  const b = mb.modelBlurb('some-new-model', 'ar', 'A new model.');
  assert.deepStrictEqual(b, { level: null, can: 'A new model.', bestFor: '', fromModelsDev: true });
  assert.strictEqual(mb.modelBlurb('some-new-model', 'en', null), null);
});

test('other languages get the English words', () => {
  assert.strictEqual(mb.modelBlurb('gpt-6-luna', 'de').can, mb.modelBlurb('gpt-6-luna', 'en').can);
});

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
