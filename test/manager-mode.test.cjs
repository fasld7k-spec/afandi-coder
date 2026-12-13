'use strict';

// The manager's modes (design/plan-2026-12-09.md, Phase 4): five modes (speed added 2026-12-09), one
// fixed line each in the manager's per-turn context, and caps that are only
// ever SUGGESTED (the owner applies them; a mode never writes them).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const M = loadTs('src/shared/managerMode.ts');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('the five modes, normal by default; anything unknown reads as normal', () => {
  assert.deepEqual([...M.MANAGER_MODES], ['normal', 'higher', 'higherPlus', 'superPlus', 'speed']);
  assert.equal(M.MANAGER_MODE_DEFAULT, 'normal');
  for (const m of M.MANAGER_MODES) assert.equal(M.normalizeManagerMode(m), m);
  for (const bad of [undefined, null, '', 'HIGHER', 'super', 3, {}]) assert.equal(M.normalizeManagerMode(bad), 'normal');
});

test('one fixed line per mode: distinct, one line, nothing that changes between turns', () => {
  const lines = M.MANAGER_MODES.map((m) => M.managerModeLine(m));
  assert.equal(new Set(lines).size, M.MANAGER_MODES.length);
  for (const l of lines) {
    assert.match(l, /^\[MANAGER MODE\] /);
    assert.ok(!l.includes('\n'), 'one line');
    assert.ok(!/\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}/.test(l), 'no date or time');
    assert.equal(M.managerModeLine(M.MANAGER_MODES[lines.indexOf(l)]), l, 'same text every call');
  }
  assert.equal(M.managerModeLine(undefined), M.MANAGER_MODE_LINES.normal);
});

test('each mode says what the owner asked for', () => {
  const L = M.MANAGER_MODE_LINES;
  assert.match(L.normal, /usual rules/);
  assert.match(L.higher, /at least two engines/);
  assert.match(L.higher, /L3 or L4/);
  assert.match(L.higher, /different engine/);
  assert.match(L.higherPlus, /parallel temps/);
  assert.match(L.higherPlus, /two reviewers on two different engines/);
  assert.match(L.higherPlus, /big team/);
  assert.match(L.superPlus, /every free agent/);
  assert.match(L.superPlus, /"members" in projects\.json/);
  assert.match(L.superPlus, /plan first/i);
  assert.match(L.superPlus, /one writer/i);
  assert.match(L.superPlus, /never two writers on the same files/);
  assert.match(L.superPlus, /another engine/);
  assert.match(L.superPlus, /third engine/);
  assert.match(L.superPlus, /L4 final review of the whole branch/);
  assert.match(L.superPlus, /srv/);
  assert.match(L.superPlus, /before the tests on the project's machine or srv/);
  assert.match(L.superPlus, /md-team-lead/);
  assert.match(L.superPlus, /Plan left/);
  assert.match(L.superPlus, /temp caps/);
});

test('caps: normal suggests nothing; higher modes suggest raises only, as current -> suggested', () => {
  assert.deepEqual(M.suggestedCaps('normal', {}), []);
  assert.deepEqual(M.suggestedCaps('higher', {}), [
    { key: 'maxConcurrentWorkers', current: 4, suggested: 6 },
    { key: 'maxTempsPerAgent', current: 2, suggested: 3 }
  ]);
  assert.deepEqual(M.suggestedCaps('superPlus', { maxConcurrentWorkers: 5, maxTempsPerAgent: 1 }), [
    { key: 'maxConcurrentWorkers', current: 5, suggested: 12 },
    { key: 'maxTempsPerAgent', current: 1, suggested: 4 }
  ]);
  // A cap the owner already set as high or higher is left out.
  assert.deepEqual(M.suggestedCaps('higher', { maxConcurrentWorkers: 20, maxTempsPerAgent: 3 }), []);
  assert.deepEqual(M.suggestedCaps('higherPlus', { maxConcurrentWorkers: 8, maxTempsPerAgent: 1 }), [
    { key: 'maxTempsPerAgent', current: 1, suggested: 4 }
  ]);
  // Never past the per-agent ceiling the spawn path accepts (shared/responder.ts).
  const { MAX_TEMPS_PER_AGENT_MAX } = loadTs('src/shared/responder.ts');
  for (const m of M.MANAGER_MODES) {
    for (const s of M.suggestedCaps(m, {})) if (s.key === 'maxTempsPerAgent') assert.ok(s.suggested <= MAX_TEMPS_PER_AGENT_MAX);
  }
});

test('the Apply patch is exactly the suggestion, and only Apply writes the caps', () => {
  assert.deepEqual(M.capsPatch(M.suggestedCaps('higher', {})), { maxConcurrentWorkers: 6, maxTempsPerAgent: 3 });
  assert.deepEqual(M.capsPatch([]), {});
  // A mode pick writes the mode alone: the switch and the Settings row never
  // put a cap into the same write.
  const sw = read('src/renderer/src/shell/ManagerModeSwitch.tsx');
  assert.match(sw, /write\(\{ managerMode: next \}\)/);
  const settings = read('src/renderer/src/components/SettingsModal.tsx');
  assert.match(settings, /stage\(\{ managerMode: next \} as Partial<HarnessConfig>\)/);
  assert.ok(!/managerMode: next,\s*max/.test(sw + settings));
});

test('the mode reaches the manager on the per-turn hook channel, not the cached prompt', () => {
  const hs = read('src/core/hookServer.ts');
  // Savings mode (2026-12-09) adds the god's savings line beside the mode line, on the same channel.
  assert.match(hs, /const mode = wantsRoster \? \[managerModeLine\(this\.getConfig\(\)\.managerMode\), godSavings\]\.filter\(Boolean\)\.join\('\\n'\) : null;/);
  assert.match(hs, /\[style, identity, mode, roster, goal, (brief, (idle, (team, )?)?checkpoint, )?steer]/);
  const prompt = read('src/main/hive/agentPrompt.ts');
  assert.ok(!prompt.includes('MANAGER MODE'), 'the prompt prefix carries no mode');
});

test('config: default normal, and an unknown stored value reads as normal', () => {
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /managerMode: 'normal',/);
  assert.match(cfg, /cfg\.managerMode = normalizeManagerMode\(cfg\.managerMode\);/);
  assert.match(read('src/renderer/src/store/config.ts'), /managerMode\?:/);
  assert.match(require('./preload-sources.cjs').readPreloadSources(), /managerMode\?: 'normal' \| 'higher' \| 'higherPlus' \| 'superPlus' \| 'speed';/);
});
