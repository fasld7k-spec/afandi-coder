'use strict';

// The opinion meeting's store (src/main/meetingStore.ts) on a temp floor: the
// asks it sends, the replies it catches in router.routeOnce before normal
// routing (so god is never woken by them), the deadlines, the withdrawn asks,
// god's recommendation, the owner's approval and the minutes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { MeetingStore } = loadTs('src/main/meetingStore.ts');
const { saveProject, readProjects } = loadTs('src/main/projectsStore.ts');

const ROUND = 5 * 60_000;
const QUESTION = 'Which cache should the website use?';

async function meetingFloor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-meeting-store-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const [id, name] of [['jim', 'Jim'], ['pam', 'Pam'], ['dwight', 'Dwight'], ['ryan', 'Ryan']]) {
    await hive.ensureAgent({ id, name, provider: 'claude', cwd: home });
  }
  const root = hive.root();
  const regPath = path.join(root, 'registry.json');
  const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  reg.agents.pam.provider = 'codex';
  reg.agents.dwight.provider = 'gemini';
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));
  const saved = saveProject(hive, { name: 'Website', members: ['jim', 'pam', 'dwight'] });
  assert.ok(saved.ok, saved.error);
  const dir = path.join(home, 'userData', 'meetings');
  const clock = { now: Date.UTC(2026, 11, 10, 12, 0) };
  const timers = [];
  const emitted = [];
  const makeStore = () => new MeetingStore({
    dir: () => dir,
    hive,
    now: () => clock.now,
    setTimer: (fn, ms) => { const h = { fn, ms, cleared: false }; timers.push(h); return h; },
    clearTimer: (h) => { h.cleared = true; },
    emit: (id) => emitted.push(id),
    runs: { enqueue() {}, cancel() {} },
    saveResearch: () => null
  });
  const store = makeStore();
  hive.setMeetingIntercept((m) => store.accept(m));
  const agentDir = (id) => path.join(root, 'agents', id);
  let n = 0;
  /** Write an outbox draft for `id` and route it. */
  const reply = (id, msg) => {
    fs.writeFileSync(path.join(agentDir(id), 'outbox', `d${++n}.json`), JSON.stringify(msg), 'utf8');
    return hive.routeOnce();
  };
  /** Move the clock past the open deadline and fire the newest live timer. */
  const fire = (s = store) => {
    const deadline = s.open()?.deadline;
    if (deadline) clock.now = deadline + 1;
    const live = timers.filter((h) => !h.cleared);
    assert.ok(live.length, 'a timer is armed');
    const h = live[live.length - 1];
    h.cleared = true;
    h.fn();
  };
  const start = (memberIds = ['jim', 'pam', 'dwight']) => {
    const r = store.start({ projectId: saved.project.id, question: QUESTION, memberIds, roundMs: ROUND });
    assert.ok(r.ok, r.error);
    return r.meeting;
  };
  const opinion = (id, rec, text) => reply(id, { to: 'god', act: 'inform', subject: `Meeting ${rec.id}`, body: text, meeting: { id: rec.id, kind: 'opinion' } });
  const log = () => hive.logTail(2000);
  return { home, hive, root, dir, store, makeStore, clock, timers, emitted, project: saved.project, agentDir, reply, fire, start, opinion, log };
}

test('start sends one ask per member from human and no mail to god', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim', 'pam', 'dwight', 'god-1', 'nobody']);
  assert.deepEqual(rec.members, [
    { id: 'jim', name: 'Jim', engine: 'claude' },
    { id: 'pam', name: 'Pam', engine: 'codex' },
    { id: 'dwight', name: 'Dwight', engine: 'gemini' }
  ]);
  assert.equal(rec.step, 'opinions');
  assert.equal(rec.deadline, f.clock.now + ROUND);
  for (const id of ['jim', 'pam', 'dwight']) {
    const box = f.hive.inbox(id);
    assert.equal(box.length, 1, id);
    assert.match(box[0].subject, /^Meeting MT-/);
    assert.equal(box[0].act, 'request');
    assert.equal(box[0].from, 'human');
    assert.equal(box[0].work, f.project.id);
    assert.equal(box[0].conversation, rec.conversation);
    assert.equal(rec.asks[id], box[0].id);
  }
  assert.deepEqual(f.hive.inbox('god-1'), []);
  assert.ok(fs.existsSync(path.join(f.dir, `${rec.id}.json`)));
  assert.deepEqual(f.emitted, [rec.id]);
  assert.equal(f.timers.filter((h) => !h.cleared).length, 1);
  assert.equal(f.timers[f.timers.length - 1].ms, ROUND);
});

test('start refuses a second meeting while one is open', async (t) => {
  const f = await meetingFloor(t);
  f.start();
  assert.deepEqual(f.store.start({ projectId: f.project.id, question: 'again?', memberIds: ['jim'], roundMs: ROUND }), { ok: false, error: 'busy' });
});

test('start refuses what it cannot run', async (t) => {
  const f = await meetingFloor(t);
  const ask = (i) => f.store.start({ projectId: f.project.id, question: QUESTION, memberIds: ['jim'], roundMs: ROUND, ...i });
  assert.deepEqual(ask({ projectId: 'nope' }), { ok: false, error: 'no such project' });
  assert.deepEqual(ask({ question: '   ' }), { ok: false, error: 'need question' });
  f.hive.setArchived('ryan', true);
  assert.deepEqual(ask({ memberIds: ['god-1', 'ryan', 'ghost'] }), {
    ok: false, error: 'need members',
    left: [{ id: 'god-1', name: 'Michael', why: 'manager' }, { id: 'ryan', name: 'Ryan', why: 'archived' }, { id: 'ghost', name: 'ghost', why: 'unknown' }]
  });
  assert.deepEqual(ask({ memberIds: [] }), { ok: false, error: 'need members' }, 'nobody ticked: nobody to name');
  assert.equal(f.store.open(), null);
});

