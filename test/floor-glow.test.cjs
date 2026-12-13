'use strict';

// The floor as a live map (Mission Control redesign 2026-12, blueprint 3.1,
// phase 5): the pure decisions in src/renderer/src/scene/office/floorGlow.ts.
// Status colours on the desk screens, the blocked desk's coral glow, low
// graphics and reduced motion, the lenses, the cost figure,
// the question headline, the glyph colours and the hotspot routes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fg = require('./load-ts.cjs')('src/renderer/src/scene/office/floorGlow.ts');
const tokens = require('./load-ts.cjs')('src/renderer/src/design/tokens.ts');

test('store statuses map onto the floor statuses', () => {
  assert.equal(fg.floorStatus('working'), 'working');
  assert.equal(fg.floorStatus('compacting'), 'working');
  assert.equal(fg.floorStatus('looping'), 'working');
  assert.equal(fg.floorStatus('thinking'), 'thinking');
  assert.equal(fg.floorStatus('waiting'), 'waiting');
  assert.equal(fg.floorStatus('blocked'), 'blocked');
  assert.equal(fg.floorStatus('sleeping'), 'sleeping');
  assert.equal(fg.floorStatus('success'), 'done');
  assert.equal(fg.floorStatus('idle'), 'idle');
  assert.equal(fg.floorStatus(undefined), 'idle');
  assert.equal(fg.floorStatus('ghost'), null);
});

test('an open question reads as waiting on the person, but blocked stays blocked', () => {
  assert.equal(fg.floorStatus('working', true), 'waiting');
  assert.equal(fg.floorStatus('idle', true), 'waiting');
  assert.equal(fg.floorStatus('blocked', true), 'blocked');
  assert.equal(fg.floorStatus('ghost', true), null);
});

test('desk screens take the blueprint status colours', () => {
  assert.equal(fg.screenColor('working'), 0xdcab3c);
  assert.equal(fg.screenColor('thinking'), 0x4f9faf);
  assert.equal(fg.screenColor('waiting'), 0x6d87d6);
  assert.equal(fg.screenColor('blocked'), 0xd96a62);
  assert.equal(fg.screenColor('idle'), null);
  assert.equal(fg.screenColor('done'), null);
  assert.equal(fg.screenColor('sleeping'), null);
  assert.equal(fg.screenColor(null), null);
  assert.equal(fg.screenColor('working', 'dark'), tokens.colors.statusDark.working);
});

test('a sleeper\'s screen is off, nobody else\'s', () => {
  assert.equal(fg.screenOff('sleeping'), true);
  for (const s of ['working', 'thinking', 'waiting', 'blocked', 'idle', 'done', null]) assert.equal(fg.screenOff(s), false);
});

test('a blocked desk gets the soft coral glow: 24px at 35%', () => {
  assert.deepEqual(fg.deskGlow('blocked', false), { color: 0xd96a62, radius: 24, alpha: 0.35 });
  assert.equal(fg.deskGlow('blocked', false, 'dark').color, tokens.colors.statusDark.blocked);
});

test('live desks get a quieter halo; idle, done and sleeping desks none', () => {
  const g = fg.deskGlow('working', false);
  assert.equal(g.color, 0xdcab3c);
  assert.ok(g.radius < 24 && g.alpha < 0.35);
  for (const s of ['idle', 'done', 'sleeping', null]) assert.equal(fg.deskGlow(s, false), null);
});

test('low graphics draws no glow at all', () => {
  for (const s of ['blocked', 'working', 'thinking', 'waiting']) assert.equal(fg.deskGlow(s, true), null);
});

test('glow rings stack to about the full alpha in the middle, outermost first', () => {
  const rings = fg.glowRings(24, 0.35, 6);
  assert.equal(rings.length, 6);
  assert.equal(rings[0].pad, 24);
  assert.equal(rings[5].pad, 4);
  const total = rings.reduce((n, r) => n + r.alpha, 0);
  assert.ok(Math.abs(total - 0.35) < 1e-9);
  assert.deepEqual(fg.glowRings(0, 0.35), []);
  assert.deepEqual(fg.glowRings(24, 0), []);
});

test('motion: low graphics wins over reduced motion', () => {
  assert.equal(fg.floorMotion(false, false), 'full');
  assert.equal(fg.floorMotion(false, true), 'reduced');
  assert.equal(fg.floorMotion(true, false), 'low');
  assert.equal(fg.floorMotion(true, true), 'low');
});

test('lens values parse; anything else is no lens', () => {
  for (const l of ['status', 'cost', 'labels']) assert.equal(fg.parseFloorLens(l), l);
  // The Project chip left the floor's colouring (office cleanup 2026-12-10): the focus does it.
  for (const l of [null, undefined, '', 'Status', 'project', 3, {}]) assert.equal(fg.parseFloorLens(l), null);
});

