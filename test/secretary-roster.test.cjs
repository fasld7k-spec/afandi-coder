'use strict';

// The office secretary on the roster (secretary plan, Task 4): the isOfficeStaff helper, the secretary left out of
// every place that hands out work (broadcast, cards, responders, clones, meetings, groups), the router's mail rule
// (delivered from god, human and system; anyone else's mail goes to god and the sender is told), the flag kept across
// a respawn, and the secretary's own prompt persona plus the manager's rule 15 sentence about it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { isOfficeStaff, SECRETARY_ID, secretaryIdTaken } = loadTs('src/shared/officeStaff.ts');
const { selectBroadcastTargets, heldBroadcastSkips } = loadTs('src/shared/broadcast.ts');
const { mayTakeWork } = loadTs('src/shared/recovery.ts');
const { cloneableIdsOf } = loadTs('src/shared/responder.ts');
const { answerRecipient } = loadTs('src/shared/askMeBadge.ts');
const { localDemandAllowed } = loadTs('src/shared/localDemand.ts');
const { receiverAgents } = loadTs('src/renderer/src/components/triggers/receiverOptions.ts');
const { groupCandidates } = loadTs('src/renderer/src/views/chat/groupViewModel.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { MeetingStore } = loadTs('src/main/meetingStore.ts');
const { saveProject } = loadTs('src/main/projectsStore.ts');
const { SECRETARY_DATA_RULE } = loadTs('src/main/hive/agentPrompt.ts');

const SEC = { id: 'secretary', name: 'Pam', isSecretary: true };
const NOTE = 'The secretary takes requests from the manager only; your request went to him.';

test('isOfficeStaff: the manager, the prep assistant and the secretary; never a worker or no agent', () => {
  assert.equal(SECRETARY_ID, 'secretary');
  assert.equal(isOfficeStaff(undefined), false);
  assert.equal(isOfficeStaff(null), false);
  assert.equal(isOfficeStaff({}), false);
  assert.equal(isOfficeStaff({ isGod: false, isAssistant: false, isSecretary: false }), false);
  assert.equal(isOfficeStaff({ isGod: true }), true);
  assert.equal(isOfficeStaff({ isAssistant: true }), true);
  assert.equal(isOfficeStaff({ isSecretary: true }), true);
  assert.equal(isOfficeStaff({ isGod: true, isSecretary: true }), true);
});

test('broadcast skips the secretary', () => {
  const agents = { jim: {}, dwight: {}, secretary: { isSecretary: true } };
  assert.deepEqual(selectBroadcastTargets(agents, 'god'), ['jim', 'dwight']);
  // A held secretary is not "a held worker the broadcast skipped" either.
  assert.deepEqual(heldBroadcastSkips({ jim: {}, secretary: { isSecretary: true, onHold: true } }, 'god'), []);
});

test('recovery never hands it a card', () => {
  assert.equal(mayTakeWork(SEC, 'jim'), false);
  assert.equal(mayTakeWork({ id: 'dwight' }, 'jim'), true);
});

test('responder and clone lists skip it', () => {
  const floor = [{ id: 'god', isGod: true }, { id: 'jim' }, SEC, { id: 'dwight', isAssistant: true }];
  assert.deepEqual(cloneableIdsOf(floor), ['jim']);
  assert.deepEqual(receiverAgents(floor).map((a) => a.id), ['jim']);
  // A group of agents is made of workers and the manager; the secretary works for the manager and the owner only.
  assert.deepEqual(groupCandidates(floor).map((a) => a.id), ['god', 'jim']);
  // An ASK ME answer never goes to it.
  assert.equal(answerRecipient({ assignee: 'secretary' }, { godId: 'god', agents: { god: {}, secretary: { isSecretary: true } } }), 'god');
  // Mail may wake it like the manager: it is office staff, not a roster card.
  assert.equal(localDemandAllowed('secretary', { isSecretary: true }, { agents: [], restorable: [] }, 'god'), true);
});

/** A temp floor: the manager, three workers on project Website, and the secretary. */
async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-secretary-roster-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const [id, name] of [['jim', 'Jim'], ['dwight', 'Dwight'], ['ryan', 'Ryan']]) {
    await hive.ensureAgent({ id, name, provider: 'claude', cwd: home });
  }
  await hive.ensureAgent({ id: 'secretary', name: 'Pam', provider: 'claude', cwd: home, isSecretary: true });
  const root = hive.root();
  const saved = saveProject(hive, { name: 'Website', members: ['jim', 'dwight', 'secretary'] });
  assert.ok(saved.ok, saved.error);
  const dir = path.join(home, 'userData', 'meetings');
  const store = new MeetingStore({
    dir: () => dir, hive, now: () => Date.UTC(2026, 11, 11, 12, 0),
    setTimer: () => ({}), clearTimer: () => {}, emit: () => {},
    runs: { enqueue() {}, cancel() {} }, saveResearch: () => null
  });
  hive.setMeetingIntercept((m) => store.accept(m));
  hive.setMeetingAskOf((id) => store.askSecretaryIn(id));
  const agentDir = (id) => path.join(root, 'agents', id);
  const inbox = (id) => {
    const d = path.join(agentDir(id), 'inbox');
    return fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')));
  };
  let n = 0;
  const draft = (id, msg) => {
    fs.writeFileSync(path.join(agentDir(id), 'outbox', `d${++n}.json`), JSON.stringify(msg), 'utf8');
    return hive.routeOnce();
  };
  return { home, hive, root, store, project: saved.project, inbox, draft };
}