test('guests are members of the meeting but not of the project', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim', 'ryan']);
  assert.deepEqual(rec.members.map((m) => m.id), ['jim', 'ryan']);
  assert.deepEqual(readProjects(f.hive).find((p) => p.id === f.project.id).members, ['jim', 'pam', 'dwight']);
  assert.equal(f.hive.inbox('ryan').length, 1);
});

test('a tagged opinion is filed and not delivered to god', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  assert.equal(f.opinion('jim', rec, 'Use Redis.'), 1);
  const now = f.store.get(rec.id);
  assert.deepEqual(now.opinions.map((o) => [o.n, o.member, o.text]), [[1, 'jim', 'Use Redis.']]);
  assert.deepEqual(f.hive.inbox('god-1'), []);
  const outbox = path.join(f.agentDir('jim'), 'outbox');
  assert.deepEqual(fs.readdirSync(outbox).filter((x) => !x.startsWith('.')), []);
  assert.deepEqual(fs.readdirSync(path.join(outbox, '.sent')), ['d1.json']);
  // A second store on the same folder reads the opinion from disk.
  assert.equal(f.makeStore().get(rec.id).opinions.length, 1);
});

test('fallback reply by in_reply_to counts as the opinion and is not delivered', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  // Plain md-send --to god --in-reply-to <ask id>: no --meeting flags, its own conversation.
  f.reply('pam', { to: 'god', act: 'inform', subject: 'Re: the meeting', body: 'Memcached is enough.', in_reply_to: rec.asks.pam });
  // Plain md-send --conversation <the meeting's>.
  f.reply('dwight', { to: 'god', act: 'inform', subject: 'my view', body: 'No cache yet.', conversation: rec.conversation });
  const now = f.store.get(rec.id);
  assert.deepEqual(now.opinions.map((o) => [o.member, o.text]), [['pam', 'Memcached is enough.'], ['dwight', 'No cache yet.']]);
  assert.deepEqual(f.hive.inbox('god-1'), []);
});

test('the last opinion opens votes and the ask lists numbered opinions without names', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  f.opinion('jim', rec, 'Use Redis for sessions.');
  f.opinion('pam', rec, 'Memcached is enough.');
  assert.equal(f.store.get(rec.id).step, 'opinions');
  f.opinion('dwight', rec, 'No cache until we measure.');
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'votes');
  const names = { jim: 'Jim', pam: 'Pam', dwight: 'Dwight' };
  for (const id of ['jim', 'pam', 'dwight']) {
    const box = f.hive.inbox(id);
    assert.equal(box.length, 1, `${id} has only the vote ask (the opinion ask was filed)`);
    const ask = box[0];
    assert.match(ask.subject, /— vote$/);
    assert.equal(ask.from, 'human');
    assert.equal(now.asks[id], ask.id);
    assert.match(ask.body, /^1\. /m);
    assert.match(ask.body, /^2\. /m);
    assert.match(ask.body, /^3\. /m);
    for (const [other, name] of Object.entries(names)) if (other !== id) assert.equal(ask.body.includes(name), false, `${id}'s ask names ${name}`);
  }
  assert.deepEqual(f.hive.inbox('god-1'), []);
});

test('an unanswered ask is withdrawn when the round closes', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Memcached.');
  f.fire();
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'votes');
  const done = path.join(f.agentDir('dwight'), 'inbox', '.done', `${rec.asks.dwight}.json`);
  assert.ok(fs.existsSync(done), 'the silent member\'s ask is filed under inbox/.done');
  assert.deepEqual(f.hive.inbox('dwight'), [], 'and it gets no vote ask');
  assert.ok(f.log().some((e) => e.kind === 'meeting-ask-withdrawn' && e.meeting === rec.id && e.member === 'dwight'));
  assert.deepEqual(Object.keys(now.asks).sort(), ['jim', 'pam']);
});

test('votes are counted and god gets one recommendation request', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Memcached.');
  f.opinion('dwight', rec, 'No cache yet.');
  const voting = f.store.get(rec.id);
  f.reply('jim', { to: 'god', act: 'inform', subject: 'x', body: '2 small\n3 safe', meeting: { id: rec.id, kind: 'votes', votes: [2, 3] } });
  // Pam forgot --votes: a plain reply to her vote ask with a votes line.
  f.reply('pam', { to: 'god', act: 'inform', subject: 'Re: vote', body: 'votes: 1\nRedis is proven.', in_reply_to: voting.asks.pam });
  // Dwight votes for his own opinion too: dropped, with a note.
  f.reply('dwight', { to: 'god', act: 'inform', subject: 'x', body: '', meeting: { id: rec.id, kind: 'votes', votes: [1, 3] } });
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'recommending');
  assert.deepEqual(now.votes.map((v) => [v.member, v.picks]), [['jim', [2, 3]], ['pam', [1]], ['dwight', [1]]]);
  assert.equal(now.godAsks, 1);
  const god = f.hive.inbox('god-1');
  assert.equal(god.length, 1);
  assert.match(god[0].subject, /— recommendation$/);
  assert.equal(god[0].act, 'request');
  for (const who of ['Jim (claude)', 'Pam (codex)', 'Dwight (gemini)']) assert.ok(god[0].body.includes(who), who);
  assert.match(god[0].body, /^1\. 2 votes: Pam, Dwight$/m);
  assert.match(god[0].body, /^2\. 1 vote: Jim$/m);
  assert.match(god[0].body, /^3\. 1 vote: Jim$/m);
  const note = f.hive.inbox('dwight').find((m) => m.act === 'note');
  assert.ok(note, 'dwight is told his own vote was dropped');
  assert.equal(note.from, 'system');
  assert.match(note.body, /cannot vote for your own opinion/);
});

