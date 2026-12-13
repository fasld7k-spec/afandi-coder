'use strict';

// The opinion meeting's group view model
// (src/renderer/src/views/chat/meetingViewModel.ts): the status word, the poll
// rows, who the open round waits for, the owner's vote toggle, the order of
// the groups and the avatar faces.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const m = loadTs('src/renderer/src/views/chat/meetingViewModel.ts');
const M = loadTs('src/shared/meeting.ts');

const T0 = 1_765_000_000_000;
const MEMBERS = [
  { id: 'coder-1', name: 'Jim', engine: 'claude' },
  { id: 'coder-2', name: 'Pam', engine: 'codex' },
  { id: 'coder-3', name: 'Dwight', engine: 'gemini' },
  { id: 'coder-4', name: 'Kevin', engine: 'claude' }
];

function fresh(members = MEMBERS) {
  return M.newMeeting({
    id: 'MT-4KQ2', projectId: 'p-1', projectName: 'Paper', question: 'Cache the board?',
    members, roundMs: M.MEETING_ROUND_MS, now: T0, conversation: 'meeting-MT-4KQ2'
  });
}

function ok(r) {
  assert.ok(r && r.rec, `expected a record, got ${JSON.stringify(r && r.error)}`);
  return r.rec;
}

/** Opinions 1 (Jim), 2 (Pam), 3 (Dwight); Kevin gave none. Then the votes step. */
function inVotes() {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'Cache in memory.', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Cache on disk.', T0 + 2));
  rec = ok(M.acceptOpinion(rec, 'coder-3', 'Do not cache.', T0 + 3));
  return M.advance(rec, T0 + 10);
}

const summary = (over) => ({
  id: 'MT-AAAA', question: 'q', projectId: 'p-1', projectName: 'Paper', step: 'opinions', deadline: null,
  members: MEMBERS, answered: 0, expected: 0, latestAt: T0, unread: 0, godSilent: false, archived: false,
  seriesId: over.id ?? 'MT-AAAA', createdAt: T0, ...over
});

test('groupStatus maps each step', () => {
  const s = (step, over = {}) => m.groupStatus({ step, godSilent: false, answered: 2, expected: 4, ...over });
  assert.deepEqual(s('opinions'), { key: 'opinions', answered: 2, expected: 4 });
  assert.deepEqual(s('votes', { answered: 1, expected: 3 }), { key: 'votes', answered: 1, expected: 3 });
  assert.deepEqual(s('recommending'), { key: 'recommending' });
  assert.deepEqual(s('awaiting-owner'), { key: 'awaiting' });
  assert.deepEqual(s('awaiting-owner', { godSilent: true }), { key: 'godSilent' });
  assert.deepEqual(s('approved'), { key: 'approved' });
  assert.deepEqual(s('closed'), { key: 'ended' });
  // the flag left over after the owner ended the meeting does not hide «انتهى»
  assert.deepEqual(s('closed', { godSilent: true }), { key: 'ended' });
  const keys = new Set(['opinions', 'votes', 'recommending', 'awaiting-owner', 'approved', 'closed']
    .flatMap((step) => [s(step).key, s(step, { godSilent: true }).key]));
  assert.deepEqual([...keys].sort(), ['approved', 'awaiting', 'ended', 'godSilent', 'opinions', 'recommending', 'votes']);
});

test("pollRows carries tally and the owner's picks", () => {
  let rec = inVotes();
  rec = ok(M.acceptVotes(rec, 'coder-1', [2, 3], 'disk is safe', T0 + 11));
  rec = ok(M.acceptVotes(rec, 'coder-3', [2], undefined, T0 + 12));
  rec = M.setOwnerVotes(rec, [3], T0 + 13);
  const rows = m.pollRows(rec);
  assert.deepEqual(rows, [
    { n: 1, member: 'coder-1', text: 'Cache in memory.', at: T0 + 1, count: 0, voters: [], owner: false, mine: false },
    { n: 2, member: 'coder-2', text: 'Cache on disk.', at: T0 + 2, count: 2, voters: ['coder-1', 'coder-3'], owner: false, mine: false },
    { n: 3, member: 'coder-3', text: 'Do not cache.', at: T0 + 3, count: 1, voters: ['coder-1'], owner: true, mine: true }
  ]);
  // the same count as the shared tally, never one of its own
  assert.deepEqual(rows.map((r) => [r.n, r.count, r.voters]), M.tally(rec).map((t) => [t.n, t.count, t.voters]));
  // in number order even when the opinions are stored out of order
  const shuffled = { ...rec, opinions: [...rec.opinions].reverse() };
  assert.deepEqual(m.pollRows(shuffled).map((r) => r.n), [1, 2, 3]);
  assert.deepEqual(m.pollRows(fresh()), []);
});

