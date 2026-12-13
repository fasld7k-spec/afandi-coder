'use strict';

/**
 * The opinion meeting's pure model (shared/meeting.ts) and its mail texts and
 * minutes (shared/meetingMail.ts), 10 Dec 2026.
 *
 * The app runs the meeting: blind opinions, anonymous votes counted in code,
 * the owner's own votes beside them, god's recommendation, and nothing carried
 * out before the owner approves. These tests pin the step machine, the vote
 * rules, the tally, the fallback `votes:` line and what every mail must say.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const M = loadTs('src/shared/meeting.ts');
const Mail = loadTs('src/shared/meetingMail.ts');

const T0 = 1_765_000_000_000;
const ROUND = M.MEETING_ROUND_MS;
const MEMBERS = [
  { id: 'coder-1', name: 'Jim', engine: 'claude' },
  { id: 'coder-2', name: 'Pam', engine: 'codex' },
  { id: 'coder-3', name: 'Dwight', engine: 'gemini' }
];

function fresh(over = {}) {
  return M.newMeeting({
    id: 'MT-4KQ2', projectId: 'p-1', projectName: 'Paper', question: 'How should we cache the board?\nSecond line.',
    members: MEMBERS, roundMs: ROUND, now: T0, conversation: 'meeting-MT-4KQ2', ...over
  });
}

function ok(r) {
  assert.ok(r && r.rec, `expected a record, got ${JSON.stringify(r && r.error)}`);
  return r.rec;
}

/** A meeting in its votes step with opinions 1 (Jim), 2 (Pam), 3 (Dwight). */
function inVotes() {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'Cache in memory.', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Cache on disk.', T0 + 2));
  rec = ok(M.acceptOpinion(rec, 'coder-3', 'Do not cache.', T0 + 3));
  return M.advance(rec, T0 + 10);
}

test('meetingId is MT- and four upper base36 chars', () => {
  let i = 0;
  const rands = [0, 0.5, 0.99, 0.123, 0.7];
  for (const r of [() => 0, () => 0.999999, () => rands[i++ % rands.length], Math.random]) {
    const id = M.meetingId(T0, r);
    assert.match(id, /^MT-[0-9A-Z]{4}$/);
    assert.equal(M.isMeetingId(id), true);
  }
  assert.equal(M.isMeetingId('../x'), false);
  assert.equal(M.isMeetingId('MT-ab12'), false);
  assert.equal(M.isMeetingId(42), false);
});

test('newMeeting opens the opinions step with a round deadline', () => {
  const rec = fresh();
  assert.equal(rec.v, 1);
  assert.equal(rec.step, 'opinions');
  assert.equal(rec.deadline, T0 + ROUND);
  assert.equal(M.isOpen(rec), true);
  assert.deepEqual(rec.opinions, []);
  assert.equal(rec.godSilent, false);
  assert.deepEqual(rec.askIds, []);
  assert.deepEqual(rec.godAskIds, []);
});

test('opinions are numbered in arrival order and a re-send replaces the text', () => {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Pam first.', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-1', '  Jim first.  ', T0 + 2));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Pam again.', T0 + 3));
  assert.equal(rec.opinions.length, 2);
  const pam = rec.opinions.find((o) => o.member === 'coder-2');
  const jim = rec.opinions.find((o) => o.member === 'coder-1');
  assert.equal(pam.n, 1);
  assert.equal(pam.text, 'Pam again.');
  assert.equal(jim.n, 2);
  assert.equal(jim.text, 'Jim first.');
  assert.deepEqual(M.voters(rec), ['coder-1', 'coder-2'], 'voters come in member order');
  const long = ok(M.acceptOpinion(rec, 'coder-3', 'x'.repeat(M.MEETING_OPINION_MAX + 50), T0 + 4));
  assert.equal(long.opinions.find((o) => o.member === 'coder-3').text.length, M.MEETING_OPINION_MAX);
});

test('opinions from a non-member or after the round are refused', () => {
  const rec = fresh();
  assert.deepEqual(M.acceptOpinion(rec, 'stranger', 'Hi.', T0 + 1), { error: 'not-member' });
  assert.deepEqual(M.acceptOpinion(rec, 'coder-1', '   ', T0 + 1), { error: 'empty' });
  const closed = M.advance(ok(M.acceptOpinion(rec, 'coder-1', 'One.', T0 + 1)), T0 + 2);
  assert.deepEqual(M.acceptOpinion(closed, 'coder-2', 'Late.', T0 + 3), { error: 'closed' });
});

