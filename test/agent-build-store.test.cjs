'use strict';

// Full Build per agent, the store (owner, 2026-12-09/10): src/main/agentBuildStore.ts reads and writes
// <hive>/agent-builds.json, gathers what the pure decision (src/shared/agentBuild.ts) needs at an agent's Stop, and
// carries out its answer (log, mail, the continuation text). Also WakeFiling.wasShown (src/main/wakeFiling.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const store = loadTs('src/main/agentBuildStore.ts');
const { STALL_TURNS } = loadTs('src/shared/fullBuild.ts');
const { WakeFiling } = loadTs('src/main/wakeFiling.ts');

const NOW = '2026-12-10T10:00:00.000Z';
const card = (id, status, extra = {}) => ({ id, title: `Card ${id}`, status, assignee: 'karim', dependsOn: [], ...extra });

function fakeHive(t, { cards = [], inbox = [], log = [], agents = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-agent-build-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  const sent = [];
  const hive = {
    root: () => root,
    registry: () => ({ godId: 'god', agents: { god: { id: 'god', isGod: true }, karim: { id: 'karim', cwd: home }, ...agents } }),
    tasks: () => ({ tasks: cards }),
    inbox: () => inbox,
    // Like the router (src/main/hive/router.ts), every message sent is logged.
    send: (m, from) => { sent.push({ ...m, from }); log.push({ kind: 'message', from, to: m.to, act: m.act }); return m; },
    appendLog: (e) => log.push(e),
    // Like HiveManager.logTail: the last n lines only.
    logTail: (n = 200) => log.slice(-n),
  };
  const file = path.join(root, 'agent-builds.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  return { hive, root, file, read, sent, log, cards, inbox };
}

const deps = (over = {}) => ({ ownerQueued: () => false, wasShown: () => false, viaMail: false, treeSig: () => 't1', ...over });

test('set on with open cards writes the file and sends the start mail', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  const r = store.agentBuildSet(f.hive, 'karim', true, NOW);
  assert.equal(r.ok, true);
  assert.equal(f.read().karim.on, true);
  assert.deepEqual(f.read().karim.cards, ['c1']);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'karim');
  assert.equal(f.sent[0].from, 'system');
  assert.ok(f.sent[0].body.startsWith('[FULL BUILD ON]'), f.sent[0].body);
  assert.deepEqual(store.agentBuildList(f.hive).map((s) => s.agentId), ['karim']);
});

test('set on with nothing to do refuses', (t) => {
  const f = fakeHive(t, { cards: [card('c9', 'done')] });
  assert.deepEqual(store.agentBuildSet(f.hive, 'karim', true, NOW), { ok: false, error: 'nothing' });
  assert.equal(store.readAgentBuilds(f.root).karim, undefined);
  assert.equal(f.sent.length, 0);
  // A request answered by a done since is nothing to do either.
  f.log.push({ kind: 'message', from: 'human', to: 'karim', act: 'request' }, { kind: 'message', from: 'karim', to: 'god', act: 'done' });
  assert.deepEqual(store.agentBuildSet(f.hive, 'karim', true, NOW), { ok: false, error: 'nothing' });
});

test('set on with no card but a recent request starts and asks for a card', (t) => {
  const f = fakeHive(t, { log: [{ kind: 'message', from: 'human', to: 'karim', act: 'request' }] });
  const r = store.agentBuildSet(f.hive, 'karim', true, NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(f.read().karim.cards, []);
  assert.match(f.sent[0].body, /make one card/);
});

test('the manager is refused, and so are unknown agents and a missing hive', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing', { assignee: 'god' })], agents: { boss: { id: 'boss', isGod: true } } });
  assert.deepEqual(store.agentBuildSet(f.hive, 'god', true), { ok: false, error: 'manager' });
  assert.deepEqual(store.agentBuildSet(f.hive, 'boss', true), { ok: false, error: 'manager' }, 'isGod on an agent that is not godId');
  assert.deepEqual(store.agentBuildSet(f.hive, 'nobody', true), { ok: false, error: 'unknown-agent' });
  assert.deepEqual(store.agentBuildSet(f.hive, 42, true), { ok: false, error: 'unknown-agent' });
  assert.deepEqual(store.agentBuildSet({ ...f.hive, root: () => null }, 'karim', true), { ok: false, error: 'no-hive' });
  assert.equal(fs.existsSync(f.file), false);
});

test('set off writes on:false and tells the agent once', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.sent.length = 0;
  const r = store.agentBuildSet(f.hive, 'karim', false, NOW);
  assert.equal(r.ok, true);
  assert.equal(f.read().karim.on, false);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'karim');
  assert.match(f.sent[0].subject, /Full Build off/);
  assert.equal(store.agentBuildSet(f.hive, 'karim', false, NOW).ok, true);
  assert.equal(f.sent.length, 1, 'already off: no second notice');
});

