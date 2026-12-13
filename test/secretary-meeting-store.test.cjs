'use strict';

// The meeting store with the office secretary (secretary plan, Task 6): the research step (the request to the
// secretary, its paper opening the opinions round, the owner's skip and the deadline), the members' follow-up
// questions (one run each through a fake SecretaryRuns, the answer to the asker alone, the cap, a pending question
// holding the round open, runs cancelled when the round closes, orphans failed on resume) and the paper saved with
// the minutes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { MeetingStore } = loadTs('src/main/meetingStore.ts');
const { saveProject } = loadTs('src/main/projectsStore.ts');
const { MEETING_RESEARCH_MS } = loadTs('src/shared/meeting.ts');

const ROUND = 5 * 60_000;
const RESEARCH = 2 * 60_000;
const QUESTION = 'Which cache should the website use?';
const PAPER = [
  '# Research: Which cache should the website use?',
  '## What was found',
  '- Redis 8 changed its licence. [1]',
  '## Sources',
  '1. Redis licence — https://redis.io/legal — 2026-12-11'
].join('\n');

/** A fake SecretaryRuns: keeps the jobs; cancel answers a meeting's unsettled jobs with null, as the real one does. */
function fakeRuns() {
  const runs = {
    jobs: [],
    cancelled: [],
    enqueue(job) { runs.jobs.push({ ...job, settled: false }); },
    cancel(id) {
      runs.cancelled.push(id);
      for (const j of runs.jobs) if (j.meetingId === id && !j.settled) runs.finish(j, null);
    },
    finish(j, answer) { j.settled = true; j.onDone(answer); }
  };
  return runs;
}

async function secretaryFloor(t, { secretary = true, projectCwd = 'own' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-secretary-store-'));
  // The hive's git queue may still be writing in the hive (EBUSY on Windows under load): retried, then left to the OS.
  t.after(() => { try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp dir */ } });
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const [id, name] of [['jim', 'Jim'], ['pam', 'Pam']]) await hive.ensureAgent({ id, name, provider: 'claude', cwd: home });
  if (secretary) await hive.ensureAgent({ id: 'secretary', name: 'Angela', provider: 'claude', cwd: home, isSecretary: true });
  const root = hive.root();
  const projectDir = path.join(home, 'website-repo');
  fs.mkdirSync(projectDir, { recursive: true });
  const hiveProject = path.join(root, 'projects', 'website-src');
  if (projectCwd === 'hive-project') fs.mkdirSync(hiveProject, { recursive: true });
  // A link from a folder outside the hive into its agents' mail ('junction': a Windows junction needs no rights).
  const linked = path.join(home, 'linked-src');
  if (projectCwd === 'junction') {
    try { fs.symlinkSync(path.join(root, 'agents'), linked, 'junction'); } catch { return null; }
  }
  // The app's meetings folder (the store's dir) and the folder above it, as a project's folder.
  const userData = path.join(home, 'userData');
  if (projectCwd === 'user-data' || projectCwd === 'in-meetings') fs.mkdirSync(path.join(userData, 'meetings', 'sub'), { recursive: true });
  const cwd = {
    own: projectDir, 'in-hive': path.join(root, 'agents'), 'hive-project': hiveProject, 'hive-parent': home, junction: linked,
    'user-data': userData, 'in-meetings': path.join(userData, 'meetings', 'sub')
  }[projectCwd];
  const saved = saveProject(hive, { name: 'Website', members: ['jim', 'pam'], ...(cwd ? { cwd } : {}) });
  assert.ok(saved.ok, saved.error);
  const dir = path.join(home, 'userData', 'meetings');
  // Run scratch folders of this floor only, never the shared OS temp folder.
  const scratchBase = path.join(home, 'scratch');
  fs.mkdirSync(scratchBase, { recursive: true });
  const clock = { now: Date.UTC(2026, 11, 11, 12, 0) };
  const timers = [];
  const runs = fakeRuns();
  const savedPapers = [];
  const makeStore = () => new MeetingStore({
    dir: () => dir,
    hive,
    now: () => clock.now,
    setTimer: (fn, ms) => { const h = { fn, ms, cleared: false }; timers.push(h); return h; },
    clearTimer: (h) => { h.cleared = true; },
    emit: () => {},
    runs,
    saveResearch: (i) => { savedPapers.push(i); return path.join(root, 'projects', i.projectId, 'research', 'paper.md'); },
    scratchBase: () => scratchBase
  });
  const store = makeStore();
  hive.setMeetingIntercept((m) => store.accept(m));
  const agentDir = (id) => path.join(root, 'agents', id);
  let n = 0;
  /** Write an outbox draft for `id`, route it; the message as routed (its harness id). */
  const reply = (id, msg) => {
    const f = `d${++n}.json`;
    fs.writeFileSync(path.join(agentDir(id), 'outbox', f), JSON.stringify(msg), 'utf8');
    hive.routeOnce();
    return JSON.parse(fs.readFileSync(path.join(agentDir(id), 'outbox', '.sent', f), 'utf8'));
  };
  const fire = () => {
    const deadline = store.open()?.deadline;
    if (deadline) clock.now = deadline + 1;
    const live = timers.filter((h) => !h.cleared);
    assert.ok(live.length, 'a timer is armed');
    const h = live[live.length - 1];
    h.cleared = true;
    h.fn();
  };
  const start = (i = {}) => {
    const r = store.start({ projectId: saved.project.id, question: QUESTION, memberIds: ['jim', 'pam'], roundMs: ROUND, research: true, researchMs: RESEARCH, ...i });
    assert.ok(r.ok, r.error);
    return r.meeting;
  };
  const tag = (rec, kind) => ({ id: rec.id, kind });
  const paper = (from, rec, body = PAPER) => reply(from, { to: 'god', act: 'inform', subject: `Meeting ${rec.id}`, body, meeting: tag(rec, 'research') });
  const ask = (from, rec, body) => reply(from, { to: 'god', act: 'inform', subject: `Meeting ${rec.id}`, body, meeting: tag(rec, 'ask-secretary') });
  const opinion = (from, rec, body) => reply(from, { to: 'god', act: 'inform', subject: `Meeting ${rec.id}`, body, meeting: tag(rec, 'opinion') });
  const done = (id, msgId) => fs.existsSync(path.join(agentDir(id), 'inbox', '.done', `${msgId}.json`));
  return { scratchBase, hiveProject, home, hive, root, dir, store, makeStore, clock, timers, runs, savedPapers, project: saved.project, projectDir, agentDir, reply, fire, start, paper, ask, opinion, done };
}

