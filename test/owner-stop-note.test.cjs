'use strict';

// Owner report, 9 Dec 2026: after "Stop all" the manager kept mailing Ali and asking to resume
// him; nothing moved and nobody said why. The manager is now told, once per stop, to ask the
// owner to press Resume.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { ownerStopOf, ownerStopNote } = loadTs('src/main/stopWork.ts');

test('an agent in a stop is found, others are not', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-'));
  fs.writeFileSync(path.join(root, 'stops.json'), JSON.stringify({ stops: [
    { scope: 'all', mode: 'afterStep', at: '2026-12-09T07:42:32.518Z', halted: ['ali'], deliveryPaused: ['jim'] }
  ] }));
  assert.equal(ownerStopOf(root, 'ali').scope, 'all');
  assert.equal(ownerStopOf(root, 'jim').scope, 'all');
  assert.equal(ownerStopOf(root, 'omar'), null);
  assert.equal(ownerStopOf(null, 'ali'), null);
  const note = ownerStopNote(ownerStopOf(root, 'ali'), 'Ali');
  assert.match(note, /Ali is stopped by the owner \(Stop all, 07:42 UTC\)/);
  assert.match(note, /press Resume/);
});

test('mail and control requests both check the stop', () => {
  const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
  assert.match(read('src/main/hive/router.ts'), /ownerStopOf\(this\.root\(\), t\)/);
  assert.match(read('src/main/contextRequests.ts'), /ownerStopOf\(deps\.hive\.root\(\), parsed\.agent\)/);
});
