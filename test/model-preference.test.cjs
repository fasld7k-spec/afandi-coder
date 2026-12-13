'use strict';
/** The owner's liking per model, −3..+3 (src/shared/modelPreference.ts), and how MODELS.md uses it
 *  (src/shared/modelGuide.ts): a tie-breaker after level, never above it. Plan 2026-12-09, Phase 6. */

const assert = require('node:assert');
const mp = require('./load-ts.cjs')('src/shared/modelPreference.ts');
const mg = require('./load-ts.cjs')('src/shared/modelGuide.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}

test('per employee: + / − on an agent is kept under agent|<id> and wins over its model', () => {
  let m = mp.withModelPreference({ 'codex|gpt-5.5': 1 }, mp.AGENT_PREF_PROVIDER, 'hoda', 1);
  m = mp.withModelPreference(m, mp.AGENT_PREF_PROVIDER, 'hoda', 1);
  assert.strictEqual(m['agent|hoda'], 2);
  assert.strictEqual(mp.agentPrefOf(m, 'hoda', 'codex', 'gpt-5.5'), 2);
  assert.strictEqual(mp.agentPrefOf(m, 'jim', 'codex', 'gpt-5.5'), 1, 'no own liking: falls back to the model');
  assert.strictEqual(mp.agentPrefOf(mp.sanitizeModelPreference(m), 'hoda', 'codex', 'gpt-5.5'), 2, 'survives sanitize');
});

const prof = (o) => ({ source: { provider: 'x', model: 'y' }, name: 'n', context: 200000, output: 8000, reasoning: false, tools: true, inputs: ['text'], cost: { input: 1, output: 4 }, released: null, knowledge: null, openWeights: false, description: 'A model.', ...o });

test('keys: provider defaults to claude, [1m] and case fold into one key, no model has none', () => {
  assert.strictEqual(mp.modelPrefKey(undefined, 'claude-opus-4-8[1m]'), 'claude|claude-opus-4-8');
  assert.strictEqual(mp.modelPrefKey('claude', ' Claude-Opus-4-8 '), 'claude|claude-opus-4-8');
  assert.strictEqual(mp.modelPrefKey('codex', 'gpt-5.5'), 'codex|gpt-5.5');
  assert.strictEqual(mp.modelPrefKey('claude', ''), null);
  assert.strictEqual(mp.modelPrefKey('claude', null), null);
});

test('clamp: whole numbers from -3 to +3, junk is 0', () => {
  assert.strictEqual(mp.clampModelPref(7), 3);
  assert.strictEqual(mp.clampModelPref(-9), -3);
  assert.strictEqual(mp.clampModelPref(1.6), 2);
  assert.strictEqual(mp.clampModelPref('2'), 0);
  assert.strictEqual(mp.clampModelPref(NaN), 0);
  assert.ok(Object.is(mp.clampModelPref(-0.2), 0));
});

test('+ / − presses stop at the ends, and 0 removes the row', () => {
  let m = {};
  for (let i = 0; i < 5; i++) m = mp.withModelPreference(m, 'claude', 'claude-opus-4-8[1m]', 1);
  assert.deepStrictEqual(m, { 'claude|claude-opus-4-8': 3 });
  assert.strictEqual(mp.modelPrefOf(m, undefined, 'claude-opus-4-8'), 3);
  for (let i = 0; i < 3; i++) m = mp.withModelPreference(m, 'claude', 'claude-opus-4-8', -1);
  assert.deepStrictEqual(m, {});
  for (let i = 0; i < 9; i++) m = mp.withModelPreference(m, 'codex', 'gpt-5.5', -1);
  assert.deepStrictEqual(m, { 'codex|gpt-5.5': -3 });
});

test('a hand-edited map is cleaned: bad keys and values dropped, twins merged, clamped', () => {
  assert.deepStrictEqual(mp.sanitizeModelPreference({ 'claude|Opus-X[1m]': 9, nobar: 2, '|x': 1, 'codex|y': 'a', 'codex|z': 0 }), { 'claude|opus-x': 3 });
  assert.strictEqual(mp.sanitizeModelPreference([]), undefined);
  assert.strictEqual(mp.sanitizeModelPreference(null), undefined);
});

test('the text god reads', () => {
  assert.strictEqual(mp.modelPrefText(2), '+2');
  assert.strictEqual(mp.modelPrefText(-1), '-1');
  assert.strictEqual(mp.modelPrefText(0), '');
});

test('guideLine appends "pref +2"; nothing at 0', () => {
  const line = mg.guideLine({ provider: 'opencode', model: 'brand-new-a', agents: ['Hany'], profile: prof({ cost: { input: 0.1, output: 0.4 } }), pref: 2 });
  assert.ok(/`brand-new-a` \(opencode\) L1 est\. pref \+2 \|/.test(line), line);
  assert.ok(!/pref/.test(mg.guideLine({ provider: 'opencode', model: 'brand-new-a', agents: [], profile: null, pref: 0 })));
  assert.ok(/pref -3/.test(mg.guideLine({ provider: 'opencode', model: 'brand-new-a', agents: [], profile: null, pref: -3 })));
});

test('MODELS.md: pref breaks a tie within a level and never lifts a model above a stronger one', () => {
  const light = (o) => prof({ cost: { input: 0.1, output: 0.4 }, ...o });
  const text = mg.renderModelGuide([
    { provider: 'opencode', model: 'aaa-light', agents: ['A'], profile: light(), pref: -1 },
    { provider: 'opencode', model: 'zzz-light', agents: ['Z'], profile: light(), pref: 3 },
    { provider: 'opencode', model: 'mmm-strong', agents: ['M'], profile: prof({ cost: { input: 15, output: 75 } }), pref: -3 },
  ]);
  const floor = text.split('## On the floor')[1].split('## Installed here')[0];
  const order = ['mmm-strong', 'zzz-light', 'aaa-light'].map((id) => floor.indexOf(id));
  assert.ok(order[0] < order[1] && order[1] < order[2], floor);
  assert.ok(/owner's liking/.test(text));
});

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
