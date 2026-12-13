'use strict';

// Plan 9 Dec 2026, Phase 2 (design/plan-2026-12-09.md): Hoda ran out of plan, nothing said so,
// and Hoda 2 (same model, another account, 90% left) was never used. Twins in god's roster,
// the wording that sends work to the twin first, and one limit-hit notice per agent per reset.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const lh = loadTs('src/shared/limitHit.ts');
const lt = loadTs('src/shared/limitsText.ts');
const { LimitWatch } = loadTs('src/main/limitWatch.ts');

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const row = (engine, key, windows, extra = {}) => ({
  engine, ...(key ? { key } : {}), state: 'ok', windows, asOf: NOW - 60_000, plan: null, apiKey: false,
  fromAgent: null, source: null, failed: false, label: null, ...extra
});
const accounts = [
  { id: 'sayed', engine: 'claude', default: true, agents: [] },
  { id: 'claude2', engine: 'claude', agents: ['yasser', 'hany'] },
  { id: 'hoda', engine: 'antigravity', default: true, agents: [] },
  { id: 'hoda2', engine: 'antigravity', agents: ['hoda-2'] }
];
const agents = [
  { id: 'god', name: 'Eng. Sayed', provider: 'claude', model: 'claude-opus-5-5', isGod: true },
  { id: 'hany', name: 'Hany', provider: 'claude', model: 'claude-opus-5-5' },
  { id: 'yasser', name: 'Yasser', provider: 'claude', model: 'claude-fable-5-2' },
  { id: 'hoda', name: 'Hoda', provider: 'antigravity', model: 'gemini-4-hydrogen-high' },
  { id: 'hoda-2', name: 'Hoda 2', provider: 'antigravity', model: 'gemini-4-hydrogen-high' },
  { id: 'mariam', name: 'Mariam', provider: 'opencode', model: 'opencode/big-pickle' }
];
const gem = (used, resetsAt = NOW + 3 * H) => ({ kind: 'other', name: '5 hour', group: 'Gemini Models', usedPercent: used, resetsAt });
const snapOf = (hodaUsed, hoda2Used) => ({
  readAt: NOW,
  engines: [
    row('claude', undefined, [{ kind: '5h', usedPercent: 20, resetsAt: NOW + 4 * H }]),
    row('claude', 'claude#claude2', [{ kind: '5h', usedPercent: 40, resetsAt: NOW + 4 * H }]),
    row('antigravity', undefined, [gem(hodaUsed), { kind: 'other', name: '5 hour', group: 'Claude Models', usedPercent: 5, resetsAt: NOW + H }]),
    row('antigravity', 'antigravity#hoda2', [gem(hoda2Used)])
  ]
});

/* ---- twins ---------------------------------------------------------------- */

test('twin: the same model on another account, with what it has left', () => {
  const snap = snapOf(100, 10);
  const t = lh.findTwin(agents[3], agents, snap, accounts, NOW);
  assert.deepEqual(t, { id: 'hoda-2', name: 'Hoda 2', left: 90 });
  assert.equal(lh.twinWords(t), 'twin: Hoda 2 90% left');
  // And the other way round, while Hoda has plan left; at 0% she is no place for work.
  assert.equal(lh.findTwin(agents[4], agents, snapOf(50, 10), accounts, NOW).id, 'hoda');
  assert.equal(lh.findTwin(agents[4], agents, snap, accounts, NOW), null);
});

test('twin: never the manager, never the same account, never another model', () => {
  const snap = snapOf(0, 0);
  // Hany runs the manager's model on another account, but the manager takes no work.
  assert.equal(lh.findTwin(agents[1], agents, snap, accounts, NOW), null);
  // Yasser's model runs nowhere else.
  assert.equal(lh.findTwin(agents[2], agents, snap, accounts, NOW), null);
  // Two agents on one account are not twins.
  const same = [...agents, { id: 'hoda-3', name: 'Hoda 3', provider: 'antigravity', model: 'gemini-4-hydrogen-high' }];
  assert.equal(lh.findTwin(agents[3], same, snap, accounts, NOW).id, 'hoda-2');
  // An engine with no limits has no account to differ: no twin is made up.
  assert.equal(lh.findTwin(agents[5], agents, snap, accounts, NOW), null);
});

