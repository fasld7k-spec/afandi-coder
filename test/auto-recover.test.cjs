'use strict';
/** Automatic recovery (owner, 2026-12-09): shared/recovery.ts, main/autoRecover.ts, the LimitWatch hook and the
 *  control request "handoff". Fixture hives in a temp folder; never the live hive. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const rc = loadTs('src/shared/recovery.ts');
const { AutoRecover } = loadTs('src/main/autoRecover.ts');
const { LimitWatch } = loadTs('src/main/limitWatch.ts');
const cr = loadTs('src/shared/controlRequest.ts');

const MIN = 60_000;

/** A fixture hive: agents/<id>/handoff.md and inbox/, in a temp folder. */
function fixtureHive(t, handoffs = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-auto-recover-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const id of ['hoda', 'hoda2', 'jim', 'pam', 'kev']) fs.mkdirSync(path.join(root, 'agents', id, 'inbox'), { recursive: true });
  for (const [id, text] of Object.entries(handoffs)) fs.writeFileSync(path.join(root, 'agents', id, 'handoff.md'), text);
  return root;
}

/** Fake deps over a fixture hive, a fake clock and recorded effects. */
function harness(t, o = {}) {
  const root = fixtureHive(t, o.handoffs);
  let clock = o.start ?? 1_000_000_000_000;
  const agents = o.agents ?? [
    { id: 'god', name: 'Sayed', isGod: true, provider: 'claude', model: 'opus' },
    { id: 'hoda', name: 'Hoda', provider: 'agy', model: 'gemini-3' },
    { id: 'hoda2', name: 'Hoda 2', provider: 'agy', model: 'gemini-3' },
    { id: 'jim', name: 'Jim', provider: 'codex', model: 'gpt-5' },
    { id: 'pam', name: 'Pam', provider: 'claude', model: 'sonnet' }
  ];
  const cards = o.cards ?? [{ id: 'HAG-7', title: 'Build the page', status: 'doing', assignee: 'hoda', coder: 'hoda', reviewer: 'jim' }];
  const levels = o.levels ?? { hoda: 3, hoda2: 3, jim: 3, pam: 2, kev: 4 };
  const left = o.left ?? { hoda: 0, hoda2: 90, jim: 40, pam: 80, kev: 70 };
  const live = new Set(o.live ?? ['hoda', 'hoda2', 'jim', 'pam']);
  const rec = { sent: [], logs: [], patches: [], typed: [], restarts: [], steers: [] };
  const deps = {
    config: () => o.config ?? {},
    agents: () => agents,
    cards: () => cards,
    patchTasks: (patches) => {
      rec.patches.push(...patches);
      for (const p of patches) { const c = cards.find((x) => x.id === p.id); if (c) Object.assign(c, p.patch); }
      return patches.map((p) => p.id);
    },
    send: (m) => rec.sent.push(m),
    log: (e) => rec.logs.push(e),
    controlDir: () => path.join(root, 'control-requests'),
    candidate: (a) => ({ id: a.id, name: a.name || a.id, provider: a.provider, model: a.model, level: levels[a.id] ?? null, left: left[a.id] ?? null, pref: (o.pref ?? {})[a.id] ?? 0 }),
    limitHit: (id) => (o.outOfPlan ?? []).includes(id) ? { resetsAt: null } : null,
    live: (id) => live.has(id),
    exited: (id) => (o.exited ?? {})[id] ?? null,
    lastOutputAt: (id) => (o.output ?? {})[id] ?? 0,
    lastHookAt: (id) => (o.hooks ?? {})[id] ?? 0,
    heldByControl: () => false,
    canRestart: () => true,
    type: (id, text, esc) => { rec.typed.push({ id, text, esc }); return true; },
    restart: (id, fresh) => { rec.restarts.push({ id, fresh }); return true; },
    steer: (id, text) => rec.steers.push({ id, text }),
    handoffPath: (id) => path.join(root, 'agents', id, 'handoff.md'),
    readHandoff: (id) => { try { return fs.readFileSync(path.join(root, 'agents', id, 'handoff.md'), 'utf8'); } catch { return null; } },
    writeHandoff: (id, text) => fs.writeFileSync(path.join(root, 'agents', id, 'handoff.md'), text),
    handoffWrittenAt: (id) => (o.writtenAt ?? {})[id] ?? 0,
    workdirOf: (id) => `D:/wt/${id}`,
    changedFiles: async () => o.files ?? ['src/page.tsx', 'src/page.css'],
    lastMailFrom: () => o.lastMail ?? null,
    recentMail: () => o.mail ?? [],
    modelOf: (id) => { const a = agents.find((x) => x.id === id); return a?.model ? `${a.provider}|${a.model}` : null; },
    now: () => clock,
    sleep: async (ms) => { clock += ms; o.onSleep?.(clock); }
  };
  return { root, rec, cards, deps, live, advance: (ms) => { clock += ms; }, now: () => clock, recover: new AutoRecover(deps) };
}