test('pendingMembers lists who has not answered in the open round and nobody after it', () => {
  let rec = fresh();
  assert.deepEqual(m.pendingMembers(rec), ['coder-1', 'coder-2', 'coder-3', 'coder-4']);
  rec = ok(M.acceptOpinion(rec, 'coder-3', 'x', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'y', T0 + 2));
  assert.deepEqual(m.pendingMembers(rec), ['coder-2', 'coder-4']);

  // votes: only those who gave an opinion are waited for (Kevin gave none)
  rec = inVotes();
  assert.deepEqual(m.pendingMembers(rec), ['coder-1', 'coder-2', 'coder-3']);
  rec = ok(M.acceptVotes(rec, 'coder-2', [], undefined, T0 + 11));
  assert.deepEqual(m.pendingMembers(rec), ['coder-1', 'coder-3']);

  // after the votes: nobody
  rec = M.advance(rec, T0 + 20);
  assert.equal(rec.step, 'recommending');
  assert.deepEqual(m.pendingMembers(rec), []);
  rec = ok(M.acceptRecommendation(rec, 'Do it.', T0 + 21));
  assert.deepEqual(m.pendingMembers(rec), []);
  assert.deepEqual(m.pendingMembers(M.endMeeting(fresh(), T0 + 5)), []);
});

test("the owner's vote shows on the opinions from the opinions round", () => {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'Cache in memory.', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Cache on disk.', T0 + 2));
  assert.equal(rec.step, 'opinions');
  assert.equal(M.ownerMayVote(rec), true, 'the toggle is offered while opinions show');
  rec = M.setOwnerVotes(rec, m.ownerToggle(rec.ownerVotes, 2), T0 + 3);
  assert.deepEqual(m.pollRows(rec).map((r) => [r.n, r.owner, r.count]), [[1, false, 0], [2, true, 0]]);
  assert.equal(M.ownerMayVote(M.endMeeting(rec, T0 + 4)), false, 'not after the end');
});

test('silentRounds marks who never answered a round once it closed', () => {
  // Opinions round still open: nobody is marked (they are «لسه»).
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'One.', T0 + 1));
  assert.deepEqual(m.silentRounds(rec), []);
  // Closed with Kevin silent: he is marked at the round's close.
  rec = inVotes();
  assert.deepEqual(m.silentRounds(rec), [{ round: 'opinions', at: T0 + 10, ids: ['coder-4'] }]);
  // Votes closed with Pam silent (Kevin never was a voter).
  rec = ok(M.acceptVotes(rec, 'coder-1', [2], undefined, T0 + 11));
  rec = ok(M.acceptVotes(rec, 'coder-3', [], undefined, T0 + 12));
  assert.equal(m.silentRounds(rec).length, 1, 'the open votes round marks nobody yet');
  rec = M.advance(rec, T0 + 20);
  assert.deepEqual(m.silentRounds(rec), [
    { round: 'opinions', at: T0 + 10, ids: ['coder-4'] },
    { round: 'votes', at: T0 + 20, ids: ['coder-2'] }
  ]);
  // Everyone answered: nothing to mark.
  let all = fresh(MEMBERS.slice(0, 2));
  all = ok(M.acceptOpinion(all, 'coder-1', 'One.', T0 + 1));
  all = ok(M.acceptOpinion(all, 'coder-2', 'Two.', T0 + 2));
  assert.deepEqual(m.silentRounds(M.advance(all, T0 + 3)), []);
  // Ended during the opinions round: the silent ones are marked at the end.
  assert.deepEqual(m.silentRounds(M.endMeeting(fresh(MEMBERS.slice(0, 2)), T0 + 5)), [{ round: 'opinions', at: T0 + 5, ids: ['coder-1', 'coder-2'] }]);
});

