'use strict';

/**
 * The opinion meeting's pure model (shared/meeting.ts) with the secretary,
 * 11 Dec 2026: a research step before the opinions (the paper, a late paper,
 * the deadline and the owner's skip) and members' follow-up questions to the
 * secretary (two each, only while opinions are written, a pending one holds the
 * round open, failed ones at round close).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const M = loadTs('src/shared/meeting.ts');

const T0 = 1_765_000_000_000;
const ROUND = M.MEETING_ROUND_MS;
const MEMBERS = [
  { id: 'coder-1', name: 'Jim', engine: 'claude' },
  { id: 'coder-2', name: 'Pam', engine: 'codex' }
];
const PAPER = '## Facts\n- Redis is in memory [1]\n\n## Sources\n1. Redis docs — https://redis.io — 2026-12-11';

function fresh(over = {}) {
  return M.newMeeting({
    id: 'MT-4KQ2', projectId: 'p-1', projectName: 'Paper', question: 'How should we cache the board?',
    members: MEMBERS, roundMs: ROUND, now: T0, conversation: 'meeting-MT-4KQ2', ...over
  });
}

function ok(r) {
  assert.ok(r && r.rec, `expected a record, got ${JSON.stringify(r && r.error)}`);
  return r.rec;
}

/** A meeting in its opinions round that had a secretary (the owner skipped the research): members may ask. */
function asking() {
  return M.skipResearch(fresh({ research: true }), 'owner', T0);
}

/** A meeting in its votes step (both members gave an opinion). */
function inVotes() {
  let rec = fresh();
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'Memory.', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Disk.', T0 + 2));
  return M.advance(rec, T0 + 3);
}

test('research on opens in research with its own deadline', () => {
  const rec = fresh({ research: true, researchMs: 120_000, now: 1000 });
  assert.equal(rec.step, 'research');
  assert.equal(rec.deadline, 121_000);
  assert.equal(rec.researchMs, 120_000);
  assert.deepEqual(rec.followUps, []);
  assert.equal(rec.researchSkipped, undefined);
  assert.equal(M.isOpen(rec), true);
  assert.equal(M.MEETING_RESEARCH_MS, 5 * 60_000);
  assert.equal(fresh({ research: true }).deadline, T0 + M.MEETING_RESEARCH_MS, 'default research length');
  assert.deepEqual([...M.MEETING_RESEARCH_CHOICES_MIN], [2, 5, 10, 15]);
  assert.equal(M.MEETING_RESEARCH_MAX, 12_000);
  assert.equal(M.MEETING_FOLLOWUP_CAP, 2);
  assert.equal(M.MEETING_FOLLOWUP_MAX, 2_000);
});

test('research off opens in opinions', () => {
  const rec = fresh();
  assert.equal(rec.step, 'opinions');
  assert.equal(rec.deadline, T0 + ROUND);
  assert.equal(rec.researchSkipped, undefined, 'the store sets why');
  assert.equal(rec.researchMs, M.MEETING_RESEARCH_MS);
  assert.deepEqual(rec.followUps, []);
  assert.equal(rec.v, 1);
});

test('paper moves research to opinions', () => {
  const rec = ok(M.acceptResearch(fresh({ research: true }), `  ${PAPER}  `, T0 + 50));
  assert.equal(rec.step, 'opinions');
  assert.equal(rec.deadline, T0 + 50 + ROUND);
  assert.equal(rec.research.text, PAPER);
  assert.equal(rec.research.at, T0 + 50);
  assert.equal(rec.research.late, undefined);
  assert.equal(rec.research.noSources, false);
  assert.ok(rec.log.some((l) => l.what === 'step opinions'));
  assert.deepEqual(M.acceptResearch(fresh({ research: true }), '   ', T0 + 1), { error: 'empty' });
});