test('god silent twice leaves the choice to the owner', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim', 'pam']);
  f.opinion('jim', rec, 'Use Redis.');
  f.fire(); // one opinion: no votes, straight to god
  assert.equal(f.store.get(rec.id).step, 'recommending');
  const [first] = f.store.get(rec.id).godAskIds;
  f.fire();
  const asking = f.store.get(rec.id);
  assert.equal(asking.step, 'recommending');
  assert.equal(asking.godAskIds.length, 2);
  // The re-ask withdraws the first request: only the newest waits in his inbox.
  assert.ok(fs.existsSync(path.join(f.agentDir('god-1'), 'inbox', '.done', `${first}.json`)), 'the first request is withdrawn');
  assert.deepEqual(f.hive.inbox('god-1').map((m) => m.id), [asking.godAskIds[1]]);
  assert.ok(f.log().some((e) => e.kind === 'meeting-ask-withdrawn' && e.member === 'god-1' && e.id === first));
  f.fire();
  const now = f.store.get(rec.id);
  // Silent: the choice goes to the owner and no request is left unread.
  assert.deepEqual(f.hive.inbox('god-1'), []);
  assert.equal(now.step, 'awaiting-owner');
  assert.equal(now.godSilent, true);
  assert.equal(now.deadline, null);
  // A late recommendation is still taken (Ruling 3) and filed, not delivered.
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'x', body: 'Go with Redis.', meeting: { id: rec.id, kind: 'recommendation' } });
  const late = f.store.get(rec.id);
  assert.equal(late.godSilent, false);
  assert.deepEqual(late.recommendations.map((r) => r.text), ['Go with Redis.']);
});

test('approve sends god the go-ahead and writes the minutes', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim', 'pam']);
  f.opinion('jim', rec, 'Use Redis for sessions.');
  f.opinion('pam', rec, 'Memcached is enough.');
  assert.equal(f.store.closeRound(rec.id).ok, true); // the owner closes the vote round early
  assert.equal(f.store.get(rec.id).step, 'recommending');
  assert.equal(f.store.ownerVotes(rec.id, [2]).ok, true);
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'x', body: 'Redis, as in opinion 1.', meeting: { id: rec.id, kind: 'recommendation' } });
  assert.equal(f.store.get(rec.id).step, 'awaiting-owner');
  const r = f.store.approve(rec.id);
  assert.ok(r.ok, r.error);
  assert.equal(r.meeting.step, 'approved');
  // God's inbox holds the go-ahead only: his recommendation request was withdrawn when he answered.
  const godBox = f.hive.inbox('god-1');
  assert.deepEqual(godBox.map((m) => / — approved$/.test(m.subject)), [true]);
  const go = godBox.filter((m) => / — approved$/.test(m.subject));
  assert.equal(go.length, 1);
  assert.match(go[0].body, /Redis, as in opinion 1\./);
  const minutes = r.meeting.minutesPath;
  assert.ok(minutes, 'the record keeps the minutes path');
  assert.equal(path.dirname(minutes), path.join(f.root, 'projects', f.project.id, 'meetings'));
  assert.match(path.basename(minutes), new RegExp(`^2026-12-10T12-00-${rec.id}\\.md$`));
  assert.ok(go[0].body.includes(minutes));
  const text = fs.readFileSync(minutes, 'utf8');
  for (const s of ['Use Redis for sessions.', 'Memcached is enough.', 'Redis, as in opinion 1.', QUESTION]) assert.ok(text.includes(s), s);
  assert.equal(f.store.open(), null);
  assert.equal(f.timers.filter((h) => !h.cleared).length, 0, 'no timer once nothing is open');
});

test('a recommendation after End is refused with a note', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim']);
  f.opinion('jim', rec, 'Use Redis.'); // all in, one opinion: god is asked
  assert.equal(f.store.get(rec.id).step, 'recommending');
  const ask = f.store.get(rec.id).godAskIds.at(-1);
  assert.ok(ask, 'god\'s request id is kept apart from the members\' asks');
  assert.equal(f.store.get(rec.id).asks['god-1'], undefined);
  const ended = f.store.end(rec.id);
  assert.ok(ended.ok);
  assert.deepEqual([ended.meeting.step, ended.meeting.outcome.kind], ['closed', 'ended']);
  assert.ok(fs.existsSync(path.join(f.agentDir('god-1'), 'inbox', '.done', `${ask}.json`)), 'god\'s unread request is withdrawn');
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'x', body: 'Go with Redis.', meeting: { id: rec.id, kind: 'recommendation' } });
  const box = f.hive.inbox('god-1');
  assert.equal(box.length, 1);
  assert.equal(box[0].act, 'note');
  assert.equal(box[0].from, 'system');
  assert.match(box[0].subject, /not counted$/);
  const now = f.store.get(rec.id);
  assert.equal(now.outcome.kind, 'ended');
  assert.deepEqual(now.recommendations, []);
  assert.equal(f.hive.inbox('god-1').some((m) => / — approved$/.test(m.subject)), false);
  assert.ok(fs.existsSync(now.minutesPath), 'the minutes are written at the end');
});