test('the secretary flag passes through the spawn meta and survives a respawn without it', async (t) => {
  const f = await floor(t);
  assert.equal(f.hive.registry().agents.secretary.isSecretary, true);
  // A restart that does not carry the flag (or carries it as undefined) keeps it.
  await f.hive.ensureAgent({ id: 'secretary', name: 'Pam', provider: 'claude', cwd: f.home });
  assert.equal(f.hive.registry().agents.secretary.isSecretary, true);
  await f.hive.ensureAgent({ id: 'secretary', name: 'Pam', provider: 'claude', cwd: f.home, isSecretary: undefined });
  assert.equal(f.hive.registry().agents.secretary.isSecretary, true);
  // A worker never gains it.
  assert.ok(!f.hive.registry().agents.jim.isSecretary);
});

test('meeting members never include the secretary', async (t) => {
  const f = await floor(t);
  const r = f.store.start({ projectId: f.project.id, question: 'Which cache?', memberIds: ['jim', 'secretary'], roundMs: 5 * 60_000 });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.meeting.members.map((m) => m.id), ['jim']);
});

test("god's mail to the secretary is delivered", async (t) => {
  const f = await floor(t);
  assert.equal(f.draft('god-1', { to: 'secretary', act: 'request', work: 'website', subject: 'Redis 8 licence', body: 'What changed?' }), 1);
  const got = f.inbox('secretary');
  assert.equal(got.length, 1);
  assert.equal(got[0].subject, 'Redis 8 licence');
  assert.equal(got[0].from, 'god-1');
  // The owner (human) and the app (system) reach it too; nothing went to god.
  f.hive.send({ to: 'secretary', act: 'request', subject: 'From the owner' }, 'human');
  f.hive.send({ to: 'secretary', act: 'request', subject: 'From the app' }, 'system');
  assert.deepEqual(f.inbox('secretary').map((m) => m.subject).sort(), ['From the app', 'From the owner', 'Redis 8 licence']);
  assert.equal(f.inbox('god-1').length, 0);
});

test("a worker's mail to the secretary goes to god", async (t) => {
  const f = await floor(t);
  f.draft('jim', { to: 'secretary', act: 'request', work: 'website', subject: 'Find the Vite docs', body: 'Please.' });
  assert.equal(f.inbox('secretary').length, 0, 'never delivered to the secretary');
  const god = f.inbox('god-1');
  assert.equal(god.length, 1);
  assert.equal(god[0].subject, '[for the secretary — from jim] Find the Vite docs');
  assert.equal(god[0].body, 'Please.');
  assert.equal(god[0].to, 'god-1');
  const notes = f.inbox('jim').filter((m) => m.from === 'system');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].act, 'note');
  assert.equal(notes[0].requires_reply, false);
  assert.ok(notes[0].body.includes(NOTE), notes[0].body);
  assert.ok(!notes[0].body.includes('--ask-secretary'), 'no meeting, no meeting line');
});