test('advance with no opinions closes the meeting', () => {
  const rec = M.advance(fresh(), T0 + ROUND);
  assert.equal(rec.step, 'closed');
  assert.deepEqual(rec.outcome, { kind: 'no-opinions', at: T0 + ROUND });
  assert.equal(rec.deadline, null);
  assert.equal(M.isOpen(rec), false);
});

test('advance with one opinion skips voting', () => {
  const rec = M.advance(ok(M.acceptOpinion(fresh(), 'coder-1', 'One.', T0 + 1)), T0 + 5);
  assert.equal(rec.step, 'recommending');
  assert.equal(rec.deadline, T0 + 5 + Math.max(ROUND, M.MEETING_RECOMMEND_MIN_MS));
});

test('advance with two opinions opens votes with a new deadline', () => {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'One.', T0 + 1));
  assert.equal(M.allIn(rec), false);
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Two.', T0 + 2));
  rec = M.advance(rec, T0 + 7);
  assert.equal(rec.step, 'votes');
  assert.equal(rec.deadline, T0 + 7 + ROUND);
  assert.equal(M.advance(rec, T0 + 8).step, 'recommending');
});

test('own opinion and unknown numbers are dropped from votes', () => {
  const r = M.acceptVotes(inVotes(), 'coder-2', [2, 1, 9, 1], '  Memory is simplest.  ', T0 + 20);
  const rec = ok(r);
  assert.deepEqual(r.dropped, [2, 9]);
  const vote = rec.votes.find((v) => v.member === 'coder-2');
  assert.deepEqual(vote.picks, [1]);
  assert.equal(vote.note, 'Memory is simplest.');
  const again = ok(M.acceptVotes(rec, 'coder-2', [3], undefined, T0 + 21));
  assert.equal(again.votes.length, 1, 'a second vote replaces the first');
  assert.deepEqual(again.votes[0].picks, [3]);
});

test('an empty vote is valid', () => {
  let rec = inVotes();
  rec = ok(M.acceptVotes(rec, 'coder-1', [], undefined, T0 + 20));
  assert.deepEqual(rec.votes[0].picks, []);
  rec = ok(M.acceptVotes(rec, 'coder-2', [1], undefined, T0 + 21));
  assert.equal(M.allIn(rec), false);
  rec = ok(M.acceptVotes(rec, 'coder-3', [1, 2], undefined, T0 + 22));
  assert.equal(M.allIn(rec), true, 'the empty vote counts as in');
});

test('only voters may vote', () => {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'One.', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Two.', T0 + 2));
  rec = M.advance(rec, T0 + 3);
  assert.deepEqual(M.acceptVotes(rec, 'coder-3', [1], undefined, T0 + 4), { error: 'not-voter' });
  const after = M.advance(rec, T0 + 5);
  assert.deepEqual(M.acceptVotes(after, 'coder-1', [2], undefined, T0 + 6), { error: 'closed' });
});

test('tally counts models only and marks the owner separately', () => {
  let rec = inVotes();
  rec = ok(M.acceptVotes(rec, 'coder-2', [1], undefined, T0 + 20));
  rec = ok(M.acceptVotes(rec, 'coder-3', [1, 2], undefined, T0 + 21));
  rec = M.setOwnerVotes(rec, [1, 1, 7], T0 + 22);
  assert.deepEqual(rec.ownerVotes, [1]);
  const t = M.tally(rec);
  assert.equal(t.length, 3);
  assert.deepEqual(t[0], { n: 1, member: 'coder-1', voters: ['coder-2', 'coder-3'], count: 2, owner: true });
  assert.deepEqual(t[1], { n: 2, member: 'coder-2', voters: ['coder-3'], count: 1, owner: false });
  assert.deepEqual(t[2], { n: 3, member: 'coder-3', voters: [], count: 0, owner: false });
  const done = M.endMeeting(rec, T0 + 30);
  assert.deepEqual(M.setOwnerVotes(done, [2], T0 + 31).ownerVotes, [1], 'no owner votes after the end');
});