test('an archived member does not block the vote round', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Memcached.');
  f.hive.setArchived('pam', true);
  f.opinion('dwight', rec, 'No cache yet.');
  const voting = f.store.get(rec.id);
  assert.equal(voting.step, 'votes');
  assert.deepEqual(Object.keys(voting.asks).sort(), ['dwight', 'jim']);
  assert.ok(f.log().some((e) => e.kind === 'meeting-ask-skipped' && e.member === 'pam'));
  f.reply('jim', { to: 'god', act: 'inform', subject: 'x', body: '', meeting: { id: rec.id, kind: 'votes', votes: [3] } });
  f.reply('dwight', { to: 'god', act: 'inform', subject: 'x', body: '', meeting: { id: rec.id, kind: 'votes', votes: [1] } });
  assert.equal(f.store.get(rec.id).step, 'votes', 'still waiting for pam');
  f.fire();
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'recommending');
  const god = f.hive.inbox('god-1');
  assert.equal(god.length, 1);
  assert.match(god[0].body, /Did not vote: Pam/);
});

test('resume advances an overdue step after a restart', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Memcached.');
  // The app quits; it starts again after the deadline.
  f.clock.now = rec.deadline + 60_000;
  const timersBefore = f.timers.length;
  const again = f.makeStore();
  f.hive.setMeetingIntercept((m) => again.accept(m));
  again.resume();
  const now = again.get(rec.id);
  assert.equal(now.step, 'votes');
  assert.equal(now.deadline, f.clock.now + ROUND);
  for (const id of ['jim', 'pam']) assert.match(f.hive.inbox(id).at(-1).subject, /— vote$/);
  assert.ok(fs.existsSync(path.join(f.agentDir('dwight'), 'inbox', '.done', `${rec.asks.dwight}.json`)));
  const armed = f.timers.slice(timersBefore).filter((h) => !h.cleared);
  assert.equal(armed.length, 1);
  assert.equal(armed[0].ms, ROUND);
  // Read back from disk by yet another store.
  assert.equal(f.makeStore().get(rec.id).step, 'votes');
});

test('non-meeting mail passes through untouched', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  f.reply('jim', { to: 'god', act: 'request', subject: 'review my branch?', body: 'Can you look at the login fix before I merge it?' });
  const god = f.hive.inbox('god-1');
  assert.equal(god.length, 1);
  assert.equal(god[0].subject, 'review my branch?');
  assert.equal(god[0].act, 'request');
  assert.equal(god[0].from, 'jim');
  assert.deepEqual(f.store.get(rec.id).opinions, []);
});

test('a broken record is skipped; list shows the open meeting first and counts unread', async (t) => {
  const f = await meetingFloor(t);
  fs.mkdirSync(f.dir, { recursive: true });
  fs.writeFileSync(path.join(f.dir, 'MT-ZZZZ.json'), '{ not json', 'utf8');
  const rec = f.start();
  f.opinion('jim', rec, 'Use Redis.');
  const list = f.store.list();
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].id, list[0].step, list[0].answered, list[0].expected, list[0].unread], [rec.id, 'opinions', 1, 3, 1]);
  f.store.markRead(rec.id, f.clock.now + 1);
  assert.equal(f.store.list()[0].unread, 0);
  assert.equal(f.makeStore().list()[0].unread, 0, 'read.json keeps it');
});

/** A meeting of Jim and Pam with one opinion each, the votes skipped by the owner: god has been asked. */
function toRecommending(f) {
  const rec = f.start(['jim', 'pam']);
  f.opinion('jim', rec, 'Use Redis.');
  f.opinion('pam', rec, 'Memcached.');
  assert.equal(f.store.closeRound(rec.id).ok, true);
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'recommending');
  return { rec, opinionAsks: rec.asks, request: now.godAskIds.at(-1) };
}

test("god's progress mail in the meeting's thread is not the recommendation", async (t) => {
  const f = await meetingFloor(t);
  const { rec, opinionAsks } = toRecommending(f);
  // Rule 11: "on it", to the human, in reply to a member's ask and in the meeting's conversation.
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'on it', body: 'On it: reading the opinions now.', in_reply_to: opinionAsks.jim, conversation: rec.conversation });
  // The same with the conversation only.
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'plan', body: 'Plan: compare 1 and 2.', conversation: rec.conversation });
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'recommending');
  assert.deepEqual(now.recommendations, []);
  assert.equal(f.log().filter((e) => e.kind === 'meeting-reply' && e.from === 'god-1').length, 0);
  // His tagged recommendation is then taken, not refused.
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'x', body: 'Go with Redis.', meeting: { id: rec.id, kind: 'recommendation' } });
  const after = f.store.get(rec.id);
  assert.equal(after.step, 'awaiting-owner');
  assert.deepEqual(after.recommendations.map((r) => [r.text, !!r.fallback]), [['Go with Redis.', false]]);
});

test("god's plain reply to his request is a provisional recommendation that a tagged one replaces", async (t) => {
  const f = await meetingFloor(t);
  const { rec, request } = toRecommending(f);
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'Re: recommendation', body: 'Redis, as in opinion 1.', in_reply_to: request });
  const provisional = f.store.get(rec.id);
  assert.equal(provisional.step, 'awaiting-owner');
  assert.deepEqual(provisional.recommendations.map((r) => [r.text, r.fallback === true]), [['Redis, as in opinion 1.', true]]);
  assert.deepEqual(f.hive.inbox('god-1').filter((m) => m.act === 'note'), [], 'taken, not refused');
  // A second plain one is not taken (only a tagged one replaces a fallback).
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'more', body: 'Starting on it.', in_reply_to: request });
  assert.equal(f.store.get(rec.id).recommendations.length, 1);
  // The tagged one arrives before the owner acts: it replaces the fallback.
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'x', body: 'Redis for sessions, memcached later.', meeting: { id: rec.id, kind: 'recommendation' } });
  const now = f.store.get(rec.id);
  assert.equal(now.step, 'awaiting-owner');
  assert.deepEqual(now.recommendations.map((r) => [r.text, !!r.replaced, !!r.fallback]), [
    ['Redis, as in opinion 1.', true, true],
    ['Redis for sessions, memcached later.', false, false]
  ]);
  // A second tagged one, with a tagged one already held, is refused with a note.
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'x', body: 'Actually no.', meeting: { id: rec.id, kind: 'recommendation' } });
  assert.equal(f.store.get(rec.id).recommendations.length, 2);
  assert.ok(f.hive.inbox('god-1').some((m) => m.act === 'note' && /not counted$/.test(m.subject)));
  const r = f.store.approve(rec.id);
  assert.ok(r.ok, r.error);
  const go = f.hive.inbox('god-1').find((m) => / — approved$/.test(m.subject));
  assert.match(go.body, /Redis for sessions, memcached later\./);
});

