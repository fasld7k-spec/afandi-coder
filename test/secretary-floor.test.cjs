'use strict';

// The secretary on the floor (plan Task 8): its desk in the manager's room (office.tmj, the backdrop render),
// its seat claim (secretaryFloor.ts, OfficeFloor.tsx), the «بيدوّر…» thought while a meeting researches, and no walk
// to the boardroom before the opinions (MeetingSheet.tsx, meetings.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { findPath } = loadTs('src/renderer/src/scene/office/pathfinding.ts');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const map = JSON.parse(read('src/renderer/src/assets/maps/office.tmj'));
const L = Object.fromEntries(map.layers.map((l) => [l.name, l]));
const W = map.width, H = map.height;
const gid = (name, x, y) => (L[name].data[y * W + x] || 0) & 0x1fffffff;
const spawns = Object.fromEntries(L['spawn-points'].objects.map((o) => [o.name, { x: Math.round(o.x / 16), y: Math.round(o.y / 16) }]));
const SEAT_PREFIXES = ['desk-', 'pc-', 'warroom-', 'entrance'];

/** The floor's own walkability (TiledMapRenderer): collision and walls block, seats do not. `blocked`: tiles taken out. */
const walkMap = (blocked = []) => ({
  width: W, height: H,
  isWalkable(x, y) {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    if (blocked.some((b) => b.x === x && b.y === y)) return false;
    if (Object.entries(spawns).some(([n, p]) => p.x === x && p.y === y && SEAT_PREFIXES.some((s) => n.startsWith(s)))) return true;
    return !gid('collision', x, y) && !gid('walls', x, y);
  }
});
const walk = walkMap();

/** The manager's room: x 1..6, y 3..7; its doors are the gaps in its walls (south and east). */
const inRoom = (t) => t.x >= 1 && t.x <= 6 && t.y >= 3 && t.y <= 7;
const ROOM_DOORS = [{ x: 5, y: 8 }, { x: 7, y: 5 }];

test('office.tmj has desk-secretary inside the manager\'s room, walkable, with a way to the door', () => {
  const s = spawns['desk-secretary'];
  assert.ok(s, 'the desk-secretary spawn point');
  assert.ok(s.x <= 6 && s.y <= 7 && inRoom(s), `desk-secretary at ${s.x},${s.y} is outside the manager's room`);
  assert.ok(walk.isWalkable(s.x, s.y), 'the seat is walkable');
  for (const d of ROOM_DOORS) assert.ok(walk.isWalkable(d.x, d.y), `the room's door ${d.x},${d.y}`);
  assert.ok(ROOM_DOORS.some((d) => findPath(walk, s, d)), 'a path from the seat to the room\'s door');
  assert.ok(findPath(walk, spawns.entrance, s), 'a path from the office entrance to the seat');
});

test('the secretary\'s desk: three desk tiles (2,3,4) above the seat, a chair, all inside the room', () => {
  const s = spawns['desk-secretary'];
  const y = s.y - 1;
  let x0 = -1;
  for (let x = s.x - 2; x <= s.x; x++) {
    if (gid('furniture-below', x, y) === 2 && gid('furniture-below', x + 1, y) === 3 && gid('furniture-below', x + 2, y) === 4) x0 = x;
  }
  assert.ok(x0 >= 0, 'a 2,3,4 desk on the row above the seat, covering its column');
  for (let x = x0; x < x0 + 3; x++) {
    assert.ok(inRoom({ x, y }), `desk tile ${x},${y} outside the room`);
    assert.equal(gid('collision', x, y), 1, `desk tile ${x},${y} blocks`);
  }
  assert.equal(gid('furniture-below', s.x, s.y), 289, 'a chair on the seat');
  // It faces its desk (OfficeFloor facingForSeat: up when the tile above is not walkable).
  assert.ok(!walk.isWalkable(s.x, s.y - 1));
});

test('the CEO keeps its desk and its way in: no path to desk-ceo needs the secretary\'s seat', () => {
  const ceo = spawns['desk-ceo'];
  const sec = spawns['desk-secretary'];
  assert.deepEqual(ceo, { x: 3, y: 4 }, 'desk-ceo did not move');
  assert.ok(Math.abs(ceo.x - sec.x) + Math.abs(ceo.y - sec.y) > 1, 'the two seats are not side by side');
  // The CEO's desk (2,3,4 below its chair) and the guest chair stay as they were.
  assert.deepEqual([2, 3, 4].map((_, i) => gid('furniture-below', 2 + i, 5)), [2, 3, 4]);
  assert.equal(gid('furniture-below', 3, 6), 289, 'the guest chair');
  const around = walkMap([sec]);
  for (const d of ROOM_DOORS) assert.ok(findPath(around, d, ceo), `door ${d.x},${d.y} reaches desk-ceo without the secretary's seat`);
  assert.ok(findPath(around, spawns.entrance, ceo), 'the entrance reaches desk-ceo without the secretary\'s seat');
});