test('the owner may vote from the opinions round until he decides', () => {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'One.', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Two.', T0 + 2));
  assert.equal(rec.step, 'opinions');
  assert.equal(M.ownerMayVote(rec), true);
  rec = M.setOwnerVotes(rec, [2, 9], T0 + 3);
  assert.deepEqual(rec.ownerVotes, [2], 'taken while opinions show; unknown numbers dropped');
  assert.equal(M.tally(rec).find((t) => t.n === 2).owner, true);
  assert.equal(M.tally(rec).find((t) => t.n === 2).count, 0, 'never in the models\' count');
  for (const step of ['votes', 'recommending', 'awaiting-owner']) assert.equal(M.ownerMayVote({ step }), true, step);
  for (const step of ['approved', 'closed']) assert.equal(M.ownerMayVote({ step }), false, step);
});

test('voteList hides authors and marks yours', () => {
  const list = M.voteList(inVotes(), 'coder-2');
  assert.deepEqual(list, [
    { n: 1, text: 'Cache in memory.', yours: false },
    { n: 2, text: 'Cache on disk.', yours: true },
    { n: 3, text: 'Do not cache.', yours: false }
  ]);
  for (const row of list) assert.deepEqual(Object.keys(row).sort(), ['n', 'text', 'yours']);
});

test('recommending re-asks god once then waits for the owner', () => {
  let rec = M.advance(inVotes(), T0 + 100);
  assert.equal(rec.step, 'recommending');
  rec = { ...rec, godAsks: 1 };                       // the store bumped it when it sent the first request
  const again = M.advance(rec, T0 + 200);
  assert.equal(again.step, 'recommending', 'one more ask is left for the store');
  assert.equal(again.godAsks, 1, 'the store bumps godAsks, not the model');
  assert.ok(again.deadline >= T0 + 200 + M.MEETING_RECOMMEND_MIN_MS);
  const silent = M.advance({ ...again, godAsks: M.MEETING_GOD_ASKS }, T0 + 300);
  assert.equal(silent.step, 'awaiting-owner');
  assert.equal(silent.godSilent, true);
  assert.equal(silent.deadline, null);
  assert.deepEqual(M.askAgain(rec, T0 + 301), { error: 'not-silent' });
  const asked = ok(M.askAgain(silent, T0 + 302));
  assert.equal(asked.step, 'recommending');
  assert.equal(asked.godAsks, 0);
  assert.equal(asked.godSilent, false);
  assert.ok(asked.deadline >= T0 + 302 + M.MEETING_RECOMMEND_MIN_MS);
});

test('a new recommendation replaces the earlier one', () => {
  let rec = M.advance(inVotes(), T0 + 100);
  assert.deepEqual(M.acceptRecommendation(rec, '  ', T0 + 101), { error: 'empty' });
  rec = ok(M.acceptRecommendation(rec, 'Go with 1.', T0 + 110));
  assert.equal(rec.step, 'awaiting-owner');
  assert.equal(rec.deadline, null);
  rec = ok(M.requestChanges(rec, 'Merge 1 and 2.', T0 + 120));
  assert.equal(rec.step, 'recommending');
  rec = ok(M.acceptRecommendation(rec, 'Go with 1 and 2.', T0 + 130));
  assert.equal(rec.recommendations.length, 2);
  assert.equal(rec.recommendations[0].replaced, true);
  assert.ok(!rec.recommendations[1].replaced);
  const ended = M.endMeeting(rec, T0 + 140);
  assert.deepEqual(M.acceptRecommendation(ended, 'Late.', T0 + 150), { error: 'closed' });
  assert.deepEqual(ended.outcome, { kind: 'ended', at: T0 + 140 });
});