test('silentRounds marks nobody when the meeting ended in its research step (no opinions round ran)', () => {
  const rec = M.endMeeting(M.newMeeting({
    id: 'MT-4KQ2', projectId: 'p-1', projectName: 'Paper', question: 'Cache the board?',
    members: MEMBERS, roundMs: M.MEETING_ROUND_MS, now: T0, conversation: 'meeting-MT-4KQ2', research: true
  }), T0 + 5);
  assert.deepEqual(m.silentRounds(rec), []);
  assert.equal(m.opinionsClosedAt(rec), undefined);
  assert.deepEqual(m.followUpView(rec), { show: false, items: [] });
  // the marker is no step change: no event, so no unread
  assert.deepEqual(M.meetingEvents(rec).map((e) => e.kind), ['step']);
});

test('ownerToggle adds and removes and stays sorted', () => {
  assert.deepEqual(m.ownerToggle([], 2), [2]);
  assert.deepEqual(m.ownerToggle([1, 3], 2), [1, 2, 3]);
  assert.deepEqual(m.ownerToggle([3, 1], 2), [1, 2, 3]);
  assert.deepEqual(m.ownerToggle([1, 2, 3], 2), [1, 3]);
  assert.deepEqual(m.ownerToggle([2], 2), []);
  assert.deepEqual(m.ownerToggle([2, 2, 1], 3), [1, 2, 3]);
  const before = [3, 1];
  m.ownerToggle(before, 2);
  assert.deepEqual(before, [3, 1], 'the input is not touched');
});

test('orderGroups puts the open meeting first', () => {
  const old = summary({ id: 'MT-OLD1', step: 'approved', latestAt: T0 + 300 });
  const ended = summary({ id: 'MT-END1', step: 'closed', latestAt: T0 + 100 });
  const open = summary({ id: 'MT-OPEN', step: 'votes', latestAt: T0 + 50 });
  const newest = summary({ id: 'MT-NEW1', step: 'closed', latestAt: T0 + 500 });
  const list = [old, ended, open, newest];
  assert.deepEqual(m.orderGroups(list).map((s) => s.id), ['MT-OPEN', 'MT-NEW1', 'MT-OLD1', 'MT-END1']);
  assert.deepEqual(list.map((s) => s.id), ['MT-OLD1', 'MT-END1', 'MT-OPEN', 'MT-NEW1'], 'the input is not touched');
  // an owner-held meeting is open too
  const held = summary({ id: 'MT-HELD', step: 'awaiting-owner', latestAt: T0 });
  assert.equal(m.orderGroups([newest, held])[0].id, 'MT-HELD');
  assert.deepEqual(m.orderGroups([]), []);
});

test('contactSlots puts the open meeting first and the ended ones among the agents by time', () => {
  const rows = [{ id: 'a', lastAt: T0 + 400 }, { id: 'b', lastAt: T0 + 200 }, { id: 'c', lastAt: 0 }];
  const open = summary({ id: 'MT-OPEN', step: 'votes', latestAt: T0 + 50 });
  const newest = summary({ id: 'MT-NEW1', step: 'closed', latestAt: T0 + 500 });
  const middle = summary({ id: 'MT-MID1', step: 'approved', latestAt: T0 + 300 });
  const tie = summary({ id: 'MT-TIE1', step: 'closed', latestAt: T0 + 200 });
  const slots = m.contactSlots(rows, [tie, middle, open, newest]);
  assert.deepEqual(slots.map((s) => (s.kind === 'agent' ? s.row.id : s.group.id)), ['MT-OPEN', 'MT-NEW1', 'a', 'MT-MID1', 'b', 'MT-TIE1', 'c']);
  assert.deepEqual(m.contactSlots(rows, []).map((s) => s.row.id), ['a', 'b', 'c'], 'agents keep their order');
  assert.deepEqual(m.contactSlots([], [newest, open]).map((s) => s.group.id), ['MT-OPEN', 'MT-NEW1']);
});