test('stop continues while cards are open', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  const text = store.agentBuildOnStop(f.hive, 'karim', deps(), NOW);
  assert.ok(typeof text === 'string' && text.startsWith('[FULL BUILD]'), text);
  assert.equal(f.read().karim.turns, 1);
  assert.ok(f.log.some((e) => e.kind === 'agentbuild-continue' && e.agentId === 'karim' && e.turn === 1));
});

test('owner message waiting wins over the continuation', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  // Compact JSON: a write by the store would re-indent it, so an unchanged text proves nothing was written.
  const compact = JSON.stringify(f.read());
  fs.writeFileSync(f.file, compact);
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps({ ownerQueued: () => true }), NOW), null);
  assert.equal(fs.readFileSync(f.file, 'utf8'), compact);
  assert.equal(f.read().karim.turns, 0);
});

test('viaMail sends the text as mail', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.sent.length = 0;
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps({ viaMail: true }), NOW), null);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'karim');
  assert.equal(f.sent[0].from, 'system');
  assert.equal(f.sent[0].act, 'request');
  assert.equal(f.sent[0].subject, 'Full Build: keep going');
  assert.ok(f.sent[0].body.startsWith('[FULL BUILD]'), f.sent[0].body);
});

test('all done reports, logs agentbuild-done and turns off', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.cards[0] = card('c1', 'done', { result: 'shipped' });
  const text = store.agentBuildOnStop(f.hive, 'karim', deps(), NOW);
  assert.ok(text.startsWith('[FULL BUILD] Your task is finished'), text);
  assert.equal(f.read().karim.on, false);
  assert.equal(f.read().karim.finishedAt, NOW);
  assert.ok(f.log.some((e) => e.kind === 'agentbuild-done' && e.agentId === 'karim'));
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null, 'off now');
});

test('stalled logs agentbuild-paused', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  let calls = 0;
  while (!f.log.some((e) => e.kind === 'agentbuild-paused') && calls < STALL_TURNS + 5) {
    store.agentBuildOnStop(f.hive, 'karim', deps(), NOW);
    calls++;
  }
  const paused = f.log.filter((e) => e.kind === 'agentbuild-paused');
  assert.equal(paused.length, 1);
  assert.equal(paused[0].agentId, 'karim');
  assert.equal(paused[0].reason, 'stalled');
  assert.equal(f.read().karim.paused, 'stalled');
  assert.ok(f.log.some((e) => e.kind === 'agentbuild-change-approach'), 'asked for another approach on the way');
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null, 'paused: no more prompts');
});

test('waiting mail counts only unseen messages', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')], inbox: [{ id: 'm1' }, { id: 'm2' }] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  const text = store.agentBuildOnStop(f.hive, 'karim', deps({ wasShown: (a, id) => a === 'karim' && id === 'm1' }), NOW);
  assert.match(text, /^You have 1 message waiting/);
});

test('owner stop pauses (once: later Stops under the stop are quiet)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  fs.writeFileSync(path.join(f.root, 'stops.json'), JSON.stringify({ stops: [
    { scope: 'all', mode: 'afterStep', at: NOW, halted: ['karim'], deliveryPaused: [] },
  ] }));
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null);
  assert.equal(f.read().karim.paused, 'ownerStop');
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-paused' && e.reason === 'ownerStop').length, 1);
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null);
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-paused').length, 1, 'already paused: no second log (Ruling 9)');
});

test('an owner stop over another pause moves the label without a log (Ruling 9)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'stalled' } }));
  fs.writeFileSync(path.join(f.root, 'stops.json'), JSON.stringify({ stops: [
    { scope: 'all', mode: 'afterStep', at: NOW, halted: [], deliveryPaused: ['karim'] },
  ] }));
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null);
  assert.equal(f.read().karim.paused, 'ownerStop');
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-paused').length, 0);
});

test('restart pauses every switch that was on', (t) => {
  const f = fakeHive(t, { agents: { pam: { id: 'pam', cwd: '' }, jim: { id: 'jim', cwd: '' } } });
  const base = { since: NOW, turns: 3, noProgress: 0, prompts: 3, approachChanges: 0, lastSig: 'x', cards: ['c1'] };
  fs.writeFileSync(f.file, JSON.stringify({
    karim: { agentId: 'karim', on: true, ...base },
    pam: { agentId: 'pam', on: true, paused: 'stalled', ...base },
    jim: { agentId: 'jim', on: false, ...base },
  }));
  store.agentBuildRestartPause(f.hive);
  const s = f.read();
  assert.equal(s.karim.paused, 'restart');
  assert.equal(s.pam.paused, 'stalled');
  assert.equal(s.jim.paused, undefined);
  assert.equal(f.sent.length, 0, 'nothing is sent at a restart');
});

