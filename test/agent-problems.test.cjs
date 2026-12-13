'use strict';
/** Agents' problems reach the manager (plan 2026-12-09, Phase 3): shared/agentProblems.ts, main/agentProblems.ts,
 *  LimitWatch.limitHitFor, and the [ATTENTION] line surviving the unchanged roster signature. */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const ap = loadTs('src/shared/agentProblems.ts');
const main = loadTs('src/main/agentProblems.ts');
const { LimitWatch } = loadTs('src/main/limitWatch.ts');
const { rosterSignature } = loadTs('src/shared/rosterSignature.ts');

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const MIN = 60_000;

test('problemsOf: nothing wrong is an empty list', () => {
  assert.deepEqual(ap.problemsOf({}, NOW), []);
  assert.deepEqual(ap.problemsOf({ stuckQueue: 0, degraded: null, screenHeld: null, ended: null, limitHit: null }, NOW), []);
});

test('problemsOf: a screen hold counts only after two minutes; a needs a fix notice fades after 30', () => {
  assert.deepEqual(ap.problemsOf({ screenHeld: { reason: 'prompt-pending', since: NOW - 60_000 } }, NOW), []);
  const held = ap.problemsOf({ screenHeld: { reason: 'prompt-pending', since: NOW - 3 * MIN } }, NOW);
  assert.deepEqual(held, [{ kind: 'screenHeld', reason: 'prompt-pending', since: NOW - 3 * MIN }]);
  assert.equal(ap.problemsOf({ degraded: { reason: 'proxy-bind', at: NOW - 10 * MIN } }, NOW).length, 1);
  assert.equal(ap.problemsOf({ degraded: { reason: 'proxy-bind', at: NOW - 31 * MIN } }, NOW).length, 0);
});

test('problemsOf: exit verdicts; a print mode run that finished is not a problem', () => {
  assert.equal(ap.exitVerdict({ exitCode: 1 }), 'crashed');
  assert.equal(ap.exitVerdict({ exitCode: 0, signal: 9 }), 'killed');
  assert.equal(ap.exitVerdict({ exitCode: 0 }), 'exited');
  assert.deepEqual(ap.problemsOf({ ended: { exitCode: 0, printMode: true, at: NOW } }, NOW), []);
  const [p] = ap.problemsOf({ ended: { exitCode: 2, at: NOW - 5 * MIN } }, NOW);
  assert.deepEqual(p, { kind: 'exited', reason: 'crashed', since: NOW - 5 * MIN, exitCode: 2 });
});

test('attentionLine: only agents with problems, never the manager, null when none', () => {
  const rows = [
    { id: 'god', name: 'Sayed', isGod: true, problems: [{ kind: 'degraded', reason: 'hook-command', since: NOW }] },
    { id: 'pam', name: 'Pam', problems: [] },
    { id: 'hoda', name: 'Hoda', problems: [{ kind: 'screenHeld', reason: 'prompt-pending', since: NOW - 6 * MIN }, { kind: 'stuckQueue', count: 2, since: null }] },
    { id: 'jim', name: 'Jim', problems: [{ kind: 'exited', reason: 'crashed', exitCode: 1, since: NOW - 2 * MIN }] },
    { id: 'kev', problems: [{ kind: 'limitHit', since: NOW - MIN, resetsAt: NOW + 120 * MIN }] },
    { id: 'bad', problems: [{ kind: 'nonsense' }] }
  ];
  assert.equal(
    ap.attentionLine(rows, NOW),
    '[ATTENTION] hoda "Hoda": screen held (prompt-pending) for 6m, 2 queued messages stuck in its box; '
      + 'jim "Jim": crashed exit 1, no terminal for 2m; kev: out of plan for 60s, resets in 2h.'
  );
  assert.equal(ap.attentionLine([rows[0], rows[1]], NOW), null);
  assert.equal(ap.attentionLine([], NOW), null);
});

test('attentionLine: a big list names a few and counts the rest', () => {
  const rows = Array.from({ length: ap.ATTENTION_MAX_AGENTS + 3 }, (_, i) => ({ id: `a${i}`, problems: [{ kind: 'stuckQueue', count: 1, since: null }] }));
  const line = ap.attentionLine(rows, NOW);
  assert.match(line, /; \+3 more in fleet\.json\.$/);
  assert.match(line, /1 queued message stuck in its box/);
});

test('attentionOf and the roster signature: clocks do not change it, a new problem does', () => {
  const roster = (att) => `${att ? `${att}\n` : ''}[LIVE ROSTER — auto-injected from x, snapshot 3s ago] 1 ACTIVE agent(s): pam "Pam" (agent, active 12s ago).`;
  const a = ap.attentionLine([{ id: 'jim', problems: [{ kind: 'exited', reason: 'crashed', exitCode: 1, since: NOW - 2 * MIN }] }], NOW);
  const b = ap.attentionLine([{ id: 'jim', problems: [{ kind: 'exited', reason: 'crashed', exitCode: 1, since: NOW - 2 * MIN }] }], NOW + 7 * MIN);
  assert.equal(ap.attentionOf(roster(a)), a);
  assert.equal(ap.attentionOf(roster(null)), '');
  assert.equal(rosterSignature(roster(a)), rosterSignature(roster(b)));
  assert.notEqual(rosterSignature(roster(a)), rosterSignature(roster(null)));
});

test('main problemsFor: gathers each source; an ended record is ignored while the agent runs', () => {
  main.noteStuckReport(1, { hoda: 2, junk: 'x', neg: -1 });
  main.noteStuckReport(2, { hoda: 1 });
  assert.equal(main.stuckCount('hoda'), 3);
  assert.equal(main.stuckCount('junk'), 0);
  main.forgetStuckSender(2);
  assert.equal(main.stuckCount('hoda'), 2);
  const sources = {
    hive: { degradedFor: (id) => (id === 'hoda' ? { reason: 'proxy-bind', at: NOW - MIN } : null) },
    ptySubmitter: { screenHeldFor: () => { throw new Error('boom'); } },
    limitWatch: { limitHitFor: () => null },
    endedAgents: new Map([['hoda', { exitCode: 1, at: NOW - MIN }]]),
    liveAgents: new Set(['hoda'])
  };
  const ps = main.problemsFor(sources, 'hoda', NOW);
  assert.deepEqual(ps.map((p) => p.kind), ['stuckQueue', 'degraded']);
  sources.liveAgents = new Set();
  assert.deepEqual(main.problemsFor(sources, 'hoda', NOW).map((p) => p.kind), ['exited', 'stuckQueue', 'degraded']);
  main.noteStuckReport(1, {});
  assert.equal(main.stuckCount('hoda'), 0);
});

test('LimitWatch.limitHitFor: held from the hit until plan is back or the unknown reset hour passes', () => {
  const clock = { now: NOW };
  const w = new LimitWatch({
    agents: () => [{ id: 'yasser', name: 'Yasser', provider: 'claude' }],
    accounts: () => [],
    tellManager: () => {},
    log: () => {},
    alert: () => {},
    now: () => clock.now
  });
  assert.equal(w.limitHitFor('yasser'), null);
  w.noteTurnError('yasser', 'rate_limit');
  assert.deepEqual(w.limitHitFor('yasser'), { since: NOW, resetsAt: null });
  clock.now = NOW + 30 * MIN;
  w.noteTurnError('yasser', 'rate_limit');
  assert.deepEqual(w.limitHitFor('yasser'), { since: NOW, resetsAt: null });
  clock.now = NOW + 61 * MIN;
  assert.equal(w.limitHitFor('yasser'), null);
});