test('paper without a Sources part is kept and marked', () => {
  const bare = ok(M.acceptResearch(fresh({ research: true }), '- Redis is fast.', T0 + 1));
  assert.equal(bare.research.text, '- Redis is fast.');
  assert.equal(bare.research.noSources, true);
  const cited = ok(M.acceptResearch(fresh({ research: true }), 'Facts.\n## Sources\n1. x — https://a.b', T0 + 1));
  assert.equal(cited.research.noSources, false);
  assert.equal(M.hasSources('## Sources\n1. x — https://a.b'), true);
  assert.equal(M.hasSources('### sources:\n\n  - a'), true);
  assert.equal(M.hasSources('Facts.\n## Sources\n   \n'), false, 'a heading with nothing under it');
  assert.equal(M.hasSources('Facts with sources inline.'), false);
  assert.equal(M.hasSources('## Sourcesless\nx'), false);
});

test('paper is cut to 12000 characters', () => {
  const rec = ok(M.acceptResearch(fresh({ research: true }), `  ${'p'.repeat(13_000)}  `, T0 + 1));
  assert.equal(rec.research.text.length, M.MEETING_RESEARCH_MAX);
});

test('a second paper after an on-time one is refused', () => {
  const onTime = ok(M.acceptResearch(fresh({ research: true }), PAPER, T0 + 10));
  assert.deepEqual(M.acceptResearch(onTime, 'A second paper.', T0 + 20), { error: 'closed' });
  assert.equal(onTime.research.text, PAPER);
  assert.equal(onTime.step, 'opinions');
});

test('the first paper after a deadline skip is stored late', () => {
  const skipped = M.advance(fresh({ research: true }), T0 + M.MEETING_RESEARCH_MS);
  assert.equal(skipped.researchSkipped, 'deadline');
  const late = ok(M.acceptResearch(skipped, PAPER, T0 + M.MEETING_RESEARCH_MS + 5));
  assert.equal(late.step, 'opinions');
  assert.equal(late.deadline, skipped.deadline);
  assert.equal(late.research.late, true);
  assert.equal(late.research.text, PAPER);
});

test('late paper is kept, step unchanged', () => {
  const votes = inVotes();
  const late = ok(M.acceptResearch(votes, PAPER, T0 + 20));
  assert.equal(late.step, 'votes');
  assert.equal(late.deadline, votes.deadline);
  assert.equal(late.research.late, true);
  assert.equal(late.research.text, PAPER);
  const closed = M.endMeeting(votes, T0 + 30);
  assert.deepEqual(M.acceptResearch(closed, PAPER, T0 + 31), { error: 'closed' });
});

test('deadline in research skips to opinions', () => {
  const rec = M.advance(fresh({ research: true, researchMs: 120_000 }), T0 + 120_000);
  assert.equal(rec.step, 'opinions');
  assert.equal(rec.researchSkipped, 'deadline');
  assert.equal(rec.deadline, T0 + 120_000 + ROUND);
  assert.equal(rec.research, undefined);
});

test('owner skip', () => {
  const rec = M.skipResearch(fresh({ research: true }), 'owner', T0 + 9);
  assert.equal(rec.step, 'opinions');
  assert.equal(rec.researchSkipped, 'owner');
  assert.equal(rec.deadline, T0 + 9 + ROUND);
  const opinions = fresh();
  assert.equal(M.skipResearch(opinions, 'owner', T0 + 9), opinions, 'only from research');
});

test('third follow-up refused', () => {
  let rec = asking();
  const a = M.acceptFollowUp(rec, 'coder-1', 'What does Redis cost?', T0 + 1);
  rec = ok(a);
  assert.equal(a.fu.q, 1);
  assert.equal(a.fu.member, 'coder-1');
  assert.equal(a.fu.text, 'What does Redis cost?');
  const b = M.acceptFollowUp(rec, 'coder-1', '  And memcached?  ', T0 + 2);
  rec = ok(b);
  assert.equal(b.fu.q, 2);
  assert.equal(b.fu.text, 'And memcached?');
  assert.deepEqual(M.acceptFollowUp(rec, 'coder-1', 'One more?', T0 + 3), { error: 'cap' });
  const c = M.acceptFollowUp(rec, 'coder-2', 'Is disk slower?', T0 + 4);
  assert.equal(ok(c).followUps.length, 3);
  assert.equal(c.fu.q, 3, 'another member still asks');
  const long = M.acceptFollowUp(asking(), 'coder-2', 'q'.repeat(3000), T0 + 5);
  assert.equal(long.fu.text.length, M.MEETING_FOLLOWUP_MAX);
});