// ─── Ranking ─────────────────────────────────────────────────────────────────

test('replacements: same level first, then plan left, then the owner\'s liking; never one at 0%', () => {
  const c = (id, level, left, pref = 0) => ({ id, name: id, level, left, pref });
  const ranked = rc.rankReplacements(3, [c('weak', 2, 100), c('strong', 4, 100), c('same-low', 3, 20), c('same-high', 3, 90), c('same-liked', 3, 90, 2), c('empty', 3, 0)]);
  assert.deepEqual(ranked.map((x) => x.id), ['same-liked', 'same-high', 'same-low', 'strong', 'weak']);
  assert.match(rc.candidateLine(ranked[0], 0), /^1\. same-liked "same-liked" \? L3, 90% left, pref \+2$/);
});

test('stronger: a higher level or another engine, never the same model', () => {
  const ranked = rc.rankStronger(3, 'claude', 'sonnet', [
    { id: 'same', provider: 'claude', model: 'sonnet', level: 3, left: 90, pref: 0 },
    { id: 'peer-other-engine', provider: 'codex', model: 'gpt-5', level: 3, left: 90, pref: 0 },
    { id: 'weaker', provider: 'agy', model: 'flash', level: 2, left: 90, pref: 0 },
    { id: 'opus', provider: 'claude', model: 'opus', level: 4, left: 50, pref: 0 }
  ]);
  assert.deepEqual(ranked.map((x) => x.id), ['opus', 'peer-other-engine']);
});

// ─── Handoff sections ────────────────────────────────────────────────────────