/** A meeting whose paper came: in its opinions round, follow-ups open. */
function withPaper(f) {
  const rec = f.start();
  f.paper('secretary', rec);
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'opinions');
  return now;
}

test('start with research mails only the secretary', async (t) => {
  const f = await secretaryFloor(t);
  const rec = f.start();
  assert.equal(rec.step, 'research');
  assert.equal(rec.deadline, f.clock.now + RESEARCH);
  assert.equal(rec.researchMs, RESEARCH);
  assert.equal(rec.researchSkipped, undefined);
  const box = f.hive.inbox('secretary');
  assert.equal(box.length, 1);
  assert.match(box[0].subject, /^Meeting MT-.* — research$/);
  assert.equal(box[0].from, 'human');
  assert.equal(box[0].act, 'request');
  assert.equal(box[0].work, f.project.id);
  assert.ok(box[0].body.includes(`md-send --meeting ${rec.id} --research --body-file -`));
  assert.equal(rec.asks.secretary, box[0].id);
  assert.deepEqual(rec.askIds, [box[0].id]);
  assert.deepEqual(f.hive.inbox('jim'), []);
  assert.deepEqual(f.hive.inbox('pam'), []);
  assert.deepEqual(f.hive.inbox('god-1'), []);
  // The list counts the paper as the one answer the step waits for.
  const s = f.store.list().find((m) => m.id === rec.id);
  assert.deepEqual([s.step, s.answered, s.expected], ['research', 0, 1]);
});

test('research length is clamped to 1..15 minutes and defaults when not given', async (t) => {
  const f = await secretaryFloor(t);
  const a = f.start({ researchMs: 1000 });
  assert.equal(a.researchMs, 60_000);
  f.store.end(a.id);
  const b = f.start({ researchMs: 60 * 60_000 });
  assert.equal(b.researchMs, 15 * 60_000);
  f.store.end(b.id);
  const c = f.start({ researchMs: undefined });
  assert.equal(c.researchMs, MEETING_RESEARCH_MS);
});

