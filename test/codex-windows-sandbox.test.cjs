'use strict';

// Owner ask, 9 Dec 2026: Codex agents kept raising a UAC prompt for
// codex-windows-sandbox-setup.exe, because the person's config (written by the
// Codex desktop app) says `sandbox = "elevated"` and each agent copied it.
// The agent's own copy now runs the same sandbox without the admin setup.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { codexWindowsSandboxToml } = loadTs('src/shared/codexWindowsSandbox.ts');

test('an elevated sandbox becomes unelevated in the agent copy', () => {
  const r = codexWindowsSandboxToml('model = "x"\n\n[windows]\nsandbox = "elevated"\n\n[projects.\'D:\\a\']\ntrust_level = "trusted"\n');
  assert.equal(r.why, 'unelevated');
  assert.match(r.toml, /\[windows\]\nsandbox = "unelevated"\n/);
  assert.doesNotMatch(r.toml, /"elevated"/);
  assert.match(r.toml, /trust_level = "trusted"/);
});

test('a dotted elevated key with a comment keeps its comment', () => {
  const r = codexWindowsSandboxToml("windows.sandbox = 'elevated' # app\n");
  assert.equal(r.why, 'unelevated');
  assert.equal(r.toml, 'windows.sandbox = "unelevated" # app\n');
});

test('an unelevated choice is left alone', () => {
  const r = codexWindowsSandboxToml('[windows]\nsandbox = "unelevated"\n');
  assert.equal(r.toml, null);
  assert.equal(r.why, 'person-set');
});

test('no choice still adds the unelevated sandbox', () => {
  const r = codexWindowsSandboxToml('model = "x"\n');
  assert.equal(r.why, 'added');
  assert.match(r.toml, /\[windows\]\r?\nsandbox = "unelevated"/);
});

// The same day: one failed setup started the manager with no hooks and said nothing.
test('a failed hive setup is retried once, then logged and shown', () => {
  const sp = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '..', 'src/core/spawnAgent.ts'), 'utf8');
  assert.match(sp, /inj = await ensure\(\);\s*\} catch \(first\) \{[\s\S]{0,200}inj = await ensure\(\);/);
  assert.match(sp, /kind: 'hive-setup-failed'/);
  const st = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '..', 'src/main/hive/storage.ts'), 'utf8');
  assert.match(st, /code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES'/);
});