test('contactSlots leaves archived groups out; archivedGroups lists only them, newest first', () => {
  const rows = [{ id: 'a', lastAt: T0 + 400 }];
  const kept = summary({ id: 'MT-KEPT', step: 'closed', latestAt: T0 + 100 });
  const oldArch = summary({ id: 'MT-ARC1', step: 'approved', latestAt: T0 + 200, archived: true });
  const newArch = summary({ id: 'MT-ARC2', step: 'closed', latestAt: T0 + 900, archived: true });
  const list = [oldArch, kept, newArch];
  const slots = m.contactSlots(rows, list);
  assert.deepEqual(slots.map((s) => (s.kind === 'agent' ? s.row.id : s.group.id)), ['a', 'MT-KEPT']);
  assert.deepEqual(m.archivedGroups(list).map((g) => g.id), ['MT-ARC2', 'MT-ARC1']);
  assert.deepEqual(list.map((g) => g.id), ['MT-ARC1', 'MT-KEPT', 'MT-ARC2'], 'the input is not touched');
  assert.deepEqual(m.archivedGroups([kept]), []);
  assert.deepEqual(m.archivedGroups([]), []);
});

// — a series of meetings in one group (meeting groups spec, section 3) —

test('seriesHeads: one row per series (its newest meeting), unread summed, latest activity of the series', () => {
  const a1 = summary({ id: 'MT-A001', seriesId: 'MT-A001', step: 'closed', createdAt: T0, latestAt: T0 + 100, unread: 2, question: 'first' });
  const a2 = summary({ id: 'MT-A002', seriesId: 'MT-A001', step: 'approved', createdAt: T0 + 200, latestAt: T0 + 300, unread: 1, question: 'second' });
  const a3 = summary({ id: 'MT-A003', seriesId: 'MT-A001', step: 'opinions', createdAt: T0 + 400, latestAt: T0 + 400, unread: 0, question: 'third' });
  const lone = summary({ id: 'MT-B001', step: 'closed', createdAt: T0 + 50, latestAt: T0 + 60, unread: 4 });
  // An old summary without the field is its own series.
  const old = { ...summary({ id: 'MT-C001', step: 'closed', unread: 1 }) };
  delete old.seriesId;
  const list = [a2, lone, a1, a3, old];
  const heads = m.seriesHeads(list);
  assert.deepEqual(heads.map((h) => h.id).sort(), ['MT-A003', 'MT-B001', 'MT-C001']);
  const a = heads.find((h) => h.id === 'MT-A003');
  assert.equal(a.question, 'third', 'the newest meeting stands for the series');
  assert.equal(a.step, 'opinions');
  assert.equal(a.unread, 3, 'unread summed over the series');
  assert.equal(heads.find((h) => h.id === 'MT-B001').unread, 4);
  assert.deepEqual(list.map((g) => g.id), ['MT-A002', 'MT-B001', 'MT-A001', 'MT-A003', 'MT-C001'], 'the input is not touched');
  assert.equal(a2.unread, 1, 'nor its rows');
  assert.deepEqual(m.seriesHeads([]), []);
});

test('seriesHeads with contactSlots: an archived series is hidden, once, and listed once by archivedGroups', () => {
  const rows = [{ id: 'a', lastAt: T0 + 400 }];
  const x1 = summary({ id: 'MT-X001', seriesId: 'MT-X001', step: 'closed', createdAt: T0, latestAt: T0 + 10, archived: true });
  const x2 = summary({ id: 'MT-X002', seriesId: 'MT-X001', step: 'closed', createdAt: T0 + 20, latestAt: T0 + 30, archived: true });
  const y1 = summary({ id: 'MT-Y001', seriesId: 'MT-Y001', step: 'closed', createdAt: T0, latestAt: T0 + 10 });
  const y2 = summary({ id: 'MT-Y002', seriesId: 'MT-Y001', step: 'approved', createdAt: T0 + 20, latestAt: T0 + 30 });
  const heads = m.seriesHeads([x1, x2, y1, y2]);
  const slots = m.contactSlots(rows, heads);
  assert.deepEqual(slots.map((s) => (s.kind === 'agent' ? s.row.id : s.group.id)), ['a', 'MT-Y002']);
  assert.deepEqual(m.archivedGroups(heads).map((g) => g.id), ['MT-X002']);
});

