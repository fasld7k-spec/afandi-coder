'use strict';

// The preload bridge (src/preload/index.ts) and the parts it is built from (src/preload/api/*.ts). A test that
// reads the preload's source as text reads all of these, so a method that moved between them is still found, and
// a "the bridge must not expose X" check still covers every part.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

const PRELOAD_FILES = [
  'src/preload/index.ts',
  ...fs.readdirSync(path.join(root, 'src/preload/api')).filter((f) => f.endsWith('.ts')).sort().map((f) => `src/preload/api/${f}`)
];

/** Every file above, read and joined. */
function readPreloadSources() {
  return PRELOAD_FILES.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
}

module.exports = { PRELOAD_FILES, readPreloadSources };
