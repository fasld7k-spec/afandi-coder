'use strict';

/**
 * G4, an estimate before work: per model, cost per turn (cost ledger) and turns per finished card (turn
 * log + cards), computed by code (src/shared/modelEstimate.ts), read from the hive
 * (src/main/modelCostStore.ts), shown in MODELS.md, printed by `md-estimate` through the broker, and put
 * beside the Full Build plan. The manager's rule 11, the Full Build discussion, the meeting
 * recommendation request and the team lead skill tell him to state it, never guessed.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const me = loadTs('src/shared/modelEstimate.ts');
const mg = loadTs('src/shared/modelGuide.ts');
const fb = loadTs('src/shared/fullBuild.ts');
const tt = loadTs('src/shared/taskTimes.ts');
const words = loadTs('src/renderer/src/components/fullBuildEstimate.ts');
const store = loadTs('src/main/modelCostStore.ts');
const { IntegrationBroker } = loadTs('src/main/integrationBroker.ts');
const scripts = loadTs('src/shared/mdLimitsScript.ts');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const H = 3600_000;
const D = 24 * H;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const OPUS = 'claude|claude-opus-5-5';
const SOL = 'codex|gpt-6.1-sol';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

const MODEL_OF = { a: OPUS, god: OPUS, b: SOL };
const base = (o) => ({ rows: [], turns: [], logFrom: NOW - 60 * D, cards: [], modelOf: (id) => MODEL_OF[id], skip: (id) => id === 'god', now: NOW, ...o });

test('dollars: each cumulative row adds what it climbed; a drop is a restart; a new session counts whole', () => {
  const t = me.computeModelCosts(base({
    rows: [
      { agent_id: 'a', session_id: 's1', ts: NOW - 40 * D, usd: 5 }, // before the window: a baseline only
      { agent_id: 'a', session_id: 's1', ts: NOW - 20 * D, usd: 7 }, // +2
      { agent_id: 'a', session_id: 's1', ts: NOW - 19 * D, usd: 1 }, // the app restarted: +1
      { agent_id: 'a', session_id: 's1', ts: NOW - 18 * D, usd: 1.5 }, // +0.5
      { agent_id: 'a', session_id: 's2', ts: NOW - 10 * D, usd: 3 }, // a new session: +3
      { agent_id: 'a', session_id: 's2', ts: NOW - 9 * D }, // no usd: skipped, not a reset
      { agent_id: 'a', session_id: 's2', ts: NOW - 8 * D, usd: 3 }, // unchanged: +0
      { agent_id: 'god', session_id: 'g', ts: NOW - 5 * D, usd: 100 }, // the manager: left out
      { agent_id: 'b', session_id: 'sb', ts: NOW - 5 * D, usd: 2 },
      { agent_id: 'x', session_id: 'sx', ts: NOW - 5 * D, usd: 9 } // no model known: left out
    ],
    turns: [
      { agentId: 'a', ts: NOW - 45 * D }, // before the window
      { agentId: 'a', ts: NOW - 20 * D }, { agentId: 'a', ts: NOW - 10 * D }, { agentId: 'a', ts: NOW - 1 * D },
      { agentId: 'god', ts: NOW - 2 * D }, { agentId: 'god', ts: NOW - 1 * D },
      { agentId: 'b', ts: NOW - 4 * D },
      { agentId: 'a', ts: NOW + H } // in the future: never
    ]
  }));
  near(t.models.get(OPUS).usd, 6.5);
  assert.equal(t.models.get(OPUS).turns, 3);
  near(t.models.get(SOL).usd, 2);
  assert.equal(t.models.get(SOL).turns, 1);
  assert.equal(t.models.size, 2);
  assert.equal(t.from, NOW - 30 * D);
});

test('the window is cut to what both files still hold: the ledger\'s last trim, the log\'s first line', () => {
  const rows = [
    { agent_id: 'a', session_id: 'retention_carry', ts: NOW - 10 * D, usd: 50, model: 'retention_carry' },
    { agent_id: 'a', session_id: 's1', ts: NOW - 15 * D, usd: 2 }, // the trim's baseline line, verbatim
    { agent_id: 'a', session_id: 's1', ts: NOW - 5 * D, usd: 4 } // +2
  ];
  const turns = [{ agentId: 'a', ts: NOW - 12 * D }, { agentId: 'a', ts: NOW - 6 * D }, { agentId: 'a', ts: NOW - 3 * D }];
  const t = me.computeModelCosts(base({ rows, turns }));
  assert.equal(t.from, NOW - 10 * D);
  near(t.models.get(OPUS).usd, 2);
  assert.equal(t.models.get(OPUS).turns, 2);
  const later = me.computeModelCosts(base({ rows, turns, logFrom: NOW - 4 * D }));
  assert.equal(later.from, NOW - 4 * D);
  assert.equal(later.models.get(OPUS).turns, 1);
  near(later.models.get(OPUS).usd, 0); // the climb at -5 days is before the log begins
});

test('turns per card: the author\'s turns between start and done, split while several cards are in work', () => {
  const s = NOW - 9 * D;
  const t = me.computeModelCosts(base({
    rows: [{ agent_id: 'a', session_id: 's', ts: NOW - 50 * D, usd: 1 }], // the ledger reaches back past the window
    turns: [s + 1 * H, s + 2 * H, s + 4 * H, s + 6 * H].map((ts) => ({ agentId: 'a', ts })),
    cards: [
      { id: 'C-1', status: 'done', assignee: 'a', startedAt: iso(s), doneAt: iso(s + 2.5 * H) }, // 1 + 1/2
      { id: 'C-2', status: 'doing', assignee: 'a', startedAt: iso(s + 1.5 * H) }, // open: shares, never counted
      { id: 'C-3', status: 'done', assignee: 'z', coder: 'a', startedAt: iso(s + 3.5 * H), doneAt: iso(s + 5 * H) }, // 1/2
      { id: 'C-4', status: 'done', assignee: 'a', startedAt: iso(NOW - 40 * D), doneAt: iso(s - D) }, // began before the window
      { id: 'C-5', status: 'done', assignee: 'a', startedAt: iso(s + 7 * H), doneAt: iso(s + 8 * H) }, // no turn on file
      { id: 'C-6', status: 'done', assignee: 'a', doneAt: iso(s + 8 * H) }, // never started: no span
      { id: 'C-1', status: 'done', assignee: 'a', startedAt: iso(s), doneAt: iso(s + 7 * H) } // the archive's copy: the first wins
    ]
  }));
  assert.deepEqual(t.models.get(OPUS).cardTurns, [0.5, 1.5]);
  assert.equal(t.models.get(OPUS).turns, 4);
});

test('a card done, reopened and done again counts its fix rounds to its last write (taskTimes stamps)', () => {
  const s = NOW - 9 * D;
  // Through the real stamps: doing at s, done at +3h, reopened at +4h, done again at +7h. doneAt stays at +3h.
  let cards = tt.stampTaskTimes(undefined, [{ id: 'R-1', status: 'doing', assignee: 'a' }], iso(s)).tasks;
  for (const [status, at] of [['done', 3], ['doing', 4], ['Done', 7]]) cards = tt.stampTaskTimes(cards, [{ ...cards[0], status }], iso(s + at * H)).tasks;
  assert.equal(cards[0].doneAt, iso(s + 3 * H));
  assert.equal(cards[0].reopenedAt, iso(s + 4 * H));
  const t = me.computeModelCosts(base({
    rows: [{ agent_id: 'a', session_id: 's', ts: NOW - 50 * D, usd: 1 }],
    turns: [1, 2, 5, 6].map((h) => ({ agentId: 'a', ts: s + h * H })),
    cards
  }));
  assert.deepEqual(t.models.get(OPUS).cardTurns, [4]); // the two fix round turns count too
  assert.deepEqual(me.cardEnd(cards[0], NOW), { end: s + 7 * H, done: true });
  // Reopened and in work again ("In-Progress", any case): it is open, shares the author's turns, is not counted yet.
  const r2 = { id: 'R-2', status: 'In-Progress', assignee: 'b', startedAt: iso(s), doneAt: iso(s + 1 * H), reopenedAt: iso(s + 2 * H) };
  const r3 = { id: 'R-3', status: 'Completed', assignee: 'b', startedAt: iso(s + 2.5 * H), doneAt: iso(s + 4 * H) };
  const b = me.computeModelCosts(base({ rows: [{ agent_id: 'b', session_id: 's', ts: NOW - 50 * D, usd: 1 }], turns: [{ agentId: 'b', ts: s + 3 * H }], cards: [r2, r3] }));
  assert.deepEqual(b.models.get(SOL).cardTurns, [0.5]);
  assert.equal(me.cardEnd({ id: 'x', status: 'blocked' }, NOW), null);
});

test('review turns: the reviewer\'s turns inside the card\'s span, on the reviewer\'s model, shared with its own cards', () => {
  const s = NOW - 9 * D;
  const t = me.computeModelCosts(base({
    rows: [{ agent_id: 'a', session_id: 's', ts: NOW - 50 * D, usd: 1 }],
    turns: [{ agentId: 'a', ts: s + 1 * H }, { agentId: 'b', ts: s + 2 * H }, { agentId: 'b', ts: s + 4 * H }],
    cards: [
      { id: 'V-1', status: 'done', assignee: 'a', reviewer: 'b', startedAt: iso(s), doneAt: iso(s + 5 * H) },
      { id: 'V-2', status: 'done', assignee: 'b', startedAt: iso(s + 3 * H), doneAt: iso(s + 6 * H) },
      { id: 'V-3', status: 'done', assignee: 'a', reviewer: 'a', startedAt: iso(s + 7 * H), doneAt: iso(s + 8 * H) }, // own review: none
      { id: 'V-4', status: 'done', assignee: 'a', reviewer: 'god', startedAt: iso(s), doneAt: iso(s + 5 * H) } // the manager: left out
    ]
  }));
  assert.deepEqual(t.models.get(OPUS).cardTurns, [0.5, 0.5]); // V-1 and V-4 share a's one turn
  assert.deepEqual(t.models.get(OPUS).reviewTurns, []);
  assert.deepEqual(t.models.get(SOL).reviewTurns, [1.5]); // 1 + half of the turn shared with V-2
  assert.deepEqual(t.models.get(SOL).cardTurns, [0.5]);
});

test('a model gets numbers only with enough on file; the range is the quartiles of turns per card', () => {
  const ready = me.costStats({ usd: 12, turns: 40, cardTurns: [2, 4, 6, 8], reviewTurns: [1, 2, 3] });
  near(ready.usdPerTurn, 0.3);
  near(ready.writer.mean, 5);
  near(ready.writer.low, 3.5);
  near(ready.writer.high, 6.5);
  near(ready.review.mean, 2);
  near(ready.review.low, 1.5);
  near(ready.review.high, 2.5);
  assert.equal(me.costStats({ usd: 1, turns: 9, cardTurns: [3, 3, 3], reviewTurns: [] }).writer, null);
  assert.equal(me.costStats({ usd: 1, turns: 30, cardTurns: [3, 3], reviewTurns: [] }).writer, null);
  assert.equal(me.costStats(undefined).usdPerTurn, null);
  assert.equal(me.costLine({ usd: 12, turns: 40, cardTurns: [2, 4, 6, 8], reviewTurns: [1, 2, 3] }), 'cost: $0.30/turn, 5 turns/card (4 cards), 2 review turns/card (3 reviews), 40 turns');
  assert.equal(me.costLine({ usd: 4, turns: 20, cardTurns: [1], reviewTurns: [2, 2, 2] }), 'cost: $0.20/turn, as writer no estimate yet (1 card), 2 review turns/card (3 reviews), 20 turns');
  assert.equal(me.costLine({ usd: 1, turns: 6, cardTurns: [3], reviewTurns: [] }), 'cost: no estimate yet (6 turns, 1 card)');
  assert.equal(me.costLine({ usd: 0, turns: 0, cardTurns: [], reviewTurns: [] }), null);
  assert.equal(me.costLine(undefined), null);
});

test('a plan reads as <writer>:<cards>[/<reviewer>]; anything else is unreadable, never a guess', () => {
  const p = me.parsePlan('pam:3/omar, qwen3:8b:2  bad  x:0 y:abc z:501 opencode/minimax:2/qwen3:8b');
  assert.deepEqual(p.targets, [{ term: 'pam', cards: 3, reviewer: 'omar' }, { term: 'qwen3:8b', cards: 2 }, { term: 'opencode/minimax', cards: 2, reviewer: 'qwen3:8b' }]);
  assert.deepEqual(p.unreadable, ['bad', 'x:0', 'y:abc', 'z:501']);
  assert.match(p.errors[0], /"bad": write <writer>:<cards> or <writer>:<cards>\/<reviewer>/);
});

test('a term written in a sentence loses its trailing punctuation (omar. reads as omar)', () => {
  const p = me.parsePlan('staff: pam:3/omar. hoda:2; (karim:1/pam), `zed:2/omar`!');
  assert.deepEqual(p.targets, [{ term: 'pam', cards: 3, reviewer: 'omar' }, { term: 'hoda', cards: 2 }, { term: 'karim', cards: 1, reviewer: 'pam' }, { term: 'zed', cards: 2, reviewer: 'omar' }]);
  assert.deepEqual(p.unreadable, ['staff']); // "staff:" is not a term; its colon goes, the word stays unreadable
  assert.deepEqual(me.parsePlan('pam:3.').targets, [{ term: 'pam', cards: 3 }]);
  assert.deepEqual(me.parsePlan('qwen3:8b:2/qwen3:8b.').targets, [{ term: 'qwen3:8b', cards: 2, reviewer: 'qwen3:8b' }]);
  assert.deepEqual(me.parsePlan('pam:2 ??').unreadable, ['??']); // punctuation alone is still named, not dropped
});

const TABLE = {
  from: NOW - 30 * D, now: NOW,
  models: new Map([
    [OPUS, { usd: 12, turns: 40, cardTurns: [2, 4, 6, 8], reviewTurns: [] }],
    ['claude|claude-opus-4-8', { usd: 3, turns: 4, cardTurns: [1], reviewTurns: [] }],
    [SOL, { usd: 2, turns: 20, cardTurns: [3], reviewTurns: [1, 2, 3] }],
    ['opencode|minimax-free', { usd: 0, turns: 20, cardTurns: [4, 4, 4], reviewTurns: [] }]
  ])
};
const AGENTS = [{ id: 'pam-1', name: 'Pam', key: OPUS }, { id: 'hoda', name: 'Hoda', key: SOL }, { id: 'omar', name: 'Omar', key: SOL }];

test('a term is an agent (id or name), else a model id, else one model it is part of', () => {
  assert.deepEqual(me.resolveTerm('pam', AGENTS, TABLE), { key: OPUS, agent: 'Pam' });
  assert.deepEqual(me.resolveTerm('HODA', AGENTS, TABLE), { key: SOL, agent: 'Hoda' });
  assert.deepEqual(me.resolveTerm('claude-opus-5-5', AGENTS, TABLE), { key: OPUS });
  assert.deepEqual(me.resolveTerm('codex|gpt-6.1-sol', AGENTS, TABLE), { key: SOL });
  assert.deepEqual(me.resolveTerm('opus-5-5', AGENTS, TABLE), { key: OPUS });
  assert.match(me.resolveTerm('opus', AGENTS, TABLE).error, /fits claude-opus-5-5, claude-opus-4-8; name one|fits claude-opus-4-8, claude-opus-5-5; name one/);
  assert.match(me.resolveTerm('nobody', AGENTS, TABLE).error, /no agent on the floor and no model on file/);
});

test('md-estimate: writer turns x writer cost + review turns x reviewer cost, and says what it covers', () => {
  const e = me.estimatePlan(TABLE, 'Pam:3/omar hoda:2/pam opus:1 nobody:1 bad', AGENTS);
  const pam = e.lines[0];
  assert.equal(pam.status, 'ok');
  near(pam.turns, 15);
  near(pam.usd, 4.5);
  near(pam.review.turns, 6);
  near(pam.review.usd, 0.6);
  assert.deepEqual(e.lines.map((l) => l.status), ['ok', 'no-data', 'unknown', 'unknown']);
  assert.equal(e.lines[1].review.status, 'no-data');
  assert.equal(e.total.ready, true);
  assert.equal(e.total.scope, 'both');
  assert.equal(e.total.agents, 2);
  assert.equal(e.total.cards, 3);
  near(e.total.turns, 21);
  near(e.total.usd, 5.1);
  near(e.total.low, 3.6);
  near(e.total.high, 6.6);
  assert.deepEqual(e.total.missing, ['Hoda', 'opus', 'nobody', 'Pam (review)']);
  assert.deepEqual(e.total.unreadable, ['bad']);
  const text = me.estimateText(e);
  assert.match(text, /since 2026-11-10/);
  assert.match(text, /- writer Pam \(claude-opus-5-5\): 3 cards x 5 turns = 15 turns x \$0\.30 = \$4\.50 \(range \$3\.15 to \$5\.85\)/);
  assert.match(text, /\n {2}reviewer Omar \(gpt-6\.1-sol\): 3 cards x 2 review turns = 6 turns x \$0\.10 = \$0\.60 \(range \$0\.45 to \$0\.75\)/);
  assert.match(text, /- writer Hoda \(gpt-6\.1-sol\): 2 cards, no writer estimate yet \(on file: 20 turns, 1 finished card; needs 10 turns and 3 cards\)/);
  assert.match(text, /reviewer Pam \(claude-opus-5-5\): 2 cards, no review estimate yet \(on file: 40 turns, 0 reviews;/);
  assert.match(text, /- "bad": write/);
  assert.match(text, /Total, writers \+ reviewers: 2 agents, 3 cards, about 21 turns, about \$5\.10 \(range \$3\.60 to \$6\.60\)\. No estimate yet for Hoda, opus, nobody, Pam \(review\)\./);

  const writers = me.estimatePlan(TABLE, 'pam:2', AGENTS);
  assert.equal(writers.total.scope, 'writers');
  assert.match(me.estimateText(writers), /Total, writers only \(review not included\): 1 agent, 2 cards, about 10 turns, about \$3\.00 \(range \$2\.10 to \$3\.90\)\./);
  assert.equal(me.scopeText('both'), 'writers + reviewers');
  assert.equal(me.scopeText('some'), 'writers + some reviewers');
  assert.equal(me.scopeText('writers'), 'writers only (review not included)');

  // A mixed plan: Pam's reviewer is counted, minimax's cards have none. The total holds Omar's review, so it is
  // not "writers only".
  const mixed = me.estimatePlan(TABLE, 'pam:3/omar minimax-free:2', AGENTS);
  assert.equal(mixed.total.scope, 'some');
  near(mixed.total.usd, 5.1);
  assert.equal(mixed.total.agents, 3);
  assert.match(me.estimateText(mixed), /Total, writers \+ some reviewers: 3 agents, 5 cards, about 29 turns, about \$5\.10 \(range/);
  // A reviewer named but with no estimate yet is not counted: writers only, and the reviewer is missing.
  const unreviewed = me.estimatePlan(TABLE, 'pam:3/pam', AGENTS);
  assert.equal(unreviewed.total.scope, 'writers');
  assert.deepEqual(unreviewed.total.missing, ['Pam (review)']);

  const none = me.estimateText(me.estimatePlan(TABLE, 'hoda:4', AGENTS));
  assert.match(none, /Total: no estimate yet: too little work on file\. Say so; do not guess a number\./);
  assert.doesNotMatch(none, /\$/);
  // Before the app has built its first table: not ready yet, try in a minute.
  assert.match(me.estimateText(me.estimatePlan(null, 'pam:1', AGENTS)), /^md-estimate: not ready yet; .*Try again in a minute/);
  // A free model (or one whose engine reports no cost) is $0, and says why.
  assert.match(me.estimateText(me.estimatePlan(TABLE, 'minimax-free:2', AGENTS)), /= \$0 \(range \$0 to \$0\); no cost on file: a free model, or its engine reports none/);
});

test('MODELS.md carries each model\'s cost line and says how to get an estimate', () => {
  const line = mg.guideLine({ provider: 'claude', model: 'claude-opus-5-5', agents: ['Pam'], profile: null, cost: 'cost: $0.30/turn, 5 turns/card (4 cards, 40 turns)' });
  assert.match(line, /\| cost: \$0\.30\/turn, 5 turns\/card \(4 cards, 40 turns\)$/);
  const text = mg.renderModelGuide([{ provider: 'claude', model: 'claude-opus-5-5', agents: ['Pam'], profile: null, cost: 'cost: no estimate yet (6 turns, 1 card)' }]);
  assert.match(text, /"cost:" is this floor's own last 30 days: dollars per turn, turns per finished card as writer and as reviewer/);
  assert.match(text, /`md-estimate <writer>:<cards>\/<reviewer> \.\.\.` \(writers \+ reviewers; without reviewers, writers only\)/);
  assert.match(text, /cost: no estimate yet \(6 turns, 1 card\)/);
  const main = read('src/main/modelGuide.ts');
  assert.match(main, /readModelCosts\(root, modelOfAgent, \(agentId\) => !!reg\.agents\[agentId\]\?\.isGod\)/);
  assert.match(main, /m\.cost = m\.model \? costLine\(/);
});

function hiveDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-estimate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the store reads the ledger, the turn log and live and archived cards from the hive', async (t) => {
  const root = hiveDir(t);
  const s = NOW - 20 * D;
  const rows = [{ agent_id: 'old', session_id: 'o', ts: NOW - 26 * D, usd: 1 }];
  const log = [{ ts: NOW - 25 * D, kind: 'app-start' }];
  const archived = [];
  // Pam: 12 turns over 4 cards of 3 turns each, $0.25 a turn.
  for (let c = 0; c < 4; c++) {
    const start = s + c * D;
    for (let k = 1; k <= 3; k++) {
      log.push({ ts: start + k * H, kind: 'hook-seen', event: k === 3 ? 'StopFailure' : 'Stop', agentId: 'pam-1' });
      log.push({ ts: start + k * H + 1, kind: 'hook-seen', event: 'UserPromptSubmit', agentId: 'pam-1' });
      rows.push({ agent_id: 'pam-1', session_id: 'p', ts: start + k * H, input: 1, output: 1, cache_read: 0, cache_creation: 0, model: 'claude-opus-5-5', usd: 0.25 * (c * 3 + k) });
    }
    archived.push({ id: `S-${c}`, title: 'x', status: 'done', assignee: 'pam-1', startedAt: iso(start), doneAt: iso(start + 4 * H) });
  }
  fs.writeFileSync(path.join(root, 'cost-ledger.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n{"agent_id":"pam-1","usd":`);
  fs.writeFileSync(path.join(root, 'log.jsonl'), `${log.map((e) => JSON.stringify(e)).join('\n')}\n`);
  fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks: [archived[0]] }));
  fs.writeFileSync(path.join(root, 'tasks-archive.json'), JSON.stringify({ tasks: archived.slice(1) }));

  const table = await store.readModelCosts(root, (id) => (id === 'pam-1' ? OPUS : undefined), () => false, NOW);
  const m = table.models.get(OPUS);
  assert.equal(m.turns, 12);
  near(m.usd, 3); // the first row of the session counts whole, the rest climb by 0.25: 12 x 0.25 in all
  assert.deepEqual(m.cardTurns, [3, 3, 3, 3]);
  assert.equal(table.from, NOW - 25 * D); // the log's first line, later than the ledger's

  // Before the first table: not ready yet.
  assert.match(store.estimateAnswer('pam:2').text, /not ready yet; .*Try again in a minute/);
  assert.equal(store.withPlanEstimate({ phase: 'discuss', staff: 'pam:2' }).estimate.ready, false);
  store.setModelCosts(table, [{ id: 'pam-1', name: 'Pam', key: OPUS }]);
  const ans = store.estimateAnswer('pam:2');
  assert.equal(ans.lines[0].status, 'ok');
  assert.match(ans.text, /- writer Pam \(claude-opus-5-5\): 2 cards x 3 turns = 6 turns/);
  const discussed = store.withPlanEstimate({ phase: 'discuss', staff: 'pam:2 ??' });
  assert.equal(discussed.estimate.ready, true);
  assert.equal(discussed.estimate.scope, 'writers');
  assert.equal(discussed.estimate.cards, 2);
  assert.equal(discussed.estimate.turns, 6);
  assert.deepEqual(discussed.estimate.unreadable, ['??']);
  assert.equal(store.withPlanEstimate({ phase: 'discuss', staff: 'nobody:2' }).estimate.ready, false);
  assert.equal('estimate' in store.withPlanEstimate({ phase: 'building', staff: 'pam:2' }), false);
  assert.equal('estimate' in store.withPlanEstimate({ phase: 'discuss' }), false);

  const parsed = store.parseTurnLog('{"ts":5,"kind":"app-start"}\n{"ts":9,"kind":"hook-seen","event":"Stop","agentId":"a"}\nbroken\n');
  assert.equal(parsed.logFrom, 5);
  assert.deepEqual(parsed.turns, [{ agentId: 'a', ts: 9 }]);
  assert.deepEqual(await store.readModelCosts(path.join(root, 'missing'), () => OPUS, () => false, NOW).then((x) => x.models.size), 0);
  // Only the tail of a big file is read; its cut first line is dropped.
  const big = path.join(root, 'big.jsonl');
  fs.writeFileSync(big, 'aaaa\nbbbb\ncccc\n');
  assert.equal(await store.tail(big, 7), 'cccc\n');
  assert.equal(await store.tail(big, 100), 'aaaa\nbbbb\ncccc\n');
  assert.equal(await store.tail(path.join(root, 'none'), 7), '');
  assert.match(read('src/main/modelCostStore.ts'), /fh = await open\(path, 'r'\)/);
});

function run(file, args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [file, ...args], { env: { ...process.env, MD_BROKER_URL: '', MD_BROKER_TOKEN: '', AGENT_DIR: '', ...env }, timeout: 30_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

test('md-estimate asks the broker with its words and prints the app\'s answer; md-limits still takes none', async (t) => {
  const dir = hiveDir(t);
  const asked = [];
  const broker = new IntegrationBroker({
    getRecord: () => undefined,
    getSecret: () => undefined,
    estimate: (plan) => { asked.push(plan); return { tableReady: true, lines: [{ term: 'pam', status: 'ok' }], total: { ready: false }, errors: [], from: 1, text: `ESTIMATE for ${plan}` }; }
  });
  const started = await broker.start(0);
  assert.ok(started.ok);
  t.after(() => broker.stop());
  const token = broker.grant('god', []);
  const env = { MD_BROKER_URL: broker.url(), MD_BROKER_TOKEN: token };
  const est = path.join(dir, 'md-estimate.cjs');
  fs.writeFileSync(est, scripts.MD_ESTIMATE_SCRIPT);
  const lim = path.join(dir, 'md-limits.cjs');
  fs.writeFileSync(lim, scripts.MD_LIMITS_SCRIPT);

  const r = await run(est, ['pam:3/omar', 'claude-opus-5-5:2'], env);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'ESTIMATE for pam:3/omar claude-opus-5-5:2');
  assert.deepEqual(asked, ['pam:3/omar claude-opus-5-5:2']);
  const j = await run(est, ['pam:3', '--json'], env);
  assert.equal(j.code, 0, j.stderr);
  assert.deepEqual(Object.keys(JSON.parse(j.stdout)), ['lines', 'total', 'errors', 'from', 'tableReady']);
  const bare = await run(est, [], env);
  assert.notEqual(bare.code, 0);
  assert.match(bare.stderr, /usage: md-estimate <writer>:<cards>\[\/<reviewer>\] \.\.\. \[--json\]/);
  const flag = await run(est, ['--fast', 'pam:1'], env);
  assert.match(flag.stderr, /unknown option --fast/);
  const refused = await run(est, ['pam:1'], { ...env, MD_BROKER_TOKEN: 'nope' });
  assert.notEqual(refused.code, 0);

  const limits = await run(lim, ['pam:3'], env);
  assert.notEqual(limits.code, 0);
  assert.match(limits.stderr, /unknown option pam:3; usage: md-limits \[--json\]/);
  // No estimate wired: the route is 404 and the script says the app is too old.
  const bare404 = new IntegrationBroker({ getRecord: () => undefined, getSecret: () => undefined });
  await bare404.start(0);
  t.after(() => bare404.stop());
  const old = await run(est, ['pam:1'], { MD_BROKER_URL: bare404.url(), MD_BROKER_TOKEN: bare404.grant('god', []) });
  assert.match(old.stderr, /does not estimate plans yet/);
});

test('every agent gets md-estimate on its PATH and PROTOCOL.md says what it prints', () => {
  const shims = read('src/main/hive/runtimeShims.ts');
  assert.match(shims, /\['md-estimate', MD_ESTIMATE_SCRIPT\]/);
  const docs = read('src/main/hive/docs.ts');
  assert.match(docs, /## Cost estimate: \\`md-estimate\\`/);
  assert.match(docs, /"no estimate yet" means too little work on file: say so, never put a number of your own in its place\./);
  assert.match(read('src/main/index.ts'), /estimate: \(plan\) => estimateAnswer\(plan\)/);
});

function godPrompt(t) {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = hiveDir(t);
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  return hive.injectedPrompt({ provider: 'claude', cwd: home, id: 'god', name: 'M', isGod: true }, path.join(root, 'agents', 'god'), root, false, false);
}

test('rule 11: a plan for approval states agents, cards, turns and cost from md-estimate, never guessed', (t) => {
  const god = godPrompt(t);
  const rule = god.slice(god.indexOf('11. PLAN FIRST'), god.indexOf('12. REVIEW BEFORE DONE'));
  assert.match(rule, /Say roughly what it costs \(free or L1 to L4, and the plan left on those accounts\); a plan of 3 or more cards, a Full Build discussion and an opinion meeting recommendation state the agents, cards, expected turns and cost that `md-estimate <writer>:<cards>\/<reviewer> \.\.\.` prints: writers \+ reviewers, writers \+ some reviewers when only some terms name one, or writers only \(review not included\) when none does\. Run it, never guess these numbers, and where it says "no estimate yet", say that\./);
  assert.equal(rule.match(/roughly what it costs/g).length, 1);
});

test('Full Build: the manager writes "staff" and shows md-estimate\'s numbers; the app keeps his line', () => {
  const d = fb.discussRequest({ projectId: 'shop', projectName: 'Shop', goal: '', buildPath: 'H:/p/build.json', briefPath: 'H:/p/brief.md', decisionsPath: 'H:/p/decisions.md' });
  assert.match(d.body, /Also "staff": each writer, its cards and its reviewer as md-estimate takes them \("pam:3\/omar hoda:2\/pam"\); name every reviewer, or the estimate is writers \+ some reviewers \(some named\) or writers only \(review not included\)\./);
  assert.match(d.body, /with the agents, cards, expected turns and cost that `md-estimate <your staff line>` prints \(writers \+ reviewers, writers \+ some reviewers, or writers only \(review not included\), as it says; never guessed; "no estimate yet" when it says so\)/);
  // The 300 character cap cuts between terms, never inside one.
  const terms = Array.from({ length: 30 }, (_, i) => `writer${i}:${i + 1}/reviewer${i}`);
  const long = fb.staffLine(terms.join(', '));
  assert.ok(long.length <= 300 && long.length > 250, String(long.length));
  assert.deepEqual(long.split(' '), terms.slice(0, long.split(' ').length));
  assert.equal(fb.parseBuildState({ phase: 'discuss', staff: terms.join(' ') }, 'shop').staff, long);
  const s = fb.parseBuildState({ phase: 'discuss', staff: '  pam:3 hoda:2 ', checklist: [] }, 'shop');
  assert.equal(s.staff, 'pam:3 hoda:2');
  assert.equal('staff' in fb.parseBuildState({ phase: 'discuss', staff: 7 }, 'shop'), false);
  assert.equal(fb.withAppFields(s, { turns: 3, staff: 'old:1' }).staff, 'pam:3 hoda:2');
  assert.equal('staff' in fb.withAppFields({ ...s, staff: undefined }, { staff: 'old:1' }), false);
  assert.match(read('src/main/ipc/hiveIpc.ts'), /ipcMain\.handle\('fullbuild:list', \(\) => fullBuildList\(deps\.hive\)\.map\(withPlanEstimate\)\)/);
});

test('the meeting recommendation request asks for md-estimate\'s numbers', () => {
  const src = read('src/shared/meetingMail.ts');
  assert.match(src, /and the cards it would make, with the agents, cards, expected turns and cost that',\n\s*'`md-estimate <writer>:<cards>\/<reviewer> \.\.\.` prints for them \(writers \+ reviewers, writers \+ some reviewers,',\n\s*'or writers only \(review not included\), as it says; never guessed; "no estimate yet" when it says so\)\. You',/);
});

test('the team lead skill\'s plan step runs md-estimate', () => {
  const skill = read('resources/skills/md-team-lead/SKILL.md');
  const plan = skill.slice(skill.indexOf('### Plan first'), skill.indexOf('### Staffing'));
  assert.match(plan, /6\. Put `md-estimate <writer>:<cards>\/<reviewer> \.\.\.` output in the plan: agents, cards, turns, cost \(writers \+ reviewers, writers \+ some reviewers, or writers only\); never guessed \(rule 11\)\./);
  // What rule 4 covers is spelled out again (review M7).
  assert.match(skill, /only rule 4 matters \(money, deleting data, a production deploy, a change of scope\) go to the human\./);
  assert.ok(skill.split(/\s+/).filter(Boolean).length < 1000);
});

test('the owner sees the estimate beside Build it, in every language, outside the chat views', () => {
  const bar = read('src/renderer/src/components/FullBuildBar.tsx');
  assert.match(bar, /s\.phase === 'discuss' && s\.estimate !== undefined && <EstimateLine e=\{s\.estimate\} \/>/);
  assert.match(bar, /import \{ EstimateLine \} from '\.\/EstimateLine';/, 'one estimate line, shared with the meeting bubble');
  assert.doesNotMatch(bar, /function EstimateLine/);
  const line = read('src/renderer/src/components/EstimateLine.tsx');
  assert.match(line, /t\('fullBuild\.estimate', \{ scope, agents:/);
  assert.match(line, /both: 'fullBuild\.estimateScopeBoth',\s*some: 'fullBuild\.estimateScopeSome',\s*writers: 'fullBuild\.estimateScopeWriters'/);
  assert.match(line, /t\(SCOPE_KEY\[e\.scope\] \?\? SCOPE_KEY\.writers\)/);
  assert.match(line, /t\('fullBuild\.noEstimate'\)/);
  assert.match(line, /t\('fullBuild\.estimateMissing'/);
  assert.match(line, /e\.unreadable\.length > 0 && .*t\('fullBuild\.estimateUnreadable', \{ terms: w\.unreadable \}\)/);
  assert.match(line, /estimateWords\(e, i18n\.language\)/);
  assert.match(line, /title=\{t\('fullBuild\.estimateHint'\)\}/);
  const dir = path.join(ROOT, 'src/renderer/src/i18n/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  for (const f of files) {
    const fbk = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).fullBuild;
    for (const k of ['estimate', 'estimateMissing', 'noEstimate', 'estimateHint', 'estimateScopeBoth', 'estimateScopeSome', 'estimateScopeWriters', 'estimateUnreadable']) assert.ok(typeof fbk[k] === 'string' && fbk[k], `${f} fullBuild.${k}`);
    assert.ok(fbk.estimateUnreadable.includes('{{terms}}'), f);
    for (const v of ['{{scope}}', '{{agents}}', '{{cards}}', '{{turns}}', '{{usd}}', '{{low}}', '{{high}}']) assert.ok(fbk.estimate.includes(v), `${f} ${v}`);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8')).fullBuild;
  assert.match(ar.estimate, /التقدير/);
  assert.match(ar.noEstimate, /لا تقدير بعد/);
  assert.doesNotMatch(ar.estimate, /Estimate/);
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8')).fullBuild;
  assert.equal(en.estimateScopeBoth, me.scopeText('both'));
  assert.equal(en.estimateScopeSome, me.scopeText('some'));
  assert.equal(en.estimateScopeWriters, me.scopeText('writers'));
  assert.notEqual(ar.estimateScopeSome, en.estimateScopeSome);
});

test('the bar\'s numbers are in the owner\'s language; Arabic joins names with «، »', () => {
  const e = { ready: true, scope: 'both', agents: 2, cards: 1234, turns: 21.4, usd: 4.5, low: 1234.4, high: 0.004, missing: ['Hoda', 'Omar (review)'], unreadable: ['??', 'x:0'] };
  const en = words.estimateWords(e, 'en');
  assert.equal(en.cards, '1,234');
  assert.equal(en.turns, '21');
  assert.equal(en.usd, '$4.50');
  assert.equal(en.low, '$1,234');
  assert.equal(en.high, '<$0.01');
  assert.equal(en.missing, 'Hoda, Omar (review)');
  const ar = words.estimateWords(e, 'ar');
  assert.equal(ar.missing, 'Hoda، Omar (review)');
  assert.equal(ar.unreadable, '??، x:0');
  assert.doesNotMatch(`${ar.cards}${ar.usd}`, /[\u0660-\u0669]/); // Latin digits here; the digits preference applies after
  assert.match(ar.usd, /4.50/);
  assert.equal(words.estimateWords(e, 'xx-not-a-locale!').usd, '$4.50');
});

test('the meeting recommendation carries a staff line; the owner sees the app\'s estimate of it in the bubble', () => {
  const mt = loadTs('src/shared/meeting.ts');
  // Its last "staff:" line, markdown marks allowed, cleaned as Full Build's.
  assert.equal(mt.recommendationStaff('Go with 2.\n\nstaff: pam:3/omar, hoda:2/pam'), 'pam:3/omar hoda:2/pam');
  assert.equal(mt.recommendationStaff('Plan\r\n- **Staff:** `pam:3/omar`\r\n'), 'pam:3/omar');
  assert.equal(mt.recommendationStaff('staff: old:1\nmore\nStaff: pam:2 ??'), 'pam:2 ??', 'the last one wins; unreadable terms stay to be listed');
  // No staff line, prose, or nothing that reads: none, and nothing breaks.
  for (const text of ['Go with 2.', 'Staff: Pam and Omar will do it', 'staffing: pam:3', 'staff:', '', 'a\u0000staff: x', null, 42, { text: 'staff: pam:1' }]) {
    assert.equal(mt.recommendationStaff(text), '', JSON.stringify(text));
  }
  assert.equal(mt.recommendationStaff(`staff: ${'x'.repeat(50_000)} pam:1`), '');
  const terms = Array.from({ length: 40 }, (_, i) => `w${i}:${i + 1}/r${i}`).join(' ');
  assert.ok(mt.recommendationStaff(`staff: ${terms}`).length <= 300, 'capped as Full Build\'s staff line');

  // The request asks for the line.
  const mail = read('src/shared/meetingMail.ts');
  assert.match(mail, /'End it with one line "staff: " and the same <writer>:<cards>\/<reviewer> terms you gave md-estimate \(for example',\n\s*'"staff: pam:3\/omar hoda:2\/pam"\); the app shows the owner its own estimate of that line under your recommendation\.',/);

  // Main estimates the current recommendation's line; the view asks once per recommendation while the owner decides.
  const ipc = read('src/main/ipc/meetingIpc.ts');
  assert.match(ipc, /ipcMain\.handle\('meeting:estimate', \(_evt, id: unknown\): PlanSummary \| null => \{/);
  assert.match(ipc, /recommendationStaff\(currentRecommendation\(rec\)\?\.text\)/);
  assert.match(ipc, /return staff \? planSummary\(staff\) : null;/);
  const conv = read('src/renderer/src/views/chat/GroupConversation.tsx');
  assert.match(conv, /rec\.step === 'awaiting-owner' && !rec\.godSilent \? rec\.recommendations\[rec\.recommendations\.length - 1\]\?\.at \?\? 0 : 0/);
  assert.match(conv, /window\.cth\.meetingEstimate\(meetingId\)/);
  assert.match(conv, /estimate=\{i === latestRec && estimate\?\.id === rec\.id && estimate\.at === r\.at \? estimate\.e : undefined\}/);
  const bubble = read('src/renderer/src/views/chat/RecommendationBubble.tsx');
  assert.match(bubble, /import \{ EstimateLine \} from '@\/components\/EstimateLine';/, 'the bar\'s own line, not a copy');
  assert.match(bubble, /\{p\.deciding && !replaced && p\.estimate && \(\s*<div className="mc-wa-rec-estimate"><EstimateLine e=\{p\.estimate\} \/><\/div>/);
  assert.match(read('src/renderer/src/views/chat/chat.css'), /\.mc-wa-rec-estimate \{/);
});
