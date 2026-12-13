'use strict';

// Meeting members who have never started here (owner, 2026-12-12: «Opus API» and «Sonnet API» were ticked and never
// joined, with no word why). Such an employee is on the roster (roster.json) but has no registry row yet, so the
// store used to skip them silently. Now they are seated from the roster entry, given a sleeping employee's registry
// row so the ask reaches their inbox and wakes them, and every ticked id left out is recorded with why (`left`).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { MeetingStore } = loadTs('src/main/meetingStore.ts');
const { saveProject } = loadTs('src/main/projectsStore.ts');
const { meetingRosterRow, rosterEnrollMeta } = loadTs('src/main/roster.ts');
const { localDemandAllowed } = loadTs('src/shared/localDemand.ts');
const { cleanLeft, newMeeting } = loadTs('src/shared/meeting.ts');
const V = loadTs('src/renderer/src/views/chat/meetingViewModel.ts');

const ROUND = 5 * 60_000;

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-meeting-roster-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const [id, name] of [['jim', 'Jim'], ['ryan', 'Ryan']]) await hive.ensureAgent({ id, name, provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'secretary', name: 'Pam', provider: 'claude', cwd: home, isSecretary: true });
  // The app's wake: mail delivered to an agent with a registry row wakes it (router deliver → demandWake).
  const woken = [];
  hive.setDemandWake((id) => woken.push(id));
  const saved = saveProject(hive, { name: 'Website', members: ['jim'] });
  assert.ok(saved.ok, saved.error);
  // roster.json as the renderer mirrors it: the floor, the restorable and the archived lists.
  const roster = {
    version: 1, savedAt: '', selectedId: null, queues: {},
    agents: [
      { id: 'jim', name: 'Jim', provider: 'claude', cwd: home },
      { id: 'opus-api', name: 'Opus API', provider: 'claude', cwd: home, description: 'reviewer', sleeping: false },
      { id: 'nabil', name: 'Nabil', provider: 'opencode', cwd: home },
      { id: 'old-sync', name: 'Old Sync', provider: 'claude', cwd: home, neverStarted: true },
      { id: 'retired', name: 'Retired', provider: 'claude', cwd: home, retiredOn: '2026-12-01' },
      { id: 'helper', name: 'Helper', provider: 'claude', cwd: home, isAssistant: true },
      { id: 'worker-x1', name: 'Temp', provider: 'claude', cwd: home }
    ],
    restorable: [],
    archived: [{ id: 'gone', name: 'Gone Guy', provider: 'claude', cwd: home, archived: true }]
  };
  const dir = path.join(home, 'userData', 'meetings');
  const clock = { now: Date.UTC(2026, 11, 12, 12, 0) };
  const makeStore = (withRoster = true) => new MeetingStore({
    dir: () => dir, hive, now: () => clock.now, setTimer: () => ({}), clearTimer: () => {}, emit: () => {},
    runs: { enqueue() {}, cancel() {} }, saveResearch: () => null,
    ...(withRoster ? { rosterRow: (id) => meetingRosterRow(roster, id) } : {})
  });
  const store = makeStore();
  hive.setMeetingIntercept((m) => store.accept(m));
  return { home, hive, roster, store, makeStore, woken, project: saved.project, dir, clock };
}

test('meetingRosterRow: the card from the floor or restorable lists; archived list or retired reads archived', () => {
  const snap = {
    agents: [{ id: 'a', name: 'A', provider: 'codex', cwd: 'C:/w', description: 'builder' }, { id: 'r', name: 'R', retiredOn: '2026-01-01' }, 'junk', null],
    restorable: [{ id: 'b', name: 'B', neverStarted: true }],
    archived: [{ id: 'c', name: 'C' }]
  };
  assert.deepEqual(meetingRosterRow(snap, 'a'), {
    name: 'A', provider: 'codex', cwd: 'C:/w', role: 'builder', archived: false, isGod: false, isAssistant: false, isSecretary: false
  });
  assert.equal(meetingRosterRow(snap, 'b').archived, false);
  assert.equal(meetingRosterRow(snap, 'c').archived, true);
  assert.equal(meetingRosterRow(snap, 'r').archived, true);
  assert.equal(meetingRosterRow(snap, 'nobody'), null);
  assert.equal(meetingRosterRow(null, 'a'), null);
});

