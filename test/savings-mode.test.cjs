'use strict';

// Savings mode (docs/superpowers/specs/2026-12-09-savings-mode-design.md): the
// shared overlays. Off returns every input unchanged; on, numbers only get more
// frugal; the spending levers wait for the Normal manager mode.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const S = loadTs('src/shared/savingsMode.ts');
const OTHER_MODES = ['higher', 'higherPlus', 'superPlus', 'speed'];

test('three levels, off by default; anything unknown reads as off', () => {
  assert.deepEqual([...S.SAVINGS_MODES], ['off', 'save', 'super']);
  for (const m of S.SAVINGS_MODES) assert.equal(S.normalizeSavingsMode(m), m);
  for (const bad of [undefined, null, '', 'SAVE', 'on', 1, {}]) assert.equal(S.normalizeSavingsMode(bad), 'off');
  assert.equal(S.savingsOn('off'), false);
  assert.equal(S.savingsOn('save'), true);
  assert.equal(S.savingsOn('super'), true);
});

test('spending levers only in the Normal manager mode', () => {
  assert.equal(S.spendingLeversOn('save', 'normal'), true);
  assert.equal(S.spendingLeversOn('super', 'normal'), true);
  assert.equal(S.spendingLeversOn('save', undefined), true, 'an unknown manager mode is normal');
  for (const m of OTHER_MODES) {
    assert.equal(S.spendingLeversOn('save', m), false, m);
    assert.equal(S.spendingLeversOn('super', m), false, m);
  }
  assert.equal(S.spendingLeversOn('off', 'normal'), false);
});

test('compact bar: 35 % / 15 %, never looser than the owner, never switches a rule on', () => {
  const rule = { enabled: true, everyMs: 2400000, minContextPct: 50, minContextPctLargeWindow: 30, message: 'm' };
  assert.equal(S.savingsCompactRule(rule, 'off'), rule);
  const on = S.savingsCompactRule(rule, 'save');
  assert.deepEqual(on, { ...rule, minContextPct: 35, minContextPctLargeWindow: 15 });
  assert.deepEqual(S.savingsCompactRule(rule, 'super'), on);
  assert.equal(rule.minContextPct, 50, 'input not mutated');
  const tight = { ...rule, minContextPct: 20, minContextPctLargeWindow: 10 };
  assert.deepEqual(S.savingsCompactRule(tight, 'save'), tight);
  assert.equal(S.savingsCompactRule({ ...rule, minContextPct: 0 }, 'save').minContextPct, 0);
  const off = { ...rule, enabled: false };
  assert.equal(S.savingsCompactRule(off, 'save'), off);
  assert.equal(S.savingsCompactRule(undefined, 'save'), undefined);
  assert.equal(S.SAVINGS_COMPACT_PCT, 35);
  assert.equal(S.SAVINGS_COMPACT_PCT_LARGE, 15);
});

test('temp caps: 2 at once, 1 per agent, Normal mode only; an owner 0 stays 0', () => {
  assert.equal(S.savingsMaxWorkers(4, 'save', 'normal'), 2);
  assert.equal(S.savingsMaxWorkers(1, 'save', 'normal'), 1);
  assert.equal(S.savingsMaxWorkers(4, 'save', 'speed'), 4);
  assert.equal(S.savingsMaxWorkers(4, 'off', 'normal'), 4);
  assert.equal(S.savingsMaxTempsPerAgent(2, 'super', 'normal'), 1);
  assert.equal(S.savingsMaxTempsPerAgent(0, 'save', 'normal'), 0);
  assert.equal(S.savingsMaxTempsPerAgent(2, 'save', 'higher'), 2);
});

test('heartbeat: interval and quiet threshold doubled; other missions untouched', () => {
  const hb = { id: 'hb', kind: 'heartbeat', intervalMs: 120000, quietThresholdMs: 300000 };
  const d = { id: 'd', kind: 'dispatch', intervalMs: 60000 };
  const list = [hb, d];
  assert.equal(S.savingsMissions(list, 'off'), list);
  const on = S.savingsMissions(list, 'save');
  assert.deepEqual(on[0], { ...hb, intervalMs: 240000, quietThresholdMs: 600000 });
  assert.equal(on[1], d);
  assert.equal(hb.intervalMs, 120000, 'input not mutated');
  const bare = { id: 'hb', kind: 'heartbeat', intervalMs: 120000 };
  assert.equal(S.savingsMissions([bare], 'save')[0].quietThresholdMs, 600000);
});

test('temp fallback model: Sonnet under Super savings in Normal mode, unless the owner set a cheaper one', () => {
  assert.equal(S.savingsTempFallbackModel(undefined, 'super', 'normal'), 'claude-sonnet-5-5');
  assert.equal(S.savingsTempFallbackModel('claude-opus-5-5', 'super', 'normal'), 'claude-sonnet-5-5');
  assert.equal(S.savingsTempFallbackModel('claude-haiku-5-5', 'super', 'normal'), 'claude-haiku-5-5');
  assert.equal(S.savingsTempFallbackModel(undefined, 'save', 'normal'), undefined);
  assert.equal(S.savingsTempFallbackModel(undefined, 'super', 'speed'), undefined);
});

test('lasting agents: an Opus model launches as Sonnet under Super savings; nothing else moves', () => {
  const ctx = { savingsMode: 'super', managerMode: 'normal', isGod: false, isTemp: false };
  const a = ['--model', 'claude-opus-5-5', '-x'];
  assert.deepEqual([...S.superSavingsLaunchArgs(a, ctx)], ['--model', 'claude-sonnet-5-5', '-x']);
  assert.deepEqual(a, ['--model', 'claude-opus-5-5', '-x'], 'input not mutated');
  assert.deepEqual([...S.superSavingsLaunchArgs(['--model=claude-opus-5-5'], ctx)], ['--model=claude-sonnet-5-5']);
  assert.deepEqual([...S.superSavingsLaunchArgs(['--model', 'opus'], ctx)], ['--model', 'claude-sonnet-5-5']);
  // Review finding 4: a 1M-window Opus keeps its model; Sonnet has no 1M window, so a
  // resumed long session would not fit. The app's own rule: a name with 1m is a 1M window.
  const big = ['--model', 'claude-opus-5-5[1m]'];
  assert.equal(S.superSavingsLaunchArgs(big, ctx), big);
  const bigEq = ['--model=claude-opus-5-5[1m]'];
  assert.equal(S.superSavingsLaunchArgs(bigEq, ctx), bigEq);
  const fable = ['--model', 'claude-fable-5-2'];
  assert.equal(S.superSavingsLaunchArgs(fable, ctx), fable);
  for (const over of [{ isGod: true }, { isTemp: true }, { savingsMode: 'save' }, { managerMode: 'higher' }, { savingsMode: 'off' }]) {
    assert.equal(S.superSavingsLaunchArgs(a, { ...ctx, ...over }), a, JSON.stringify(over));
  }
});

test('the Super savings model is in the bundled catalog', () => {
  const cat = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'src/shared/modelCatalog.json'), 'utf8'));
  assert.equal(S.SUPER_SAVINGS_MODEL, 'claude-sonnet-5-5');
  assert.ok(JSON.stringify(cat).includes(`"id":"${S.SUPER_SAVINGS_MODEL}"`) || JSON.stringify(cat).includes(`"id": "${S.SUPER_SAVINGS_MODEL}"`));
});