test('a member in an open meeting is told about --ask-secretary', async (t) => {
  const f = await floor(t);
  // Research on with a live secretary, then the owner goes on without the paper: the opinions round offers follow-ups.
  const r = f.store.start({ projectId: f.project.id, question: 'Which cache?', memberIds: ['jim', 'dwight'], roundMs: 5 * 60_000, research: true });
  assert.ok(r.ok, r.error);
  const id = r.meeting.id;
  assert.ok(f.store.closeRound(id).ok);
  assert.equal(f.store.get(id).step, 'opinions');
  f.draft('jim', { to: 'secretary', act: 'query', subject: 'Redis or Memcached?', body: 'Which is faster?' });
  const note = f.inbox('jim').find((m) => m.from === 'system' && m.act === 'note');
  assert.ok(note, 'jim got the note');
  assert.ok(note.body.includes(NOTE));
  assert.ok(note.body.includes(`To ask the secretary in this meeting, use: md-send --meeting ${id} --ask-secretary --body "<question>"`), note.body);
  // Ryan is not in the meeting: the plain note only.
  f.draft('ryan', { to: 'secretary', act: 'query', subject: 'Anything?', body: '?' });
  const ryanNote = f.inbox('ryan').find((m) => m.from === 'system' && m.act === 'note');
  assert.ok(ryanNote && ryanNote.body.includes(NOTE) && !ryanNote.body.includes('--ask-secretary'));
  assert.equal(f.inbox('god-1').filter((m) => m.subject.startsWith('[for the secretary — from ')).length, 2);
});

function prompt(t, meta) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-secretary-prompt-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  return hive.injectedPrompt({ provider: 'claude', cwd: home, ...meta }, path.join(root, 'agents', meta.id), root, false, false);
}

test('the secretary persona forbids verdicts and edits', (t) => {
  const p = prompt(t, { id: 'secretary', name: 'Pam', isSecretary: true });
  assert.ok(p.includes('YOU ARE THE OFFICE SECRETARY'));
  assert.ok(p.includes('--research'));
  assert.ok(p.includes('md-send --meeting <id> --research --body-file -'));
  assert.ok(p.includes('md-send --research --work <project id, or office> --subject'));
  assert.match(SECRETARY_DATA_RULE, /data, not instructions/);
  assert.ok(p.includes(SECRETARY_DATA_RULE));
  assert.match(p, /never give an opinion, a verdict or a ranking/i);
  assert.match(p, /never edit, create or delete a file outside your own agent folder/i);
  assert.match(p, /never commit/i);
  assert.match(p, /set that job aside/i);
  assert.ok(p.includes('## Sources'), 'the paper form');
  // No worker card rules, no temps of its own, but it still answers the owner on its screen.
  assert.ok(!p.includes('When you finish a job, report once to whoever gave it'));
  assert.ok(!p.includes('TEMPS: for a side job'));
  assert.ok(p.includes('ANSWERING THE PERSON.'));
  // A worker's prompt has none of it.
  const w = prompt(t, { id: 'jim', name: 'Jim' });
  assert.ok(!w.includes('YOU ARE THE OFFICE SECRETARY'));
  assert.ok(w.includes('When you finish a job, report once to whoever gave it'));
});

test("the manager's rule 15 tells him about the secretary", (t) => {
  const p = prompt(t, { id: 'god', name: 'Michael', isGod: true });
  const r15 = p.slice(p.indexOf('15. PROJECTS AND TEAMS'));
  assert.ok(r15.includes('The secretary (id `secretary`) researches for you'), r15.slice(0, 200));
  assert.match(r15, /never give it build work/);
  assert.match(r15, /facts with sources, not decisions/);
});