test('resume (on again while paused) clears the pause and sends the start mail again', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'restart', noProgress: 4, turns: 12 } }));
  f.sent.length = 0;
  const r = store.agentBuildSet(f.hive, 'karim', true, NOW);
  assert.equal(r.ok, true);
  const s = f.read().karim;
  assert.equal(s.paused, undefined);
  assert.equal(s.noProgress, 0);
  assert.equal(s.on, true);
  assert.deepEqual(s.cards, ['c1']);
  assert.equal(f.sent.length, 1);
  assert.ok(f.sent[0].body.startsWith('[FULL BUILD ON]'));
  // On and not paused: on again changes nothing and sends nothing.
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true);
  assert.equal(f.sent.length, 1);
});

test('bad file reads as empty', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  fs.writeFileSync(f.file, '{');
  assert.deepEqual(store.agentBuildList(f.hive), []);
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null);
  assert.deepEqual(store.readAgentBuilds(f.root), {});
});

test('an agent that is off or unknown gets null, and a throwing hive never throws', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null);
  assert.equal(store.agentBuildOnStop(f.hive, 'nobody', deps(), NOW), null);
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  store.agentBuildSet(f.hive, 'karim', false, NOW);
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null);
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  const boom = () => { throw new Error('boom'); };
  assert.equal(store.agentBuildOnStop({ ...f.hive, tasks: boom }, 'karim', deps(), NOW), null);
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps({ ownerQueued: boom }), NOW), null);
  assert.equal(store.agentBuildOnStop({ ...f.hive, root: boom }, 'karim', deps(), NOW), null);
});

test('git signature: one status call; null when it is not a repo or git fails (Ruling 21)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-agent-build-nogit-'));
  try { assert.equal(store.gitTreeSig(tmp), null); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  assert.equal(store.gitTreeSig(''), null);
  // The checkout the tests run in is a git repo: a sha1.
  assert.match(store.gitTreeSig(process.cwd()), /^[0-9a-f]{40}$/);
  // One call, porcelain v2 with the branch header (HEAD from `# branch.oid`), 1.5 s at most.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/agentBuildStore.ts'), 'utf8');
  const fn = src.slice(src.indexOf('export function gitTreeSig('), src.indexOf('\n}\n', src.indexOf('export function gitTreeSig(')));
  assert.equal((fn.match(/execFileSync\(/g) ?? []).length, 1, 'one git call');
  assert.match(fn, /'--porcelain=v2', '--branch'/);
  assert.match(fn, /timeout: 1500/);
  assert.match(fn, /# branch\.oid/);
});

test('a slow or failing git keeps the last tree part: it is not progress (Ruling 21)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  let tree = 't1';
  const d = deps({ treeSig: () => tree });
  store.agentBuildOnStop(f.hive, 'karim', d, NOW);
  assert.equal(f.read().karim.turns, 1);
  assert.ok(f.read().karim.lastSig.endsWith('|t1'), f.read().karim.lastSig);
  tree = null; // git timed out
  store.agentBuildOnStop(f.hive, 'karim', d, NOW);
  const s = f.read().karim;
  assert.equal(s.turns, 2);
  assert.equal(s.noProgress, 1, 'nothing moved: a timeout is not a change of tree');
  assert.ok(s.lastSig.endsWith('|t1'), s.lastSig);
});

test('WakeFiling.wasShown: true once a wake or mid-turn mail named the id', () => {
  const wf = new WakeFiling({ file: () => {}, promptSeen: () => false });
  assert.equal(wf.wasShown('karim', 'm1'), false);
  wf.noteInjected('karim', ['m1'], ['m2']);
  assert.equal(wf.wasShown('karim', 'm1'), true);
  assert.equal(wf.wasShown('karim', 'm2'), true);
  assert.equal(wf.wasShown('karim', 'm3'), false);
  assert.equal(wf.wasShown('pam', 'm1'), false);
});

test("the app's own mail is not a request: on, off, cards gone, on again is nothing to build (Ruling 13)", (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true);
  assert.ok(f.log.some((e) => e.kind === 'message' && e.from === 'system' && e.to === 'karim' && e.act === 'request'), 'the start mail is in the log');
  assert.equal(store.agentBuildSet(f.hive, 'karim', false, NOW).ok, true);
  f.cards.length = 0;
  assert.deepEqual(store.agentBuildSet(f.hive, 'karim', true, NOW), { ok: false, error: 'nothing' });
  // A request from the manager does count.
  f.log.push({ kind: 'message', from: 'god', to: 'karim', act: 'request' });
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true);
});

