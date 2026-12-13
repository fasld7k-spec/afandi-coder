'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = (file) => readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the app has no publisher analytics, release checks, or remote model or settings catalog', () => {
  // src/main/index.ts and the modules split out of it.
  const { MAIN_ENTRY_FILES, readMainSources } = require('./main-sources.cjs');
  // The preload bridge is index.ts plus its parts in src/preload/api/.
  const { PRELOAD_FILES } = require('./preload-sources.cjs');
  const entries = [
    ...MAIN_ENTRY_FILES, ...PRELOAD_FILES, 'electron.vite.config.ts',
    'src/core/spawnAgent.ts', 'src/renderer/src/store/config.ts',
    'src/renderer/src/components/SettingsModal.tsx', 'src/renderer/src/App.tsx'
  ];
  for (const file of entries) {
    assert.doesNotMatch(read(file), /POSTHOG|analytics:|update:(?:status|checkNow|openRelease)|initUpdateNotice|hero:payload|models:catalog|loadModelCatalog|loadHero/i, file);
  }
  assert.doesNotMatch(read('package-lock.json'), /posthog/i);
});

test('the workspace dashboard and configured engine connection still have their entry points', () => {
  const main = require('./main-sources.cjs').readMainSources();
  assert.match(main, /new TelemetryCollector/);
  assert.match(main, /ipcMain\.handle\('pty:login/);
  assert.match(read('src/core/spawnAgent.ts'), /readConfig\(\)\.providerBaseUrls/);
});

test('Claude dashboard events use the local collector even when per-signal settings were inherited', () => {
  // The spawn env is built in ensureAgent, which lives in src/main/hive/agentSpawn.ts (split out of hive.ts).
  const hive = read('src/main/hive/agentSpawn.ts');
  assert.match(hive, /env\.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT = `\$\{this\._otelEndpoint\}\/v1\/metrics`/);
  assert.match(hive, /env\.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT = `\$\{this\._otelEndpoint\}\/v1\/logs`/);
  assert.match(hive, /env\.OTEL_TRACES_EXPORTER = 'none'/);
  assert.match(read('src/main/telemetry.ts'), /this\.host = opts\.host \?\? '127\.0\.0\.1'/);
});