test('a tagged vote during the opinions round is told the round is not open yet', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start();
  f.reply('jim', { to: 'god', act: 'inform', subject: 'x', body: '', meeting: { id: rec.id, kind: 'votes', votes: [1] } });
  const note = f.hive.inbox('jim').find((m) => m.act === 'note');
  assert.ok(note, 'jim gets a note');
  assert.match(note.body, /before its round opened/);
  assert.doesNotMatch(note.body, /after its round closed/);
  assert.ok(f.log().some((e) => e.kind === 'meeting-reply-refused' && e.why === 'early'));
  assert.deepEqual(f.store.get(rec.id).votes, []);
});

test('plain late replies after End or approval get the closed note, not god', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim', 'pam']);
  f.opinion('jim', rec, 'Use Redis.');
  assert.ok(f.store.end(rec.id).ok);
  // Pam answers her opinion ask after the end, without the flags.
  f.reply('pam', { to: 'god', act: 'inform', subject: 'Re: meeting', body: 'Memcached.', in_reply_to: rec.asks.pam });
  // Jim writes in the meeting's conversation, no reply-to.
  f.reply('jim', { to: 'god', act: 'inform', subject: 'one more thing', body: 'Also: TTLs.', conversation: rec.conversation });
  assert.deepEqual(f.hive.inbox('god-1'), [], 'nothing reaches god');
  for (const id of ['pam', 'jim']) {
    const note = f.hive.inbox(id).find((m) => m.act === 'note');
    assert.ok(note, `${id} gets the closed note`);
    assert.match(note.body, /after its round closed/);
  }
  assert.deepEqual(f.store.get(rec.id).opinions.map((o) => o.member), ['jim']);
});

test("after approval god's reports in the meeting's thread and replies to his orders pass on", async (t) => {
  const f = await meetingFloor(t);
  const { rec, request } = toRecommending(f);
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'x', body: 'Go with Redis.', meeting: { id: rec.id, kind: 'recommendation' } });
  assert.ok(f.store.approve(rec.id).ok);
  const go = f.hive.inbox('god-1').find((m) => / — approved$/.test(m.subject));
  // God's report on the approved work: in reply to the go-ahead, same conversation (rule 11).
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'Done', body: 'Cards made.', in_reply_to: go.id, conversation: rec.conversation });
  assert.equal(f.log().filter((e) => e.kind === 'meeting-reply-refused' && e.from === 'god-1').length, 0, 'not refused');
  // God's order to Jim in the meeting's thread, and Jim's reply to it.
  f.reply('god-1', { to: 'jim', act: 'request', subject: 'Add Redis', body: 'Please add Redis.', conversation: rec.conversation });
  const order = f.hive.inbox('jim').find((m) => m.subject === 'Add Redis');
  assert.ok(order, 'the order reaches jim');
  f.reply('jim', { to: 'god', act: 'inform', subject: 'Re: Add Redis', body: 'Done.', in_reply_to: order.id, conversation: rec.conversation });
  assert.ok(f.hive.inbox('god-1').some((m) => m.subject === 'Re: Add Redis'), "jim's reply reaches god");
  // But a plain reply to his old recommendation request is answered with the closed note.
  f.reply('god-1', { to: 'human', act: 'inform', subject: 'late', body: 'Late answer.', in_reply_to: request });
  assert.ok(f.log().some((e) => e.kind === 'meeting-reply-refused' && e.from === 'god-1' && e.why === 'closed'));
});

// — archive (meeting groups spec, section 2): a flag on the record, never a delete; only an ended meeting —

test('archive an ended meeting: ok, archivedAt set and kept, list shows it archived', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim']);
  assert.ok(f.store.end(rec.id).ok);
  assert.equal(f.store.list()[0].archived, false, 'an ended meeting is not archived by itself');
  f.clock.now += 1000;
  f.emitted.length = 0;
  const r = f.store.archive(rec.id);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.meeting.archivedAt, f.clock.now);
  assert.equal(r.meeting.step, 'closed', 'the step stays');
  assert.equal(f.store.get(rec.id).archivedAt, f.clock.now);
  assert.equal(f.makeStore().get(rec.id).archivedAt, f.clock.now, 'saved to disk');
  assert.deepEqual(f.store.list().map((m) => [m.id, m.archived]), [[rec.id, true]]);
  assert.deepEqual(f.emitted, [rec.id], 'the renderer is told');
  assert.ok(fs.existsSync(path.join(f.dir, `${rec.id}.json`)), 'never a delete');
});

test('archive refuses an open meeting and changes nothing', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim', 'pam']);
  const before = fs.readFileSync(path.join(f.dir, `${rec.id}.json`), 'utf8');
  assert.deepEqual(f.store.archive(rec.id), { ok: false, error: 'open' });
  assert.equal(f.store.get(rec.id).archivedAt, undefined);
  assert.equal(f.store.list()[0].archived, false);
  assert.equal(fs.readFileSync(path.join(f.dir, `${rec.id}.json`), 'utf8'), before, 'the file is untouched');
  assert.deepEqual(f.store.archive('MT-NONE'), { ok: false, error: 'no such meeting' });
});