test('follow-up only in opinions', () => {
  assert.deepEqual(M.acceptFollowUp(fresh({ research: true }), 'coder-1', 'Q?', T0 + 1), { error: 'closed' });
  assert.deepEqual(M.acceptFollowUp(inVotes(), 'coder-1', 'Q?', T0 + 10), { error: 'closed' });
  let voting = ok(M.acceptOpinion(asking(), 'coder-1', 'Memory.', T0 + 1));
  voting = M.advance(ok(M.acceptOpinion(voting, 'coder-2', 'Disk.', T0 + 2)), T0 + 3);
  assert.equal(voting.step, 'votes');
  assert.deepEqual(M.acceptFollowUp(voting, 'coder-1', 'Q?', T0 + 10), { error: 'closed' }, 'votes, with a secretary');
  assert.deepEqual(M.acceptFollowUp(asking(), 'stranger', 'Q?', T0 + 1), { error: 'not-member' });
  assert.deepEqual(M.acceptFollowUp(asking(), 'coder-1', '   ', T0 + 1), { error: 'empty' });
});

test('no follow-ups without a secretary', () => {
  for (const why of ['off', 'no-secretary']) {
    assert.deepEqual(M.acceptFollowUp({ ...fresh(), researchSkipped: why }, 'coder-1', 'Q?', T0 + 1), { error: 'closed' }, why);
  }
  assert.deepEqual(M.acceptFollowUp(fresh(), 'coder-1', 'Q?', T0 + 1), { error: 'closed' }, 'neither a paper nor a skip');
  const old = fresh();
  delete old.researchSkipped;
  delete old.research;
  delete old.followUps;
  assert.deepEqual(M.acceptFollowUp(old, 'coder-1', 'Q?', T0 + 1), { error: 'closed' }, 'a record from before research');
  for (const why of ['deadline', 'owner']) {
    assert.equal(ok(M.acceptFollowUp({ ...fresh(), researchSkipped: why }, 'coder-1', 'Q?', T0 + 1)).followUps.length, 1, why);
  }
  const withPaper = ok(M.acceptResearch(fresh({ research: true }), PAPER, T0 + 1));
  assert.equal(ok(M.acceptFollowUp(withPaper, 'coder-1', 'Q?', T0 + 2)).followUps.length, 1, 'a paper came');
});

test('a member who already gave an opinion cannot ask, so cannot hold the round open', () => {
  let rec = ok(M.acceptOpinion(asking(), 'coder-1', 'Memory.', T0 + 1));
  assert.deepEqual(M.acceptFollowUp(rec, 'coder-1', 'Q?', T0 + 2), { error: 'closed' });
  const other = ok(M.acceptFollowUp(rec, 'coder-2', 'Q?', T0 + 3));
  assert.equal(other.followUps.length, 1, 'one still writing may ask');
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Disk.', T0 + 4));
  assert.equal(M.allIn(rec), true, 'both in, nothing pending: the round can close');
  assert.deepEqual(M.acceptFollowUp(rec, 'coder-2', 'Q?', T0 + 5), { error: 'closed' });
  assert.equal(M.allIn(rec), true);
});

test('pending follow-up holds allIn', () => {
  let rec = ok(M.acceptFollowUp(asking(), 'coder-1', 'Q?', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'Memory.', T0 + 2));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Disk.', T0 + 3));
  assert.equal(M.allIn(rec), false);
  assert.deepEqual(M.pendingFollowUps(rec).map((f) => f.q), [1]);
  rec = M.answerFollowUp(rec, 1, 'x', T0 + 4);
  assert.equal(rec.followUps[0].answer, 'x');
  assert.equal(rec.followUps[0].answeredAt, T0 + 4);
  assert.deepEqual(M.pendingFollowUps(rec), []);
  assert.equal(M.allIn(rec), true);
});

test('failed follow-up no longer holds allIn', () => {
  let rec = ok(M.acceptFollowUp(asking(), 'coder-1', 'Q?', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'Memory.', T0 + 2));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Disk.', T0 + 3));
  rec = M.answerFollowUp(rec, 1, null, T0 + 4);
  assert.equal(rec.followUps[0].failed, true);
  assert.equal(rec.followUps[0].answer, undefined);
  assert.equal(M.allIn(rec), true);
});

