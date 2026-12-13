'use strict';

// Owner report, 9 Dec 2026: reopening the app showed the first-run welcome over a
// set-up office. The start-up read of config.json now waits longer, and a run that
// could not read it never saves over it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('the start-up config read is patient', () => {
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /configDamage\.readPatiently\(p, 'object', 40\)/);
  assert.match(read('src/main/damagedFile.ts'), /readPatiently\(p: string, shape: JsonShape, tries: number = UNREADABLE_RETRIES\)/);
});

test('a run that could not read config.json does not save over it', () => {
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /if \(read\.why === 'unreadable'\) startUnreadable = p;/);
  assert.match(cfg, /startUnreadable === p && !lastGoodConfig && existsSync\(p\)\) \{[\s\S]{0,200}return next;/);
});
