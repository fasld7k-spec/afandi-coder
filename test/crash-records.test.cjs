'use strict';

// Plan 2026-12-09 part 1.1-1.2: the window crashed five times on 7-8 Dec and left nothing to read back.
// A crash now leaves a local dump (the newest ten kept, only .dmp files touched) and the memory
// picture from the last sample, and renderer-health.log no longer grows without end.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const electron = require.resolve('electron');
require.cache[electron] = require.cache[electron] || {
  id: electron, filename: electron, loaded: true,
  exports: { app: { getPath: () => '', setPath: () => {}, getAppMetrics: () => [] }, crashReporter: { start: () => {} }, dialog: {} }
};

const CR = loadTs('src/main/crashRecords.ts');
const RH = loadTs('src/main/rendererHealth.ts');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('dumpsToDelete keeps the newest dumps and never touches other files', () => {
  const files = [
    { name: 'settings.dat', mtimeMs: 1 },
    { name: 'a.dmp', mtimeMs: 10 },
    { name: 'b.dmp', mtimeMs: 30 },
    { name: 'c.DMP', mtimeMs: 20 },
    { name: 'metadata', mtimeMs: 2 }
  ];
  assert.deepEqual(CR.dumpsToDelete(files, 2), ['a.dmp']);
  assert.deepEqual(CR.dumpsToDelete(files, 10), []);
  assert.deepEqual(CR.dumpsToDelete(files, 0).sort(), ['a.dmp', 'b.dmp', 'c.DMP']);
});

test('memorySummary adds working sets per process type, in MB', () => {
  const s = CR.memorySummary([
    { type: 'Browser', memory: { workingSetSize: 200 * 1024 } },
    { type: 'Tab', memory: { workingSetSize: 700 * 1024 } },
    { type: 'Tab', memory: { workingSetSize: 100 * 1024 } },
    { type: 'GPU', memory: { workingSetSize: 300 * 1024 } },
    { type: 'Utility' }
  ]);
  assert.deepEqual(s, { browser: 200, gpu: 300, tab: 800, utility: 0, total: 1300, processes: 5 });
});

test('the health log rotates at its cap', () => {
  assert.equal(RH.shouldRotateLog(RH.HEALTH_LOG_CAP - 1), false);
  assert.equal(RH.shouldRotateLog(RH.HEALTH_LOG_CAP), true);
});

test('crash lines carry the evidence, and the handler starts before app ready', () => {
  const health = read('src/main/rendererHealth.ts');
  assert.match(health, /'render-process-gone', \{ label, reason, exitCode, \.\.\.crashEvidence\(\) \}/);
  const main = read('src/main/index.ts');
  const start = main.indexOf('startCrashRecords();');
  assert.ok(start > 0, 'startCrashRecords is called');
  assert.ok(start > main.indexOf("app.setPath('userData', floorArgs.dataDir)"), 'after the floor moves userData');
  assert.ok(start < main.indexOf('app.whenReady()'), 'before app ready');
  assert.match(read('src/main/crashRecords.ts'), /uploadToServer: false/);
});