test('answer is not overwritten', () => {
  let rec = ok(M.acceptFollowUp(asking(), 'coder-1', 'Q?', T0 + 1));
  rec = M.answerFollowUp(rec, 1, 'first', T0 + 2);
  const again = M.answerFollowUp(rec, 1, 'second', T0 + 3);
  assert.equal(again.followUps[0].answer, 'first');
  assert.equal(again.followUps[0].answeredAt, T0 + 2);
  assert.equal(M.answerFollowUp(again, 1, null, T0 + 4).followUps[0].failed, undefined);
  const failed = M.answerFollowUp(ok(M.acceptFollowUp(asking(), 'coder-1', 'Q?', T0 + 1)), 1, null, T0 + 2);
  assert.equal(M.answerFollowUp(failed, 1, 'late', T0 + 3).followUps[0].answer, undefined, 'a failed one stays failed');
  const long = M.answerFollowUp(ok(M.acceptFollowUp(asking(), 'coder-1', 'Q?', T0 + 1)), 1, 'a'.repeat(M.MEETING_OPINION_MAX + 9), T0 + 2);
  assert.equal(long.followUps[0].answer.length, M.MEETING_OPINION_MAX);
});

test('failPending marks only unanswered ones', () => {
  let rec = asking();
  rec = ok(M.acceptFollowUp(rec, 'coder-1', 'Q1?', T0 + 1));
  rec = ok(M.acceptFollowUp(rec, 'coder-2', 'Q2?', T0 + 2));
  rec = ok(M.acceptFollowUp(rec, 'coder-2', 'Q3?', T0 + 3));
  rec = M.answerFollowUp(rec, 2, 'A2', T0 + 4);
  rec = M.failPending(rec, T0 + 5);
  assert.deepEqual(rec.followUps.map((f) => [f.q, f.answer ?? null, !!f.failed]), [
    [1, null, true],
    [2, 'A2', false],
    [3, null, true]
  ]);
  assert.deepEqual(M.pendingFollowUps(rec), []);
  assert.equal(M.failPending(rec, T0 + 6), rec, 'nothing pending: unchanged');
});

test('cleanMeetingTag accepts research and ask-secretary', () => {
  assert.deepEqual(M.cleanMeetingTag({ id: 'MT-AB12', kind: 'research' }), { id: 'MT-AB12', kind: 'research' });
  assert.deepEqual(M.cleanMeetingTag({ id: 'MT-AB12', kind: 'ask-secretary', votes: [1] }), { id: 'MT-AB12', kind: 'ask-secretary' });
});

test('records without the new fields keep working', () => {
  const old = fresh();
  delete old.followUps;
  delete old.researchMs;
  let rec = ok(M.acceptOpinion(old, 'coder-1', 'Memory.', T0 + 1));
  rec = ok(M.acceptOpinion(rec, 'coder-2', 'Disk.', T0 + 2));
  assert.equal(M.allIn(rec), true);
  assert.deepEqual(M.pendingFollowUps(rec), []);
  assert.equal(M.failPending(rec, T0 + 3), rec);
  assert.deepEqual(M.meetingEvents(rec).map((e) => e.kind), ['opinion', 'opinion']);
});

test('meetingEvents shows the paper and, after opinions, the answers', () => {
  let rec = ok(M.acceptResearch(fresh({ research: true }), PAPER, T0 + 10));
  rec = ok(M.acceptFollowUp(rec, 'coder-1', 'Q?', T0 + 20));
  rec = M.answerFollowUp(rec, 1, 'A.', T0 + 30);
  assert.deepEqual(M.meetingEvents(rec).map((e) => e.kind), ['research', 'step'], 'answers hidden while opinions are written');
  rec = ok(M.acceptOpinion(rec, 'coder-1', 'Memory.', T0 + 40));
  rec = M.advance(rec, T0 + 50);
  const events = M.meetingEvents(rec);
  assert.deepEqual(events.map((e) => e.kind), ['research', 'step', 'followup', 'opinion', 'step']);
  assert.equal(events[2].at, T0 + 30);
  assert.equal(events[2].member, 'coder-1');
});