test('seriesOf: every meeting of the series a meeting is in, oldest first', () => {
  const a1 = summary({ id: 'MT-A001', seriesId: 'MT-A001', createdAt: T0 });
  const a2 = summary({ id: 'MT-A002', seriesId: 'MT-A001', createdAt: T0 + 200 });
  const a3 = summary({ id: 'MT-A003', seriesId: 'MT-A001', createdAt: T0 + 400 });
  const b = summary({ id: 'MT-B001', seriesId: 'MT-B001', createdAt: T0 + 100 });
  const list = [a3, b, a1, a2];
  assert.deepEqual(m.seriesOf(list, 'MT-A002').map((g) => g.id), ['MT-A001', 'MT-A002', 'MT-A003']);
  assert.deepEqual(m.seriesOf(list, 'MT-A003').map((g) => g.id), ['MT-A001', 'MT-A002', 'MT-A003']);
  assert.deepEqual(m.seriesOf(list, 'MT-B001').map((g) => g.id), ['MT-B001']);
  assert.deepEqual(m.seriesOf(list, 'MT-NONE'), []);
});

test('groupAvatarIds takes three', () => {
  assert.deepEqual(m.groupAvatarIds({ members: MEMBERS }), ['coder-1', 'coder-2', 'coder-3']);
  assert.deepEqual(m.groupAvatarIds({ members: MEMBERS.slice(0, 2) }), ['coder-1', 'coder-2']);
  assert.deepEqual(m.groupAvatarIds({ members: [] }), []);
});

// — the secretary's research step and follow-up questions (secretary plan, Task 7) —

const PAPER = '# Research: Cache the board?\n## What was found\n- Redis 8 is out [1]\n## Sources\n1. Redis blog — https://redis.io/blog — 2026-12-11';

function withResearch() {
  return M.newMeeting({
    id: 'MT-4KQ2', projectId: 'p-1', projectName: 'Paper', question: 'Cache the board?',
    members: MEMBERS, roundMs: M.MEETING_ROUND_MS, now: T0, conversation: 'meeting-MT-4KQ2', research: true, researchMs: M.MEETING_RESEARCH_MS
  });
}

test('groupStatus: the research step has its own word, never the opinions count', () => {
  assert.deepEqual(m.groupStatus({ step: 'research', godSilent: false, answered: 0, expected: 4 }), { key: 'research' });
  assert.deepEqual(m.groupStatus({ step: 'research', godSilent: true, answered: 2, expected: 4 }), { key: 'research' });
});