test('a roster employee who never started is seated, enrolled asleep, sent the ask and woken', async (t) => {
  const f = await floor(t);
  assert.equal(f.hive.registry().agents['opus-api'], undefined, 'no registry row before the meeting');
  const r = f.store.start({ projectId: f.project.id, question: 'Which cache?', memberIds: ['jim', 'opus-api', 'nabil', 'old-sync'], roundMs: ROUND });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.meeting.members, [
    { id: 'jim', name: 'Jim', engine: 'claude' },
    { id: 'opus-api', name: 'Opus API', engine: 'claude' },
    { id: 'nabil', name: 'Nabil', engine: 'opencode' },
    { id: 'old-sync', name: 'Old Sync', engine: 'claude' }
  ]);
  assert.equal(r.meeting.left, undefined, 'everyone ticked joined');
  // The registry row a sleeping employee has: the demand path can wake it.
  const row = f.hive.registry().agents['opus-api'];
  assert.equal(row.name, 'Opus API');
  assert.equal(row.role, 'reviewer');
  assert.equal(row.sleeping, true);
  assert.ok(!row.archived && !row.stopped);
  assert.equal(f.hive.registry().agents.nabil.provider, 'opencode');
  assert.equal(localDemandAllowed('opus-api', row, f.roster, f.hive.registry().godId), true, 'mail may start it');
  // The ask is in each inbox, from the owner, and its delivery asked for the wake.
  // A card an old sync brought (neverStarted) may be started by mail too.
  assert.equal(localDemandAllowed('old-sync', f.hive.registry().agents['old-sync'], f.roster, f.hive.registry().godId), true);
  for (const id of ['jim', 'opus-api', 'nabil', 'old-sync']) {
    const box = f.hive.inbox(id);
    assert.equal(box.length, 1, id);
    assert.equal(box[0].act, 'request');
    assert.equal(box[0].from, 'human');
    assert.equal(r.meeting.asks[id], box[0].id);
    assert.ok(f.woken.includes(id), `${id} was woken`);
  }
  // Nothing bounced to the manager as undeliverable.
  assert.deepEqual(f.hive.inbox('god-1'), []);
  const log = f.hive.logTail(500);
  assert.ok(log.some((e) => e.kind === 'meeting-member-enrolled' && e.member === 'opus-api' && e.enrolled === true));
  assert.ok(!log.some((e) => e.kind === 'drop' && e.to === 'opus-api'));
});

test('ticked ids left out are recorded with why, on the record and on disk; registry members as before', async (t) => {
  const f = await floor(t);
  const r = f.store.start({
    projectId: f.project.id, question: 'Which cache?', roundMs: ROUND,
    memberIds: ['jim', 'gone', 'retired', 'helper', 'secretary', 'god-1', 'ghost', 'worker-x1']
  });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.meeting.members, [{ id: 'jim', name: 'Jim', engine: 'claude' }]);
  const want = [
    { id: 'gone', name: 'Gone Guy', why: 'archived' },
    { id: 'retired', name: 'Retired', why: 'archived' },
    { id: 'helper', name: 'Helper', why: 'office-staff' },
    { id: 'secretary', name: 'Pam', why: 'office-staff' },
    { id: 'god-1', name: 'Michael', why: 'manager' },
    { id: 'ghost', name: 'ghost', why: 'unknown' },
    { id: 'worker-x1', name: 'Temp', why: 'temp' }
  ];
  const left = r.meeting.left;
  assert.deepEqual(left, want);
  assert.deepEqual(f.makeStore().get(r.meeting.id).left, left, 'kept on disk');
  // None of them got a registry row or mail.
  for (const id of ['gone', 'retired', 'helper', 'ghost', 'worker-x1']) assert.equal(f.hive.registry().agents[id], undefined, id);
  assert.equal(f.hive.inbox('jim').length, 1);
  const start = f.hive.logTail(500).find((e) => e.kind === 'meeting-start' && e.meeting === r.meeting.id);
  assert.deepEqual(start.left.map((l) => l.why), left.map((l) => l.why));
});