test('start without a live secretary skips research', async (t) => {
  for (const how of ['no row', 'archived', 'stopped']) {
    const f = await secretaryFloor(t, { secretary: how !== 'no row' });
    if (how === 'archived') f.hive.setArchived('secretary', true);
    if (how === 'stopped') f.hive.setStopped('secretary', true);
    const rec = f.start();
    assert.equal(rec.step, 'opinions', how);
    assert.equal(rec.researchSkipped, 'no-secretary', how);
    assert.equal(rec.deadline, f.clock.now + ROUND, how);
    for (const id of ['jim', 'pam']) {
      const box = f.hive.inbox(id);
      assert.equal(box.length, 1, `${how}: ${id}`);
      assert.equal(rec.asks[id], box[0].id);
      assert.ok(!box[0].body.includes('--ask-secretary'), `${how}: no follow-ups without a secretary`);
    }
  }
});

test('research off opens in opinions without mail to the secretary', async (t) => {
  const f = await secretaryFloor(t);
  const rec = f.start({ research: false });
  assert.equal(rec.step, 'opinions');
  assert.equal(rec.researchSkipped, 'off');
  assert.deepEqual(f.hive.inbox('secretary'), []);
  assert.equal(f.hive.inbox('jim').length, 1);
});

test('paper from the secretary opens the opinions round', async (t) => {
  const f = await secretaryFloor(t);
  const rec = f.start();
  const request = rec.asks.secretary;
  f.paper('secretary', rec);
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'opinions');
  assert.equal(now.research.text, PAPER);
  assert.ok(!now.research.late);
  assert.equal(now.deadline, f.clock.now + ROUND);
  for (const id of ['jim', 'pam']) {
    const box = f.hive.inbox(id);
    assert.equal(box.length, 1, id);
    assert.ok(box[0].body.includes('Research brief from the office secretary'), id);
    assert.ok(box[0].body.includes(PAPER.split('\n')[0]), `${id}'s ask carries the paper`);
    assert.ok(box[0].body.includes(`md-send --meeting ${rec.id} --ask-secretary`), `${id}'s ask offers follow-ups`);
    assert.equal(now.asks[id], box[0].id);
  }
  assert.deepEqual(f.hive.inbox('god-1'), [], 'the paper is not delivered to god');
  // The request was unread in this test: it is filed when the step closes.
  assert.ok(f.done('secretary', request), 'the research request is withdrawn');
  assert.ok(now.askIds.includes(request));
  // A second paper after the on-time one is refused: the members' paper is kept.
  f.paper('secretary', rec, 'A second paper.');
  assert.equal(f.store.get(rec.id).research.text, PAPER);
  assert.ok(f.hive.inbox('secretary').some((m) => m.from === 'system' && /not counted/.test(m.subject)));
});

test('paper from a member is refused', async (t) => {
  const f = await secretaryFloor(t);
  const rec = f.start();
  const sent = f.paper('jim', rec);
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'research');
  assert.equal(now.research, undefined);
  const note = f.hive.inbox('jim').find((m) => m.from === 'system');
  assert.ok(note, 'jim is told');
  assert.equal(note.in_reply_to, sent.id);
  assert.ok(note.body.includes('Only the office secretary sends the research brief'), note.body);
  assert.deepEqual(f.hive.inbox('god-1'), []);
});

test('owner skip and deadline both send the asks without a paper', async (t) => {
  for (const how of ['owner', 'deadline']) {
    const f = await secretaryFloor(t);
    const rec = f.start();
    if (how === 'owner') assert.ok(f.store.closeRound(rec.id).ok);
    else f.fire();
    const now = f.store.get(rec.id);
    assert.equal(now.step, 'opinions', how);
    assert.equal(now.researchSkipped, how, how);
    assert.equal(now.research, undefined);
    for (const id of ['jim', 'pam']) {
      const box = f.hive.inbox(id);
      assert.equal(box.length, 1, `${how}: ${id}`);
      assert.ok(!box[0].body.includes('Research brief from the office secretary'), how);
      assert.ok(box[0].body.includes('--ask-secretary'), `${how}: the secretary may still be asked`);
    }
    assert.ok(f.done('secretary', rec.asks.secretary), `${how}: the unread research request is withdrawn`);
    assert.deepEqual(f.hive.inbox('secretary'), []);
  }
});