test("viaMail: a continuation mail does not undo the agent's report (Ruling 13), and the report mail has its own subject", (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')], log: [{ kind: 'message', from: 'human', to: 'karim', act: 'request' }] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.sent.length = 0;
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps({ viaMail: true }), NOW), null);
  assert.equal(f.sent.length, 1, 'not reported yet: the continuation goes by mail');
  // The agent reports to the manager; a continuation mail from the app lands after it.
  f.log.push({ kind: 'message', from: 'karim', to: 'god', act: 'done' });
  f.log.push({ kind: 'message', from: 'system', to: 'karim', act: 'request' });
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps({ viaMail: true }), NOW), null);
  assert.equal(f.sent.length, 1, 'reported and waiting on review: no new continuation');
  // The manager approves: the report goes by mail under its own subject.
  f.cards[0] = card('c1', 'done', { result: 'ok' });
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps({ viaMail: true }), NOW), null);
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].subject, 'Full Build: done, report now');
  assert.ok(f.sent[1].body.startsWith('[FULL BUILD] Your task is finished'));
});

test('switching off while paused drops the pause', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'stalled' } }));
  assert.equal(store.agentBuildSet(f.hive, 'karim', false, NOW).ok, true);
  const s = f.read().karim;
  assert.equal(s.on, false);
  assert.equal(s.paused, undefined);
});

// ─── final review wave (Rulings 18-22) ──────────────────────────────────────

const { stopProject, resumeProject } = loadTs('src/main/stopWork.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');
const { isQuietNote } = loadTs('src/shared/broadcast.ts');

/** The stop buttons' deps over the fake hive, wired to the store the way ipc/controlIpc.ts wires them. */
function stopDepsFor(f) {
  const control = new ControlRegistry();
  return {
    root: () => f.root,
    registry: () => {
      const reg = f.hive.registry();
      const agents = {};
      for (const [id, a] of Object.entries(reg.agents)) agents[id] = { provider: 'claude', ...a };
      return { godId: reg.godId, agents };
    },
    projects: () => [{ id: 'web', name: 'Website', goal: '', cwd: '', members: ['karim', 'pam'], color: 'sky', createdAt: '', updatedAt: '' }],
    tasks: () => f.hive.tasks(),
    liveWorkers: () => [],
    ptyForAgent: () => undefined,
    write: () => {},
    killTemp: () => {},
    control,
    persistDeliveryPauses: () => {},
    patchTasks: (patches) => {
      for (const p of patches) { const i = f.cards.findIndex((c) => c.id === p.id); if (i >= 0) f.cards[i] = { ...f.cards[i], ...p.patch }; }
      return patches.map((p) => p.id);
    },
    send: () => {},
    onStopped: (ids) => store.agentBuildOwnerStop(f.hive, ids),
    now: () => new Date(NOW),
  };
}

test('an owner stop pauses the switch at stop time, logs once, and its Resume leaves it paused (Ruling 18)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')], agents: { pam: { id: 'pam', cwd: '' } } });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  const sd = stopDepsFor(f);
  const r = stopProject(sd, 'web', 'afterStep');
  assert.equal(r.ok, true);
  assert.ok(r.halted.includes('karim'));
  const s = f.read();
  assert.equal(s.karim.paused, 'ownerStop');
  assert.equal(s.karim.on, true, 'paused, not off');
  assert.equal(s.pam, undefined, 'a switch that is off (none) is not written');
  const paused = () => f.log.filter((e) => e.kind === 'agentbuild-paused');
  assert.equal(paused().length, 1);
  assert.equal(paused()[0].agentId, 'karim');
  assert.equal(paused()[0].reason, 'ownerStop');
  // Stop all over it: already paused, no second log.
  stopProject(sd, '*', 'afterStep');
  assert.equal(paused().length, 1, 'no repeat');
  // The Stop hook under the halt never runs the continuation; and after Resume of the stop the switch stays paused.
  resumeProject(sd, '*');
  assert.equal(f.read().karim.paused, 'ownerStop');
  f.cards[0] = card('c1', 'doing');
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null, 'Resume of the stop does not restart the build');
  assert.equal(f.read().karim.paused, 'ownerStop');
  assert.equal(paused().length, 1);
});

test('an owner stop over another pause moves the label without a log; off switches are left alone', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'stalled' }, jim: { ...f.read().karim, agentId: 'jim', on: false } }));
  store.agentBuildOwnerStop(f.hive, ['karim', 'jim', 'nobody', 42]);
  assert.equal(f.read().karim.paused, 'ownerStop');
  assert.equal(f.read().jim.paused, undefined);
  assert.equal(f.read().jim.on, false);
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-paused').length, 0);
  // Never throws.
  store.agentBuildOwnerStop({ ...f.hive, root: () => { throw new Error('boom'); } }, ['karim']);
});

