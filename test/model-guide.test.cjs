'use strict';
/** The model guide god reads (src/shared/modelGuide.ts). */

const assert = require('node:assert');
const mg = require('./load-ts.cjs')('src/shared/modelGuide.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}

const prof = (o) => ({ source: { provider: 'x', model: 'y' }, name: 'n', context: 200000, output: 8000, reasoning: false, tools: true, inputs: ['text'], cost: { input: 1, output: 4 }, released: null, knowledge: null, openWeights: false, description: 'A model.', ...o });

test('a written note wins over an estimate', () => {
  assert.deepStrictEqual(mg.guideLevel('claude-opus-5-5', prof({ cost: { input: 0, output: 0 } })), { level: 4, estimated: false });
});

test('a new model is estimated from its price and reasoning', () => {
  assert.deepStrictEqual(mg.guideLevel('brand-new-x', prof({ cost: { input: 15, output: 75 } })), { level: 4, estimated: true });
  assert.deepStrictEqual(mg.guideLevel('brand-new-y', prof({ cost: { input: 0.1, output: 0.4 } })), { level: 1, estimated: true });
  assert.strictEqual(mg.guideLevel('brand-new-z', prof({ cost: { input: 1, output: 5 }, reasoning: true })).level, 3);
  assert.deepStrictEqual(mg.guideLevel('brand-new-w', null), { level: null, estimated: false });
});

test('the guide lists floor models first with their agents, and merges duplicates', () => {
  const text = mg.renderModelGuide([
    { provider: 'opencode', model: 'brand-new-y', agents: [], profile: prof({ cost: { input: 0.1, output: 0.4 } }) },
    { provider: 'claude', model: 'claude-opus-5-5', agents: ['Hany'], profile: null },
    { provider: 'claude', model: 'claude-opus-5-5', agents: ['Sayed'], profile: null },
  ]);
  const floor = text.split('## Installed here')[0];
  assert.ok(/claude-opus-5-5.*L4.*Hany, Sayed/.test(floor));
  assert.ok(!/brand-new-y/.test(floor));
  assert.ok(/brand-new-y.*L1 est\./.test(text));
});

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
