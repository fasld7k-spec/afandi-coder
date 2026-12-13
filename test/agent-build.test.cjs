'use strict';

// Full Build per agent (owner, 2026-12-09/10): src/shared/agentBuild.ts, the pure decision at an agent's Stop
// (which cards make its task, progress and the loop guard, waiting on others, the report, the decision rules).

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const ab = loadTs('src/shared/agentBuild.ts');
const fb = loadTs('src/shared/fullBuild.ts');

const NOW = '2026-12-10T10:00:00.000Z';

const card = (id, status = 'todo', assignee = 'karim', extra = {}) => ({ id, title: `Card ${id}`, status, assignee, dependsOn: [], ...extra });
const build = (extra = {}) => ({ ...ab.newAgentBuild('karim', ['c1'], NOW), ...extra });
const input = (extra = {}) => ({
  cards: [card('c1', 'doing')], sig: 'x', waitingMail: 0, ownerQueued: false, ownerStopped: false,
  reportedAfterRequest: false, nowIso: NOW, ...extra,
});

test('newAgentBuild starts on with zeroed counters', () => {
  const s = ab.newAgentBuild('karim', ['c1', 'c2'], NOW);
  assert.deepEqual(s, {
    agentId: 'karim', on: true, since: NOW, turns: 0, noProgress: 0, prompts: 0, approachChanges: 0, lastSig: '', cards: ['c1', 'c2'],
  });
  assert.equal(ab.AGENT_BUILDS_FILE, 'agent-builds.json');
});

test('parseAgentBuilds keeps good entries and drops bad ones', () => {
  const got = ab.parseAgentBuilds({
    karim: { agentId: 'karim', on: true, since: NOW, turns: 2, noProgress: 0, prompts: 2, approachChanges: 0, lastSig: 'x', cards: ['c1'] },
    bad: 7,
    x: { on: 'yes' },
  });
  assert.deepEqual(Object.keys(got), ['karim']);
  assert.equal(got.karim.turns, 2);
  assert.deepEqual(got.karim.cards, ['c1']);
  assert.deepEqual(ab.parseAgentBuilds(null), {});
  assert.deepEqual(ab.parseAgentBuilds('junk'), {});
  const lenient = ab.parseAgentBuilds({ ali: { on: false, turns: -4, cards: ['c1', 3, ''], paused: 'nonsense', since: 'never' } });
  assert.equal(lenient.ali.agentId, 'ali');
  assert.equal(lenient.ali.turns, 0);
  assert.deepEqual(lenient.ali.cards, ['c1']);
  assert.equal(lenient.ali.paused, undefined);
  assert.equal(ab.parseAgentBuilds({ ali: { on: true, paused: 'restart' } }).ali.paused, 'restart');
});

test('openCardsOf', () => {
  const board = [card('c1', 'doing'), card('c2', 'todo'), card('c3', 'done'), card('c4', 'doing', 'ali'), card('c5', 'doing', 'karim', { archived: true })];
  assert.deepEqual(ab.openCardsOf('karim', board), ['c1', 'c2']);
});

test('a reassigned card leaves the task', () => {
  const s = build({ cards: ['c1', 'c2'] });
  assert.deepEqual(ab.taskCardIds(s, [card('c1', 'doing', 'ali'), card('c2', 'done')]), ['c2']);
});

test('a new card for the agent joins', () => {
  const s = build({ cards: ['c1'] });
  assert.deepEqual(ab.taskCardIds(s, [card('c1', 'doing'), card('c9', 'todo')]), ['c1', 'c9']);
});

test('archived or deleted cards leave the task', () => {
  const s = build({ cards: ['c1', 'c2'] });
  assert.deepEqual(ab.taskCardIds(s, [card('c1', 'doing', 'karim', { archived: true })]), []);
});

test('all done reports once and turns the switch off', () => {
  const s = build({ cards: ['c1', 'c2'] });
  const r = ab.onAgentStop(s, input({ cards: [card('c1', 'done'), card('c2', 'done')] }));
  assert.equal(r.decision.kind, 'report');
  assert.equal(r.state.on, false);
  assert.equal(r.state.finishedAt, NOW);
  assert.match(r.decision.text, /mail to "human"/);
  assert.match(r.decision.text, /DECISION/);
  assert.match(r.decision.text, /\[c1\] Card c1/);
  assert.equal(ab.onAgentStop(r.state, input({ cards: [card('c1', 'done'), card('c2', 'done')] })).decision.kind, 'none', 'off after the report');
});