test('twin: no reading yet says so; an agent on hold is skipped', () => {
  const t = lh.findTwin(agents[3], agents, null, accounts, NOW);
  assert.equal(lh.twinWords(t), 'twin: Hoda 2 no reading');
  const held = agents.map((a) => (a.id === 'hoda-2' ? { ...a, onHold: true } : a));
  assert.equal(lh.findTwin(agents[3], held, snapOf(0, 0), accounts, NOW), null);
});

test('plan left reads the model\'s own Antigravity group, not another group at 0', () => {
  const r = { ...row('antigravity', undefined, [gem(30), { kind: 'other', name: '5 hour', group: 'Claude Models', usedPercent: 100, resetsAt: NOW + H }]) };
  assert.equal(lt.planLeftPercent(r, NOW, 'gemini-4-hydrogen-high'), 70);
  assert.equal(lt.planLeftPercent(r, NOW), 0);
  assert.equal(lt.exhaustedResetAt(r, NOW, 'gemini-4-hydrogen-high'), null);
  assert.equal(lt.exhaustedResetAt(r, NOW), NOW + H);
  // A window whose reset has passed counts as full again.
  assert.equal(lt.planLeftPercent(row('codex', undefined, [{ kind: 'weekly', usedPercent: 100, resetsAt: NOW - 1 }]), NOW), 100);
  assert.equal(lt.planLeftPercent(null, NOW), null);
});

/* ---- wording --------------------------------------------------------------- */

test('md-limits and the roster line send work to the twin first, then another engine, then the reset', () => {
  const snap = snapOf(95, 10);
  const text = lt.limitsText(snap, 'this computer', NOW);
  assert.match(text, /New work goes first to the same model on another account \(its twin\), then to another engine, else it waits for the reset\./);
  assert.match(text, /An agent at 0% gets no new work: its open card moves to its twin with its handoff\./);
  const line = lt.limitsSummary(snap, NOW);
  assert.match(line, /NEAR LIMIT account goes to the twin first \(same model, other account; the roster names it\), then another engine, else waits for the reset\./);
  assert.ok(!/to an agent on another engine\./.test(line));
});