test('late paper not mailed to members', async (t) => {
  const f = await secretaryFloor(t);
  const rec = f.start();
  f.store.closeRound(rec.id);
  const before = { jim: f.hive.inbox('jim').length, pam: f.hive.inbox('pam').length };
  f.paper('secretary', rec);
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'opinions');
  assert.equal(now.research.late, true);
  assert.equal(now.research.text, PAPER);
  assert.deepEqual({ jim: f.hive.inbox('jim').length, pam: f.hive.inbox('pam').length }, before);
  // A later late paper replaces it (Ruling 2 refuses only a paper after an on-time one), still late, still unmailed.
  f.paper('secretary', rec, 'Another paper.');
  const again = f.store.get(rec.id);
  assert.equal(again.research.text, 'Another paper.');
  assert.equal(again.research.late, true);
  assert.deepEqual({ jim: f.hive.inbox('jim').length, pam: f.hive.inbox('pam').length }, before);
});

test('a paper for a meeting held without a secretary is refused, never stored late', async (t) => {
  for (const why of ['off', 'no-secretary']) {
    const f = await secretaryFloor(t);
    if (why === 'no-secretary') f.hive.setArchived('secretary', true);
    const rec = f.start({ research: why !== 'off' });
    assert.equal(rec.researchSkipped, why);
    if (why === 'no-secretary') f.hive.setArchived('secretary', false);
    f.paper('secretary', rec);
    const now = f.store.get(rec.id);
    assert.equal(now.research, undefined, why);
    const note = f.hive.inbox('secretary').find((m) => m.from === 'system');
    assert.ok(note && /not counted/.test(note.subject), why);
    // And no follow-up opens through it.
    f.ask('jim', rec, 'Is Redis 8 still open source?');
    assert.equal(f.runs.jobs.length, 0, why);
  }
});

test('follow-up starts one run with only its question', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  f.ask('jim', rec, 'Is Redis 8 still open source?');
  f.ask('pam', rec, 'How fast is Memcached 1.6?');
  assert.equal(f.runs.jobs.length, 2);
  const [a, b] = f.runs.jobs;
  assert.equal(a.meetingId, rec.id);
  assert.equal(a.q, 1);
  assert.equal(b.q, 2);
  assert.equal(a.until, rec.deadline, 'the run ends with the opinions round');
  assert.equal(a.now, f.clock.now);
  assert.equal(a.cwd, f.projectDir);
  assert.ok(a.prompt.includes('Is Redis 8 still open source?'));
  assert.ok(!a.prompt.includes('Memcached 1.6'), 'never another question');
  assert.ok(b.prompt.includes('Memcached 1.6') && !b.prompt.includes('Redis 8 still'));
  for (const p of [a.prompt, b.prompt]) assert.ok(!/\bJim\b|\bPam\b|\bjim\b|\bpam\b/.test(p), 'never a member name');
  assert.ok(a.prompt.includes(PAPER.split('\n')[2]), 'the paper is in the prompt');
  const now = f.store.get(rec.id);
  assert.deepEqual(now.followUps.map((x) => [x.q, x.member]), [[1, 'jim'], [2, 'pam']]);
  // Filed, never delivered as mail to anyone.
  assert.deepEqual(f.hive.inbox('god-1'), []);
  assert.deepEqual(f.hive.inbox('secretary').filter((m) => m.from !== 'human'), []);
});

test('a follow-up before the opinions round is told it is early', async (t) => {
  const f = await secretaryFloor(t);
  const rec = f.start();
  f.ask('jim', rec, 'Is Redis 8 open?');
  assert.equal(f.runs.jobs.length, 0);
  const note = f.hive.inbox('jim').find((m) => m.from === 'system');
  assert.ok(note && note.body.includes('before its round opened'), note && note.body);
});

