'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const loadTs = require('./load-ts.cjs');
const { AGENT_IGNORE_LINES } = loadTs('src/shared/hiveRepo.ts');

test('the hive and memory miner share ignore rules for private session data', () => {
  assert.ok(AGENT_IGNORE_LINES.includes('.codex/'), 'Codex homes must stay out of the index');
  assert.ok(!AGENT_IGNORE_LINES.includes('memory.md'), 'agent memory must remain mineable');
  // The hive's ensureMineIgnore lives in src/main/hive/helpers.ts (split out of hive.ts).
  for (const file of ['src/main/hive/helpers.ts', 'src/main/memory.ts']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.match(source, /mergeIgnoreLines\(existing, AGENT_IGNORE_LINES\)/, file);
  }
});