test('cards closed while the agent idles: the beat sends the report, turns the switch off and logs done (Ruling 19)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.sent.length = 0;
  f.cards[0] = card('c1', 'done', { result: 'shipped' });
  store.agentBuildIdleSweep(f.hive, () => false, NOW);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'karim');
  assert.equal(f.sent[0].from, 'system');
  assert.equal(f.sent[0].act, 'request');
  assert.equal(f.sent[0].subject, 'Full Build: done, report now');
  assert.ok(f.sent[0].body.startsWith('[FULL BUILD] Your task is finished'), f.sent[0].body);
  const s = f.read().karim;
  assert.equal(s.on, false);
  assert.equal(s.finishedAt, NOW);
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-done' && e.agentId === 'karim').length, 1);
  // Once: the next beat has nothing to do.
  store.agentBuildIdleSweep(f.hive, () => false, NOW);
  assert.equal(f.sent.length, 1);
});

test('the beat leaves a mid-turn agent, a paused switch and an unfinished task to their Stop', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing'), card('c2', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.sent.length = 0;
  // Unfinished.
  store.agentBuildIdleSweep(f.hive, () => false, NOW);
  assert.equal(f.sent.length, 0);
  // Finished, but mid-turn.
  f.cards[0] = card('c1', 'done');
  f.cards[1] = card('c2', 'done');
  const compact = JSON.stringify(f.read());
  fs.writeFileSync(f.file, compact);
  store.agentBuildIdleSweep(f.hive, (id) => id === 'karim', NOW);
  assert.equal(f.sent.length, 0);
  assert.equal(fs.readFileSync(f.file, 'utf8'), compact, 'nothing written');
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-done').length, 0);
  // Finished, idle, but paused: its Stop or Resume handles it.
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'restart' } }));
  store.agentBuildIdleSweep(f.hive, () => false, NOW);
  assert.equal(f.sent.length, 0);
  // Never throws.
  store.agentBuildIdleSweep({ ...f.hive, tasks: () => { throw new Error('boom'); } }, () => false, NOW);
  store.agentBuildIdleSweep(f.hive, () => { throw new Error('boom'); }, NOW);
});

const base = { since: NOW, turns: 3, noProgress: 0, prompts: 3, approachChanges: 0, lastSig: 'x', cards: ['c1'] };

test('list closes the entries of gone agents, archived agents and stopped temps, never a lasting stopped agent (Ruling 20)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')], agents: {
    'worker-7': { id: 'worker-7', cwd: '', stopped: true },
    tempo: { id: 'tempo', cwd: '', role: 'temp', stopped: true },
    arch: { id: 'arch', cwd: '', archived: true },
    pam: { id: 'pam', cwd: '', stopped: true }, // a former manager: lasting, only stopped
    'worker-8': { id: 'worker-8', cwd: '' }, // a temp still at work
  } });
  fs.writeFileSync(f.file, JSON.stringify({
    ghost: { agentId: 'ghost', on: true, ...base },
    'worker-7': { agentId: 'worker-7', on: true, ...base },
    tempo: { agentId: 'tempo', on: true, paused: 'stalled', ...base },
    arch: { agentId: 'arch', on: true, ...base },
    pam: { agentId: 'pam', on: true, ...base },
    'worker-8': { agentId: 'worker-8', on: true, ...base },
  }));
  const list = store.agentBuildList(f.hive, NOW);
  const byId = Object.fromEntries(list.map((s) => [s.agentId, s]));
  for (const id of ['ghost', 'worker-7', 'tempo', 'arch']) {
    assert.equal(byId[id].on, false, id);
    assert.equal(byId[id].finishedAt, NOW, id);
    assert.equal(byId[id].paused, undefined, id);
    assert.equal(f.read()[id].on, false, `${id} written`);
  }
  assert.equal(byId.pam.on, true, 'a lasting agent with stopped:true keeps its switch');
  assert.equal(byId['worker-8'].on, true, 'a live temp keeps its switch');
  const closed = f.log.filter((e) => e.kind === 'agentbuild-closed').map((e) => e.agentId).sort();
  assert.deepEqual(closed, ['arch', 'ghost', 'tempo', 'worker-7']);
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-done' || e.kind === 'agentbuild-paused').length, 0, 'no alert');
  assert.equal(f.sent.length, 0);
  // Once.
  store.agentBuildList(f.hive, NOW);
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-closed').length, 4);
});