test('the god\'s plant errand in the room still waters a plant, never at the secretary\'s desk', () => {
  const theme = read('src/renderer/src/scene/office/themeRegistry.ts');
  const sec = spawns['desk-secretary'];
  const spots = [...theme.matchAll(/kind: 'water', stand: \{ x: (\d+), y: (\d+) \}[^{\n]*fx: \{ x: (\d+), y: (\d+) \}[^\n]*godOnly: true/g)];
  assert.equal(spots.length, 1, 'one god-only watering spot');
  const [, sx, sy, fx, fy] = spots[0].map(Number);
  assert.ok(inRoom({ x: sx, y: sy }) && walk.isWalkable(sx, sy), 'its stand is a walkable tile in the room');
  assert.ok(!(sx === sec.x && sy === sec.y), 'not on the secretary\'s chair');
  assert.equal(gid('furniture-below', fx, fy), 468, `a plant at ${fx},${fy}`);
});

test('primarySeatNames does not contain desk-secretary; the theme names it apart', () => {
  const theme = read('src/renderer/src/scene/office/themeRegistry.ts');
  const list = theme.slice(theme.indexOf('primarySeatNames: ['), theme.indexOf('],', theme.indexOf('primarySeatNames: [')));
  assert.match(list, /'desk-ceo'/);
  assert.doesNotMatch(list, /desk-secretary/);
  assert.match(theme, /secretarySeatName: 'desk-secretary'/);
  assert.match(theme, /secretarySeatName\?: string;/);
});

test('claimSeatIndex: the god takes seat 0, the secretary its own seat, no one else ever does', () => {
  const { claimSeatIndex } = loadTs('src/renderer/src/scene/office/secretaryFloor.ts');
  const worker = {}, god = { isGod: true }, sec = { isSecretary: true };
  // Seats: 0 god, 1..4 workers, 5 the secretary's.
  assert.equal(claimSeatIndex(god, 6, new Set(), 5), 0);
  assert.equal(claimSeatIndex(sec, 6, new Set([0]), 5), 5);
  assert.equal(claimSeatIndex(worker, 6, new Set([0]), 5), 1);
  assert.equal(claimSeatIndex(worker, 6, new Set([0, 1, 2, 3, 4]), 5), null, 'a worker never takes the secretary\'s seat');
  // The secretary's seat sits before the overflow seats: a worker skips it and goes on.
  assert.equal(claimSeatIndex(worker, 8, new Set([0, 1, 2, 3, 4]), 5), 6);
  // No desk-secretary on the map (an older map): the secretary takes the first free worker seat.
  assert.equal(claimSeatIndex(sec, 6, new Set([0, 1]), -1), 2);
  // Its seat already held (never two secretaries, but never two on one chair): a free worker seat.
  assert.equal(claimSeatIndex(sec, 8, new Set([0, 5]), 5), 1);
  // The god is never moved off seat 0 by this; the secretary never takes seat 0.
  assert.equal(claimSeatIndex(sec, 1, new Set(), -1), null);
});

test('OfficeFloor: claimSeat goes through claimSeatIndex with the secretary\'s seat, kept out of the manager swap', () => {
  const src = read('src/renderer/src/scene/office/OfficeFloor.tsx');
  assert.match(src, /import \{ claimSeatIndex, mayLeaveDesk, researchRunning \} from '\.\/secretaryFloor';/);
  assert.match(src, /theme\.secretarySeatName/);
  const claim = src.slice(src.indexOf('const claimSeat = '), src.indexOf('};', src.indexOf('const claimSeat = ')));
  assert.match(claim, /claimSeatIndex\(agent, seatTiles\.length, seatClaims, SECRETARY_SEAT\)/);
  assert.doesNotMatch(claim, /for \(let i = 1;/, 'no second loop handing out seats');
  // The manager swap gives the old holder the first free seat: never the secretary's.
  const swap = src.slice(src.indexOf('const reseatManager = '), src.indexOf('const plan = planManagerSwap(') + 200);
  assert.match(swap, /SECRETARY_SEAT/);
});

test('researchRunning: an open meeting in its research step', () => {
  const { researchRunning } = loadTs('src/renderer/src/scene/office/secretaryFloor.ts');
  assert.equal(researchRunning([]), false);
  assert.equal(researchRunning([{ step: 'opinions' }, { step: 'closed' }]), false);
  assert.equal(researchRunning([{ step: 'approved' }, { step: 'research' }]), true);
});

test('mayLeaveDesk: the secretary stays at its desk while a meeting researches; everyone else may leave', () => {
  const { mayLeaveDesk } = loadTs('src/renderer/src/scene/office/secretaryFloor.ts');
  assert.equal(mayLeaveDesk({ isSecretary: true }, true), false, 'secretary, researching');
  assert.equal(mayLeaveDesk({ isSecretary: true }, false), true, 'secretary, no research');
  assert.equal(mayLeaveDesk({}, true), true, 'a worker, researching');
  assert.equal(mayLeaveDesk({ isGod: true }, true), true, 'the god, researching (its own rules are elsewhere)');
});

test('OfficeFloor: breakEligible keeps the researching secretary off coffee breaks, coffee runs and errands', () => {
  const src = read('src/renderer/src/scene/office/OfficeFloor.tsx');
  const fn = src.slice(src.indexOf('const breakEligible = '), src.indexOf('};', src.indexOf('const breakEligible = ')));
  assert.match(fn, /if \(!mayLeaveDesk\(agent, researchingRef\.current\)\) return false;/);
});

test('OfficeFloor: after parking its cup, a researching secretary stays seated (the wander is gated by mayLeaveDesk)', () => {
  const src = read('src/renderer/src/scene/office/OfficeFloor.tsx');
  const start = src.indexOf('const updateDeskLife = ');
  assert.ok(start > 0, 'updateDeskLife');
  const park = src.slice(start, src.indexOf('// The monitor lights up', start));
  assert.match(park, /rt\.cupCarryHome && rt\.character\.isSittingAtDesk\(\)/);
  const wander = park.indexOf('rt.character.startWandering()');
  assert.ok(wander > 0, 'the wander after the cup is parked');
  const cond = park.slice(park.lastIndexOf('if (', wander), wander);
  assert.match(cond, /mayLeaveDesk\(agent, researchingRef\.current\)/);
});

test('the floor: the secretary thinks «بيدوّر…» at its desk while a meeting researches', () => {
  const src = read('src/renderer/src/scene/office/OfficeFloor.tsx');
  assert.match(src, /import \{ useMeetings \} from '@\/views\/chat\/meetings';/);
  assert.match(src, /researchRunning\(useMeetings\(\)\)/);
  const at = src.indexOf("t('office.activity.researching')");
  assert.ok(at > 0, 'the thought uses office.activity.researching');
  const block = src.slice(src.lastIndexOf('agent.isSecretary', at), at + 80);
  assert.match(block, /^agent\.isSecretary && researchingRef\.current/);
  assert.ok(at - src.lastIndexOf('agent.isSecretary', at) < 600, 'the thought belongs to that branch');
  assert.match(block, /sitAtDesk\(/);
  // A change of the research step repaints the secretary at once.
  assert.match(src, /onResearchRef\.current = \(\) =>/);
});

test('office.activity.researching in all 11 locales, Arabic «بيدوّر…»', () => {
  const dir = path.join(root, 'src/renderer/src/i18n/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.equal(files.length, 11);
  for (const f of files) {
    const v = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).office.activity.researching;
    assert.equal(typeof v, 'string', `${f} lacks office.activity.researching`);
    assert.ok(v.trim().length > 0, `${f}: empty`);
    assert.doesNotMatch(v, /\{\{/, `${f}: no placeholders`);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8')).office.activity.researching, 'بيدوّر…');
});

test('no walk to the boardroom during research: the sheet and the floor sync seat members only from the opinions', () => {
  const sheet = read('src/renderer/src/shell/MeetingSheet.tsx');
  const start = sheet.slice(sheet.indexOf('async function startOpinion'), sheet.indexOf('const openGroup'));
  assert.match(start, /if \(rec\.step !== 'research'\) useStore\.getState\(\)\.setMeeting\(\{/);
  const sync = read('src/renderer/src/views/chat/meetings.ts');
  const body = sync.slice(sync.indexOf('export function useMeetingFloorSync'));
  // The seed after a reload tracks a meeting in research, and puts it on the floor only in opinions or votes.
  assert.match(body, /ON_FLOOR\.has\(x\.step\) \|\| x\.step === 'research'/);
  assert.match(body, /if \(ON_FLOOR\.has\(m\.step\) && m\.deadline > Date\.now\(\)\) useStore\.getState\(\)\.setMeeting\(tracked\)/);
  // A meeting opened in research is picked up on meeting:changed and seated when its opinions start.
  assert.match(body, /rec\.step === 'research'/);
  assert.match(body, /if \(!tracked\) \{/);
});

test('build_office.py draws the secretary\'s desk plain, with a monitor, and the render has it', () => {
  const py = read('tools/office-art/build_office.py');
  assert.match(py, /spawn\.get\('desk-secretary'\)/);
  assert.match(py, /ceo = x <= 6 and y <= 7 and not secretary/);
  const s = spawns['desk-secretary'];
  const meta = JSON.parse(read('src/renderer/src/assets/office/backdrop.json'));
  const deskX = [s.x - 2, s.x - 1, s.x].find((x) => gid('furniture-below', x, s.y - 1) === 2);
  assert.ok(meta.screens.some((sc) => sc.desk[0] === deskX && sc.desk[1] === s.y - 1), 'the backdrop was rendered with the secretary\'s monitor');
});