test('every card left the task: report, the switch turns off (spec step 2)', () => {
  const s = build({ cards: ['c1'] });
  const r = ab.onAgentStop(s, input({ cards: [card('c1', 'doing', 'ali')] }));
  assert.equal(r.decision.kind, 'report');
  assert.equal(r.state.on, false);
  assert.ok(r.decision.text.includes('- [c1] (left your task)'), r.decision.text);
});

test('owner stop pauses', () => {
  const r = ab.onAgentStop(build(), input({ ownerStopped: true }));
  assert.deepEqual(r.decision, { kind: 'pause', reason: 'ownerStop' });
  assert.equal(r.state.paused, 'ownerStop');
});

test('owner message waiting wins', () => {
  const s = build({ turns: 4 });
  const r = ab.onAgentStop(s, input({ ownerQueued: true }));
  assert.deepEqual(r.decision, { kind: 'none' });
  assert.equal(r.state.turns, 4);
});

test('paused or off does nothing', () => {
  assert.deepEqual(ab.onAgentStop(build({ on: false }), input()).decision, { kind: 'none' });
  assert.deepEqual(ab.onAgentStop(build({ paused: 'restart' }), input()).decision, { kind: 'none' });
  assert.deepEqual(ab.onAgentStop(build({ paused: 'restart' }), input({ ownerStopped: true })).decision, { kind: 'pause', reason: 'ownerStop' }, 'the owner stop comes before paused (Ruling 8)');
  assert.deepEqual(ab.onAgentStop(build({ on: false }), input({ ownerStopped: true })).decision, { kind: 'none' });
});

test('a paused build whose cards all reach done still reports (Ruling 8)', () => {
  const s = build({ cards: ['c1', 'c2'], paused: 'stalled' });
  const r = ab.onAgentStop(s, input({ cards: [card('c1', 'done'), card('c2', 'done')] }));
  assert.equal(r.decision.kind, 'report');
  assert.equal(r.state.on, false);
  assert.equal(r.state.paused, undefined);
  assert.equal(r.state.finishedAt, NOW);
});

test('waiting on others is quiet', () => {
  const s = build({ noProgress: 2, lastSig: 'x' });
  const blocked = ab.onAgentStop(s, input({ cards: [card('c1', 'blocked')] }));
  assert.deepEqual(blocked.decision, { kind: 'none' });
  assert.equal(blocked.state.noProgress, 2);
  assert.equal(blocked.state.turns, 0);
  const dep = ab.onAgentStop(s, input({ cards: [card('c1', 'todo', 'karim', { dependsOn: ['c7'] }), card('c7', 'doing', 'ali')] }));
  assert.deepEqual(dep.decision, { kind: 'none' });
  assert.equal(dep.state.noProgress, 2);
  const reported = ab.onAgentStop(s, input({ reportedAfterRequest: true }));
  assert.deepEqual(reported.decision, { kind: 'none' });
  assert.equal(reported.state.noProgress, 2);
  // A dependency that is done does not hold the card back; one card of its own left to do is not waiting.
  assert.equal(ab.onAgentStop(s, input({ cards: [card('c1', 'todo', 'karim', { dependsOn: ['c7'] }), card('c7', 'done', 'ali')] })).decision.kind, 'continue');
  assert.equal(ab.onAgentStop(build({ cards: ['c1', 'c2'] }), input({ cards: [card('c1', 'blocked'), card('c2', 'doing')] })).decision.kind, 'continue');
  // Reported with no card at all is waiting too (Ruling 5).
  assert.deepEqual(ab.onAgentStop(build({ cards: [] }), input({ cards: [], reportedAfterRequest: true })).decision, { kind: 'none' });
});

test('reported to the manager with a second card of its own left: keep going (Ruling 7)', () => {
  const s = build({ cards: ['c1', 'c2'] });
  const r = ab.onAgentStop(s, input({ cards: [card('c1', 'doing'), card('c2', 'todo')], reportedAfterRequest: true }));
  assert.equal(r.decision.kind, 'continue');
  // The second card held by others: the one left is the one under review.
  const held = ab.onAgentStop(s, input({ cards: [card('c1', 'doing'), card('c2', 'blocked')], reportedAfterRequest: true }));
  assert.deepEqual(held.decision, { kind: 'none' });
});