test('third follow-up gets the cap note', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  f.ask('jim', rec, 'Q one?');
  f.ask('jim', rec, 'Q two?');
  const third = f.ask('jim', rec, 'Q three?');
  assert.equal(f.runs.jobs.length, 2);
  const note = f.hive.inbox('jim').find((m) => m.from === 'system');
  assert.ok(note, 'jim is told');
  assert.equal(note.in_reply_to, third.id);
  assert.ok(note.body.includes('You have used your 2 questions to the secretary'), note.body);
  assert.equal(f.store.get(rec.id).followUps.length, 2);
});

test('answer goes to the asker only, as inform', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  const q = f.ask('jim', rec, 'Is Redis 8 still open source?');
  f.clock.now += 30_000;
  f.runs.finish(f.runs.jobs[0], 'Redis 8 is AGPL. [1]\n\nSources\n1. redis.io');
  const now = f.store.get(rec.id);
  assert.equal(now.followUps[0].answer, 'Redis 8 is AGPL. [1]\n\nSources\n1. redis.io');
  assert.equal(now.followUps[0].answeredAt, f.clock.now);
  const answers = f.hive.inbox('jim').filter((m) => m.from === 'system');
  assert.equal(answers.length, 1);
  assert.equal(answers[0].act, 'inform');
  assert.equal(answers[0].in_reply_to, q.id);
  assert.match(answers[0].subject, /secretary answer 1$/);
  assert.ok(answers[0].body.includes('Redis 8 is AGPL.'));
  assert.deepEqual(f.hive.inbox('pam').filter((m) => m.from === 'system'), [], 'pam never sees it');
  assert.deepEqual(f.hive.inbox('god-1'), []);
  assert.equal(now.step, 'opinions');
});

test('a failed run is told to the asker as could not answer', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  f.ask('jim', rec, 'Is Redis 8 open?');
  f.runs.finish(f.runs.jobs[0], null);
  assert.equal(f.store.get(rec.id).followUps[0].failed, true);
  const answer = f.hive.inbox('jim').find((m) => m.from === 'system');
  assert.ok(answer && answer.body.includes('could not answer this question in time'), answer && answer.body);
  assert.equal(answer.act, 'inform');
});

test('a follow-up with the secretary stopped fails at once and starts no run', async (t) => {
  for (const how of ['stopped', 'archived', 'flag gone']) {
    const f = await secretaryFloor(t);
    const rec = withPaper(f);
    if (how === 'stopped') f.hive.setStopped('secretary', true);
    if (how === 'archived') f.hive.setArchived('secretary', true);
    if (how === 'flag gone') await f.hive.ensureAgent({ id: 'secretary', name: 'Angela', provider: 'claude', cwd: f.home, isSecretary: false });
    const q = f.ask('jim', rec, 'Is Redis 8 open?');
    assert.equal(f.runs.jobs.length, 0, `${how}: no run started`);
    const now = f.store.get(rec.id);
    assert.equal(now.followUps.length, 1, `${how}: the question is on the record`);
    assert.equal(now.followUps[0].failed, true, `${how}: failed at once`);
    assert.deepEqual(f.hive.inbox('jim').filter((m) => m.from === 'system').map((m) => [m.act, m.in_reply_to]), [['inform', q.id]], how);
    assert.ok(f.hive.inbox('jim').find((m) => m.from === 'system').body.includes('could not answer'), how);
    assert.deepEqual(f.hive.inbox('pam').filter((m) => m.from === 'system'), [], `${how}: only the asker`);
    // Nothing pending holds the round: the two opinions close it.
    f.opinion('jim', now, 'Use Redis.');
    f.opinion('pam', now, 'Use Memcached.');
    assert.notEqual(f.store.get(rec.id).step, 'opinions', how);
  }
});

test('the follow-up runs use only a live secretary\'s card on the floor', async (t) => {
  const { secretaryCard } = loadTs('src/main/meetingSecretary.ts');
  const f = await secretaryFloor(t);
  const card = { id: 'secretary', command: 'claude', model: 'claude-opus-5-5' };
  assert.equal(secretaryCard(f.hive, { agents: [card] }), card);
  assert.equal(secretaryCard(f.hive, { agents: [], restorable: [card] }), null, 'a restorable card is not used');
  assert.equal(secretaryCard(f.hive, { agents: [{ ...card, archived: true }] }), null);
  assert.equal(secretaryCard(f.hive, null), null);
  f.hive.setStopped('secretary', true);
  assert.equal(secretaryCard(f.hive, { agents: [card] }), null, 'a stopped secretary has no runs');
  f.hive.setStopped('secretary', false);
  f.hive.setArchived('secretary', true);
  assert.equal(secretaryCard(f.hive, { agents: [card] }), null, 'nor an archived one');
  const g = await secretaryFloor(t, { secretary: false });
  assert.equal(secretaryCard(g.hive, { agents: [card] }), null, 'nor a card without the registry flag');
  const index = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(index, /const card = secretaryCard\(hive, roster\.read\(\)\);/, 'index.ts engine() reads it');
});