test('unarchive clears the flag', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim']);
  assert.ok(f.store.end(rec.id).ok);
  assert.ok(f.store.archive(rec.id).ok);
  const r = f.store.unarchive(rec.id);
  assert.equal(r.ok, true, r.error);
  assert.equal('archivedAt' in r.meeting, false);
  assert.equal('archivedAt' in f.makeStore().get(rec.id), false, 'cleared on disk');
  assert.equal(f.store.list()[0].archived, false);
  assert.deepEqual(f.store.unarchive('MT-NONE'), { ok: false, error: 'no such meeting' });
});

test('a record written before the archive flag lists as not archived and can be archived', async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim']);
  assert.ok(f.store.end(rec.id).ok);
  // An old record: no archivedAt (nor the later research fields).
  const file = path.join(f.dir, `${rec.id}.json`);
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of ['archivedAt', 'researchMs', 'followUps', 'askIds', 'godAskIds']) delete old[k];
  fs.writeFileSync(file, JSON.stringify(old), 'utf8');
  const store = f.makeStore();
  assert.deepEqual(store.list().map((m) => [m.id, m.archived]), [[rec.id, false]]);
  assert.equal(store.archive(rec.id).ok, true);
  assert.equal(store.list()[0].archived, true);
});

// — a new meeting in the same group (meeting groups spec, section 3): a series of meetings —

const M = loadTs('src/shared/meeting.ts');
const MM = loadTs('src/shared/meetingMail.ts');

/** An ended meeting (owner pressed End) on the floor's project, `roundMs` 10 minutes. */
function endedMeeting(f, memberIds = ['jim', 'pam', 'dwight'], extra = {}) {
  const r = f.store.start({ projectId: f.project.id, question: QUESTION, memberIds, roundMs: 10 * 60_000, ...extra });
  assert.ok(r.ok, r.error);
  assert.ok(f.store.end(r.meeting.id).ok);
  f.clock.now += 1000;
  return f.store.get(r.meeting.id);
}

test('start with followsId: same project, the series id, live members only, round and research copied', async (t) => {
  const f = await meetingFloor(t);
  const prev = endedMeeting(f, ['jim', 'pam', 'dwight'], { research: true, researchMs: 3 * 60_000 });
  assert.equal(prev.researchSkipped, 'no-secretary', 'research was asked for (no secretary on this floor)');
  f.hive.setArchived('pam', true);
  const r = f.store.start({ followsId: prev.id, question: 'And now the queue?' });
  assert.equal(r.ok, true, r.error);
  const rec = r.meeting;
  assert.notEqual(rec.id, prev.id);
  assert.equal(rec.projectId, prev.projectId);
  assert.equal(rec.projectName, prev.projectName);
  assert.equal(rec.seriesId, prev.id, 'an old record without seriesId is its own series');
  assert.equal(rec.question, 'And now the queue?');
  assert.deepEqual(rec.members.map((m) => m.id), ['jim', 'dwight'], 'pam was archived');
  assert.equal(rec.roundMs, 10 * 60_000);
  assert.equal(rec.researchMs, 3 * 60_000);
  assert.equal(rec.researchSkipped, 'no-secretary', 'research asked for again, as before');
  assert.equal(f.store.get(prev.id).step, 'closed', 'the previous meeting is untouched');
  // A third meeting follows the second: still the first one's series.
  assert.ok(f.store.end(rec.id).ok);
  const third = f.store.start({ followsId: rec.id, question: 'Third?', roundMs: 2 * 60_000, research: false });
  assert.equal(third.ok, true, third.error);
  assert.equal(third.meeting.seriesId, prev.id);
  assert.equal(third.meeting.roundMs, 2 * 60_000, 'a given round length wins');
  assert.equal(third.meeting.researchSkipped, 'off', 'a given research setting wins');
  const list = f.store.list();
  assert.deepEqual(list.map((m) => m.seriesId).sort(), [prev.id, prev.id, prev.id]);
  assert.equal(list.find((m) => m.id === prev.id).createdAt, prev.createdAt);
});