test('restart pause closes gone agents instead of pausing them (Ruling 20)', (t) => {
  const f = fakeHive(t);
  fs.writeFileSync(f.file, JSON.stringify({
    karim: { agentId: 'karim', on: true, ...base },
    ghost: { agentId: 'ghost', on: true, ...base },
  }));
  store.agentBuildRestartPause(f.hive, NOW);
  const s = f.read();
  assert.equal(s.karim.paused, 'restart');
  assert.equal(s.ghost.on, false);
  assert.equal(s.ghost.paused, undefined);
  assert.equal(s.ghost.finishedAt, NOW);
  assert.deepEqual(f.log.filter((e) => e.kind === 'agentbuild-closed').map((e) => e.agentId), ['ghost']);
});

test('a Stop of a stopped temp closes its entry and continues nothing (Ruling 20)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing', { assignee: 'worker-3' })], agents: { 'worker-3': { id: 'worker-3', cwd: '' } } });
  assert.equal(store.agentBuildSet(f.hive, 'worker-3', true, NOW).ok, true);
  const reg = f.hive.registry;
  f.hive.registry = () => { const r = reg(); return { ...r, agents: { ...r.agents, 'worker-3': { id: 'worker-3', cwd: '', stopped: true } } }; };
  assert.equal(store.agentBuildOnStop(f.hive, 'worker-3', deps(), NOW), null);
  const s = f.read()['worker-3'];
  assert.equal(s.on, false);
  assert.equal(s.finishedAt, NOW);
  assert.ok(f.log.some((e) => e.kind === 'agentbuild-closed' && e.agentId === 'worker-3'));
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-done').length, 0);
});

test("a temp's start text is a quiet note, a lasting agent's a request (Ruling 20)", (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing', { assignee: 'worker-3' }), card('c2', 'doing')], agents: { 'worker-3': { id: 'worker-3', cwd: '' } } });
  assert.equal(store.agentBuildSet(f.hive, 'worker-3', true, NOW).ok, true);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].act, 'note');
  assert.ok(isQuietNote(f.sent[0]), f.sent[0].subject);
  assert.ok(f.sent[0].body.startsWith('[FULL BUILD ON]'));
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true);
  assert.equal(f.sent[1].act, 'request');
  assert.equal(isQuietNote(f.sent[1]), false);
});

test('the Full Build off note does not wake the agent (quiet note)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.sent.length = 0;
  store.agentBuildSet(f.hive, 'karim', false, NOW);
  assert.equal(f.sent.length, 1);
  assert.ok(isQuietNote(f.sent[0]), f.sent[0].subject);
});

test('a control prompt waiting for the agent (compact, accepted clear) wins its Stop (Ruling 22)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  const compact = JSON.stringify(f.read());
  fs.writeFileSync(f.file, compact);
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps({ controlPromptWaiting: (id) => id === 'karim' }), NOW), null);
  assert.equal(fs.readFileSync(f.file, 'utf8'), compact, 'nothing written, no turn counted');
  assert.equal(f.log.filter((e) => String(e.kind).startsWith('agentbuild-') && e.kind !== 'agentbuild-on').length, 0);
  // Gone: the build goes on at the next Stop.
  assert.ok(store.agentBuildOnStop(f.hive, 'karim', deps({ controlPromptWaiting: () => false }), NOW));
});

test('the manager never gets an agent-build continuation, even with an entry on (minor 6)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing', { assignee: 'god' })] });
  const compact = JSON.stringify({ god: { agentId: 'god', on: true, ...base } });
  fs.writeFileSync(f.file, compact);
  assert.equal(store.agentBuildOnStop(f.hive, 'god', deps(), NOW), null);
  assert.equal(fs.readFileSync(f.file, 'utf8'), compact);
  assert.equal(f.log.length, 0);
});

test('Resume when every task card has left is nothing to build (minor 9)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'restart' } }));
  f.cards[0] = card('c1', 'doing', { assignee: 'pam' });
  f.sent.length = 0;
  assert.deepEqual(store.agentBuildSet(f.hive, 'karim', true, NOW), { ok: false, error: 'nothing' });
  assert.equal(f.sent.length, 0);
  assert.equal(f.read().karim.paused, 'restart', 'left as it was');
});

// ─── follow-up fixes (owner, 10 Dec 2026) ───────────────────────────────────

const T0 = Date.parse(NOW);
/** Lines the log gets from everyone else on a busy floor. */
const filler = (log, n) => { for (let i = 0; i < n; i++) log.push({ ts: T0 + i, kind: 'tick' }); };

