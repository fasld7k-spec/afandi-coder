'use strict';

// The main process entry (src/main/index.ts) and the modules split out of it. A test that reads the
// entry's source as text reads all of these, so code that moved between them is still found.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

const MAIN_ENTRY_FILES = [
  'src/main/index.ts',
  'src/main/agentStart.ts',
  'src/main/cliSetupFlow.ts',
  'src/main/codexRemoteSpawn.ts',
  'src/main/contextRequests.ts',
  'src/main/floorBeats.ts',
  'src/main/hires.ts',
  'src/main/hiveServices.ts',
  'src/main/missions.ts',
  'src/main/ptyExit.ts',
  'src/main/spawnRequests.ts',
  'src/main/windows.ts',
  'src/main/workerTeardown.ts',
  ...fs.readdirSync(path.join(root, 'src/main/ipc')).filter((f) => f.endsWith('.ts')).sort().map((f) => `src/main/ipc/${f}`)
];

/** Every file above, read and joined. */
function readMainSources() {
  return MAIN_ENTRY_FILES.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
}

module.exports = { MAIN_ENTRY_FILES, readMainSources };