test('the limit-hit message names the reset and the twin', () => {
  const m = lh.limitHitMessage('Hoda', NOW + 2 * H + 10 * 60_000, NOW, { id: 'hoda-2', name: 'Hoda 2', left: 90 });
  assert.equal(m.subject, '[limit] Hoda is out of plan until the reset in 2h 10m; twin Hoda 2 has 90% left');
  assert.match(m.body, /Give Hoda no new work\. Move its open card to Hoda 2 \(hoda-2\), the same model on another account, with Hoda's handoff section/);
  const none = lh.limitHitMessage('Yasser', null, NOW, null);
  assert.equal(none.subject, '[limit] Yasser is out of plan until its reset (time not reported); no twin on this model');
  assert.match(none.body, /an agent on another engine/);
});

test('god\'s USAGE LIMITS rule: twin first, then another engine, then wait; 0% gets no new work', (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-limit-twins-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  const p = hive.injectedPrompt({ id: 'god', name: 'M', provider: 'claude', cwd: home, isGod: true }, path.join(root, 'agents', 'god'), root, false, false);
  assert.match(p, /give its new work first to its twin \(the same model on another account; the roster row says "twin: <name> N% left"\), then to an agent on another engine, else hold it until the reset/);
  assert.match(p, /An agent at 0% or LIMIT gets no new work: move its open card to the twin with its handoff section/);
  assert.match(p, /A "\[limit\]" message from system means an agent just ran out/);
});

test('a limit error is told from any other engine error', () => {
  assert.equal(lh.isLimitError('rate_limit'), true);
  assert.equal(lh.isLimitError(undefined, { type: 'usage_limit_exceeded' }), true);
  assert.equal(lh.isLimitError('server_error', 'overloaded'), false);
  assert.equal(lh.isLimitError(undefined), false);
});

test('a Codex session ending on a usage limit error is found; a later reply clears it', () => {
  const err = JSON.stringify({ timestamp: new Date(NOW).toISOString(), type: 'event_msg', payload: { type: 'error', message: "You've hit your usage limit. Try again later." } });
  const said = JSON.stringify({ timestamp: new Date(NOW + 1000).toISOString(), type: 'event_msg', payload: { type: 'agent_message', message: 'done' } });
  const other = JSON.stringify({ timestamp: new Date(NOW).toISOString(), type: 'event_msg', payload: { type: 'error', message: 'stream disconnected' } });
  assert.deepEqual(lh.parseCodexLimitErrorTail(`${said}\n${err}\n`), { ts: NOW });
  assert.equal(lh.parseCodexLimitErrorTail(`${err}\n${said}\n`), null);
  assert.equal(lh.parseCodexLimitErrorTail(`${other}\n`), null);
  assert.equal(lh.scanCodexLimitError('{"type":"response_item"}\n'), null);
});

/* ---- limit hits, told once ------------------------------------------------- */

function watch(clock, list = agents) {
  const sent = [];
  const logs = [];
  const alerts = [];
  const w = new LimitWatch({
    agents: () => list,
    accounts: () => accounts,
    tellManager: (subject, body) => sent.push({ subject, body }),
    log: (e) => logs.push(e),
    alert: (agentId, name, message) => alerts.push({ agentId, name, message }),
    now: () => clock.now
  });
  return { w, sent, logs, alerts };
}

test('limit hit: one message per agent per reset window, naming the twin', () => {
  const clock = { now: NOW };
  const { w, sent, logs, alerts } = watch(clock);
  w.check(snapOf(100, 10));
  w.check(snapOf(100, 10));
  clock.now = NOW + H;
  w.check(snapOf(100, 12));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, '[limit] Hoda is out of plan until the reset in 3h 0m; twin Hoda 2 has 90% left');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].kind, 'limit-hit');
  assert.equal(logs[0].agentId, 'hoda');
  assert.equal(logs[0].twin, 'hoda-2');
  assert.equal(alerts.length, 1);
  assert.deepEqual(lh.decodeLimitHit(alerts[0].message), { twin: 'Hoda 2', twinLeft: 90, resetsAt: NOW + 3 * H });
  // After the reset, a new window: out again is news again.
  clock.now = NOW + 4 * H;
  const later = snapOf(0, 10);
  later.engines[2].windows[0] = gem(100, NOW + 9 * H);
  w.check(later);
  assert.equal(sent.length, 2);
  assert.equal(alerts.length, 2);
});

test('limit hit: a hook error then the reading is one notice; other errors are ignored', () => {
  const clock = { now: NOW };
  const { w, sent, alerts } = watch(clock);
  w.noteTurnError('yasser', 'server_error');
  assert.equal(sent.length, 0);
  w.noteTurnError('yasser', 'rate_limit');
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /^\[limit\] Yasser is out of plan until its reset \(time not reported\); no twin on this model$/);
  w.noteTurnError('yasser', 'rate_limit');
  const snap = snapOf(0, 0);
  snap.engines[1].windows[0].usedPercent = 100;
  w.check(snap);
  // Hany is on the same account: his own message, but the account's alert was already raised.
  assert.deepEqual(sent.map((m) => m.subject.split(' ')[1]), ['Yasser', 'Hany']);
  assert.equal(alerts.length, 1);
  // An unknown agent, or no agent, is nothing to tell.
  w.noteTurnError('ghost', 'rate_limit');
  w.noteTurnError(undefined, 'rate_limit');
  assert.equal(sent.length, 2);
});