test('the project focus dims everyone outside the team to 35%', () => {
  assert.equal(fg.focusAlpha('p1', false, 2), 0.35);
  assert.equal(fg.focusAlpha('p1', true, 2), 1);
  assert.equal(fg.focusAlpha(undefined, false, 2), 1, 'no project in focus: nobody dims');
  assert.equal(fg.focusAlpha('p1', false, 0), 1, 'a project with nobody on the floor dims nobody');
});

test('team membership matches an id or a name', () => {
  assert.equal(fg.inTeam(['a1', 'Hoda'], 'a1'), true);
  assert.equal(fg.inTeam(['a1', 'Hoda'], 'x', 'hoda'), true);
  assert.equal(fg.inTeam(['a1'], 'x', 'Hoda'), false);
  assert.equal(fg.inTeam([], 'a1'), false);
  assert.equal(fg.inTeam(undefined, 'a1'), false);
  assert.equal(fg.inTeam([''], 'x', ''), false);
});

test('the status lens mutes thought clouds, the others do not', () => {
  assert.equal(fg.thoughtsMuted('status'), true);
  for (const l of ['project', 'cost', 'labels', null]) assert.equal(fg.thoughtsMuted(l), false);
});

test('the cost lens shows dollars when known, else tokens', () => {
  assert.deepEqual(fg.costFigure(1.234, 5000), { kind: 'usd', amount: '1.23' });
  assert.deepEqual(fg.costFigure(undefined, 12345), { kind: 'tokens', amount: '12.3k' });
  assert.deepEqual(fg.costFigure(Number.NaN, 950), { kind: 'tokens', amount: '950' });
  assert.equal(fg.costFigure(undefined, undefined), null);
  assert.equal(fg.costFigure(-1, 'x'), null);
});

test('counts read compactly', () => {
  assert.equal(fg.compactCount(0), '0');
  assert.equal(fg.compactCount(999), '999');
  assert.equal(fg.compactCount(1000), '1k');
  assert.equal(fg.compactCount(12345), '12.3k');
  assert.equal(fg.compactCount(150000), '150k');
  assert.equal(fg.compactCount(1_200_000), '1.2M');
});

test('a question bubble shows the first line of the ask, cut short', () => {
  assert.equal(fg.questionHeadline('\n  Which database?\nDetails here'), 'Which database?');
  assert.equal(fg.questionHeadline(''), '');
  const long = fg.questionHeadline('x'.repeat(200), 10);
  assert.equal(Array.from(long).length, 10);
  assert.ok(long.endsWith('…'));
  assert.equal(fg.questionHeadline('أي قاعدة بيانات نستخدم؟'), 'أي قاعدة بيانات نستخدم؟');
});

test('status glyphs use the status tokens, dark aware', () => {
  assert.equal(fg.glyphColor('blocked'), tokens.colors.status.blocked);
  assert.equal(fg.glyphColor('blocked', 'dark'), tokens.colors.statusDark.blocked);
  assert.equal(fg.glyphColor('success'), tokens.colors.status.success);
  assert.equal(fg.glyphColor('compacting'), tokens.colors.status.compacting);
  assert.equal(fg.glyphColor('looping', 'dark'), tokens.colors.statusDark.looping);
  assert.equal(fg.glyphColor('loopingDim', 'dark'), tokens.mc.dark.text3);
});

test('hotspots route to the mission views', () => {
  assert.deepEqual(fg.missionRoute('board'), { view: 'board' });
  assert.deepEqual(fg.missionRoute('askme'), { view: 'inbox' });
  assert.deepEqual(fg.missionRoute('calendar'), { view: 'fleet' });
  assert.deepEqual(fg.missionRoute('clock'), { view: 'journal' });
  assert.deepEqual(fg.missionRoute('meeting'), { overlay: 'meeting' });
  assert.deepEqual(fg.missionRoute('manager'), { workspace: 'manager' });
  for (const k of ['cafe', 'lounge', 'door']) assert.equal(fg.missionRoute(k), null);
});

test('screen rects round to whole px and drop empty ones', () => {
  assert.deepEqual(fg.cssRect(10.4, 20.6, 30.5, 40.2), { x: 10, y: 21, w: 20, h: 20 });
  assert.deepEqual(fg.cssRect(30, 40, 10, 20), { x: 10, y: 20, w: 20, h: 20 });
  assert.equal(fg.cssRect(5, 5, 5, 9), null);
  assert.equal(fg.cssRect(Number.NaN, 0, 4, 4), null);
});