test('start with followsId: research off is copied as off', async (t) => {
  const f = await meetingFloor(t);
  const prev = endedMeeting(f, ['jim']);
  assert.equal(prev.researchSkipped, 'off');
  const r = f.store.start({ followsId: prev.id, question: 'Next?' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.meeting.researchSkipped, 'off');
});

test('start with followsId refuses: previous still open, another meeting open, no live members, no such meeting', async (t) => {
  const f = await meetingFloor(t);
  const running = f.start(['jim']);
  assert.deepEqual(f.store.start({ followsId: running.id, question: 'Next?' }), { ok: false, error: 'busy' }, 'a meeting is running');
  assert.ok(f.store.end(running.id).ok);
  const prev = f.store.get(running.id);
  const other = f.start(['pam']);
  assert.deepEqual(f.store.start({ followsId: prev.id, question: 'Next?' }), { ok: false, error: 'busy' }, 'the existing message');
  assert.ok(f.store.end(other.id).ok);
  f.hive.setArchived('jim', true);
  assert.deepEqual(f.store.start({ followsId: prev.id, question: 'Next?' }), { ok: false, error: 'need members', left: [{ id: 'jim', name: 'Jim', why: 'archived' }] });
  f.hive.setArchived('jim', false);
  assert.deepEqual(f.store.start({ followsId: 'MT-NONE', question: 'Next?' }), { ok: false, error: 'no such meeting' });
  assert.deepEqual(f.store.start({ followsId: prev.id, question: '  ' }), { ok: false, error: 'need question' });
  assert.equal(f.store.open(), null, 'nothing started');
});

test('followContext: the previous question and its decision, one line, cut to FOLLOW_CONTEXT_MAX', () => {
  assert.equal(M.FOLLOW_CONTEXT_MAX, 600);
  const base = M.newMeeting({
    id: 'MT-AAAA', projectId: 'p', projectName: 'P', question: 'Cache?', members: [{ id: 'jim', name: 'Jim', engine: 'claude' }],
    roundMs: ROUND, now: 1000, conversation: 'meeting-MT-AAAA'
  });
  const ended = M.endMeeting(base, 2000);
  assert.equal(M.followContext(ended), 'Previous meeting: "Cache?". Decision: ended.');
  const approved = {
    ...base, step: 'approved', outcome: { kind: 'approved', at: 3000 },
    recommendations: [{ text: 'Old idea', at: 2000, replaced: true }, { text: 'Use Redis\nwith a TTL.', at: 2500 }]
  };
  assert.equal(M.followContext(approved), 'Previous meeting: "Cache?". Decision: Use Redis with a TTL.');
  const long = M.followContext({ ...approved, question: 'q'.repeat(2000) });
  assert.ok(long.length <= M.FOLLOW_CONTEXT_MAX, `${long.length}`);
  assert.ok(long.startsWith('Previous meeting: "qqq'));
  assert.equal(M.followContext({ ...base, step: 'closed', outcome: { kind: 'no-opinions', at: 2 } }), 'Previous meeting: "Cache?". Decision: no-opinions.');
});

test("followContext: an opinion the owner picked is the decision, with its author's name, the whole line cut to 600", () => {
  const members = [{ id: 'jim', name: 'Jim', engine: 'claude' }, { id: 'pam', name: 'Pam', engine: 'codex' }];
  const base = M.newMeeting({
    id: 'MT-AAAA', projectId: 'p', projectName: 'P', question: 'Cache?', members, roundMs: ROUND, now: 1000, conversation: 'meeting-MT-AAAA'
  });
  const picked = {
    ...base, step: 'approved', outcome: { kind: 'picked', at: 3000, opinion: 2 },
    opinions: [{ n: 1, member: 'jim', text: 'Use Redis.', at: 1100 }, { n: 2, member: 'pam', text: 'Keep it\nin memory.', at: 1200 }]
  };
  assert.equal(M.followContext(picked), `Previous meeting: "Cache?". Decision: Pam's opinion: Keep it in memory.`);
  const long = M.followContext({ ...picked, opinions: [picked.opinions[0], { ...picked.opinions[1], text: 'x'.repeat(3000) }] });
  assert.equal(long.length, M.FOLLOW_CONTEXT_MAX);
  assert.ok(long.startsWith(`Previous meeting: "Cache?". Decision: Pam's opinion: xxx`));
  assert.ok(long.endsWith('…'));
});

test('start with followsId naming an older meeting of a series follows its newest (context from it); refused while that one is open', async (t) => {
  const f = await meetingFloor(t);
  const first = endedMeeting(f, ['jim', 'pam']);
  const second = f.store.start({ followsId: first.id, question: 'Second question?' });
  assert.ok(second.ok, second.error);
  // The series' newest meeting is open: a meeting is running.
  assert.deepEqual(f.store.start({ followsId: first.id, question: 'Third?' }), { ok: false, error: 'busy' });
  assert.ok(f.store.end(second.meeting.id).ok);
  f.clock.now += 1000;
  const third = f.store.start({ followsId: first.id, question: 'Third?' });
  assert.equal(third.ok, true, third.error);
  assert.equal(third.meeting.seriesId, first.id);
  assert.equal(third.meeting.context, M.followContext(f.store.get(second.meeting.id)), 'the context comes from the second meeting');
  assert.match(third.meeting.context, /^Previous meeting: "Second question\?"/);
});

test("the first ask to each member of a following meeting carries the previous meeting's context line", async (t) => {
  const f = await meetingFloor(t);
  const prev = endedMeeting(f, ['jim', 'pam']);
  const line = M.followContext(prev);
  const r = f.store.start({ followsId: prev.id, question: 'Next?' });
  assert.equal(r.ok, true, r.error);
  for (const id of ['jim', 'pam']) {
    const asks = f.hive.inbox(id).filter((m) => m.conversation === r.meeting.conversation);
    assert.equal(asks.length, 1, id);
    assert.ok(asks[0].body.includes(line), `${id}: ${asks[0].body}`);
  }
  // A meeting that follows nothing carries no such line.
  assert.equal(prev.context, undefined);
  assert.ok(!MM.opinionAsk(prev, prev.members[0]).body.includes('Previous meeting:'));
  assert.equal(r.meeting.context, line, 'kept on the record, so an ask sent after research carries it too');
});

test('archive and unarchive act on the whole series; records already so are not rewritten', async (t) => {
  const f = await meetingFloor(t);
  const a = endedMeeting(f, ['jim']);
  const b = f.store.start({ followsId: a.id, question: 'Second?' });
  assert.ok(b.ok, b.error);
  // The series' newest is open: the group is open, so archiving any of it is refused.
  assert.deepEqual(f.store.archive(a.id), { ok: false, error: 'open' });
  assert.equal(f.store.get(a.id).archivedAt, undefined);
  assert.ok(f.store.end(b.meeting.id).ok);
  const lone = endedMeeting(f, ['dwight']);
  f.emitted.length = 0;
  const r = f.store.archive(a.id);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.meeting.id, a.id);
  assert.equal(f.store.get(a.id).archivedAt, f.clock.now);
  assert.equal(f.store.get(b.meeting.id).archivedAt, f.clock.now, 'the whole series');
  assert.equal(f.store.get(lone.id).archivedAt, undefined, 'another series is untouched');
  assert.deepEqual([...f.emitted].sort(), [a.id, b.meeting.id].sort());
  // Again: nothing to do, nothing rewritten, nothing emitted.
  const fileB = path.join(f.dir, `${b.meeting.id}.json`);
  const before = fs.readFileSync(fileB, 'utf8');
  f.clock.now += 1000;
  f.emitted.length = 0;
  assert.equal(f.store.archive(b.meeting.id).ok, true);
  assert.equal(fs.readFileSync(fileB, 'utf8'), before);
  assert.deepEqual(f.emitted, []);
  // Unarchive from the newest clears the series.
  assert.equal(f.store.unarchive(b.meeting.id).ok, true);
  assert.equal('archivedAt' in f.store.get(a.id), false);
  assert.equal('archivedAt' in f.makeStore().get(b.meeting.id), false, 'cleared on disk');
  f.emitted.length = 0;
  assert.equal(f.store.unarchive(a.id).ok, true);
  assert.deepEqual(f.emitted, [], 'already unarchived: no emit');
});