test('a tagged recommendation replaces a provisional fallback one while the owner has not acted', () => {
  let rec = M.advance(inVotes(), T0 + 100);
  rec = ok(M.acceptRecommendation(rec, 'On it, sending soon.', T0 + 110, true));
  assert.equal(rec.step, 'awaiting-owner');
  assert.deepEqual(rec.recommendations, [{ text: 'On it, sending soon.', at: T0 + 110, fallback: true }]);
  assert.equal(M.currentRecommendation(rec).fallback, true);
  // Another fallback does not replace it; a tagged one does.
  assert.deepEqual(M.acceptRecommendation(rec, 'More words.', T0 + 115, true), { error: 'closed' });
  rec = ok(M.acceptRecommendation(rec, 'Go with 1.', T0 + 120));
  assert.equal(rec.step, 'awaiting-owner');
  assert.deepEqual(rec.recommendations.map((r) => [r.text, !!r.replaced, !!r.fallback]), [
    ['On it, sending soon.', true, true],
    ['Go with 1.', false, false]
  ]);
  assert.equal(M.currentRecommendation(rec).text, 'Go with 1.');
  assert.equal(rec.log.filter((l) => l.what === 'step awaiting-owner').length, 1, 'no second step change');
  // With a tagged one held, a further one is refused until the owner asks for changes.
  assert.deepEqual(M.acceptRecommendation(rec, 'Again.', T0 + 130), { error: 'closed' });
  // Once he approved, nothing replaces anything.
  const fb = ok(M.acceptRecommendation(M.advance(inVotes(), T0 + 100), 'Fallback.', T0 + 110, true));
  const approved = ok(M.approve(fb, T0 + 111));
  assert.deepEqual(M.acceptRecommendation(approved, 'Tagged.', T0 + 112), { error: 'closed' });
});

test('a recommendation is cut to MEETING_RECOMMENDATION_MAX characters', () => {
  assert.equal(M.MEETING_RECOMMENDATION_MAX, 20_000);
  const rec = ok(M.acceptRecommendation(M.advance(inVotes(), T0 + 100), `  ${'r'.repeat(25_000)}  `, T0 + 110));
  assert.equal(rec.recommendations[0].text.length, M.MEETING_RECOMMENDATION_MAX);
});

test('change requests stop at three', () => {
  let rec = M.advance(inVotes(), T0 + 100);
  assert.deepEqual(M.requestChanges(rec, 'Not yet.', T0 + 101), { error: 'not-awaiting' });
  rec = ok(M.acceptRecommendation(rec, 'R0', T0 + 102));
  for (let i = 1; i <= M.MEETING_CHANGE_CAP; i++) {
    rec = ok(M.requestChanges(rec, `Change ${i}`, T0 + 110 + i));
    assert.equal(rec.step, 'recommending');
    assert.equal(rec.godAsks, 0);
    assert.equal(rec.changeRequests, i);
    rec = ok(M.acceptRecommendation(rec, `R${i}`, T0 + 120 + i));
  }
  assert.deepEqual(M.requestChanges(rec, 'Once more.', T0 + 200), { error: 'cap' });
  const approved = ok(M.approve(rec, T0 + 210));
  assert.equal(approved.step, 'approved');
  assert.deepEqual(approved.outcome, { kind: 'approved', at: T0 + 210 });
  assert.deepEqual(M.approve(approved, T0 + 211), { error: 'not-awaiting' });
});

test('pickOpinion approves an opinion directly', () => {
  let rec = M.advance(inVotes(), T0 + 100);
  assert.deepEqual(M.pickOpinion(rec, 2, T0 + 101), { error: 'not-awaiting' });
  rec = M.advance({ ...rec, godAsks: M.MEETING_GOD_ASKS }, T0 + 200);
  assert.deepEqual(M.pickOpinion(rec, 9, T0 + 201), { error: 'no-such-opinion' });
  rec = ok(M.pickOpinion(rec, 2, T0 + 202));
  assert.equal(rec.step, 'approved');
  assert.deepEqual(rec.outcome, { kind: 'picked', at: T0 + 202, opinion: 2 });
  assert.equal(rec.deadline, null);
});