test('limit hit: the manager out of plan is not messaged, the owner still hears', () => {
  const clock = { now: NOW };
  const { w, sent, alerts, logs } = watch(clock);
  const snap = snapOf(0, 0);
  snap.engines[0].windows[0].usedPercent = 100;
  w.check(snap);
  assert.equal(sent.length, 0);
  assert.equal(logs.length, 1);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].agentId, 'god');
});

test('limit hit: a stale Codex error is history', () => {
  const clock = { now: NOW };
  const list = [{ id: 'ali', name: 'Ali', provider: 'codex', model: 'gpt-6-luna' }];
  const { w, sent } = watch(clock, list);
  w.noteCodexLimitError('ali', NOW - 60 * 60_000);
  assert.equal(sent.length, 0);
  w.noteCodexLimitError('ali', NOW - 60_000);
  assert.equal(sent.length, 1);
});

test('dedupe: unknown reset holds for an hour; a known reset holds until it passes', () => {
  const d = new lh.LimitHitDedupe();
  assert.equal(d.shouldSend('a', null, NOW), true);
  assert.equal(d.shouldSend('a', null, NOW + 30 * 60_000), false);
  assert.equal(d.shouldSend('a', NOW + 5 * H, NOW + 40 * 60_000), false);
  // The reset learned later holds past the hour.
  assert.equal(d.shouldSend('a', null, NOW + 2 * H), false);
  assert.equal(d.shouldSend('a', NOW + 10 * H, NOW + 5 * H + 1), true);
  assert.equal(d.shouldSend('b', NOW + H, NOW), true);
});

/* ---- review fixes, 9 Dec 2026 --------------------------------------------- */

test('a default account that lists an agent reads the engine\'s main row (one key resolver)', () => {
  // UsageLimits publishes a default: true account as the engine's own row ('claude'), never 'claude#sayed'.
  const accts = [{ id: 'sayed', engine: 'claude', default: true, agents: ['god', 'hany'] }, ...accounts.slice(1)];
  const r = lt.limitRowFor(snapOf(0, 0), 'god', 'claude', accts);
  assert.ok(r, 'a reading, not "no limits reported"');
  assert.equal(r.windows[0].usedPercent, 20);
  assert.equal(lt.limitAccountKey('god', 'claude', accts), 'claude');
  assert.equal(lh.accountKeyOf('god', 'claude', accts), 'claude');
  assert.equal(lt.limitAccountKey('yasser', 'claude', accts), 'claude#claude2');
  assert.equal(lt.limitAccountKey(undefined, 'claude', accts), 'claude');
  assert.equal(lt.limitAccountKey('x', undefined, accts), null);
  // And main files that agent's own reading under the same row.
  const { UsageLimits } = loadTs('src/main/usageLimits.ts');
  const u = new UsageLimits({ commandPath: () => null, env: () => ({}), cwd: () => '.', accounts: () => accts });
  u.noteClaudeStatus('god', { five_hour: { used_percentage: 33, resets_at: Math.floor(NOW / 1000) + 3600 } });
  assert.equal(u.readings.has('claude'), true);
  assert.equal(u.readings.has('claude#sayed'), false);
});