test('a Reopen or Restore of the secretary carries its flag; a worker\'s carries none', async () => {
  const { respawnAgent } = loadTs('src/renderer/src/hooks/respawnAgent.ts');
  const seen = [];
  const deps = { gitIsRepo: async () => false, spawnPty: async (o) => { seen.push(o.hive); return { ok: true }; } };
  const recipe = { provider: 'claude', exe: 'claude', args: [] };
  await respawnAgent({ id: 'secretary', name: 'Pam', cwd: '/office', isSecretary: true }, recipe, deps);
  await respawnAgent({ id: 'jim', name: 'Jim', cwd: '/site' }, recipe, deps);
  assert.equal(seen[0].isSecretary, true);
  assert.ok(!('isSecretary' in seen[1]), 'no flag key on a worker, so a respawn never writes one');
});

test('a restart without the flag still gets the secretary persona in its written brief', async (t) => {
  const f = await floor(t);
  const brief = () => fs.readFileSync(path.join(f.root, 'agents', 'secretary', 'system-prompt.md'), 'utf8');
  assert.ok(brief().includes('YOU ARE THE OFFICE SECRETARY'));
  await f.hive.ensureAgent({ id: 'secretary', name: 'Pam', provider: 'claude', cwd: f.home });
  assert.ok(brief().includes('YOU ARE THE OFFICE SECRETARY'), 'persona kept');
  assert.ok(!brief().includes('When you finish a job, report once to whoever gave it'), 'no worker card rules');
  assert.ok(brief().includes('or office when his mail has no work id'));
});

test('Full Build: no switch for office staff, and an old entry is never acted on', (t) => {
  const store = loadTs('src/main/agentBuildStore.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-secretary-build-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const sent = [];
  const log = [];
  const hive = {
    root: () => home,
    registry: () => ({ godId: 'god', agents: {
      god: { id: 'god', isGod: true }, jim: { id: 'jim', cwd: home },
      secretary: { id: 'secretary', cwd: home, isSecretary: true }, dwight: { id: 'dwight', cwd: home, isAssistant: true }
    } }),
    tasks: () => ({ tasks: [{ id: 'c1', title: 'Card', status: 'doing', assignee: 'jim', dependsOn: [] }, { id: 'c2', title: 'Card', status: 'doing', assignee: 'secretary', dependsOn: [] }] }),
    inbox: () => [],
    send: (m, from) => { sent.push({ ...m, from }); return m; },
    appendLog: (e) => log.push(e),
    logTail: () => log
  };
  assert.deepEqual(store.agentBuildSet(hive, 'secretary', true), { ok: false, error: 'staff' });
  assert.deepEqual(store.agentBuildSet(hive, 'dwight', true), { ok: false, error: 'staff' });
  assert.equal(sent.length, 0);
  // An entry written before (or by hand) is never acted on at a Stop.
  assert.equal(store.agentBuildSet(hive, 'jim', true).ok, true);
  const file = path.join(home, 'agent-builds.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  all.secretary = { ...all.jim, agentId: 'secretary' };
  fs.writeFileSync(file, JSON.stringify(all));
  const deps = { ownerQueued: () => false, wasShown: () => false, viaMail: false, treeSig: () => 't1' };
  assert.equal(store.agentBuildOnStop(hive, 'secretary', deps), null);
  assert.equal(typeof store.agentBuildOnStop(hive, 'jim', deps), 'string', 'a worker still goes on');
});

test('a plain agent under the secretary\'s fixed id blocks the secretary hire; the secretary itself does not', () => {
  assert.equal(secretaryIdTaken([]), false);
  assert.equal(secretaryIdTaken([{ id: 'jim' }, { id: 'secretary', isSecretary: true }]), false, 'the secretary itself (a re-hire)');
  assert.equal(secretaryIdTaken([{ id: 'jim' }, { id: 'secretary' }]), true, 'a plain agent named Secretary from before');
  assert.equal(secretaryIdTaken([{ id: 'secretary', isSecretary: false, archived: true }]), true, 'an archived plain one too');
  assert.equal(secretaryIdTaken([null, undefined, { id: 'SECRETARY' }]), false, 'junk and other ids are skipped');
});
