'use strict';

// Owner, 9 Dec 2026: "review the log and fix compatibility and permission errors". Two spawns failed
// on a refused rename of registry.json, and "resume" on a sleeping agent was refused.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('a refused rename is retried longer, then written in place', () => {
  const st = read('src/main/hive/storage.ts');
  assert.match(st, /if \(attempt >= 9\) \{\s*writeFileSync\(p, readFileSync\(tmp, 'utf8'\), 'utf8'\);/);
});

test('resume, restart and steer wake a sleeping agent instead of being refused', () => {
  const src = read('src/main/contextRequests.ts');
  assert.match(src, /a\?\.sleeping === true && !ownerStopOf\(deps\.hive\.root\(\), parsed\.agent\)/);
  assert.match(src, /wakeDemand\(parsed\.agent\);\s*try \{ deps\.hive\.appendLog\(\{ kind: 'control-woke-sleeper'/);
});