test('a pending follow-up keeps the round open until answered', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  f.ask('jim', rec, 'Is Redis 8 open?');
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Use Memcached.');
  assert.equal(f.store.get(rec.id).step, 'opinions', 'jim waits for his answer');
  f.runs.finish(f.runs.jobs[0], 'It is AGPL. [1]');
  assert.equal(f.store.get(rec.id).step, 'votes', 'the answer closes the round');
});

test('round close cancels follow-up runs', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  f.ask('jim', rec, 'Is Redis 8 open?');
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Use Memcached.');
  assert.ok(f.store.closeRound(rec.id).ok);
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'votes');
  assert.deepEqual(f.runs.cancelled, [rec.id]);
  assert.equal(now.followUps[0].failed, true);
  assert.equal(now.followUps[0].answer, undefined);
  // The cancelled run's onDone(null) found nothing pending: no answer mail after the round closed.
  assert.deepEqual(f.hive.inbox('jim').filter((m) => m.from === 'system'), []);
  // The deadline closes it the same way.
  const g = await secretaryFloor(t);
  const rec2 = withPaper(g);
  g.ask('pam', rec2, 'How fast is Memcached?');
  g.opinion('jim', rec2, 'Use Redis.');
  g.fire();
  assert.deepEqual(g.runs.cancelled, [rec2.id]);
  assert.equal(g.store.get(rec2.id).followUps[0].failed, true);
  // End by the owner too.
  const h = await secretaryFloor(t);
  const rec3 = withPaper(h);
  h.ask('pam', rec3, 'How fast is Memcached?');
  h.store.end(rec3.id);
  assert.deepEqual(h.runs.cancelled, [rec3.id]);
  assert.equal(h.store.get(rec3.id).followUps[0].failed, true);
});

test('resume marks orphaned follow-ups failed and tells the asker', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  const q = f.ask('jim', rec, 'Is Redis 8 open?');
  assert.equal(f.store.get(rec.id).followUps[0].askId, q.id, 'the question\'s message id is kept');
  // The app restarts: a new store on the same folder; the old run died with the old process.
  for (const j of f.runs.jobs) j.settled = true;
  const again = f.makeStore();
  again.resume();
  const now = again.get(rec.id);
  assert.equal(now.step, 'opinions');
  assert.equal(now.followUps[0].failed, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, `${rec.id}.json`), 'utf8')).followUps[0].failed, true);
  const told = f.hive.inbox('jim').filter((m) => m.from === 'system');
  assert.equal(told.length, 1);
  assert.equal(told[0].act, 'inform');
  assert.equal(told[0].in_reply_to, q.id);
  assert.ok(told[0].body.includes('could not answer this question in time'), told[0].body);
  assert.deepEqual(f.hive.inbox('pam').filter((m) => m.from === 'system'), []);
  // A second resume finds nothing pending: no second mail.
  f.makeStore().resume();
  assert.equal(f.hive.inbox('jim').filter((m) => m.from === 'system').length, 1);
});

test('resume closes an opinions round that only waited for an orphaned question', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  f.ask('jim', rec, 'Is Redis 8 open?');
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Use Memcached.');
  assert.equal(f.store.get(rec.id).step, 'opinions');
  for (const j of f.runs.jobs) j.settled = true;
  const again = f.makeStore();
  again.resume();
  assert.equal(again.get(rec.id).step, 'votes');
  assert.ok(f.hive.inbox('jim').some((m) => /— vote$/.test(m.subject)), 'the vote asks went out');
});

