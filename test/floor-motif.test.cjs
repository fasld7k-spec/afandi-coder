'use strict';

// Desk screens that show the real tool, and project team rugs
// (screenMotif and rugRects in src/renderer/src/scene/office/floorGlow.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fg = require('./load-ts.cjs')('src/renderer/src/scene/office/floorGlow.ts');

test('every tool maps to its motif while the agent works', () => {
  const want = {
    Bash: 'shell', Edit: 'diff', Write: 'diff', Read: 'scan', Grep: 'scan', Glob: 'scan',
    WebFetch: 'web', WebSearch: 'web', TodoWrite: 'todo', MCP: 'mcp'
  };
  for (const [tool, motif] of Object.entries(want)) {
    assert.equal(fg.screenMotif(tool, 'working'), motif, tool);
    assert.equal(fg.screenMotif(tool, 'thinking'), motif, tool);
  }
});

test('no tool (other CLIs) falls back to the status motif', () => {
  assert.equal(fg.screenMotif(undefined, 'working'), 'idle');
  assert.equal(fg.screenMotif(undefined, 'thinking'), 'think');
  assert.equal(fg.screenMotif(undefined, 'waiting'), 'wait');
  assert.equal(fg.screenMotif(undefined, 'blocked'), 'wait');
  assert.equal(fg.screenMotif('Unknown', 'working'), 'idle');
});

test('a tool left over from earlier does not show on a resting screen', () => {
  for (const s of ['sleeping', 'idle', 'done', null]) assert.equal(fg.screenMotif('Bash', s), 'idle');
  assert.equal(fg.screenMotif('Bash', 'waiting'), 'wait');
});

test('neighbouring desks on one row share one rug', () => {
  const rugs = fg.rugRects([
    { x: 100, y: 50, w: 30, h: 30 },
    { x: 140, y: 50, w: 30, h: 30 },
    { x: 180, y: 52, w: 30, h: 30 }
  ]);
  assert.equal(rugs.length, 1);
  assert.deepEqual(rugs[0], { x: 100, y: 50, w: 110, h: 32 });
});

test('separate rows and far desks keep their own rugs', () => {
  const rugs = fg.rugRects([
    { x: 100, y: 50, w: 30, h: 30 },
    { x: 100, y: 150, w: 30, h: 30 },
    { x: 300, y: 50, w: 30, h: 30 }
  ]);
  assert.equal(rugs.length, 3);
  assert.deepEqual(rugs.map((r) => [r.x, r.y]), [[100, 50], [300, 50], [100, 150]]);
});

test('rugs ignore empty or broken rects and do not change the input', () => {
  const input = [{ x: 0, y: 0, w: 0, h: 10 }, { x: Number.NaN, y: 0, w: 5, h: 5 }, { x: 1, y: 1, w: 5, h: 5 }];
  const before = input.map((r) => ({ ...r }));
  assert.equal(fg.rugRects(input).length, 1);
  assert.deepEqual(input, before);
  assert.deepEqual(fg.rugRects([]), []);
});

test('a team pennant is a hotspot kind with no mission route of its own', () => {
  assert.equal(fg.missionRoute('team'), null);
});