test('without the roster dep a roster-only id is left out as unknown, with no registry row written', async (t) => {
  const f = await floor(t);
  const store = f.makeStore(false);
  const r = store.start({ projectId: f.project.id, question: 'Which cache?', memberIds: ['jim', 'opus-api'], roundMs: ROUND });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.meeting.members.map((m) => m.id), ['jim']);
  assert.deepEqual(r.meeting.left, [{ id: 'opus-api', name: 'opus-api', why: 'unknown' }]);
  assert.equal(f.hive.registry().agents['opus-api'], undefined);
});

test('only roster-only members ticked, all left out: refused need members, with who and why', async (t) => {
  const f = await floor(t);
  assert.deepEqual(
    f.store.start({ projectId: f.project.id, question: 'Q?', memberIds: ['gone', 'retired'], roundMs: ROUND }),
    { ok: false, error: 'need members', left: [{ id: 'gone', name: 'Gone Guy', why: 'archived' }, { id: 'retired', name: 'Retired', why: 'archived' }] }
  );
});

test('meetingRosterRow and rosterEnrollMeta: the engine its start runs, never a claude default; a lasting role only', () => {
  const snap = {
    agents: [
      { id: 'cody', name: 'Cody', command: 'codex -a never', description: 'on standby' },
      { id: 'opus', name: 'Opus', command: 'node C:/b/claude-account.cjs 3', description: 'Reviewer' },
      { id: 'bare', name: 'Bare' }
    ],
    restorable: [], archived: []
  };
  assert.equal(meetingRosterRow(snap, 'cody').provider, 'codex');
  assert.equal(meetingRosterRow(snap, 'cody').role, undefined);
  assert.equal(meetingRosterRow(snap, 'opus').provider, 'claude', 'the launcher');
  assert.equal(meetingRosterRow(snap, 'bare').provider, undefined);
  assert.deepEqual(rosterEnrollMeta(snap, 'cody'), { id: 'cody', name: 'Cody', cwd: '', provider: 'codex' });
  assert.deepEqual(rosterEnrollMeta(snap, 'opus'), { id: 'opus', name: 'Opus', cwd: '', provider: 'claude', role: 'Reviewer' });
  assert.deepEqual(rosterEnrollMeta(snap, 'bare'), { id: 'bare', name: 'Bare', cwd: '' });
});

test('a follow-up meeting seats a series member who has no registry row from the roster', async (t) => {
  const f = await floor(t);
  const first = f.store.start({ projectId: f.project.id, question: 'First?', memberIds: ['jim', 'ryan'], roundMs: ROUND });
  assert.ok(first.ok, first.error);
  assert.ok(f.store.end(first.meeting.id).ok);
  // Ryan's registry row is gone since (a reset hive, an import): he is only on the roster now.
  const regPath = path.join(f.hive.root(), 'registry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  delete reg.agents.ryan;
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));
  f.roster.agents.push({ id: 'ryan', name: 'Ryan', provider: 'codex', cwd: f.home });
  f.clock.now += 60_000;
  const next = f.store.start({ followsId: first.meeting.id, question: 'Next?' });
  assert.ok(next.ok, next.error);
  assert.deepEqual(next.meeting.members.map((m) => [m.id, m.engine]), [['jim', 'claude'], ['ryan', 'codex']]);
  assert.equal(f.hive.registry().agents.ryan.sleeping, true);
  assert.ok(f.hive.inbox('ryan').some((m) => m.id === next.meeting.asks.ryan));
  // A series member gone from both lists is left out under the name the series knew.
  const reg2 = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  delete reg2.agents.ryan;
  fs.writeFileSync(regPath, JSON.stringify(reg2, null, 2));
  f.roster.agents = f.roster.agents.filter((a) => a.id !== 'ryan');
  assert.ok(f.store.end(next.meeting.id).ok);
  f.clock.now += 60_000;
  const third = f.store.start({ followsId: next.meeting.id, question: 'Third?' });
  assert.ok(third.ok, third.error);
  assert.deepEqual(third.meeting.left, [{ id: 'ryan', name: 'Ryan', why: 'unknown' }]);
});

