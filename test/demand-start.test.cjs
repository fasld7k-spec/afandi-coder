'use strict';

// The demand start for employees who never started here (review 2026-12-12). Mail to a roster employee with no
// registry row enrolls them asleep (router + roster.ts rosterEnrollMeta) and wakes them through the demand path:
// AgentDemand.wake → its `start` → demandStartPlan (src/main/demandStart.ts, what main/index.ts agentDemand runs).
// A card with no provider must start on the engine its command names: a row written as claude would win over a
// codex command at the start. And an automatic wake of one who never started here waits while their folder is
// missing, and is not retried on every beat after a failed start.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { AgentDemand } = loadTs('src/core/agentDemand.ts');
const { DemandWakeGate, DEMAND_START_BACKOFF_MS, demandCardOf, demandStartPlan, neverStartedHere } = loadTs('src/main/demandStart.ts');
const { meetingRosterRow, rosterEnrollMeta } = loadTs('src/main/roster.ts');
const { MeetingStore } = loadTs('src/main/meetingStore.ts');
const { saveProject } = loadTs('src/main/projectsStore.ts');
const { localDemandAllowed } = loadTs('src/shared/localDemand.ts');

/**
 * A floor wired as the app wires it: the router's roster enrollment (index.ts setRosterEnroll), the demand wake
 * (agentStart.ts wakeDemand: localDemandAllowed, the gate, AgentDemand.wake) and AgentDemand's start running
 * demandStartPlan, with the spawn itself recorded instead of run (`fail` makes it fail).
 */
async function floor(t, cards) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-demand-start-'));
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'md-demand-proj-'));
  t.after(() => { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true }); });
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  const roster = { version: 1, savedAt: '', selectedId: null, queues: {}, restorable: [], archived: [], agents: cards(proj) };
  hive.setRosterEnroll((id) => rosterEnrollMeta(roster, id));
  const clock = { now: Date.UTC(2026, 11, 12, 12, 0) };
  const log = [];
  const gate = new DemandWakeGate({ log: (e) => log.push(e), now: () => clock.now });
  const running = new Set();
  const spawned = [];
  const fail = new Set();
  const demand = new AgentDemand({
    running: (id) => running.has(id),
    exempt: () => false,
    busy: () => false,
    minutes: () => 60,
    now: () => clock.now,
    start: async (id) => {
      const plan = demandStartPlan(id, { reg: hive.registry(), roster, config: { defaultCommand: 'claude', autoMode: true } });
      spawned.push(plan);
      if (fail.has(id)) throw new Error(`${id} could not start`);
      running.add(id);
    },
    stop: (id) => { running.delete(id); },
    sleeping: (id, asleep) => hive.setSleeping(id, asleep)
  });
  const wakes = [];
  hive.setDemandWake((id) => {
    const reg = hive.registry();
    if (!localDemandAllowed(id, reg.agents[id], roster, reg.godId)) return;
    if (!gate.mayWake(id, reg.agents[id], demandCardOf(roster, id))) return;
    wakes.push(demand.wake(id).then(() => gate.started(id), (e) => gate.failed(id, String(e))));
  });
  const settle = async () => { while (wakes.length) await wakes.shift(); };
  return { home, proj, hive, roster, clock, log, gate, running, spawned, fail, demand, settle };
}

test('mail to a provider-less codex card enrolls it and the real demand start runs codex in its folder', async (t) => {
  const f = await floor(t, (proj) => [
    { id: 'cody', name: 'Cody', cwd: proj, command: 'codex -a never -s workspace-write', description: 'on standby' }
  ]);
  const msg = f.hive.send({ to: 'cody', act: 'request', subject: 'review', body: 'please' }, 'gateway');
  await f.settle();
  assert.ok(f.hive.inbox('cody').some((m) => m.id === msg.id), 'filed');
  const row = f.hive.registry().agents.cody;
  assert.equal(row.provider, 'codex', 'the engine its command names, never a claude default');
  assert.equal(row.role, undefined, 'a caption is not a lasting role');
  assert.equal(f.spawned.length, 1);
  const plan = f.spawned[0];
  assert.equal(plan.provider, 'codex');
  assert.equal(plan.opts.provider, 'codex');
  assert.equal(plan.opts.command, 'codex');
  assert.deepEqual(plan.opts.args.slice(0, 4), ['-a', 'never', '-s', 'workspace-write']);
  assert.equal(plan.opts.cwd, f.proj);
  assert.equal(plan.opts.hive.id, 'cody');
  assert.ok(f.running.has('cody'));
  assert.equal(f.hive.registry().agents.cody.sleeping, false, 'woken');
});

test('a provider-less card on the Claude launcher is enrolled and started as claude', async (t) => {
  const f = await floor(t, (proj) => [
    { id: 'opus-api', name: 'Opus API', cwd: proj, command: 'node C:/HarnessAgents/bin/claude-account.cjs 3', description: 'Reviewer' }
  ]);
  f.hive.send({ to: 'opus-api', act: 'request', subject: 'hi', body: 'x' }, 'human');
  await f.settle();
  const row = f.hive.registry().agents['opus-api'];
  assert.equal(row.provider, 'claude');
  assert.equal(row.role, 'Reviewer', 'a lasting role is kept');
  assert.equal(f.spawned[0].provider, 'claude', 'not "custom" from the node program');
  assert.equal(f.spawned[0].opts.command, 'node');
});