test('a research request that cannot be sent does not wait for a paper', async (t) => {
  const f = await secretaryFloor(t);
  const send = f.hive.send.bind(f.hive);
  f.hive.send = (partial, from) => {
    if (partial.to === 'secretary') throw new Error('inbox locked');
    return send(partial, from);
  };
  const rec = f.start();
  f.hive.send = send;
  assert.equal(rec.step, 'opinions');
  assert.equal(rec.researchSkipped, 'no-secretary');
  assert.equal(rec.deadline, f.clock.now + ROUND);
  assert.deepEqual(f.hive.inbox('secretary'), []);
  for (const id of ['jim', 'pam']) {
    const box = f.hive.inbox(id);
    assert.equal(box.length, 1, id);
    assert.equal(rec.asks[id], box[0].id);
    assert.ok(!box[0].body.includes('--ask-secretary'), 'no follow-ups without a secretary');
  }
  assert.ok(f.hive.logTail(500).some((e) => e.kind === 'meeting-research-unsent' && e.meeting === rec.id));
  assert.ok(f.hive.logTail(500).some((e) => e.kind === 'meeting-start' && e.meeting === rec.id && e.research === false), 'the start log says no research');
  assert.equal(f.store.get(rec.id).step, 'opinions', 'stored as opened');
});

test('without a project folder a run works in an empty folder of its own, never the hive', async (t) => {
  for (const projectCwd of ['none', 'in-hive', 'hive-parent', 'junction']) {
    const f = await secretaryFloor(t, { projectCwd });
    if (!f) { t.diagnostic(`${projectCwd}: this platform cannot make the link; skipped`); continue; }
    const rec = withPaper(f);
    f.ask('jim', rec, 'Is Redis 8 open?');
    const job = f.runs.jobs[0];
    const root = path.resolve(f.root);
    const cwd = path.resolve(job.cwd);
    const rel = path.relative(root.toLowerCase(), cwd.toLowerCase());
    assert.ok(rel.startsWith('..') || path.isAbsolute(rel), `${projectCwd}: ${cwd} is not the hive or inside it`);
    assert.ok(fs.statSync(cwd).isDirectory(), projectCwd);
    assert.equal(path.dirname(cwd), path.resolve(f.scratchBase), `${projectCwd}: under the floor's own scratch base`);
    assert.deepEqual(fs.readdirSync(cwd), [], `${projectCwd}: empty`);
    f.runs.finish(job, 'It is AGPL.');
    // Removed when the run ends (retried while a killed run still holds it, so not at once).
    for (let i = 0; i < 50 && fs.existsSync(cwd); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(fs.existsSync(cwd), false, `${projectCwd}: removed when the run ends`);
  }
});

test("a project folder that contains the app's meetings folder runs in scratch", async (t) => {
  for (const projectCwd of ['user-data', 'in-meetings']) {
    const f = await secretaryFloor(t, { projectCwd });
    const rec = withPaper(f);
    f.ask('jim', rec, 'Is Redis 8 open?');
    const job = f.runs.jobs[0];
    const cwd = path.resolve(job.cwd);
    assert.equal(path.dirname(cwd), path.resolve(f.scratchBase), `${projectCwd}: an empty scratch folder of its own`);
    const rel = path.relative(path.resolve(f.dir).toLowerCase(), cwd.toLowerCase());
    assert.ok(rel.startsWith('..') || path.isAbsolute(rel), `${projectCwd}: not inside the meetings folder`);
    assert.deepEqual(fs.readdirSync(cwd), [], projectCwd);
    f.runs.finish(job, 'It is AGPL.');
  }
});

test("a project kept in the hive's own project folders is the run's folder", async (t) => {
  const f = await secretaryFloor(t, { projectCwd: 'hive-project' });
  const rec = withPaper(f);
  f.ask('jim', rec, 'Is Redis 8 open?');
  assert.equal(path.resolve(f.runs.jobs[0].cwd), path.resolve(f.hiveProject));
});

test('leftover run scratch folders older than an hour are swept at start', (t) => {
  const { sweepRunScratch, RUN_SCRATCH_PREFIX } = loadTs('src/main/meetingSecretary.ts');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-sweep-test-'));
  t.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp dir */ } });
  const now = Date.now();
  const make = (name, ageMs) => {
    const p = path.join(tmp, name);
    fs.mkdirSync(p);
    fs.writeFileSync(path.join(p, 'left.txt'), 'x');
    const at = new Date(now - ageMs);
    fs.utimesSync(p, at, at);
    return p;
  };
  const old = make(`${RUN_SCRATCH_PREFIX}old1`, 2 * 60 * 60_000);
  const fresh = make(`${RUN_SCRATCH_PREFIX}new1`, 5 * 60_000);
  const other = make('someone-elses-folder', 5 * 60 * 60_000);
  assert.equal(sweepRunScratch(tmp, now), 1);
  assert.equal(fs.existsSync(old), false, 'the old run folder is gone');
  assert.ok(fs.existsSync(fresh), 'a run that may still be going keeps its folder');
  assert.ok(fs.existsSync(other), 'other folders are never touched');
  assert.equal(sweepRunScratch(path.join(tmp, 'missing'), now), 0);
});