test('cleanLeft and newMeeting keep well-formed entries only; the group line names each with its reason', () => {
  assert.deepEqual(cleanLeft([{ id: 'a', name: 'A', why: 'archived' }, { id: 'b', why: 'nope' }, { id: '', why: 'unknown' }, { id: 'c', why: 'temp' }, 7]), [
    { id: 'a', name: 'A', why: 'archived' }, { id: 'c', name: 'c', why: 'temp' }
  ]);
  assert.equal(cleanLeft([]), undefined);
  assert.equal(cleanLeft('x'), undefined);
  const base = { id: 'MT-AAAA', projectId: 'p', projectName: 'P', question: 'Q', members: [{ id: 'j', name: 'J', engine: 'claude' }], roundMs: ROUND, now: 1, conversation: 'c' };
  assert.equal('left' in newMeeting(base), false);
  assert.deepEqual(newMeeting({ ...base, left: [{ id: 'x', name: 'X', why: 'manager' }] }).left, [{ id: 'x', name: 'X', why: 'manager' }]);
  const t = (k, o) => (o ? `${k}|${o.names}` : k);
  const iso = (s) => `<${s}>`;
  assert.equal(V.leftLine({}, t, iso, ', '), null);
  assert.equal(
    V.leftLine({ left: [{ id: 'a', name: 'Opus API', why: 'archived' }, { id: 'b', name: 'B', why: 'manager' }] }, t, iso, ', '),
    'chat.group.left.line|<Opus API> (chat.group.left.archived), <B> (chat.group.left.manager)'
  );
  for (const why of ['unknown', 'archived', 'office-staff', 'manager', 'temp']) assert.match(V.leftReasonKey(why), /^chat\.group\.left\./);
});

test('every locale has the left-out line and each reason', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'src', 'i18n', 'locales');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const left = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).chat.group.left;
    assert.ok(left, f);
    for (const k of ['line', 'unknown', 'archived', 'officeStaff', 'manager', 'temp']) assert.equal(typeof left[k], 'string', `${f} ${k}`);
    assert.match(left.line, /\{\{names\}\}/, f);
  }
});

// — the delivery path itself, for any sender (router routeMessage + main's rosterEnroll) —

async function mailFloor(t, withEnroll = true) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-roster-mail-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'jim', name: 'Jim', provider: 'claude', cwd: home });
  const woken = [];
  hive.setDemandWake((id) => woken.push(id));
  const roster = {
    version: 1, savedAt: '', selectedId: null, queues: {}, restorable: [],
    agents: [
      { id: 'jim', name: 'Jim', provider: 'claude', cwd: home },
      { id: 'sonnet-api', name: 'Sonnet API', provider: 'claude', cwd: home, description: 'writer' },
      { id: 'old-sync', name: 'Old Sync', provider: 'codex', cwd: home, neverStarted: true },
      { id: 'retired', name: 'Retired', provider: 'claude', cwd: home, retiredOn: '2026-12-01' },
      { id: 'helper', name: 'Helper', provider: 'claude', cwd: home, isAssistant: true }
    ],
    archived: [{ id: 'gone', name: 'Gone', provider: 'claude', cwd: home }]
  };
  if (withEnroll) hive.setRosterEnroll((id) => rosterEnrollMeta(roster, id));
  return { home, hive, roster, woken };
}

test('rosterEnrollMeta: a sleeping row for a roster employee (never-started too); none for archived, retired, staff, temp, unknown', () => {
  const snap = {
    agents: [
      { id: 'a', name: 'A', provider: 'codex', cwd: 'C:/w', description: 'builder' }, { id: 'n', name: 'N', neverStarted: true },
      { id: 'r', name: 'R', retiredOn: '2026-01-01' }, { id: 's', name: 'S', isSecretary: true }, { id: 'worker-z', name: 'Z' }
    ],
    restorable: [], archived: [{ id: 'c', name: 'C' }]
  };
  assert.deepEqual(rosterEnrollMeta(snap, 'a'), { id: 'a', name: 'A', cwd: 'C:/w', provider: 'codex', role: 'builder' });
  assert.deepEqual(rosterEnrollMeta(snap, 'n'), { id: 'n', name: 'N', cwd: '' });
  for (const id of ['r', 's', 'worker-z', 'c', 'nobody']) assert.equal(rosterEnrollMeta(snap, id), null, id);
  assert.equal(rosterEnrollMeta(null, 'a'), null);
});