test('1. a request older than the 400-line tail still counts once recorded (lastAskedAt)', (t) => {
  const f = fakeHive(t, { log: [{ ts: T0 - 5000, kind: 'message', from: 'human', to: 'karim', act: 'request' }] });
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true);
  assert.equal(f.read().karim.lastAskedAt, new Date(T0 - 5000).toISOString(), 'recorded at switch-on');
  assert.equal(store.agentBuildSet(f.hive, 'karim', false, NOW).ok, true);
  filler(f.log, 450);
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true, 'the request fell out of the tail but is remembered');
  assert.equal(f.read().karim.lastAskedAt, new Date(T0 - 5000).toISOString(), 'never moved backwards');
});

test('1. an agent with no entry yet is looked up in a bigger tail once (logTail(4000))', (t) => {
  const f = fakeHive(t, { log: [{ ts: T0 - 9000, kind: 'message', from: 'god', to: 'karim', act: 'request' }] });
  filler(f.log, 1000);
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true);
  assert.equal(f.read().karim.lastAskedAt, new Date(T0 - 9000).toISOString());
});

test('1. reportedAfterRequest holds after the tail moves on (lastDoneAt)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')], log: [{ ts: T0 - 3000, kind: 'message', from: 'god', to: 'karim', act: 'request' }] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.log.push({ ts: T0 - 1000, kind: 'message', from: 'karim', to: 'god', act: 'done' });
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null, 'reported, its card under review: waiting');
  assert.equal(f.read().karim.lastDoneAt, new Date(T0 - 1000).toISOString());
  filler(f.log, 450);
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null, 'still waiting once both left the tail');
  assert.equal(f.read().karim.turns, 0);
  // A new request from the manager (newer than the done) opens it again.
  f.log.push({ ts: T0 + 5000, kind: 'message', from: 'god', to: 'karim', act: 'request' });
  assert.ok(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW));
});

test('2. an engine with no Stop hook is refused with "engine"; off still works', (t) => {
  const f = fakeHive(t, {
    cards: [card('c1', 'doing', { assignee: 'opie' }), card('c2', 'doing', { assignee: 'cody' })],
    agents: { opie: { id: 'opie', cwd: '', provider: 'opencode' }, cody: { id: 'cody', cwd: '', provider: 'codex' } },
  });
  assert.deepEqual(store.agentBuildSet(f.hive, 'opie', true, NOW), { ok: false, error: 'engine' });
  assert.equal(store.readAgentBuilds(f.root).opie, undefined);
  assert.equal(f.sent.length, 0);
  assert.equal(store.agentBuildSet(f.hive, 'cody', true, NOW).ok, true, 'codex reaches a Stop');
  assert.equal(store.agentBuildSet(f.hive, 'opie', false, NOW).ok, true);
});

test('3. a shared working folder: another agent\'s change is no progress, its own file changed is', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  const home = f.hive.registry().agents.karim.cwd;
  const reg = f.hive.registry;
  f.hive.registry = () => { const r = reg(); return { ...r, agents: { ...r.agents, pam: { id: 'pam', cwd: home } } }; };
  fs.writeFileSync(path.join(home, 'a.txt'), 'one');
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  let tree = 't1';
  const d = deps({ treeSig: () => tree, touchedFiles: (id) => (id === 'karim' ? ['a.txt', 'gone.txt'] : []) });
  store.agentBuildOnStop(f.hive, 'karim', d, NOW);
  assert.equal(f.read().karim.turns, 1);
  tree = 't2'; // pam edited something in the shared folder: git sees it
  store.agentBuildOnStop(f.hive, 'karim', d, NOW);
  assert.equal(f.read().karim.noProgress, 1, 'not karim\'s progress');
  fs.writeFileSync(path.join(home, 'a.txt'), 'one and two');
  store.agentBuildOnStop(f.hive, 'karim', d, NOW);
  assert.equal(f.read().karim.noProgress, 0, 'its own file changed');
  // Not shared: git as before.
  f.hive.registry = reg;
  store.agentBuildOnStop(f.hive, 'karim', d, NOW);
  tree = 't3';
  store.agentBuildOnStop(f.hive, 'karim', d, NOW);
  assert.equal(f.read().karim.noProgress, 0);
});

test('3. filesTreeSig: path:mtime:size, a missing file is path:-', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-agent-build-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  const a = store.filesTreeSig(dir, ['a.txt', 'gone.txt']);
  assert.match(a, /^[0-9a-f]{40}$/);
  assert.equal(store.filesTreeSig(dir, ['gone.txt', 'a.txt']), a, 'order does not matter');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'xy');
  assert.notEqual(store.filesTreeSig(dir, ['a.txt', 'gone.txt']), a);
});