test('followUpView stays hidden while the research step or the opinions round is open, then lists every question', () => {
  let rec = ok(M.acceptResearch(withResearch(), PAPER, T0 + 1));
  assert.equal(rec.step, 'opinions');
  const r1 = M.acceptFollowUp(rec, 'coder-1', 'Which Redis version is current?', T0 + 2);
  rec = r1.rec;
  const r2 = M.acceptFollowUp(rec, 'coder-2', 'Is disk caching safe on Windows?', T0 + 3);
  rec = r2.rec;
  rec = M.answerFollowUp(rec, 1, 'Redis 8.2 [1]', T0 + 4);
  // blind while opinions are written: nothing about them leaks, not even the count
  assert.deepEqual(m.followUpView(rec), { show: false, items: [] });
  assert.deepEqual(m.followUpView(withResearch()), { show: false, items: [] }, 'and in the research step');
  rec = M.answerFollowUp(rec, 2, null, T0 + 5); // the run failed
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'Cache in memory.', T0 + 6));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Cache on disk.', T0 + 7));
  rec = M.advance(rec, T0 + 8);
  assert.equal(rec.step, 'votes');
  assert.deepEqual(m.followUpView(rec), {
    show: true,
    items: [
      { q: 1, member: 'coder-1', text: 'Which Redis version is current?', answer: 'Redis 8.2 [1]' },
      { q: 2, member: 'coder-2', text: 'Is disk caching safe on Windows?', failed: true }
    ]
  });
  // no questions: nothing to show
  const none = M.advance(ok(M.acceptOpinion(ok(M.acceptResearch(withResearch(), PAPER, T0 + 1)), 'coder-1', 'x', T0 + 2)), T0 + 3);
  assert.deepEqual(m.followUpView(none), { show: false, items: [] });
  // a record written before follow-ups existed
  const old = { ...inVotes() };
  delete old.followUps;
  assert.deepEqual(m.followUpView(old), { show: false, items: [] });
});

test('researchLine: waiting, the paper with its marks, or why there is none', () => {
  const waiting = withResearch();
  assert.deepEqual(m.researchLine(waiting), { kind: 'waiting' });
  assert.deepEqual(m.researchLine(ok(M.acceptResearch(waiting, PAPER, T0 + 1))), { kind: 'paper', late: false, noSources: false });
  assert.deepEqual(m.researchLine(ok(M.acceptResearch(waiting, 'Redis 8 is out.', T0 + 1))), { kind: 'paper', late: false, noSources: true });
  const ranOut = M.advance(waiting, T0 + M.MEETING_RESEARCH_MS);
  assert.deepEqual(m.researchLine(ranOut), { kind: 'skipped', why: 'deadline' });
  // a first paper after the step closed is shown, marked late
  assert.deepEqual(m.researchLine(ok(M.acceptResearch(ranOut, PAPER, T0 + M.MEETING_RESEARCH_MS + 1))), { kind: 'paper', late: true, noSources: false });
  assert.deepEqual(m.researchLine(M.skipResearch(waiting, 'owner', T0 + 1)), { kind: 'skipped', why: 'owner' });
  assert.deepEqual(m.researchLine({ ...fresh(), researchSkipped: 'off' }), { kind: 'skipped', why: 'off' });
  assert.deepEqual(m.researchLine({ ...fresh(), researchSkipped: 'no-secretary' }), { kind: 'skipped', why: 'no-secretary' });
  // a meeting from before the research step existed says nothing about it
  assert.equal(m.researchLine(fresh()), null);
});

test('the sheet switch: on by default, off by default under savings, disabled with no live secretary', () => {
  const staff = [{ id: 'god', isGod: true }, { id: 'coder-1' }];
  assert.equal(m.hasLiveSecretary(staff), false);
  assert.equal(m.hasLiveSecretary([...staff, { id: 'secretary', isSecretary: true, archived: true }]), false, 'an archived one does not count');
  assert.equal(m.hasLiveSecretary([...staff, { id: 'secretary', isSecretary: true }]), true);
  // The hire card also counts one waiting on the floor to be restored (not one archived, not a plain agent).
  assert.equal(m.hasLiveSecretary(staff, [{ id: 'secretary', isSecretary: true }]), true, 'a restorable secretary counts');
  assert.equal(m.hasLiveSecretary(staff, [{ id: 'secretary', isSecretary: true, archived: true }]), false);
  assert.equal(m.hasLiveSecretary(staff, [{ id: 'coder-9' }]), false);
  assert.equal(m.hasLiveSecretary(staff, []), false);
  assert.deepEqual(m.researchSwitch({ hasSecretary: true }), { on: true, disabled: false });
  assert.deepEqual(m.researchSwitch({ hasSecretary: true, savingsMode: 'off' }), { on: true, disabled: false });
  assert.deepEqual(m.researchSwitch({ hasSecretary: true, savingsMode: 'save' }), { on: false, disabled: false });
  assert.deepEqual(m.researchSwitch({ hasSecretary: true, savingsMode: 'super' }), { on: false, disabled: false });
  assert.deepEqual(m.researchSwitch({ hasSecretary: true, savingsMode: 'save', chosen: true }), { on: true, disabled: false }, 'the owner may turn it on');
  assert.deepEqual(m.researchSwitch({ hasSecretary: true, chosen: false }), { on: false, disabled: false });
  assert.deepEqual(m.researchSwitch({ hasSecretary: false, chosen: true }), { on: false, disabled: true }, 'never on without a secretary');
});