test('mail to a roster employee with no registry row is filed and wakes them, from human, gateway, god or a peer', async (t) => {
  const f = await mailFloor(t);
  for (const [from, to] of [['human', 'sonnet-api'], ['gateway', 'old-sync'], ['god-1', 'sonnet-api'], ['jim', 'old-sync']]) {
    const msg = f.hive.send({ to, act: 'request', subject: `from ${from}`, body: 'hello' }, from);
    assert.ok(f.hive.inbox(to).some((m) => m.id === msg.id), `${from} to ${to} filed`);
    assert.ok(f.woken.includes(to), `${to} woken`);
  }
  const row = f.hive.registry().agents['sonnet-api'];
  assert.equal(row.sleeping, true);
  assert.equal(row.role, 'writer');
  assert.equal(f.hive.registry().agents['old-sync'].provider, 'codex');
  // Nothing bounced to the manager as undeliverable, nothing dropped.
  assert.ok(!f.hive.inbox('god-1').some((m) => /undeliverable/.test(m.subject)));
  assert.ok(!f.hive.logTail(500).some((e) => e.kind === 'drop'));
  // The wake is allowed: a never-started card is on the floor.
  const reg = f.hive.registry();
  assert.equal(localDemandAllowed('sonnet-api', reg.agents['sonnet-api'], f.roster, reg.godId), true);
  assert.equal(localDemandAllowed('old-sync', reg.agents['old-sync'], f.roster, reg.godId), true);
});

test('mail to an archived, retired, staff or unknown id is not enrolled: it bounces to god as before', async (t) => {
  const f = await mailFloor(t);
  for (const to of ['gone', 'retired', 'helper', 'nobody']) {
    f.hive.send({ to, act: 'request', subject: `to ${to}`, body: 'hello' }, 'human');
    assert.equal(f.hive.registry().agents[to], undefined, to);
    assert.ok(f.hive.inbox('god-1').some((m) => m.subject.includes(`no agent "${to}"`)), `${to} bounced`);
  }
  assert.deepEqual(f.woken.filter((id) => id !== 'god-1'), []);
});

test('without the app hook (rosterEnroll unset) the router behaves as before', async (t) => {
  const f = await mailFloor(t, false);
  f.hive.send({ to: 'sonnet-api', act: 'request', subject: 'hi', body: 'hello' }, 'human');
  assert.equal(f.hive.registry().agents['sonnet-api'], undefined);
  assert.ok(f.hive.inbox('god-1').some((m) => m.subject.includes('no agent "sonnet-api"')));
});

test('localDemandAllowed: a never-started card may be woken by mail; retired and archived cards may not', () => {
  const row = { name: 'X' };
  const roster = (card) => ({ agents: [card], restorable: [] });
  assert.equal(localDemandAllowed('x', row, roster({ id: 'x', neverStarted: true }), 'god'), true);
  assert.equal(localDemandAllowed('x', row, roster({ id: 'x', retiredOn: '2026-01-01' }), 'god'), false);
  assert.equal(localDemandAllowed('x', row, roster({ id: 'x', archived: true }), 'god'), false);
  assert.equal(localDemandAllowed('x', undefined, roster({ id: 'x' }), 'god'), false, 'still needs a registry row');
});

test('enrollSleeping writes a lasting role only: a caption is a status', async (t) => {
  const f = await mailFloor(t);
  assert.equal(f.hive.enrollSleeping({ id: 'cap', name: 'Cap', cwd: '', role: 'on standby' }), true);
  assert.equal(f.hive.registry().agents.cap.role, undefined);
  assert.equal(f.hive.enrollSleeping({ id: 'job', name: 'Job', cwd: '', role: 'Backend reviewer' }), true);
  assert.equal(f.hive.registry().agents.job.role, 'Backend reviewer');
});
