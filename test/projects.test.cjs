'use strict';
/** Projects, their teams and the meeting request (src/shared/projects.ts). */

const assert = require('node:assert');
const pj = require('./load-ts.cjs')('src/shared/projects.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}

const now = '2026-12-08T12:00:00.000Z';

test('a new project gets an id from its name; an Arabic name gets a stamp', () => {
  const a = pj.upsertProject([], { name: 'Acme App', members: ['omar', 'omar', 'ali'] }, now);
  assert.strictEqual(a.project.id, 'acme-app');
  assert.deepStrictEqual(a.project.members, ['omar', 'ali']);
  const b = pj.upsertProject(a.list, { name: 'Acme App', members: [] }, now);
  assert.strictEqual(b.project.id, 'acme-app-2');
  const c = pj.upsertProject([], { name: 'تطبيق حصتي', members: [] }, now);
  assert.ok(/^project-/.test(c.project.id));
});

test('saving an existing project keeps its id and creation time; a name is required', () => {
  const a = pj.upsertProject([], { name: 'X', members: ['omar'] }, '2026-01-01T00:00:00.000Z');
  const b = pj.upsertProject(a.list, { id: 'x', name: 'X2', members: ['ali'] }, now);
  assert.strictEqual(b.list.length, 1);
  assert.strictEqual(b.project.createdAt, '2026-01-01T00:00:00.000Z');
  assert.deepStrictEqual(b.project.members, ['ali']);
  assert.ok('error' in pj.upsertProject([], { name: '  ', members: [] }, now));
});

test('a broken file reads as clean projects, never throws', () => {
  assert.deepStrictEqual(pj.parseProjects(null), []);
  const list = pj.parseProjects({ projects: [{ id: 'a', name: 'A', members: ['x', 3] }, { id: 'a', name: 'dup' }, { name: 'no id' }, 7] });
  assert.strictEqual(list.length, 1);
  assert.deepStrictEqual(list[0].members, ['x']);
});

test('the roster line and the meeting request name the team', () => {
  const p = pj.upsertProject([], { name: 'Site', goal: 'Ship it', members: ['omar', 'ali'] }, now).project;
  const names = { omar: 'Omar', ali: 'Ali' };
  assert.strictEqual(pj.projectsLine([p], (id) => names[id]), '[PROJECTS] site "Site": Omar, Ali.');
  assert.strictEqual(pj.projectsLine([], () => undefined), '');
  const r = pj.meetingRequest(p, 'decide the launch date', (id) => names[id], 'C:/h/projects/site/meetings/x.md');
  assert.strictEqual(r.subject, 'Meeting: Site');
  assert.ok(/Omar \(omar\), Ali \(ali\)/.test(r.body));
  assert.ok(/decide the launch date/.test(r.body));
  assert.ok(/C:\/h\/projects\/site\/meetings\/x\.md/.test(r.body));
  assert.ok(/"work":"site"/.test(r.body));
});

test('an old file without colours reads with the rail\'s colours; a kept colour and archive survive', () => {
  const list = pj.parseProjects({ projects: [
    { id: 'a', name: 'A', members: [] },
    { id: 'b', name: 'B', members: [], color: 'coral', archived: true },
    { id: 'c', name: 'C', members: [], color: 'purple', archived: 'yes' },
  ] });
  assert.strictEqual(list[0].color, 'sky');
  assert.strictEqual(list[1].color, 'coral');
  assert.strictEqual(list[1].archived, true);
  assert.strictEqual(list[2].color, 'lilac');
  assert.ok(!('archived' in list[2]));
  assert.ok(list.every((p) => pj.PROJECT_COLORS.includes(p.color)));
});

test('a new project takes a colour nobody uses; saving keeps colour and archive', () => {
  const a = pj.upsertProject([], { name: 'One', members: [] }, now);
  assert.strictEqual(a.project.color, 'sky');
  const b = pj.upsertProject(a.list, { name: 'Two', members: [] }, now);
  assert.strictEqual(b.project.color, 'mint');
  const c = pj.upsertProject(b.list, { name: 'Three', members: [], color: 'peach' }, now);
  assert.strictEqual(c.project.color, 'peach');
  const arch = pj.setProjectArchived(c.list, 'one', true, now);
  assert.strictEqual(arch.project.archived, true);
  const resaved = pj.upsertProject(arch.list, { id: 'one', name: 'One again', members: [] }, now);
  assert.strictEqual(resaved.project.archived, true);
  assert.strictEqual(resaved.project.color, 'sky');
  const back = pj.setProjectArchived(resaved.list, 'one', false, now);
  assert.ok(!('archived' in back.project));
  assert.ok('error' in pj.setProjectArchived(back.list, 'nope', true, now));
  const roundTrip = pj.parseProjects(JSON.parse(JSON.stringify({ projects: arch.list })));
  assert.deepStrictEqual(roundTrip, arch.list);
});

test('projectForTask: named project first, then folder, then a single team', () => {
  const mk = (id, cwd, members, extra) => Object.assign({ id, name: id, goal: '', members, color: 'sky', createdAt: now, updatedAt: now }, cwd ? { cwd } : {}, extra || {});
  const projects = [
    mk('web', 'I:\\Acme\\web', ['ali', 'omar']),
    mk('app', 'E:/acme/mobile/', ['omar', 'yara']),
    mk('lib', 'I:\\Acme\\web\\lib', ['sara']),
    mk('old', 'D:\\old', ['mona'], { archived: true }),
  ];
  // 1. explicit project / work id, archived ones included; an unknown id is ignored
  assert.strictEqual(pj.projectForTask({ id: 't', project: 'app', assignee: 'ali' }, projects), 'app');
  assert.strictEqual(pj.projectForTask({ id: 't', work: 'old' }, projects), 'old');
  assert.strictEqual(pj.projectForTask({ id: 't', project: 'nope', assignee: 'yara' }, projects), 'app');
  // 2. the folder, any spelling, the deepest project folder winning
  assert.strictEqual(pj.projectForTask({ id: 't', cwd: 'i:/acme/WEB/src' }, projects), 'web');
  assert.strictEqual(pj.projectForTask({ id: 't', cwd: 'I:\\Acme\\web\\lib\\x' }, projects), 'lib');
  assert.strictEqual(pj.projectForTask({ id: 't', cwd: 'E:\\acme\\mobile' }, projects), 'app');
  assert.strictEqual(pj.projectForTask({ id: 't', cwd: 'I:\\Acme\\website' }, projects), undefined);
  assert.strictEqual(pj.projectForTask({ id: 't', cwd: 'D:\\old\\x' }, projects), undefined);
  // 3. an assignee on exactly one active team; on two it is nobody's guess
  assert.strictEqual(pj.projectForTask({ id: 't', assignee: 'ali' }, projects), 'web');
  assert.strictEqual(pj.projectForTask({ id: 't', assignee: 'omar' }, projects), undefined);
  assert.strictEqual(pj.projectForTask({ id: 't', assignee: 'mona' }, projects), undefined);
  assert.strictEqual(pj.projectForTask({ id: 't' }, projects), undefined);
  // two projects on the same folder: the folder does not decide, the team does
  const twin = [mk('x', 'C:\\w', ['a']), mk('y', 'C:/w/', ['b'])];
  assert.strictEqual(pj.projectForTask({ id: 't', cwd: 'C:\\w\\src', assignee: 'b' }, twin), 'y');
});

test('the pulse: stalled after 48 hours with open work, never when archived or finished', () => {
  const t0 = Date.parse(now);
  const last = pj.latestStamp(['2026-12-01T00:00:00.000Z', undefined, 'garbage', t0 - 1000]);
  assert.strictEqual(last, t0 - 1000);
  assert.strictEqual(pj.latestStamp([undefined, 'x']), undefined);
  assert.strictEqual(pj.isProjectStalled({}, t0 - pj.STALL_MS, 2, t0), true);
  assert.strictEqual(pj.isProjectStalled({}, t0 - pj.STALL_MS + 1, 2, t0), false);
  assert.strictEqual(pj.isProjectStalled({}, t0 - 3 * pj.STALL_MS, 0, t0), false);
  assert.strictEqual(pj.isProjectStalled({ archived: true }, t0 - 3 * pj.STALL_MS, 2, t0), false);
  assert.strictEqual(pj.isProjectStalled({}, undefined, 2, t0), false);
});

test('the meeting length is kept between one and thirty minutes; archived projects leave the roster', () => {
  assert.strictEqual(pj.meetingDuration(undefined), pj.MEETING_MS);
  assert.strictEqual(pj.meetingDuration('5'), pj.MEETING_MS);
  assert.strictEqual(pj.meetingDuration(10), pj.MEETING_MIN_MS);
  assert.strictEqual(pj.meetingDuration(99 * 60_000), pj.MEETING_MAX_MS);
  assert.strictEqual(pj.meetingDuration(6 * 60_000), 6 * 60_000);
  const a = pj.upsertProject([], { name: 'Live', members: ['omar'] }, now);
  const b = pj.upsertProject(a.list, { name: 'Gone', members: ['ali'] }, now);
  const c = pj.setProjectArchived(b.list, 'gone', true, now);
  assert.strictEqual(pj.projectsLine(c.list, () => undefined), '[PROJECTS] live "Live": omar.');
});

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
