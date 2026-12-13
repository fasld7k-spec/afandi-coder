'use strict';

// Savings mode, review finding 1: a Super-savings model swap must never be written
// back into the agent's saved model or command. Main remembers which agents it
// launched on the swapped model, and the live-model report for that model is not
// forwarded to the window (which would persist it).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const W = loadTs('src/core/savingsSwaps.ts');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('a noted swap matches only its own agent and model, and a launch without a swap clears it', () => {
  W.noteSavingsSwap('jim', 'claude-sonnet-5-5');
  assert.equal(W.isSavingsSwapModel('jim', 'claude-sonnet-5-5'), true);
  assert.equal(W.isSavingsSwapModel('jim', 'claude-opus-5-5'), false);
  assert.equal(W.isSavingsSwapModel('ali', 'claude-sonnet-5-5'), false);
  W.noteSavingsSwap('jim', null);
  assert.equal(W.isSavingsSwapModel('jim', 'claude-sonnet-5-5'), false);
});

test('spawnAgent notes every Claude launch (swapped or not); hookServer holds back the swapped model', () => {
  const spawn = read('src/core/spawnAgent.ts');
  assert.match(spawn, /noteSavingsSwap\(opts\.hive\.id, swapped !== args \? SUPER_SAVINGS_MODEL : null\)/);
  const hs = read('src/core/hookServer.ts');
  assert.match(hs, /!isSavingsSwapModel\(agentId, liveModel\)/);
  const at = hs.indexOf('!isSavingsSwapModel(agentId, liveModel)');
  assert.ok(at > 0 && at < hs.indexOf("send('hive:modelUpdate'"), 'checked before the model update is sent');
});
