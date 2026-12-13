'use strict';

// Savings mode: every read site the spec names goes through its overlay
// (docs/superpowers/specs/2026-12-09-savings-mode-design.md §5.3).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const S = loadTs('src/shared/savingsMode.ts');

test('compact bar: the main timer overlays the compact rule only, never the clear rule', () => {
  const src = read('src/main/missions.ts');
  const body = src.slice(src.indexOf('export function contextRule'), src.indexOf('export function emitContextTrigger'));
  assert.match(body, /savingsCompactRule\(/);
  assert.match(body, /action === 'compact'/);
});

test('compact bar: the turn-end road reads the overlaid rule', () => {
  assert.match(read('src/renderer/src/hooks/useHive.ts'),
    /compactRule\.current = savingsCompactRule\(config\?\.contextTrigger\?\.compact, config\?\.savingsMode\)/);
});

test('heartbeat: missions are armed through the overlay, and flipping savings changes the arming key', () => {
  assert.match(read('src/main/index.ts'), /readMissions: \(\) => \{[^}]*savingsMissions\(/);
  const { missionsArmingKey } = loadTs('src/main/automationArming.ts');
  const m = [{ id: 'hb', kind: 'heartbeat', label: 'hb', intervalMs: 120000, enabled: true }];
  assert.notEqual(missionsArmingKey(S.savingsMissions(m, 'off')), missionsArmingKey(S.savingsMissions(m, 'save')));
});

test('lasting agents: the launch args go through superSavingsLaunchArgs after the model is chosen', () => {
  const src = read('src/core/spawnAgent.ts');
  const at = src.indexOf('superSavingsLaunchArgs(');
  assert.ok(at > 0, 'called');
  assert.ok(at > src.indexOf("args.push('--model', m)"), 'after the default model is pushed');
  const call = src.slice(at, at + 400);
  assert.match(call, /isGod: !!opts\.hive\.isGod/);
  assert.match(call, /role === 'temp'/);
  assert.match(call, /startsWith\('worker-'\)/);
});

test('temps: both caps and the unnamed-temp model go through the overlay', () => {
  const src = read('src/main/spawnRequests.ts');
  assert.match(src, /savingsMaxWorkers\(Math\.max\(1, cfg\.maxConcurrentWorkers \?\? 4\), cfg\.savingsMode, cfg\.managerMode\)/);
  assert.match(src, /savingsMaxTempsPerAgent\(resolveMaxTempsPerAgent\(cfg\.maxTempsPerAgent\), cfg\.savingsMode, cfg\.managerMode\)/);
  assert.match(src, /fallbackModel: savingsTempFallbackModel\(cfgSpawn\.subAgentDefaultModel, cfgSpawn\.savingsMode, cfgSpawn\.managerMode\)/);
});