test('handoff sections: found by key or alias, replaced in place, added when missing', () => {
  const text = '# Handoff: Hoda\n\n## HAG-7 | Build the page\n_touched: 2026-12-09T10:00:00Z_\nState: half\n\n## OLD-1 | Old\nState: done\n';
  assert.match(rc.findSection(text, ['hag-7']), /State: half/);
  assert.equal(rc.findSection(text, ['nope']), null);
  const replaced = rc.upsertSection(text, '## HAG-7 | Build the page\nState: all of it');
  assert.match(replaced, /State: all of it/);
  assert.doesNotMatch(replaced, /State: half/);
  assert.match(replaced, /## OLD-1/);
  const added = rc.upsertSection('# Handoff: Jim\n', '## HAG-7 | x\nState: y');
  assert.match(added, /^# Handoff: Jim\n\n## HAG-7 \| x\nState: y\n$/);
});

test('a built checkpoint names the card, the files, the last mail and why', () => {
  const s = rc.fallbackSection({
    card: { id: 'HAG-7', title: 'Build the page', description: 'A landing page' }, from: { id: 'hoda', name: 'Hoda' },
    why: 'Hoda is out of plan', now: Date.parse('2026-12-09T10:05:00Z'),
    lastMail: { subject: 'progress', body: 'hero done' }, files: ['src/page.tsx'], workdir: 'D:\\wt\\hoda'
  });
  assert.match(s, /^## HAG-7 \| Build the page\n_touched: 2026-12-09T10:05:00.000Z_/);
  for (const f of ['State:', 'Next:', 'Files touched:', 'Timeline:', 'Open:']) assert.ok(s.includes(f), f);
  assert.match(s, /- src\/page\.tsx/);
  assert.match(s, /in D:\/wt\/hoda/);
  assert.match(s, /hero done/);
  assert.match(s, /- 10:05 Hoda stopped: Hoda is out of plan/);
});

// ─── 1. Out of plan ──────────────────────────────────────────────────────────

test('out of plan with a twin: the card, the handoff and the first prompt move at once; god gets one line', async (t) => {
  const h = harness(t, { outOfPlan: ['hoda'], handoffs: { hoda: '# Handoff: Hoda\n\n## HAG-7 | Build the page\n_touched: 2026-12-09T10:00:00Z_\nState: hero done\nNext: footer\n' } });
  assert.equal(h.recover.onLimitHit('hoda', null, { id: 'hoda2', name: 'Hoda 2', left: 90 }), true);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.rec.patches, [{ id: 'HAG-7', patch: { assignee: 'hoda2', coder: 'hoda2' } }]);
  const twinHandoff = fs.readFileSync(path.join(h.root, 'agents', 'hoda2', 'handoff.md'), 'utf8');
  assert.match(twinHandoff, /## HAG-7 \| Build the page[\s\S]*State: hero done[\s\S]*Next: footer/);
  assert.match(twinHandoff, /The app's notes at the handoff/);
  const wake = h.rec.sent.find((m) => m.to === 'hoda2');
  assert.equal(wake.work, 'HAG-7');
  assert.match(wake.body, /You take over card HAG-7 .* from Hoda \(hoda\) because Hoda is out of plan/);
  assert.match(wake.body, /read the section "HAG-7" in .*hoda2\/handoff\.md/);
  assert.match(wake.body, /D:\/wt\/hoda: continue there/);
  const note = h.rec.sent.find((m) => m.to === 'god');
  assert.match(note.subject, /^\[switch\] HAG-7: Hoda → Hoda 2 because Hoda is out of plan/);
  assert.equal(note.act, 'inform');
  // Out of plan: no checkpoint is asked (it cannot answer).
  assert.equal(h.rec.logs.some((e) => e.kind === 'recover-checkpoint-asked'), false);
  assert.ok(h.rec.logs.some((e) => e.kind === 'recover-switch' && e.from === 'hoda' && e.to === 'hoda2' && e.checkpoint === 'existing'));
});

test('out of plan with no twin left: god gets a ranked list and the exact handoff request', (t) => {
  const h = harness(t, { outOfPlan: ['hoda'], left: { hoda: 0, hoda2: 0, jim: 40, pam: 80 } });
  assert.equal(h.recover.onLimitHit('hoda', null, null), true);
  assert.equal(h.rec.patches.length, 0);
  const req = h.rec.sent.find((m) => m.to === 'god');
  assert.equal(req.act, 'request');
  assert.match(req.subject, /Hoda is out of plan and no twin has plan left/);
  // hoda2 (0%) is never offered; jim is the same level, pam a level lower.
  assert.match(req.body, /1\. jim "Jim" codex\/gpt-5 L3, 40% left\n2\. pam "Pam" claude\/sonnet L2, 80% left/);
  assert.doesNotMatch(req.body, /hoda2/);
  assert.match(req.body, /control-requests\/hoda\.json containing \{"agent":"hoda","action":"handoff","to":"jim","card":"HAG-7","reason":"Hoda out of plan"\}/);
});

test('auto recovery off (config autoRecover: false): nothing is done and LimitWatch tells god as before', (t) => {
  const h = harness(t, { outOfPlan: ['hoda'], config: { autoRecover: false } });
  assert.equal(h.recover.onLimitHit('hoda', null, { id: 'hoda2', name: 'Hoda 2', left: 90 }), false);
  assert.equal(h.rec.sent.length + h.rec.patches.length, 0);
  assert.equal(rc.autoRecoverOn({}), true);
  assert.equal(rc.autoRecoverOn({ autoRecover: false }), false);
});

test('LimitWatch: the hit goes to the app first; the [limit] message only when the app did not take it', () => {
  const told = [];
  const make = (handled) => new LimitWatch({
    agents: () => [{ id: 'hoda', name: 'Hoda', provider: 'agy', model: 'gemini-3' }, { id: 'hoda2', name: 'Hoda 2', provider: 'agy', model: 'gemini-3' }],
    accounts: () => [{ id: 'h2', engine: 'antigravity', agents: ['hoda2'] }],
    tellManager: (s) => told.push(s), log: () => {}, alert: () => {},
    onHit: (id, resetsAt, twin) => { told.push(`onHit ${id} ${twin ? twin.id : 'none'}`); return handled; },
    now: () => 1000
  });
  make(true).noteTurnError('hoda', { error: 'usage_limit_exceeded' });
  assert.deepEqual(told, ['onHit hoda hoda2']);
  told.length = 0;
  make(false).noteTurnError('hoda', { error: 'usage_limit_exceeded' });
  assert.equal(told[0], 'onHit hoda hoda2');
  assert.match(told[1], /^\[limit\] Hoda is out of plan/);
});

// ─── 4. Seamless handoff from a live agent ───────────────────────────────────

test('a live agent is asked for a checkpoint first and its own words are used when it writes them', async (t) => {
  let h;
  h = harness(t, {
    live: ['jim', 'hoda', 'pam'], cards: [{ id: 'HAG-9', title: 'API', status: 'doing', assignee: 'jim' }],
    handoffs: { jim: '# Handoff: Jim\n\n## HAG-9 | API\nState: routes done\n' },
    // The agent writes its checkpoint 10 s after the ask.
    onSleep: (clock) => { if (clock - h.start >= 10_000) h.deps.handoffWrittenAt = () => clock; }
  });
  h.start = h.now();
  const r = await h.recover.handoff('jim', 'pam', { why: 'the manager moved it', by: 'god' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.cards, ['HAG-9']);
  assert.match(h.rec.steers[0].text, /<checkpoint>\nYour card HAG-9 moves to Pam now/);
  assert.match(h.rec.steers[1].text, /\[handoff\] Card HAG-9 now belongs to Pam/);
  const log = h.rec.logs.find((e) => e.kind === 'recover-switch');
  assert.equal(log.checkpoint, 'agent');
  assert.ok(h.now() - h.start < rc.CHECKPOINT_WAIT_MS, 'did not wait the whole 3 minutes');
  assert.match(fs.readFileSync(path.join(h.root, 'agents', 'pam', 'handoff.md'), 'utf8'), /State: routes done/);
});

test('a dead agent with no handoff section: one is built from the card, its last mail and its changed files', async (t) => {
  const h = harness(t, {
    live: ['pam'], cards: [{ id: 'HAG-9', title: 'API', status: 'doing', assignee: 'jim' }],
    exited: { jim: { exitCode: 1, at: 1 } }, lastMail: { subject: 'routes', body: 'GET done, POST next' }
  });
  const r = await h.recover.handoff('jim', 'pam', { why: 'Jim crashed', by: 'app' });
  assert.equal(r.ok, true);
  assert.equal(h.rec.steers.length, 0);
  const text = fs.readFileSync(path.join(h.root, 'agents', 'pam', 'handoff.md'), 'utf8');
  assert.match(text, /State: built by the app, not by Jim, because Jim crashed/);
  assert.match(text, /- src\/page\.tsx/);
  assert.match(text, /POST next/);
  assert.equal(h.rec.logs.find((e) => e.kind === 'recover-switch').checkpoint, 'built');
});

test('handoff refuses the manager, a temp and a card that is not open', async (t) => {
  const h = harness(t, { agents: [
    { id: 'god', isGod: true }, { id: 'jim', name: 'Jim' }, { id: 'worker-x', role: 'temp' }, { id: 'pam', name: 'Pam' }
  ], cards: [{ id: 'HAG-1', status: 'done', assignee: 'jim' }] });
  assert.equal((await h.recover.handoff('jim', 'god', { why: 'x', by: 'god' })).ok, false);
  assert.equal((await h.recover.handoff('jim', 'worker-x', { why: 'x', by: 'god' })).ok, false);
  assert.match((await h.recover.handoff('jim', 'pam', { card: 'HAG-1', why: 'x', by: 'god' })).error, /No open card HAG-1/);
});

// ─── 2. Frozen or crashed ────────────────────────────────────────────────────

test('stall ladder (fake timers): nudge, Esc + re-prompt, escalation after 2 failed fixes, resume, fresh, then it stops', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000_000_000 });
  const start = Date.now();
  const h = harness(t, {
    live: ['hoda', 'hoda2', 'jim', 'pam'], output: { hoda: start }, hooks: { hoda: start },
    handoffs: { hoda: '# Handoff: Hoda\n' }
  });
  h.deps.now = () => Date.now();
  const beat = (ms) => { t.mock.timers.tick(ms); h.recover.beat(); };
  beat(9 * MIN);
  assert.equal(h.rec.typed.length, 0, 'not yet: 9 minutes quiet');
  beat(1 * MIN);
  assert.equal(h.rec.typed[0].esc, false);
  assert.match(h.rec.typed[0].text, /^\[recover\] You have been quiet for 10m on card HAG-7/);
  beat(2 * MIN);
  assert.equal(h.rec.typed.length, 1, 'the nudge gets 3 minutes');
  beat(1 * MIN);
  assert.equal(h.rec.typed[1].esc, true);
  assert.match(h.rec.typed[1].text, /Read the section "HAG-7"/);
  beat(3 * MIN);
  const esc = h.rec.sent.find((m) => m.to === 'god');
  assert.match(esc.subject, /^\[recover\] Hoda is stuck on HAG-7: 2 fixes failed/);
  assert.match(esc.body, /The app tried: nudge, escape; 2 brought no turn/);
  assert.match(esc.body, /1\. hoda2 "Hoda 2" agy\/gemini-3 L3, 90% left/);
  assert.match(esc.body, /"action":"handoff","to":"hoda2","card":"HAG-7"/);
  assert.deepEqual(h.rec.restarts, [{ id: 'hoda', fresh: false }]);
  assert.match(h.rec.sent.find((m) => m.to === 'hoda').body, /^You continue card HAG-7/);
  beat(5 * MIN);
  assert.deepEqual(h.rec.restarts[1], { id: 'hoda', fresh: true });
  // A fresh session starts from the handoff: a section is built when there is none.
  assert.match(fs.readFileSync(path.join(h.root, 'agents', 'hoda', 'handoff.md'), 'utf8'), /## HAG-7 \| Build the page/);
  beat(5 * MIN);
  beat(30 * MIN);
  assert.equal(h.rec.restarts.length, 2);
  assert.equal(h.rec.sent.filter((m) => m.to === 'god').length, 1, 'escalated once');
  assert.deepEqual(h.rec.logs.filter((e) => e.kind === 'recover-step').map((e) => e.step), ['nudge', 'escape', 'resume', 'fresh']);
  assert.ok(h.rec.logs.some((e) => e.kind === 'recover-exhausted'));
});

test('a fix that brings a turn ends the stall, and quiet after it is idleness for an hour', () => {
  const L = new rc.StallLadder();
  const f = (o) => ({ id: 'a', card: 'K-1', live: true, exited: false, lastOutputAt: 0, lastHookAt: 1, hooks: true, held: false, canRestart: true, ...o });
  assert.equal(L.decide(f({}), rc.STALL_MS + 1)[0].step, 'nudge');
  assert.deepEqual(L.decide(f({ lastHookAt: rc.STALL_MS + 30_000 }), rc.STALL_MS + 60_000), [{ kind: 'recovered', step: 'nudge' }]);
  assert.deepEqual(L.decide(f({ lastHookAt: rc.STALL_MS + 30_000 }), 3 * rc.STALL_MS), []);
  // After the idle hour the ladder goes on where it was: Esc, not the nudge again.
  const later = rc.STALL_MS + 60_000 + rc.IDLE_OK_MS + 1;
  assert.equal(L.decide(f({ lastHookAt: rc.STALL_MS + 30_000 }), later)[0].step, 'escape');
});

test('a crashed agent starts at the restart; a held one is left alone; a crashed temp goes straight to god', () => {
  const L = new rc.StallLadder();
  const f = (o) => ({ id: 'a', card: 'K-1', live: false, exited: true, lastOutputAt: 0, lastHookAt: 0, hooks: false, held: false, canRestart: true, ...o });
  assert.equal(L.decide(f({ held: true }), 1).length, 0);
  assert.equal(L.decide(f({}), 1)[0].step, 'resume');
  const temp = new rc.StallLadder().decide(f({ canRestart: false }), 1);
  assert.equal(temp[0].kind, 'escalate');
  assert.equal(temp.some((a) => a.kind === 'step'), false);
});

// ─── 3. Repeated failure ─────────────────────────────────────────────────────

test('a card that fails review 3 times with one model: god is told once to try a stronger model or engine', (t) => {
  const h = harness(t, {
    cards: [{ id: 'HAG-3', title: 'Auth', status: 'doing', assignee: 'pam', coder: 'pam', reviewer: 'jim' }],
    output: { pam: Infinity }, hooks: { pam: Infinity },
    mail: [1, 2, 3].map((i) => ({ from: 'jim', to: 'pam', act: 'inform', work: 'HAG-3', subject: `review round ${i}`, body: 'Changes needed: tests fail', created_at: `2026-12-09T0${i}:00:00Z` }))
  });
  h.recover.beat();
  const msg = h.rec.sent.find((m) => m.to === 'god');
  assert.match(msg.subject, /^\[recover\] HAG-3 failed 3 times with Pam \(sonnet\): try a stronger model or another engine/);
  // Stronger first (kev is not on the floor here), then another engine at a higher level.
  assert.match(msg.body, /1\. hoda2 "Hoda 2" agy\/gemini-3 L3, 90% left/);
  assert.match(msg.body, /"agent":"pam","action":"handoff","to":"hoda2","card":"HAG-3"/);
  h.recover.beat();
  assert.equal(h.rec.sent.filter((m) => m.to === 'god').length, 1);
});

test('bounces are counted from the card statuses (done back to doing, same author)', () => {
  const R = new rc.RepeatFailures();
  const card = { id: 'K-2', status: 'doing', assignee: 'pam' };
  const model = () => 'claude|sonnet';
  let due = [];
  for (let i = 0; i < 3; i++) {
    card.status = 'done'; due = due.concat(R.check([card], new Map(), model));
    card.status = 'doing'; due = due.concat(R.check([card], new Map(), model));
  }
  assert.equal(due.length, 1);
  assert.equal(due[0].count, 3);
});

// ─── The control request ─────────────────────────────────────────────────────

test('control request "handoff": needs "to", may target a dead or sleeping agent, never the manager', () => {
  const p = cr.parseControlRequest({ action: 'handoff', to: 'pam', card: 'HAG-7', reason: 'out of plan' }, 'hoda.json');
  assert.deepEqual(p, { ok: true, agent: 'hoda', action: 'handoff', reason: 'out of plan', text: '', to: 'pam', card: 'HAG-7' });
  assert.match(cr.parseControlRequest({ action: 'handoff' }, 'hoda.json').error, /"to"/);
  assert.match(cr.parseControlRequest({ action: 'handoff', to: 'hoda' }, 'hoda.json').error, /another agent/);
  const c = new cr.ControlRequests(() => 0);
  const facts = (o) => ({ isGod: false, known: true, sleeping: false, temp: false, live: false, ...o });
  assert.equal(c.refusal('hoda', 'handoff', facts({ sleeping: true, targetOk: true })), null);
  assert.match(c.refusal('hoda', 'handoff', facts({ targetOk: false })), /cannot take work/);
  assert.match(c.refusal('god', 'handoff', facts({ isGod: true, targetOk: true })), /yourself/);
});