test('waiting with nothing changed writes nothing (the same state object)', () => {
  const s = build({ cards: ['c1'], lastSig: 'x' });
  const r = ab.onAgentStop(s, input({ cards: [card('c1', 'blocked')], sig: 'x' }));
  assert.deepEqual(r.decision, { kind: 'none' });
  assert.equal(r.state, s);
  const moved = ab.onAgentStop(s, input({ cards: [card('c1', 'blocked')], sig: 'y' }));
  assert.notEqual(moved.state, s);
  assert.equal(moved.state.lastSig, 'y');
});

test('progress resets the counter', () => {
  const r = ab.onAgentStop(build({ lastSig: 'a', noProgress: 2 }), input({ sig: 'b' }));
  assert.equal(r.decision.kind, 'continue');
  assert.equal(r.decision.log, 'agentbuild-continue');
  assert.equal(r.state.noProgress, 0);
  assert.equal(r.state.lastSig, 'b');
  assert.equal(r.state.turns, 1);
  assert.equal(r.state.prompts, 1);
});

test('a changed card list counts as progress', () => {
  const r = ab.onAgentStop(build({ lastSig: 'x', noProgress: 2 }), input({ cards: [card('c1', 'doing'), card('c9', 'todo')] }));
  assert.equal(r.state.noProgress, 0);
  assert.deepEqual(r.state.cards, ['c1', 'c9']);
});

test('three turns without progress ask for another approach', () => {
  const r = ab.onAgentStop(build({ lastSig: 'x', noProgress: 2 }), input({ sig: 'x' }));
  assert.equal(r.decision.kind, 'continue');
  assert.equal(r.decision.log, 'agentbuild-change-approach');
  assert.match(r.decision.text, /change approach/i);
  assert.equal(r.state.approachChanges, 1);
  assert.equal(r.state.noProgress, 3);
  const plain = ab.onAgentStop(build({ lastSig: 'x', noProgress: 0 }), input({ sig: 'x' }));
  assert.equal(plain.decision.log, 'agentbuild-continue');
  assert.doesNotMatch(plain.decision.text, /change approach/i);
});

test('nine turns stall', () => {
  const r = ab.onAgentStop(build({ lastSig: 'x', noProgress: fb.STALL_TURNS - 1 }), input({ sig: 'x' }));
  assert.deepEqual(r.decision, { kind: 'pause', reason: 'stalled' });
  assert.equal(r.state.paused, 'stalled');
  assert.equal(ab.onAgentStop(r.state, input({ sig: 'x' })).decision.kind, 'none', 'paused: no more prompts');
});

test('turn cap pauses', () => {
  const r = ab.onAgentStop(build({ turns: fb.MAX_BUILD_TURNS - 1 }), input({ sig: 'new' }));
  assert.deepEqual(r.decision, { kind: 'pause', reason: 'turnCap' });
  assert.equal(r.state.paused, 'turnCap');
});

test('continue text', () => {
  const s = build({ cards: ['c1', 'c2', 'c3'] });
  const r = ab.onAgentStop(s, input({ cards: [card('c1', 'doing'), card('c2', 'todo'), card('c3', 'done')], waitingMail: 2 }));
  assert.equal(r.decision.kind, 'continue');
  const t = r.decision.text;
  assert.ok(t.startsWith('You have 2 messages waiting; read your inbox first'), t);
  assert.ok(t.includes('- [c1] Card c1 (doing)'), t);
  assert.ok(t.includes('- [c2] Card c2 (todo)'), t);
  assert.ok(!t.includes('[c3]'), 'a done card is not pushed');
  assert.ok(t.includes('keep going without asking the owner'), t);
  assert.ok(t.includes(ab.DECISION_RULES), t);
  assert.ok(!ab.onAgentStop(s, input({ cards: [card('c1', 'doing')] })).decision.text.includes('messages waiting'));
  assert.match(ab.onAgentStop(s, input({ waitingMail: 1 })).decision.text, /^You have 1 message waiting; read your inbox first/);
  const noted = ab.onAgentStop(s, input({ cards: [card('c1', 'doing', 'karim', { result: 'login form built, tests next' })] }));
  assert.ok(noted.decision.text.includes('- [c1] Card c1 (doing) — login form built, tests next'), noted.decision.text);
});

test('no card yet asks for one', () => {
  const r = ab.onAgentStop(build({ cards: [] }), input({ cards: [card('c4', 'doing', 'ali')] }));
  assert.equal(r.decision.kind, 'continue');
  assert.match(r.decision.text, /make one card/);
  assert.ok(r.decision.text.includes(ab.DECISION_RULES));
});