test('5. a card archived before the report keeps its title and result in it (memo)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing'), card('c2', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  f.cards[0] = card('c1', 'done', { result: 'shipped the login' });
  assert.ok(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), 'c2 still open: continue');
  assert.deepEqual(f.read().karim.memo.find((m) => m.id === 'c1'), { id: 'c1', title: 'Card c1', status: 'done', result: 'shipped the login' });
  f.cards.splice(0, 1); // hygiene archived c1
  f.cards[0] = card('c2', 'done', { result: 'tests green' });
  const text = store.agentBuildOnStop(f.hive, 'karim', deps(), NOW);
  assert.ok(text.startsWith('[FULL BUILD] Your task is finished'), text);
  assert.ok(text.includes('[c1] Card c1 (done) — shipped the login'), text);
  assert.ok(text.includes('[c2] Card c2 (done) — tests green'), text);
});

test('6. the list carries waiting, computed with the Stop rule (reported to the manager included)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')], log: [{ ts: T0 - 3000, kind: 'message', from: 'god', to: 'karim', act: 'request' }] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  assert.equal(store.agentBuildList(f.hive, NOW)[0].waiting, false);
  f.log.push({ ts: T0 - 1000, kind: 'message', from: 'karim', to: 'god', act: 'done' });
  assert.equal(store.agentBuildList(f.hive, NOW)[0].waiting, true, 'reported, one card under review');
  f.log.push({ ts: T0, kind: 'message', from: 'god', to: 'karim', act: 'request' });
  assert.equal(store.agentBuildList(f.hive, NOW)[0].waiting, false);
  f.cards[0] = card('c1', 'blocked');
  assert.equal(store.agentBuildList(f.hive, NOW)[0].waiting, true, 'blocked on an ASK ME');
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'stalled' } }));
  assert.equal(store.agentBuildList(f.hive, NOW)[0].waiting, false, 'paused is not waiting');
});

test('7. Resume of a paused build whose cards are all done goes straight to the report', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'restart' } }));
  f.cards[0] = card('c1', 'done', { result: 'shipped' });
  f.sent.length = 0;
  const r = store.agentBuildSet(f.hive, 'karim', true, NOW);
  assert.equal(r.ok, true);
  assert.equal(f.sent.length, 1, 'one mail: the report, no start mail');
  assert.equal(f.sent[0].subject, 'Full Build: done, report now');
  assert.equal(f.sent[0].act, 'request');
  assert.ok(f.sent[0].body.startsWith('[FULL BUILD] Your task is finished'), f.sent[0].body);
  const s = f.read().karim;
  assert.equal(s.on, false);
  assert.equal(s.paused, undefined);
  assert.equal(s.finishedAt, NOW);
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-done' && e.agentId === 'karim').length, 1);
  assert.equal(f.log.filter((e) => e.kind === 'agentbuild-resume').length, 0);
});

// ─── review points (10 Dec 2026) ────────────────────────────────────────────

test('1. an entry that is off is looked up in the big tail: an old request is not refused "nothing"', (t) => {
  const f = fakeHive(t, { log: [{ ts: T0 - 9000, kind: 'message', from: 'human', to: 'karim', act: 'request' }] });
  filler(f.log, 1000);
  // Off, and its times never recorded (an entry from before they were kept, or one the log moved past).
  fs.writeFileSync(f.file, JSON.stringify({ karim: { agentId: 'karim', on: false, ...base, cards: [] } }));
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true);
  assert.equal(f.read().karim.lastAskedAt, new Date(T0 - 9000).toISOString());
});

test('2. a done sent while paused, gone from the 400 tail, still counts after Resume (the list keeps the times)', (t) => {
  const f = fakeHive(t, { cards: [card('c1', 'doing')], log: [{ ts: T0 - 3000, kind: 'message', from: 'god', to: 'karim', act: 'request' }] });
  store.agentBuildSet(f.hive, 'karim', true, NOW);
  fs.writeFileSync(f.file, JSON.stringify({ karim: { ...f.read().karim, paused: 'restart' } }));
  f.log.push({ ts: T0 - 1000, kind: 'message', from: 'karim', to: 'god', act: 'done' });
  const listed = store.agentBuildList(f.hive, NOW);
  assert.equal(listed[0].waiting, false, 'paused is never waiting');
  assert.equal(f.read().karim.lastDoneAt, new Date(T0 - 1000).toISOString(), 'recorded while paused');
  filler(f.log, 450);
  assert.equal(store.agentBuildSet(f.hive, 'karim', true, NOW).ok, true, 'Resume');
  assert.equal(store.agentBuildOnStop(f.hive, 'karim', deps(), NOW), null, 'reported, card under review: waiting');
  assert.equal(f.read().karim.turns, 0);
  assert.equal(store.agentBuildList(f.hive, NOW)[0].waiting, true);
});