test('parseVotesLine reads Arabic-Indic digits and Arabic commas', () => {
  assert.deepEqual(M.parseVotesLine('أصوات: ١، ٣'), [1, 3]);
  assert.deepEqual(M.parseVotesLine('Votes: none'), []);
  assert.deepEqual(M.parseVotesLine('no line'), null);
  assert.deepEqual(M.parseVotesLine('Thanks.\n  vote: 2 4 — safer'), [2, 4]);
  assert.deepEqual(M.parseVotesLine('Votes: 2.'), [2]);
  assert.deepEqual(M.parseVotesLine('votes: 1, 3.'), [1, 3]);
  assert.deepEqual(M.parseVotesLine('أصوات: ١ و ٣'), [1, 3]);
  assert.deepEqual(M.parseVotesLine('أصوات: ١و٣'), [1, 3]);
  assert.deepEqual(M.parseVotesLine('votes: #1 and 3) & 4'), [1, 3, 4]);
  assert.deepEqual(M.parseVotesLine('votes: 1 — better than 3'), [1]);
  assert.deepEqual(M.parseVotesLine('أصوات: ٢ - لأنه أبسط من ٣'), [2]);
  assert.deepEqual(M.parseVotesLine('صوت: لا شيء'), []);
  assert.deepEqual(M.parseVotesLine('VOTES:1,3,12'), [1, 3, 12]);
  assert.equal(M.parseVotesLine('votes: the first one'), null);
  // A dash ends the votes: a number right after it is part of the reason.
  assert.deepEqual(M.parseVotesLine('vote: 2 — 3 is too risky'), [2]);
  assert.deepEqual(M.parseVotesLine('vote: 2 4 — 2 is safer'), [2, 4]);
  assert.deepEqual(M.parseVotesLine('votes: 1 – 2 maybe'), [1]);
  assert.deepEqual(M.parseVotesLine('votes: 3 - 4'), [3]);
});

test('cleanMeetingTag keeps a valid tag only', () => {
  assert.equal(M.cleanMeetingTag(null), undefined);
  assert.equal(M.cleanMeetingTag({ id: '../x', kind: 'opinion' }), undefined);
  assert.equal(M.cleanMeetingTag({ id: 'MT-AB12', kind: 'status' }), undefined);
  assert.equal(M.cleanMeetingTag({ id: 'MT-AB12', kind: 'votes', votes: [1.5] }), undefined);
  assert.equal(M.cleanMeetingTag({ id: 'MT-AB12', kind: 'votes', votes: ['1'] }), undefined);
  assert.deepEqual(M.cleanMeetingTag({ id: 'MT-AB12', kind: 'votes', votes: [3, 1, 3] }), { id: 'MT-AB12', kind: 'votes', votes: [1, 3] });
  assert.deepEqual(M.cleanMeetingTag({ id: 'MT-AB12', kind: 'votes', votes: [] }), { id: 'MT-AB12', kind: 'votes', votes: [] });
  assert.deepEqual(M.cleanMeetingTag({ id: 'MT-AB12', kind: 'opinion', votes: [1] }), { id: 'MT-AB12', kind: 'opinion' });
});

test('unreadOf counts events newer than the last read', () => {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'One.', T0 + 10));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Two.', T0 + 20));
  rec = M.advance(rec, T0 + 30);                       // a step event
  rec = ok(M.acceptVotes(rec, 'coder-1', [2], undefined, T0 + 40));
  const events = M.meetingEvents(rec);
  assert.deepEqual(events.map((e) => e.kind), ['opinion', 'opinion', 'step', 'votes']);
  assert.equal(events[0].member, 'coder-1');
  assert.equal(M.unreadOf(rec, 0), 4);
  assert.equal(M.unreadOf(rec, T0 + 20), 2);
  assert.equal(M.unreadOf(rec, T0 + 40), 0);
});

