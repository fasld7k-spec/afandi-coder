'use strict';

// Savings mode: the config key. Unknown reads as off, a level round-trips, the
// mirrors carry it, and the config:update handler logs each change.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'md-savings-config-'));
require('./fixtures/office-paths.cjs')(userData);
const { writeConfig, readConfig } = loadTs('src/main/config.ts');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test.after(() => fs.rmSync(userData, { recursive: true, force: true }));
writeConfig({});
readConfig();

test('savingsMode defaults to off, round-trips, and an unknown value reads as off', () => {
  assert.equal(readConfig().savingsMode, 'off');
  writeConfig({ savingsMode: 'super' });
  assert.equal(readConfig().savingsMode, 'super');
  writeConfig({ savingsMode: 'SAVE' });
  assert.equal(readConfig().savingsMode, 'off');
  writeConfig({ savingsMode: 'save' });
  assert.equal(readConfig().savingsMode, 'save');
  writeConfig({ savingsMode: 'off' });
});

test('the preload and renderer mirrors declare savingsMode', () => {
  assert.match(read('src/main/config.ts'), /savingsMode\?: SavingsMode/);
  assert.match(read('src/preload/index.ts'), /savingsMode\?:/);
  assert.match(read('src/renderer/src/store/config.ts'), /savingsMode\?:/);
});

test('config:update normalises the level and logs a change as savings-mode', () => {
  const ipc = read('src/main/ipc/configIpc.ts');
  assert.match(ipc, /normalizeSavingsMode\(/);
  assert.match(ipc, /kind: 'savings-mode'/);
});