test('a meeting seats a provider-less codex card as codex, and its demand start runs codex', async (t) => {
  const f = await floor(t, (proj) => [
    { id: 'cody', name: 'Cody', cwd: proj, command: 'codex -a never -s workspace-write' },
    { id: 'gem', name: 'Gem', cwd: proj, command: 'gemini --approval-mode=yolo', description: 'idle' },
    { id: 'plain', name: 'Plain', cwd: proj }
  ]);
  const saved = saveProject(f.hive, { name: 'Website', members: [] });
  assert.ok(saved.ok, saved.error);
  const store = new MeetingStore({
    dir: () => path.join(f.home, 'userData', 'meetings'), hive: f.hive, now: () => f.clock.now, setTimer: () => ({}), clearTimer: () => {},
    emit: () => {}, runs: { enqueue() {}, cancel() {} }, saveResearch: () => null, rosterRow: (id) => meetingRosterRow(f.roster, id)
  });
  f.hive.setMeetingIntercept((m) => store.accept(m));
  const r = store.start({ projectId: saved.project.id, question: 'Which cache?', memberIds: ['cody', 'gem', 'plain'], roundMs: 5 * 60_000 });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.meeting.members.map((m) => [m.id, m.engine]), [['cody', 'codex'], ['gem', 'gemini'], ['plain', 'claude']]);
  const reg = f.hive.registry();
  assert.equal(reg.agents.cody.provider, 'codex');
  assert.equal(reg.agents.gem.provider, 'gemini');
  assert.equal(reg.agents.gem.role, undefined, 'a caption is not a lasting role');
  assert.equal(reg.agents.plain.provider, undefined, 'a card naming no engine gives the row none');
  await f.settle();
  const byId = new Map(f.spawned.map((p) => [p.row.id, p]));
  assert.equal(byId.get('cody').provider, 'codex');
  assert.equal(byId.get('cody').opts.command, 'codex');
  assert.equal(byId.get('gem').provider, 'gemini');
  assert.equal(byId.get('plain').provider, 'claude', 'its start reads claude');
});

test('a never-started card whose folder is missing is not started; the mail stays; logged once', async (t) => {
  const missing = path.join(os.tmpdir(), 'md-demand-no-such-folder-' + process.pid, 'x');
  const f = await floor(t, () => [{ id: 'far', name: 'Far', cwd: missing, command: 'codex', neverStarted: true }]);
  for (let i = 0; i < 3; i++) f.hive.send({ to: 'far', act: 'request', subject: `s${i}`, body: 'x' }, 'human');
  await f.settle();
  assert.equal(f.spawned.length, 0, 'no start');
  assert.equal(f.hive.inbox('far').length, 3, 'the mail waits');
  const skipped = f.log.filter((e) => e.kind === 'demand-start-skipped');
  assert.equal(skipped.length, 1, 'logged once');
  assert.deepEqual(skipped[0], { kind: 'demand-start-skipped', agentId: 'far', why: 'cwd-missing', cwd: missing });
  // The folder appears: the next wake starts it.
  fs.mkdirSync(missing, { recursive: true });
  t.after(() => fs.rmSync(path.dirname(missing), { recursive: true, force: true }));
  f.hive.send({ to: 'far', act: 'request', subject: 'again', body: 'x' }, 'human');
  await f.settle();
  assert.equal(f.spawned.length, 1);
  assert.equal(f.spawned[0].opts.cwd, missing);
});

test('a failed automatic start is not retried on every beat: not again for ten minutes', async (t) => {
  const f = await floor(t, (proj) => [{ id: 'cody', name: 'Cody', cwd: proj, command: 'codex' }]);
  f.fail.add('cody');
  f.hive.send({ to: 'cody', act: 'request', subject: 'a', body: 'x' }, 'human');
  await f.settle();
  assert.equal(f.spawned.length, 1);
  assert.ok(f.log.some((e) => e.kind === 'demand-start-failed' && e.agentId === 'cody'));
  // Beats and more mail inside the back-off: no start.
  for (let i = 0; i < 5; i++) {
    f.clock.now += 60_000;
    f.hive.send({ to: 'cody', act: 'inform', subject: `b${i}`, body: 'x' }, 'human');
    await f.settle();
  }
  assert.equal(f.spawned.length, 1, 'not retried within the back-off');
  f.fail.delete('cody');
  f.clock.now += DEMAND_START_BACKOFF_MS;
  f.hive.send({ to: 'cody', act: 'inform', subject: 'later', body: 'x' }, 'human');
  await f.settle();
  assert.equal(f.spawned.length, 2, 'tried again after it');
  assert.ok(f.running.has('cody'));
});

test('neverStartedHere: a neverStarted card, or a row no start has written', () => {
  assert.equal(neverStartedHere({ cwdValid: true }, { neverStarted: true }), true);
  assert.equal(neverStartedHere({}, undefined), true, 'an enrolled row has no cwdValid');
  assert.equal(neverStartedHere({ cwdValid: false }, {}), false, 'started here before: its own start reports its folder');
  assert.equal(neverStartedHere({ cwdValid: true }, undefined), false);
});

test('demandStartPlan refuses an id mail may not start, and resumes this run\'s own start', () => {
  const reg = { godId: 'god', agents: { a: { id: 'a', name: 'A', cwd: 'C:/w', capabilities: [], provider: 'codex', status: 'idle', lastSeen: 0 } } };
  assert.throws(() => demandStartPlan('a', { reg, roster: { agents: [], restorable: [] }, config: {} }), /not on the current team/);
  const roster = { agents: [{ id: 'a', command: 'codex --model gpt-5' }], restorable: [] };
  const saved = { id: 'pty-a', cwd: 'C:/w', command: 'codex', args: ['resume', 'x'], provider: 'codex' };
  const plan = demandStartPlan('a', { reg, roster, saved, config: {} });
  assert.equal(plan.opts.resume, true);
  assert.equal(plan.opts.isolate, false);
  assert.equal(plan.recipeCommand, 'codex resume x');
});