test("every locale has the series words («اجتماع جديد هنا», the folded meeting line, no members)", () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(__dirname, '..', 'src/renderer/src/i18n/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  const keys = ['newHere', 'question', 'start', 'cancel', 'folded', 'noMembers'];
  for (const f of files) {
    const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).chat?.group?.series ?? {};
    for (const k of keys) {
      assert.equal(typeof s[k], 'string', `${f}: chat.group.series.${k}`);
      assert.ok(s[k].trim(), `${f}: chat.group.series.${k} is empty`);
    }
    for (const v of ['{{n}}', '{{question}}', '{{outcome}}']) assert.ok(s.folded.includes(v), `${f}: folded has ${v}`);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8')).chat.group.series;
  assert.equal(ar.newHere, 'اجتماع جديد هنا');
  assert.equal(ar.noMembers, 'مفيش أعضاء متاحين');
  for (const k of keys) assert.doesNotMatch(ar[k], /[ً-ْ]/, `ar: chat.group.series.${k} has no tashkeel`);
});

test('pastOutcome: an earlier meeting folds to how it ended; a picked opinion names its author, never «انتهى»', () => {
  const past = (over) => m.pastOutcome(summary({ step: 'approved', ...over }));
  assert.deepEqual(past({ outcome: { kind: 'picked', name: 'Pam' } }), { key: 'chat.group.outcome.pickedBy', name: 'Pam' });
  assert.deepEqual(past({ outcome: { kind: 'approved' } }), { key: 'chat.group.outcome.approved' });
  assert.deepEqual(past({ step: 'closed', outcome: { kind: 'ended' } }), { key: 'chat.group.outcome.ended' });
  assert.deepEqual(past({ step: 'closed', outcome: { kind: 'no-opinions' } }), { key: 'chat.group.outcome.noOpinions' });
  // No outcome (or a picked one whose opinion is gone): the status word, as before.
  assert.equal(past({}), null);
  assert.equal(past({ outcome: { kind: 'picked' } }), null);
});

test('followResearch: a new meeting in the group asks for no research under savings mode, nor before the mode is known', () => {
  assert.deepEqual(m.followResearch(null), { research: false }, 'not read yet, or the read failed');
  assert.deepEqual(m.followResearch({ savingsMode: 'save' }), { research: false });
  assert.deepEqual(m.followResearch({ savingsMode: 'super' }), { research: false });
  assert.deepEqual(m.followResearch({ savingsMode: 'off' }), {}, 'off: the previous meeting\'s setting is copied');
  assert.deepEqual(m.followResearch({}), {});
});

// Meetings and stopped work (owner, 2026-12-12): the waiting row says what it waits for; the held members of a start.

test('pendingLabelKey: the waiting row follows the step', () => {
  assert.equal(m.pendingLabelKey('opinions'), 'chat.group.pendingOpinion');
  assert.equal(m.pendingLabelKey('votes'), 'chat.group.pendingVote');
  for (const step of ['research', 'recommending', 'awaiting-owner', 'approved', 'closed', '']) {
    assert.equal(m.pendingLabelKey(step), 'chat.group.pending', step);
  }
});

test('heldAmong: the members a stop holds, in member order, once each', () => {
  assert.deepEqual(m.heldAmong(['coder-1', 'coder-2', 'coder-3'], ['coder-3', 'coder-1', 'other']), ['coder-1', 'coder-3']);
  assert.deepEqual(m.heldAmong(['coder-1', 'coder-1'], ['coder-1']), ['coder-1']);
  assert.deepEqual(m.heldAmong(['coder-1'], []), []);
  assert.deepEqual(m.heldAmong([], ['coder-1']), []);
});