test('agentStartText', () => {
  const t = ab.agentStartText([card('c1', 'doing'), card('c2', 'todo')]);
  assert.ok(t.startsWith('[FULL BUILD ON]'), t);
  assert.ok(t.includes('- [c1] Card c1 (doing)'), t);
  assert.ok(t.includes(ab.DECISION_RULES), t);
  assert.match(ab.agentStartText([]), /make one card from the last thing you were asked, assign it to yourself, status "doing"/);
});

test('DECISION_RULES', () => {
  const r = ab.DECISION_RULES;
  for (const re of [/DECISION: /, /money/, /secret/, /cannot be restored/, /production/, /Full Build: needs you/, /never "blocked"/i, /Never wait for a reply/]) {
    assert.match(r, re);
  }
});

test('finishedReport: the report when every task card is done or all left, else null (Ruling 19 shares it with Stop)', () => {
  assert.equal(ab.finishedReport(build(), [card('c1', 'doing')], NOW), null);
  assert.equal(ab.finishedReport(build({ on: false }), [card('c1', 'done')], NOW), null);
  const done = ab.finishedReport(build({ paused: 'restart' }), [card('c1', 'done', 'karim', { result: 'ok' })], NOW);
  assert.equal(done.decision.kind, 'report');
  assert.ok(done.decision.text.startsWith('[FULL BUILD] Your task is finished'));
  assert.equal(done.state.on, false);
  assert.equal(done.state.finishedAt, NOW);
  assert.equal(done.state.paused, undefined);
  const left = ab.finishedReport(build(), [card('c1', 'doing', 'pam')], NOW);
  assert.match(left.decision.text, /\[c1\] \(left your task\)/);
  // The same answer as the Stop decision gives.
  assert.deepEqual(ab.onAgentStop(build(), input({ cards: [card('c1', 'done')] })), ab.finishedReport(build(), [card('c1', 'done')], NOW));
});

// ─── follow-up fixes (owner, 10 Dec 2026) ───────────────────────────────────

test('parseAgentBuilds keeps lastAskedAt, lastDoneAt and the memo (a list, 60 at most); bad values are dropped', () => {
  const memo = [];
  for (let i = 0; i < 70; i++) memo.push({ id: `k${i}`, title: `T${i}`, status: 'done', result: 'r' });
  memo.push({ id: 'bad1', title: 3, status: 'done' }, { id: 'bad2', title: 'x', status: 'nope' }, { title: 'no id', status: 'done' }, 7);
  const got = ab.parseAgentBuilds({ karim: {
    on: true, lastAskedAt: '2026-12-10T09:00:00.000Z', lastDoneAt: 'never', memo,
  } }).karim;
  assert.equal(got.lastAskedAt, '2026-12-10T09:00:00.000Z');
  assert.equal(got.lastDoneAt, undefined);
  assert.equal(got.memo.length, 60);
  assert.ok(!got.memo.some((m) => m.id === 'bad1' || m.id === 'bad2'));
  assert.equal(got.memo[0].id, 'k10', 'the oldest dropped');
  assert.deepEqual(got.memo[59], { id: 'k69', title: 'T69', status: 'done', result: 'r' }, 'the newest kept');
  assert.equal(ab.parseAgentBuilds({ ali: { on: true, memo: 'junk' } }).ali.memo, undefined);
  // The first form, an object by id, still reads.
  const old = ab.parseAgentBuilds({ ali: { on: true, memo: { c1: { title: 'Login', status: 'done', result: 'ok' } } } }).ali;
  assert.deepEqual(old.memo, [{ id: 'c1', title: 'Login', status: 'done', result: 'ok' }]);
});

test('the memo cuts each result to 300 characters, on reading and on noting', () => {
  const long = 'x'.repeat(1000);
  const parsed = ab.parseAgentBuilds({ ali: { on: true, memo: [{ id: 'c1', title: 'T', status: 'done', result: long }] } }).ali;
  assert.equal(parsed.memo[0].result.length, 300);
  assert.equal(ab.MEMO_RESULT_MAX, 300);
  const noted = ab.noteMemo(build({ cards: ['c1'] }), [card('c1', 'done', 'karim', { result: long })]);
  assert.equal(noted.memo[0].result, 'x'.repeat(300));
});