test('a record from before research reads with defaults', async (t) => {
  const f = await secretaryFloor(t);
  const rec = f.start({ research: false });
  const file = path.join(f.dir, `${rec.id}.json`);
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete old.followUps;
  delete old.researchMs;
  delete old.researchSkipped;
  fs.writeFileSync(file, JSON.stringify(old));
  const now = f.makeStore().get(rec.id);
  assert.deepEqual(now.followUps, []);
  assert.equal(now.researchMs, MEETING_RESEARCH_MS);
});

test('paper saved with the minutes when the owner approves', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Use Memcached.');
  const vote = (from, n) => f.reply(from, { to: 'god', act: 'inform', subject: `Meeting ${rec.id}`, body: `${n}: better`, meeting: { id: rec.id, kind: 'votes', votes: [n] } });
  assert.equal(f.store.get(rec.id).step, 'votes');
  vote('jim', 2);
  vote('pam', 1);
  assert.equal(f.store.get(rec.id).step, 'recommending');
  f.reply('god-1', { to: 'human', act: 'inform', subject: `Meeting ${rec.id}`, body: 'Go with Redis.\nstaff: jim:1', meeting: { id: rec.id, kind: 'recommendation' } });
  assert.equal(f.store.get(rec.id).step, 'awaiting-owner');
  assert.deepEqual(f.savedPapers, []);
  assert.ok(f.store.approve(rec.id).ok);
  assert.equal(f.store.get(rec.id).step, 'approved');
  assert.equal(f.savedPapers.length, 1);
  assert.deepEqual([f.savedPapers[0].projectId, f.savedPapers[0].title, f.savedPapers[0].text], [f.project.id, `Research: ${QUESTION}`, PAPER]);
  assert.ok(f.store.get(rec.id).minutesPath);
});

test('paper saved with the minutes', async (t) => {
  const f = await secretaryFloor(t);
  const rec = withPaper(f);
  assert.deepEqual(f.savedPapers, []);
  f.store.end(rec.id);
  assert.equal(f.savedPapers.length, 1);
  const p = f.savedPapers[0];
  assert.equal(p.projectId, f.project.id);
  assert.equal(p.title, `Research: ${QUESTION}`);
  assert.equal(p.text, PAPER);
  assert.equal(p.stamp, f.clock.now);
  assert.ok(f.store.get(rec.id).minutesPath, 'the minutes are written as before');
  // No paper, nothing saved.
  const g = await secretaryFloor(t);
  const rec2 = g.start({ research: false });
  g.store.end(rec2.id);
  assert.deepEqual(g.savedPapers, []);
});

test('the real run: prompt on stdin, output back, a kill ends it', async () => {
  const { spawnEngineRun } = loadTs('src/main/secretaryRuns.ts');
  const env = { ...process.env };
  const echo = spawnEngineRun(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], 'The prompt, never in argv.', os.tmpdir(), env);
  assert.ok(echo);
  assert.equal(await echo.done, 'The prompt, never in argv.');
  const slow = spawnEngineRun(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], '', os.tmpdir(), env);
  assert.ok(slow);
  slow.kill();
  assert.equal(await slow.done, null);
  const failing = spawnEngineRun(process.execPath, ['-e', 'process.stdout.write("half"); process.exit(3)'], '', os.tmpdir(), env);
  assert.equal(await failing.done, null, 'a failed exit is no answer');
});