test('mails carry the exact command and the no-change rule', () => {
  const opening = fresh();
  const ask = Mail.opinionAsk(opening, MEMBERS[0]);
  assert.match(ask.subject, /^Meeting MT-4KQ2: How should we cache the board\?$/);
  assert.ok(ask.body.includes('md-send --meeting MT-'));
  assert.ok(ask.body.includes('--opinion'));
  assert.ok(ask.body.includes('How should we cache the board?'));
  assert.match(ask.body, /change nothing/i);
  assert.match(ask.body, /200 words/);
  // The text goes in on stdin or from a file under $AGENT_DIR, never one in the project folder.
  assert.ok(ask.body.includes('md-send --meeting MT-4KQ2 --opinion --body-file -'));
  assert.ok(ask.body.includes('$AGENT_DIR'));
  assert.match(ask.body, /never write it to a file in the project folder/i);
  assert.ok(!ask.body.includes('<file>'));

  let rec = inVotes();
  const vote = Mail.voteAsk(rec, MEMBERS[0]);
  assert.ok(vote.body.includes('1. Cache in memory.'));
  assert.ok(vote.body.includes('2. Cache on disk.'));
  assert.ok(vote.body.includes('--votes'));
  assert.match(vote.body, /change nothing/i);
  for (const other of ['Pam', 'Dwight', 'codex', 'gemini']) assert.ok(!vote.body.includes(other), `vote ask names ${other}`);
  // A placeholder, never real opinion numbers, and no "exactly": the ask must not steer the vote.
  assert.ok(vote.body.includes('--votes <the numbers you pick, separated by commas>'));
  assert.doesNotMatch(vote.body, /--votes \d/);
  assert.doesNotMatch(vote.body, /exactly/i);
  assert.ok(vote.body.includes('md-send --meeting MT-4KQ2 --votes none'), 'voting for none is explained');

  rec = ok(M.acceptVotes(rec, 'coder-2', [1], 'Simplest.', T0 + 20));
  rec = M.setOwnerVotes(rec, [3], T0 + 21);
  rec = M.addNote(rec, 'Keep it cheap.', T0 + 22);
  rec = M.advance(rec, T0 + 30);
  const req = Mail.recommendRequest(rec, 'Michael');
  for (const m of MEMBERS) {
    assert.ok(req.body.includes(m.name), `request names ${m.name}`);
    assert.ok(req.body.includes(m.engine), `request names ${m.engine}`);
  }
  assert.ok(req.body.includes('--recommendation'));
  assert.ok(req.body.includes('md-send --meeting MT-4KQ2 --recommendation --body-file -'));
  assert.ok(req.body.includes('$AGENT_DIR'));
  assert.ok(!req.body.includes('<file>'));
  assert.ok(req.body.includes('approved'));
  assert.ok(req.body.includes('Keep it cheap.'));
  assert.ok(req.body.includes('Simplest.'));
  assert.match(req.body, /Full Build/);

  const long = fresh({ question: 'Q'.repeat(200) });
  const subject = Mail.meetingSubject(long);
  assert.ok(subject.length <= 'Meeting MT-4KQ2: '.length + 80);
  assert.ok(Mail.meetingSubject(long, 'approved').endsWith(' — approved'));

  const recd = ok(M.acceptRecommendation(rec, 'Go with 1.', T0 + 40));
  const changes = Mail.changeRequestMail(recd, 'Add tests.');
  assert.ok(changes.body.includes('Add tests.'));
  assert.ok(changes.body.includes('--recommendation'));
  const go = Mail.goAheadMail(recd, 'Go with 1.', 'D:/hive/projects/p-1/meetings/x.md');
  assert.ok(go.subject.endsWith(' — approved'));
  assert.ok(go.body.includes('Go with 1.'));
  assert.ok(go.body.includes('D:/hive/projects/p-1/meetings/x.md'));
  for (const why of ['closed', 'early', 'own-vote', 'not-member', 'empty']) {
    const note = Mail.closedNote(recd, why);
    assert.ok(note.subject.startsWith('Meeting MT-4KQ2: '));
    assert.ok(note.body.length > 0);
  }
  const early = Mail.closedNote(fresh(), 'early').body;
  assert.match(early, /before its round opened/);
  assert.match(early, /collecting opinions/);
  assert.doesNotMatch(early, /after its round closed/);
  const empty = Mail.closedNote(inVotes(), 'empty').body;
  assert.doesNotMatch(empty, /--votes \d/, 'the empty note shows the placeholder too');
});

test('minutes list question, opinions with authors, tally and outcome', () => {
  let rec = inVotes();
  rec = ok(M.acceptVotes(rec, 'coder-2', [1], 'Simplest.', T0 + 20));
  rec = M.advance(rec, T0 + 30);
  rec = ok(M.acceptRecommendation(rec, 'Go with 1.', T0 + 40));
  rec = ok(M.approve(rec, T0 + 50));
  const md = Mail.minutesMarkdown(rec, (id) => (id === 'coder-1' ? 'Jim' : id));
  assert.ok(md.includes('How should we cache the board?'));
  for (const m of MEMBERS) assert.ok(md.includes(m.name), `minutes name ${m.name}`);
  for (const text of ['Cache in memory.', 'Cache on disk.', 'Do not cache.', 'Simplest.', 'Go with 1.']) assert.ok(md.includes(text));
  assert.ok(md.includes('Outcome'));
  assert.match(md, /approved/i);
});