test('an exhausted twin is never recommended; the wording falls back to another engine or the reset', () => {
  const snap = snapOf(100, 100);
  assert.equal(lh.findTwin(agents[3], agents, snap, accounts, NOW), null);
  assert.equal(lh.twinsAllOut(agents[3], agents, snap, accounts, NOW), true);
  assert.equal(lh.twinsAllOut(agents[2], agents, snap, accounts, NOW), false, 'no twin at all is not "all out"');
  const m = lh.limitHitMessage('Hoda', NOW + H, NOW, null, true);
  assert.equal(m.subject, '[limit] Hoda is out of plan until the reset in 60m; its twin is out too');
  assert.match(m.body, /Move its open card to an agent on another engine \(its twin on this model is out of plan too\)/);
  assert.match(m.body, /hold the card until the reset/);
  // A twin handed in at 0% is not named as the place for the work either.
  assert.ok(!/Hoda 2 \(hoda-2\)/.test(lh.limitHitMessage('Hoda', null, NOW, { id: 'hoda-2', name: 'Hoda 2', left: 0 }).body));
  // The watch says the same.
  const { w, sent, alerts } = watch({ now: NOW });
  w.check(snap);
  const toHoda = sent.find((s) => s.subject.startsWith('[limit] Hoda is'));
  assert.match(toHoda.subject, /its twin is out too$/);
  assert.ok(!/Hoda 2 \(hoda-2\)/.test(toHoda.body));
  assert.ok(alerts.every((a) => lh.decodeLimitHit(a.message).twin === null));
});

test('a short throttle is not a plan limit; plan words always are', () => {
  assert.equal(lh.isLimitError('rate_limit', 'Rate limit reached: try again in 20 seconds'), false);
  assert.equal(lh.isTransientLimitError('rate_limit', 'Rate limit reached: try again in 20 seconds'), true);
  assert.equal(lh.isLimitError('rate_limit', { status: 429, retry_after: 12 }), false);
  assert.equal(lh.isLimitError('rate_limit_error', 'Number of request tokens has exceeded your per-minute rate limit'), false);
  assert.equal(lh.isLimitError('rate_limit', 'Claude AI usage limit reached'), true);
  assert.equal(lh.isLimitError('rate_limit', { retry_after: 7200 }), true);
  assert.equal(lh.isLimitError('You have hit your usage limit. Try again in 30 seconds'), true, 'plan words win');
  assert.equal(lh.isTransientLimitError('server_error'), false);
  // The watch logs a throttle at most, and tells no one.
  const { w, sent, logs, alerts } = watch({ now: NOW });
  w.noteTurnError('yasser', 'rate_limit', 'try again in 5 seconds');
  w.noteTurnError('yasser', 'rate_limit', 'try again in 5 seconds');
  assert.equal(sent.length, 0);
  assert.equal(alerts.length, 0);
  assert.deepEqual(logs.map((l) => l.kind), ['limit-transient']);
});

test('a Codex task_complete that carries a limit error, or closes a turn that hit one, is a hit', () => {
  const at = (ms, payload) => JSON.stringify({ timestamp: new Date(ms).toISOString(), type: 'event_msg', payload });
  const user = at(NOW - 5000, { type: 'user_message', message: 'go', turn_id: 't1' });
  const err = at(NOW - 1000, { type: 'error', message: 'You have hit your usage limit.', turn_id: 't1' });
  const done = at(NOW, { type: 'task_complete', turn_id: 't1' });
  assert.deepEqual(lh.parseCodexLimitErrorTail([user, err, done].join('\n')), { ts: NOW - 1000 });
  // Its own error field.
  const doneErr = at(NOW, { type: 'task_complete', error: { type: 'usage_limit_exceeded' } });
  assert.deepEqual(lh.parseCodexLimitErrorTail([user, doneErr].join('\n')), { ts: NOW });
  // A clean turn, or an error of an earlier turn, is no hit.
  const said = at(NOW - 500, { type: 'agent_message', message: 'done', turn_id: 't2' });
  const done2 = at(NOW, { type: 'task_complete', turn_id: 't2' });
  assert.equal(lh.parseCodexLimitErrorTail([err, said, done2].join('\n')), null);
  assert.equal(lh.parseCodexLimitErrorTail([err, at(NOW, { type: 'task_complete', turn_id: 't3' })].join('\n')), null);
  // A short throttle closing the turn is no hit either.
  const throttle = at(NOW - 1000, { type: 'error', message: 'Rate limit reached, try again in 10s', turn_id: 't1' });
  assert.equal(lh.parseCodexLimitErrorTail([user, throttle, done].join('\n')), null);
});