test('releaseWhy: the question on one line, at most 80 characters', () => {
  assert.equal(m.RELEASE_WHY_CHARS, 80);
  assert.equal(m.releaseWhy('  Cache\n the   board?  '), 'Cache the board?');
  const long = 'x'.repeat(200);
  const cut = m.releaseWhy(long);
  assert.equal([...cut].length, 80);
  assert.ok(cut.endsWith('…'));
  assert.equal(m.releaseWhy('y'.repeat(80)), 'y'.repeat(80), 'exactly 80 is not cut');
  assert.equal([...m.releaseWhy('ب'.repeat(100))].length, 80);
  assert.equal(m.releaseWhy(''), '');
});

test('openMeetingOf: the meeting still open, if any', () => {
  assert.equal(m.openMeetingOf([]), undefined);
  assert.equal(m.openMeetingOf([{ id: 'a', step: 'approved' }, { id: 'b', step: 'closed' }]), undefined);
  for (const step of ['research', 'opinions', 'votes', 'recommending', 'awaiting-owner']) {
    assert.equal(m.openMeetingOf([{ id: 'a', step: 'closed' }, { id: 'b', step }])?.id, 'b', step);
  }
});

test('every locale says what the waiting row waits for and warns of held members; the Arabic as given', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(__dirname, '..', 'src/renderer/src/i18n/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const g = j.chat?.group ?? {};
    const mm = j.mission?.meeting ?? {};
    for (const [where, k, v] of [['chat.group', 'pendingOpinion', g.pendingOpinion], ['chat.group', 'pendingVote', g.pendingVote],
      ['mission.meeting', 'heldWarn', mm.heldWarn], ['mission.meeting', 'startRelease', mm.startRelease]]) {
      assert.equal(typeof v, 'string', `${f}: ${where}.${k}`);
      assert.ok(v.trim(), `${f}: ${where}.${k} is empty`);
    }
    assert.ok(mm.heldWarn.includes('{{names}}'), `${f}: heldWarn names them`);
    assert.notEqual(g.pendingOpinion, g.pendingVote, `${f}: the two rounds read differently`);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8'));
  assert.equal(ar.chat.group.pendingOpinion, 'لسه ما ردّوش');
  assert.equal(ar.chat.group.pendingVote, 'لسه ما صوّتوش');
  assert.equal(ar.chat.group.pending, 'لسه', 'other steps keep «لسه»');
  assert.equal(ar.mission.meeting.heldWarn, 'الشغل واقف عند: {{names}}. مش هيوصلهم السؤال غير لو شغّلتهم.');
  assert.equal(ar.mission.meeting.startRelease, 'ابدأ وشغّل الأعضاء دول');
  // No tashkeel (the shadda the copy carries, as «ما ردّش» does, is not tashkeel here).
  for (const v of [ar.chat.group.pendingOpinion, ar.chat.group.pendingVote, ar.mission.meeting.heldWarn, ar.mission.meeting.startRelease]) {
    assert.doesNotMatch(v, /[\u064B-\u0650\u0652]/, v);
  }
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8'));
  assert.equal(en.chat.group.pendingOpinion, 'No opinion yet');
  assert.equal(en.chat.group.pendingVote, 'Not voted yet');
  // The row lists several people: plural where the language marks it.
  const plural = { it: ['Non hanno ancora dato un parere', 'Non hanno ancora votato'], 'pt-BR': ['Ainda não deram opinião', 'Ainda não votaram'],
    tr: ['Henüz görüş bildirmediler', 'Henüz oy vermediler'] };
  for (const [loc, [o, v]] of Object.entries(plural)) {
    const g = JSON.parse(fs.readFileSync(path.join(dir, `${loc}.json`), 'utf8')).chat.group;
    assert.equal(g.pendingOpinion, o, `${loc}: pendingOpinion`);
    assert.equal(g.pendingVote, v, `${loc}: pendingVote`);
  }
});