test('starting a new meeting in an archived series brings the whole series back', async (t) => {
  const f = await meetingFloor(t);
  const a = endedMeeting(f, ['jim']);
  const b = f.store.start({ followsId: a.id, question: 'Second?' });
  assert.ok(b.ok, b.error);
  assert.ok(f.store.end(b.meeting.id).ok);
  assert.ok(f.store.archive(a.id).ok);
  const c = f.store.start({ followsId: b.meeting.id, question: 'Third?' });
  assert.equal(c.ok, true, c.error);
  for (const id of [a.id, b.meeting.id, c.meeting.id]) assert.equal(f.store.get(id).archivedAt, undefined, id);
  assert.ok(f.store.list().every((m) => !m.archived));
});

test('a record written before the series field is its own series and lists with its own id', async (t) => {
  const f = await meetingFloor(t);
  const rec = endedMeeting(f, ['jim']);
  const file = path.join(f.dir, `${rec.id}.json`);
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete old.seriesId;
  fs.writeFileSync(file, JSON.stringify(old), 'utf8');
  const store = f.makeStore();
  assert.deepEqual(store.list().map((m) => [m.id, m.seriesId]), [[rec.id, rec.id]]);
  // A broken series id is dropped on reading.
  fs.writeFileSync(file, JSON.stringify({ ...old, seriesId: '../x' }), 'utf8');
  assert.equal(f.makeStore().get(rec.id).seriesId, undefined);
});

// — the final fix wave: research of a pre-research record, outcome on the summary, a series kept whole in the list —

test('start with followsId: a record from before the research step follows with research off; one ended in its research step, on', async (t) => {
  const f = await meetingFloor(t);
  const old = endedMeeting(f, ['jim']);
  const searching = endedMeeting(f, ['pam']);
  // Written before the research step: no researchSkipped, no paper, no research line in the log.
  const rewrite = (rec, edit) => {
    const file = path.join(f.dir, `${rec.id}.json`);
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    edit(r);
    fs.writeFileSync(file, JSON.stringify(r), 'utf8');
  };
  rewrite(old, (r) => { for (const k of ['researchSkipped', 'research', 'researchMs', 'followUps']) delete r[k]; });
  // Ended while the secretary was still searching: research was asked for, the log says so, no reason is kept.
  rewrite(searching, (r) => { delete r.researchSkipped; r.log.push({ at: r.createdAt, what: 'research requested' }); });
  const store = f.makeStore();
  const a = store.start({ followsId: old.id, question: 'Next?' });
  assert.equal(a.ok, true, a.error);
  assert.equal(a.meeting.researchSkipped, 'off', 'no research then, none now');
  assert.ok(store.end(a.meeting.id).ok);
  const b = store.start({ followsId: searching.id, question: 'Next?' });
  assert.equal(b.ok, true, b.error);
  assert.equal(b.meeting.researchSkipped, 'no-secretary', 'research asked for again (no secretary on this floor)');
});

test("list carries each meeting's outcome; a picked opinion names its author", async (t) => {
  const f = await meetingFloor(t);
  const rec = f.start(['jim', 'pam']);
  f.opinion('pam', rec, 'Use Redis.');
  f.fire(); // one opinion: no votes, straight to god
  f.fire();
  f.fire(); // god silent twice: the choice is the owner's
  assert.equal(f.store.get(rec.id).godSilent, true);
  assert.ok(f.store.pickOpinion(rec.id, 1).ok);
  const ended = endedMeeting(f, ['dwight']);
  const open = f.start(['jim']);
  const byId = new Map(f.store.list().map((m) => [m.id, m]));
  assert.deepEqual(byId.get(rec.id).outcome, { kind: 'picked', name: 'Pam' });
  assert.deepEqual(byId.get(ended.id).outcome, { kind: 'ended' });
  assert.equal(byId.get(open.id).outcome, undefined, 'an open meeting has none');
});

test('list keeps a whole series while any of its meetings is inside the 30-day window, so its first meeting stays «اجتماع ١»', async (t) => {
  const f = await meetingFloor(t);
  const lone = endedMeeting(f, ['dwight']);
  const first = endedMeeting(f, ['jim']);
  f.clock.now += (M.MEETING_LIST_DAYS + 1) * 24 * 60 * 60_000;
  const next = f.store.start({ followsId: first.id, question: 'A month later?' });
  assert.ok(next.ok, next.error);
  assert.ok(f.store.end(next.meeting.id).ok);
  const ids = f.store.list().map((m) => m.id);
  assert.ok(ids.includes(next.meeting.id));
  assert.ok(ids.includes(first.id), 'the old first meeting of a series still in the window stays');
  assert.ok(!ids.includes(lone.id), 'an old meeting on its own still falls out');
});