test('one owner alert per window when a hook hit (no reset) is followed by a reading with the reset', () => {
  const clock = { now: NOW };
  // Only Yasser spends from claude2 at first.
  const list = agents.filter((a) => a.id !== 'hany');
  const { w, sent, alerts } = watch(clock, list);
  w.noteTurnError('yasser', 'rate_limit');
  assert.equal(alerts.length, 1);
  // Ten minutes on, a reading gives the reset (4h from NOW): the account learns it too.
  clock.now = NOW + 10 * 60_000;
  const snap = snapOf(0, 0);
  snap.engines[1].windows[0].usedPercent = 100;
  w.check(snap);
  // Past the hour, before the reset: Hany starts on that account and is out at once.
  clock.now = NOW + 2 * H;
  list.push(agents[1]);
  w.check(snap);
  assert.deepEqual(sent.map((m) => m.subject.split(' ')[1]), ['Yasser', 'Hany']);
  assert.equal(alerts.length, 1, 'the account was already alerted in this window');
});

test('LimitWatch.stop: no scheduled read runs and late results are ignored; start turns it back on', async () => {
  let reads = 0;
  const sent = [];
  const w = new LimitWatch({
    agents: () => agents, accounts: () => accounts,
    tellManager: (s) => sent.push(s), log: () => {}, alert: () => {},
    read: async () => { reads += 1; return snapOf(100, 10); },
    now: () => NOW
  });
  w.poke();
  w.stop();
  await new Promise((r) => setTimeout(r, 3200));
  assert.equal(reads, 0, 'the timer was cleared');
  w.check(snapOf(100, 10));
  w.noteTurnError('yasser', 'rate_limit');
  w.noteCodexLimitError('hoda', NOW);
  assert.equal(sent.length, 0, 'nothing lands in a hive being moved');
  w.start();
  w.check(snapOf(100, 10));
  assert.equal(sent.length, 1);
});

test('an active Antigravity agent has its quota asked again, at most every 10 minutes', async () => {
  const { UsageLimits, AGY_ACTIVE_REFRESH_MS } = loadTs('src/main/usageLimits.ts');
  const clock = { now: NOW };
  let asks = 0;
  const seen = [];
  const u = new UsageLimits({
    commandPath: (c) => (c === 'agy' ? 'C:\\agy.exe' : null), env: () => ({}), cwd: () => '.',
    accounts: () => [], now: () => clock.now,
    askAgy: async () => { asks += 1; return null; },
    onRead: (snap) => seen.push(snap)
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  u.noteAntigravityActive(() => false);
  await settle();
  assert.equal(asks, 0, 'not an Antigravity agent');
  u.noteAntigravityActive(() => true);
  u.noteAntigravityActive(() => true);
  await settle();
  assert.equal(asks, 1);
  assert.equal(seen.length, 1, 'the new snapshot reaches the watch');
  clock.now += AGY_ACTIVE_REFRESH_MS - 1;
  u.noteAntigravityActive(() => true);
  await settle();
  assert.equal(asks, 1);
  clock.now += 1;
  u.noteAntigravityActive(() => true);
  await settle();
  assert.equal(asks, 2);
});

test('the agy hook shim forwards the error fields a Stop carries', () => {
  const { AGY_HOOK_SHIM } = loadTs('src/main/hive/shims.ts');
  assert.match(AGY_HOOK_SHIM, /error: agy\.error !== undefined \? agy\.error : undefined/);
  assert.match(AGY_HOOK_SHIM, /error_type: agy\.errorType !== undefined \? agy\.errorType : agy\.error_type/);
  assert.match(AGY_HOOK_SHIM, /error_details: agy\.errorDetails !== undefined \? agy\.errorDetails : agy\.error_details/);
});
