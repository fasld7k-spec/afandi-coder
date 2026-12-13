'use strict';

// The big mosque scene: its places (assets/office/mosque.json, tools/office-art/build_mosque.py), the floor's
// rows mapped onto them (scene/office/mosqueModel.ts), and the overlay kind (store/nav.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const load = require('./load-ts.cjs');
const nav = load('src/renderer/src/store/nav.ts');
const { mosquePlaces } = load('src/renderer/src/scene/office/mosqueModel.ts');

const meta = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/assets/office/mosque.json'), 'utf8'));

test('mosque.json has at least 24 places inside the image, and a size', () => {
  const all = [...meta.men, ...meta.women, meta.imam, meta.minbar];
  assert.ok(meta.men.length + meta.women.length >= 24);
  for (const [x, y] of all) assert.ok(x > 0 && x < meta.w && y > 0 && y < meta.h, `${x},${y}`);
  assert.ok(meta.pxPerMetre > 20);
});

test('nav accepts the mosque overlay', () => {
  assert.equal(nav.isOverlayKind('mosque'), true);
  let n = nav.initialNav();
  n = nav.openOverlayNav(n, { id: 'm1', kind: 'mosque' });
  assert.equal(n.overlays[n.overlays.length - 1].kind, 'mosque');
});

const T = (x, y) => ({ x, y });
const LAYOUT = { imam: T(41, 14), minbar: T(40, 17), door: T(34, 15), men: [T(39, 14), T(39, 13), T(39, 15)], women: [T(35, 14), T(35, 13)], wudu: [], zone: { x: 34, y: 3, w: 8, h: 23 }, facing: 'right' };
const META = { w: 100, h: 100, imam: [90, 50], minbar: [95, 70], men: [[80, 50], [80, 45], [80, 55]], women: [[40, 50], [40, 45]], pxPerMetre: 30 };

test('the floor rows land on the matching mosque places', () => {
  const rows = { imamId: 'god', seat: new Map([['god', T(41, 14)], ['a', T(39, 13)], ['w', T(35, 14)], ['b', T(39, 15)]]), women: new Set(['w']) };
  const p = mosquePlaces(rows, LAYOUT, META, false);
  assert.deepEqual(p.get('god'), { x: 90, y: 50 });
  assert.deepEqual(p.get('a'), { x: 80, y: 45 });
  assert.deepEqual(p.get('b'), { x: 80, y: 55 });
  assert.deepEqual(p.get('w'), { x: 40, y: 50 });
});

test('during the khutbah the imam stands at the minbar', () => {
  const rows = { imamId: 'god', seat: new Map([['god', T(41, 14)]]), women: new Set() };
  assert.deepEqual(mosquePlaces(rows, LAYOUT, META, true).get('god'), { x: 95, y: 70 });
});

test('a man placed on a women\'s tile (overflow) still gets a place', () => {
  const rows = { imamId: null, seat: new Map([['m', T(35, 13)]]), women: new Set() };
  assert.deepEqual(mosquePlaces(rows, LAYOUT, META, false).get('m'), { x: 40, y: 45 });
});
