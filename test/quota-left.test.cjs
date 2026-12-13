'use strict';
/** What is left of each agent's plan, for god's roster (src/shared/limitsText.ts). */

const assert = require('node:assert');
const lt = require('./load-ts.cjs')('src/shared/limitsText.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const row = (engine, key, windows, extra = {}) => ({
  engine, key, state: 'ok', windows, asOf: NOW - 60_000, plan: null, apiKey: false,
  fromAgent: null, source: null, failed: false, label: null, ...extra
});
const snap = {
  readAt: NOW,
  engines: [
    row('claude', undefined, [{ kind: '5h', usedPercent: 11, resetsAt: NOW + 4 * H }, { kind: 'weekly', usedPercent: 2, resetsAt: NOW + 90 * H }]),
    row('claude', 'claude#claude2', [{ kind: '5h', usedPercent: 0, resetsAt: NOW + 5 * H }, { kind: 'weekly', usedPercent: 96, resetsAt: NOW + 30 * H }]),
    row('codex', undefined, [{ kind: 'weekly', usedPercent: 32, resetsAt: NOW + 50 * H }])
  ]
};
const accounts = [
  { id: 'sayed', engine: 'claude', default: true },
  { id: 'claude2', engine: 'claude', agents: ['yasser-1', 'adel-1'] }
];

test('an agent named in an account spends from that account', () => {
  const r = lt.limitRowFor(snap, 'yasser-1', 'claude', accounts);
  assert.strictEqual(r.key, 'claude#claude2');
});

test('any other agent of the engine spends from its main sign in', () => {
  const r = lt.limitRowFor(snap, 'god', 'claude', accounts);
  assert.strictEqual(r.key, undefined);
  assert.strictEqual(r.windows[0].usedPercent, 11);
});

test('says what is LEFT, flags NEAR LIMIT and the tightest reset', () => {
  const w = lt.quotaLeftWords(lt.limitRowFor(snap, 'adel-1', 'claude', accounts), NOW);
  assert.ok(w.startsWith('plan left 5h 100%, wk 4% NEAR LIMIT'), w);
  assert.ok(w.includes('(resets in 30h 0m)'), w);
});

test('an engine with no limits says so, nothing guessed', () => {
  assert.strictEqual(lt.quotaLeftWords(lt.limitRowFor(snap, 'x', 'opencode', accounts), NOW), 'plan: no limits reported');
  assert.strictEqual(lt.quotaLeftWords(null, NOW), 'plan: no limits reported');
});

test('a window that has reset counts as full again', () => {
  const s = { readAt: NOW, engines: [row('codex', undefined, [{ kind: 'weekly', usedPercent: 99, resetsAt: NOW - 1000 }])] };
  assert.strictEqual(lt.quotaLeftWords(lt.limitRowFor(s, 'omar', 'codex', []), NOW), 'plan left wk 100%');
});

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
