'use strict';

// Plan 2026-12-09 part 2.3: the floor's words moved out of OfficeFloor.tsx into floorModel.ts.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const M = loadTs('src/renderer/src/scene/office/floorModel.ts');
const t = (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key);

test('firstWords keeps a short opening of the prompt', () => {
  assert.equal(M.firstWords(undefined), '');
  assert.equal(M.firstWords('fix the login page'), 'fix the login page');
  assert.equal(M.firstWords('one two three four five six seven'), 'one two three four five six…');
  assert.equal(M.firstWords('a'.repeat(60)).length, 42);
});

test('liveActivity prefers the live action, then the prompt, then the fallback', () => {
  assert.equal(M.liveActivity({ action: 'something odd' }, 'idle', t), 'something odd');
  assert.equal(M.liveActivity({ action: '', lastPrompt: 'write the tests' }, 'idle', t), 'write the tests');
  assert.equal(M.liveActivity({}, 'idle', t), 'idle');
});

test('every errand has lines, and the line lists are i18n keys', () => {
  for (const [kind, keys] of Object.entries(M.ERRAND_THOUGHTS)) {
    assert.ok(keys.length > 0, kind);
    for (const k of keys) assert.match(k, /^office\.errand\./);
  }
  for (const list of [M.SUCK_UP_KEYS, M.GOSSIP_KEYS, M.CHEER_KEYS]) assert.ok(list.every((k) => k.startsWith('office.')));
  assert.equal(M.CHEER_MIN_BUSY_MS, 60_000);
});
