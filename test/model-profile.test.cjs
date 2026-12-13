'use strict';
/**
 * Model profiles from models.dev (src/shared/modelProfile.ts). Run with
 * `node test/model-profile.test.cjs`. The fixture is the shape of models.dev's
 * api.json, with entries as it lists them.
 */

const assert = require('node:assert');
const mp = require('./load-ts.cjs')('src/shared/modelProfile.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}

const DATA = {
  anthropic: { models: { 'claude-opus-5-5': {
    name: 'Claude Opus 5.5', reasoning: true, tool_call: true, attachment: true,
    modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
    cost: { input: 4, output: 20 }, limit: { context: 1000000, output: 128000 },
    release_date: '2026-09-22', knowledge: '2026-06'
  } } },
  google: { models: { 'gemini-4-hydrogen': {
    name: 'Gemini 4 Hydrogen', reasoning: true, tool_call: true,
    modalities: { input: ['video', 'text', 'audio', 'image', 'pdf'] },
    cost: { input: 1.5, output: 7.5 }, limit: { context: 1048576, output: 65536 }, release_date: '2026-11-12'
  } } },
  opencode: { models: { 'big-pickle': {
    name: 'Big Pickle', reasoning: true, tool_call: true, modalities: { input: ['text'] },
    cost: { input: 0, output: 0 }, limit: { context: 200000, output: 32000 }, open_weights: false
  } } },
  openrouter: { models: { 'qwen/qwen3-coder': { name: 'Qwen3 Coder', limit: { context: 262144 } } } }
};

test('a Claude agent is looked up under anthropic', () => {
  const p = mp.findProfile(DATA, 'claude', 'claude-opus-5-5');
  assert.strictEqual(p.name, 'Claude Opus 5.5');
  assert.strictEqual(p.context, 1000000);
  assert.deepStrictEqual(p.inputs, ['text', 'image', 'pdf']);
  assert.deepStrictEqual(p.cost, { input: 4, output: 20 });
});

test('an Antigravity effort suffix is dropped to find the model', () => {
  const p = mp.findProfile(DATA, 'antigravity', 'gemini-4-hydrogen-high');
  assert.strictEqual(p.name, 'Gemini 4 Hydrogen');
  assert.deepStrictEqual(p.inputs, ['text', 'image', 'pdf', 'audio', 'video'], 'inputs come in a fixed order');
});

test('an OpenCode model is found under the provider its id names', () => {
  assert.strictEqual(mp.findProfile(DATA, 'opencode', 'opencode/big-pickle').name, 'Big Pickle');
  assert.strictEqual(mp.findProfile(DATA, 'opencode', 'openrouter/qwen/qwen3-coder').name, 'Qwen3 Coder');
});

test('a model models.dev does not list has no profile, never a made-up one', () => {
  assert.strictEqual(mp.findProfile(DATA, 'claude', 'claude-nonexistent'), null);
  assert.strictEqual(mp.findProfile(DATA, 'codex', 'gpt-6.2-sol'), null);
  assert.strictEqual(mp.findProfile(DATA, 'claude', undefined), null);
  assert.strictEqual(mp.findProfile(null, 'claude', 'claude-opus-5-5'), null);
});

test('a missing price stays missing; zero and zero is free', () => {
  assert.strictEqual(mp.findProfile(DATA, 'opencode', 'openrouter/qwen/qwen3-coder').cost, null);
  assert.strictEqual(mp.priceText({ input: 0, output: 0 }), 'Free');
  assert.strictEqual(mp.priceText({ input: 4, output: 20 }), '$4 in / $20 out per 1M tokens');
  assert.strictEqual(mp.priceText({ input: 0.1, output: 0.5 }), '$0.1 in / $0.5 out per 1M tokens');
  assert.strictEqual(mp.priceText(null), null);
});

test('token figures read short and whole near a million', () => {
  assert.strictEqual(mp.tokensShort(1048576), '1M');
  assert.strictEqual(mp.tokensShort(1000000), '1M');
  assert.strictEqual(mp.tokensShort(1050000), '1M');
  assert.strictEqual(mp.tokensShort(4194304), '4M');
  assert.strictEqual(mp.tokensShort(262144), '262K');
  assert.strictEqual(mp.tokensShort(32000), '32K');
});

test('memory words and months', () => {
  assert.strictEqual(mp.memoryWord(4194304), 'huge');
  assert.strictEqual(mp.memoryWord(1000000), 'very long');
  assert.strictEqual(mp.memoryWord(200000), 'long');
  assert.strictEqual(mp.memoryWord(null), null);
  assert.strictEqual(mp.monthText('2026-09-22'), 'Sep 2026');
  assert.strictEqual(mp.monthText('2026-06'), 'Jun 2026');
  assert.strictEqual(mp.monthText(null), null);
});

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