test('noteMemo: the task cards as last seen; the same object when nothing changed; 60 at most', () => {
  const s = build({ cards: ['c1', 'c2'] });
  const board = [card('c1', 'done', 'karim', { result: 'ok' }), card('c2', 'doing'), card('x', 'doing', 'ali')];
  const m = ab.noteMemo(s, board);
  assert.deepEqual(m.memo, [{ id: 'c1', title: 'Card c1', status: 'done', result: 'ok' }, { id: 'c2', title: 'Card c2', status: 'doing' }]);
  assert.equal(ab.noteMemo(m, board), m, 'unchanged');
  assert.equal(ab.noteMemo(build({ cards: [] }), []).memo, undefined, 'nothing seen, no memo');
  // A card that left the task stays in the memo.
  const left = ab.noteMemo(m, [card('c2', 'doing')]);
  assert.deepEqual(left.memo.find((x) => x.id === 'c1'), { id: 'c1', title: 'Card c1', status: 'done', result: 'ok' });
  const many = [];
  for (let i = 0; i < 60; i++) many.push({ id: `old${i}`, title: 'o', status: 'done' });
  const capped = ab.noteMemo(build({ cards: ['c1'], memo: many }), [card('c1', 'doing')]);
  assert.equal(capped.memo.length, 60);
  assert.ok(capped.memo.some((x) => x.id === 'c1') && !capped.memo.some((x) => x.id === 'old0'), 'the oldest that left goes first');
});

test('noteMemo with numeric ids: the oldest is dropped, not the highest number (no object key order)', () => {
  // Ids 100..159 seen first, then 5, 6, ... newer: the oldest (100) goes, never the small new ones.
  const many = [];
  for (let i = 100; i < 160; i++) many.push({ id: String(i), title: 'o', status: 'done' });
  const next = ab.noteMemo(build({ cards: ['5'], memo: many }), [card('5', 'doing')]);
  assert.equal(next.memo.length, 60);
  assert.ok(!next.memo.some((x) => x.id === '100'), 'the oldest dropped');
  assert.equal(next.memo[59].id, '5', 'the newest last');
  const again = ab.noteMemo({ ...next, cards: ['6'] }, [card('6', 'doing')]);
  assert.ok(again.memo.some((x) => x.id === '5') && !again.memo.some((x) => x.id === '101'));
  // Through the file, the order holds too.
  const round = ab.parseAgentBuilds(JSON.parse(JSON.stringify({ karim: again }))).karim;
  assert.deepEqual(round.memo.map((x) => x.id), again.memo.map((x) => x.id));
});

test('finishedReport names a card that left the board from the memo, with its result', () => {
  const s = build({ cards: ['c1', 'c2'], memo: [{ id: 'c1', title: 'Login', status: 'done', result: 'shipped' }] });
  const r = ab.finishedReport(s, [card('c2', 'done', 'karim', { result: 'green' })], NOW);
  assert.ok(r.decision.text.includes('- [c2] Card c2 (done) — green'), r.decision.text);
  assert.ok(r.decision.text.includes('- [c1] Login (done) — shipped (left your task)'), r.decision.text);
  // All left, one known to the memo.
  const all = ab.finishedReport(build({ cards: ['c1', 'c3'], memo: [{ id: 'c1', title: 'Login', status: 'done' }] }), [], NOW);
  assert.ok(all.decision.text.includes('- [c1] Login (done) (left your task)'), all.decision.text);
  assert.ok(all.decision.text.includes('- [c3] (left your task)'), all.decision.text);
});

test('agentWaiting: the Stop rule for "waiting on others", shared with the list', () => {
  const s = build({ cards: ['c1'] });
  assert.equal(ab.agentWaiting(s, [card('c1', 'doing')], false), false);
  assert.equal(ab.agentWaiting(s, [card('c1', 'doing')], true), true, 'reported, one card under review');
  assert.equal(ab.agentWaiting(s, [card('c1', 'blocked')], false), true);
  assert.equal(ab.agentWaiting(build({ cards: ['c1', 'c2'] }), [card('c1', 'doing'), card('c2', 'doing')], true), false, 'two free cards: work remains');
  assert.equal(ab.agentWaiting(build({ paused: 'stalled' }), [card('c1', 'blocked')], false), false);
  assert.equal(ab.agentWaiting(build({ on: false }), [card('c1', 'blocked')], false), false);
  assert.equal(ab.agentWaiting(s, [card('c1', 'done')], true), false, 'finished: the report comes, not waiting');
  // The same answer as the Stop decision.
  const stop = ab.onAgentStop(s, input({ cards: [card('c1', 'blocked')] }));
  assert.equal(stop.decision.kind, 'none');
});
