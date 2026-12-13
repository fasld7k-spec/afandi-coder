'use strict';

// Stop buttons (plan 2026-12-09 Phase 4): src/main/stopWork.ts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { stopProject, stopTask, resumeProject, resumeTask, readStops, haltsAtHook, heldAgents, releaseAgents } = loadTs('src/main/stopWork.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');

function floor() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-stop-'));
  const agents = {
    god: { id: 'god', name: 'Sayed', provider: 'claude', cwd: 'C:/hive', isGod: true },
    pam: { id: 'pam', name: 'Pam', provider: 'claude', cwd: 'I:/web' },
    jim: { id: 'jim', name: 'Jim', provider: 'opencode', cwd: 'I:/web' },
    kev: { id: 'kev', name: 'Kevin', provider: 'codex', cwd: 'I:/other' },
    'worker-a': { id: 'worker-a', name: 'Temp A', provider: 'claude', cwd: 'E:/wt/a' },
    'worker-b': { id: 'worker-b', name: 'Temp B', provider: 'claude', cwd: 'E:/wt/b' },
  };
  const projects = [
    { id: 'web', name: 'Website', goal: '', cwd: 'I:/web', members: ['pam', 'jim', 'god'], color: 'sky', createdAt: '', updatedAt: '' },
    { id: 'other', name: 'Other', goal: '', cwd: 'I:/other', members: ['kev'], color: 'mint', createdAt: '', updatedAt: '' },
  ];
  let tasks = {
    tasks: [
      { id: 'T-1', title: 'Header', assignee: 'pam', status: 'doing' },
      { id: 'T-2', title: 'Footer', assignee: 'jim', status: 'todo' },
      { id: 'T-3', title: 'Old', assignee: 'pam', status: 'done' },
      { id: 'T-4', title: 'Elsewhere', assignee: 'kev', status: 'doing' },
    ],
  };
  const workers = [
    { workerId: 'worker-a', from: 'god', request: { taskId: 'T-1', cwd: 'I:/web' } },
    { workerId: 'worker-b', from: 'kev', request: { cwd: 'I:/other' } },
  ];
  const control = new ControlRegistry();
  const writes = [];
  const killed = [];
  const mail = [];
  const persisted = new Set();
  const ptys = { pam: 'p-pam', jim: 'p-jim', kev: 'p-kev', god: 'p-god', 'worker-a': 'worker-a', 'worker-b': 'worker-b' };
  const deps = {
    root: () => root,
    registry: () => ({ godId: 'god', agents }),
    projects: () => projects,
    tasks: () => tasks,
    liveWorkers: () => workers,
    ptyForAgent: (id) => ptys[id],
    write: (pty, data) => writes.push([pty, data]),
    killTemp: (id) => killed.push(id),
    control,
    persistDeliveryPauses: (add, remove) => { for (const a of add) persisted.add(a); for (const r of remove) persisted.delete(r); },
    patchTasks: (patches) => {
      tasks = { tasks: tasks.tasks.map((c) => { const p = patches.find((x) => x.id === c.id); return p ? { ...c, ...p.patch } : c; }) };
      return patches.map((p) => p.id);
    },
    send: (msg, from) => mail.push({ ...msg, from }),
    later: (fn) => fn(),
    now: () => new Date('2026-12-09T10:00:00Z'),
  };
  // Waiting temp requests: one for the web project (by folder), one by card, one elsewhere.
  const q = path.join(root, 'spawn-requests');
  fs.mkdirSync(q, { recursive: true });
  fs.writeFileSync(path.join(q, 'r1.json'), JSON.stringify({ objective: 'x', cwd: 'I:\\Web\\src' }));
  fs.writeFileSync(path.join(q, 'r2.json'), JSON.stringify({ objective: 'y', taskId: 'T-2' }));
  fs.writeFileSync(path.join(q, 'r3.json'), JSON.stringify({ objective: 'z', cwd: 'I:/other' }));
  const own = path.join(root, 'agents', 'pam', 'spawn-requests');
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, 'r4.json'), JSON.stringify({ objective: 'w' }));
  return { root, deps, control, writes, killed, mail, persisted, getTasks: () => tasks.tasks };
}

test('engines that honour continue:false halt at the hook; OpenCode does not', () => {
  assert.equal(haltsAtHook('claude'), true);
  assert.equal(haltsAtHook(undefined), true);
  assert.equal(haltsAtHook('codex'), true);
  assert.equal(haltsAtHook('opencode'), false);
  assert.equal(haltsAtHook('crush'), false);
});

test('stop project after this step: halts members, Esc for OpenCode, pauses delivery, cancels requests, blocks cards, tells the manager', () => {
  const f = floor();
  const r = stopProject(f.deps, 'web', 'afterStep');
  assert.equal(r.ok, true);
  // The manager is on the team but never stopped.
  assert.equal(f.control.shouldHalt('god'), false);
  assert.equal(f.control.isAutoDeliveryPaused('god'), false);
  assert.ok(!f.writes.some(([p]) => p === 'p-god'));
  // Claude member halted, no Esc in afterStep.
  assert.equal(f.control.shouldHalt('pam'), true);
  assert.ok(!f.writes.some(([p]) => p === 'p-pam'));
  // OpenCode member: Esc twice, delivery paused, not halted.
  assert.deepEqual(f.writes.filter(([p]) => p === 'p-jim').map(([, d]) => d), ['\x1b', '\x1b']);
  assert.equal(f.control.isAutoDeliveryPaused('jim'), true);
  assert.equal(f.control.isAutoDeliveryPaused('pam'), true);
  assert.deepEqual([...f.persisted].sort(), ['jim', 'pam']);
  // Other project untouched.
  assert.equal(f.control.shouldHalt('kev'), false);
  // Temp on a web card halted (afterStep), the other temp left alone.
  assert.equal(f.control.shouldHalt('worker-a'), true);
  assert.equal(f.control.shouldHalt('worker-b'), false);
  assert.deepEqual(f.killed, []);
  // Requests: r1 (folder) and r2 (card on web) cancelled; r3 (other folder) and r4 (no project of
  // its own, only asked by a member who may be on other teams) wait.
  assert.deepEqual(r.cancelledRequests.sort(), ['r1.json', 'r2.json']);
  assert.ok(fs.existsSync(path.join(f.root, 'agents', 'pam', 'spawn-requests', 'r4.json')));
  assert.ok(fs.existsSync(path.join(f.root, 'spawn-requests', 'r3.json')));
  const failed = JSON.parse(fs.readFileSync(path.join(f.root, 'spawn-requests', '.failed', 'r1.json'), 'utf8'));
  assert.equal(failed.error, 'stopped by owner');
  // Open web cards blocked with a note; the done card and the other project's card untouched.
  const byId = Object.fromEntries(f.getTasks().map((c) => [c.id, c]));
  assert.equal(byId['T-1'].status, 'blocked');
  assert.match(byId['T-1'].stopNote, /Stopped by the owner/);
  assert.equal(byId['T-2'].status, 'blocked');
  assert.equal(byId['T-3'].status, 'done');
  assert.equal(byId['T-4'].status, 'doing');
  // One inform to the manager from system.
  assert.equal(f.mail.length, 1);
  assert.equal(f.mail[0].to, 'god');
  assert.equal(f.mail[0].act, 'inform');
  assert.equal(f.mail[0].from, 'system');
  assert.equal(f.mail[0].work, 'web');
  assert.deepEqual(readStops(f.root).map((s) => s.scope), ['project:web']);
});

test('stop now also sends Esc to hooked agents and kills temps', () => {
  const f = floor();
  stopProject(f.deps, 'web', 'now');
  assert.deepEqual(f.writes.filter(([p]) => p === 'p-pam').map(([, d]) => d), ['\x1b']);
  assert.deepEqual(f.killed, ['worker-a']);
});

test('resume project lifts its halts and only the delivery pauses it set', () => {
  const f = floor();
  f.control.pauseAutoDelivery('pam', true); // the owner paused Pam by hand earlier
  stopProject(f.deps, 'web', 'afterStep');
  const r = resumeProject(f.deps, 'web');
  assert.equal(r.ok, true);
  assert.equal(f.control.shouldHalt('pam'), false);
  assert.equal(f.control.shouldHalt('worker-a'), false);
  assert.equal(f.control.isAutoDeliveryPaused('jim'), false);
  assert.equal(f.control.isAutoDeliveryPaused('pam'), true, 'a pause set before the stop stays');
  assert.deepEqual(readStops(f.root), []);
  assert.equal(f.mail.at(-1).subject.startsWith('Resumed by the owner'), true);
});

test('stop all: every agent but the manager; resume all lifts every stop', () => {
  const f = floor();
  stopProject(f.deps, 'other', 'afterStep');
  const r = stopProject(f.deps, 'all', 'afterStep');
  assert.equal(r.ok, true);
  for (const id of ['pam', 'kev', 'worker-a', 'worker-b']) assert.equal(f.control.shouldHalt(id), true, id);
  assert.equal(f.control.shouldHalt('god'), false);
  assert.ok(!f.writes.some(([p]) => p === 'p-god'));
  assert.equal(fs.readdirSync(path.join(f.root, 'spawn-requests')).filter((x) => x.endsWith('.json')).length, 0);
  assert.equal(f.getTasks().find((c) => c.id === 'T-4').status, 'blocked');
  resumeProject(f.deps, 'all');
  for (const id of ['pam', 'kev', 'worker-a', 'worker-b']) assert.equal(f.control.shouldHalt(id), false, id);
  assert.deepEqual(readStops(f.root), []);
});

test('resuming one project keeps agents another stop still holds', () => {
  const f = floor();
  stopProject(f.deps, 'web', 'afterStep');
  stopProject(f.deps, 'all', 'afterStep');
  resumeProject(f.deps, 'web');
  assert.equal(f.control.shouldHalt('pam'), true, 'Stop all still holds Pam');
  assert.equal(f.control.isAutoDeliveryPaused('jim'), true, "Stop all still holds Jim's delivery");
  resumeProject(f.deps, '*');
  assert.equal(f.control.isAutoDeliveryPaused('jim'), false);
});

test('a halt the owner set by hand before the stop is left to the owner on resume', () => {
  const f = floor();
  f.control.halt('pam');
  stopProject(f.deps, 'web', 'afterStep');
  resumeProject(f.deps, 'web');
  assert.equal(f.control.shouldHalt('pam'), true);
});

test('a project whose id is "all" is that project, and "*" is the whole floor', () => {
  const f = floor();
  const projects = f.deps.projects();
  projects.push({ id: 'all', name: 'All', goal: '', members: ['kev'], color: 'lilac', createdAt: '', updatedAt: '' });
  const r = stopProject(f.deps, 'all', 'afterStep');
  assert.equal(r.scope, 'project:all');
  assert.equal(f.control.shouldHalt('pam'), false);
  assert.equal(stopProject(f.deps, '*', 'afterStep').scope, 'all');
});

test('after a restart the stops in force are set again', () => {
  const f = floor();
  stopProject(f.deps, 'web', 'afterStep');
  const { ControlRegistry: Fresh } = loadTs('src/main/control.ts');
  const fresh = new Fresh();
  loadTs('src/main/stopWork.ts').reapplyStops({ ...f.deps, control: fresh });
  assert.equal(fresh.shouldHalt('pam'), true);
  assert.equal(fresh.isAutoDeliveryPaused('jim'), true);
});

test('a done card is not stopped', () => {
  const f = floor();
  assert.equal(stopTask(f.deps, 'T-3', 'now').ok, false);
  assert.equal(f.control.shouldHalt('pam'), false);
});

test('stop task: halts the assignee, kills or halts the temps on the card, blocks only that card', () => {
  const f = floor();
  const r = stopTask(f.deps, 'T-1', 'now');
  assert.equal(r.ok, true);
  assert.equal(f.control.shouldHalt('pam'), true);
  assert.equal(f.control.isAutoDeliveryPaused('pam'), false, 'a stopped task leaves the assignee free for other work');
  assert.deepEqual(f.killed, ['worker-a']);
  const byId = Object.fromEntries(f.getTasks().map((c) => [c.id, c]));
  assert.equal(byId['T-1'].status, 'blocked');
  assert.equal(byId['T-2'].status, 'todo');
  assert.deepEqual(r.cancelledRequests, []);
  resumeTask(f.deps, 'T-1');
  assert.equal(f.control.shouldHalt('pam'), false);
});

test('stop task cancels a waiting request for that card', () => {
  const f = floor();
  const r = stopTask(f.deps, 'T-2', 'afterStep');
  assert.deepEqual(r.cancelledRequests, ['r2.json']);
});

test('bad input is refused without side effects', () => {
  const f = floor();
  assert.equal(stopProject(f.deps, 'nope', 'now').ok, false);
  assert.equal(stopProject(f.deps, 42, 'now').ok, false);
  assert.equal(stopTask(f.deps, 'T-404', 'now').ok, false);
  assert.equal(f.mail.length, 0);
  assert.deepEqual(readStops(f.root), []);
});

test('stop all halts the secretary too (Ruling 6); the manager and his prep assistant stay', () => {
  const f = floor();
  const agents = f.deps.registry().agents;
  agents.secretary = { id: 'secretary', name: 'Angela', provider: 'claude', cwd: 'C:/hive', isSecretary: true };
  agents.dwight = { id: 'dwight', name: 'Dwight', provider: 'claude', cwd: 'C:/hive', isAssistant: true };
  const r = stopProject(f.deps, 'all', 'afterStep');
  assert.equal(r.ok, true);
  assert.equal(f.control.shouldHalt('secretary'), true);
  assert.equal(f.control.shouldHalt('dwight'), false);
  assert.equal(f.control.shouldHalt('god'), false);
  resumeProject(f.deps, 'all');
  assert.equal(f.control.shouldHalt('secretary'), false);
});

test('stop all ends the secretary\'s follow-up runs; a project or task stop does not', () => {
  for (const mode of ['afterStep', 'now']) {
    const f = floor();
    let all = 0;
    f.deps.onStopAll = () => { all += 1; };
    stopProject(f.deps, 'web', mode);
    stopTask(f.deps, 'T-4', mode);
    assert.equal(all, 0, `${mode}: only Stop all reaches the runs`);
    stopProject(f.deps, 'all', mode);
    assert.equal(all, 1, `${mode}: Stop all cancels every run once`);
    // A failing hook does not undo the stop.
    const g = floor();
    g.deps.onStopAll = () => { throw new Error('runs gone'); };
    assert.equal(stopProject(g.deps, 'all', mode).ok, true);
  }
});

test('Stop all and every quit path call SecretaryRuns.cancelAll (source)', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const ipc = read('src/main/ipc/controlIpc.ts');
  assert.match(ipc, /onStopAll: \(\) => extras\.onStopAll\?\.\(\)/, 'the Stop buttons\' deps carry the hook');
  const index = read('src/main/index.ts');
  assert.match(index, /registerControlIpc\(mainContext, \{ onStopAll: \(\) => secretaryRuns\.cancelAll\(\) \}\)/);
  const teardown = index.slice(index.indexOf('function teardownAndQuit(): void {'));
  assert.match(teardown.slice(0, teardown.indexOf('app.quit();')), /secretaryRuns\.cancelAll\(\)/, 'kill all & quit');
  const willQuit = index.slice(index.indexOf("app.on('will-quit', (e) => {"));
  assert.match(willQuit.slice(0, willQuit.indexOf('app.exit(0)')), /secretaryRuns\.cancelAll\(\)/, 'every quit (Cmd-Q too)');
});

// Meetings and stopped work (owner, 2026-12-12): who is held, and lifting the stop for some agents only.

test('heldAgents: everyone an active stop holds plus a delivery paused by hand, sorted, once each', () => {
  const f = floor();
  assert.deepEqual(heldAgents(f.deps), []);
  stopProject(f.deps, 'web', 'afterStep');
  f.control.pauseAutoDelivery('kev', true); // the owner paused Kevin by hand
  assert.deepEqual(heldAgents(f.deps), ['jim', 'kev', 'pam', 'worker-a']);
  // A second stop holding the same agents adds no copies.
  stopProject(f.deps, 'all', 'afterStep');
  const held = heldAgents(f.deps);
  assert.deepEqual(held, [...new Set(held)].sort());
  assert.ok(held.includes('worker-b') && !held.includes('god'));
});

test('releaseAgents lifts the stop for the given agents only; the stop and everyone else stay held', () => {
  const f = floor();
  stopProject(f.deps, 'all', 'afterStep');
  const before = readStops(f.root);
  assert.equal(f.mail.length, 1);
  const r = releaseAgents(f.deps, ['pam', 'jim'], 'Cache the board?');
  assert.equal(r.ok, true);
  assert.deepEqual([...r.released].sort(), ['jim', 'pam']);
  // Pam (halted, delivery paused) and Jim (delivery paused) work again.
  assert.equal(f.control.shouldHalt('pam'), false);
  assert.equal(f.control.isAutoDeliveryPaused('pam'), false);
  assert.equal(f.control.isAutoDeliveryPaused('jim'), false);
  assert.ok(!f.persisted.has('pam') && !f.persisted.has('jim'), 'their pauses leave the config');
  // Everyone else stays held, and so does the stop itself.
  assert.equal(f.control.shouldHalt('kev'), true);
  assert.equal(f.control.isAutoDeliveryPaused('kev'), true);
  assert.ok(f.persisted.has('kev'));
  assert.equal(f.control.shouldHalt('worker-a'), true);
  const after = readStops(f.root);
  assert.deepEqual(after.map((s) => s.scope), before.map((s) => s.scope));
  assert.deepEqual(after[0].halted, before[0].halted.filter((id) => id !== 'pam'));
  assert.deepEqual(after[0].deliveryPaused, before[0].deliveryPaused.filter((id) => id !== 'pam' && id !== 'jim'));
  assert.deepEqual(heldAgents(f.deps), ['kev', 'worker-a', 'worker-b']);
  // The manager is told once, by name, that the rest of the floor is still stopped.
  assert.equal(f.mail.length, 2);
  const m = f.mail[1];
  assert.equal(m.to, 'god');
  assert.equal(m.act, 'inform');
  assert.equal(m.from, 'system');
  assert.match(m.subject, /^Released by the owner: /);
  assert.match(m.subject, /Pam/);
  assert.match(m.subject, /Jim/);
  assert.ok(m.body.includes('work for the meeting «Cache the board?»'), m.body);
  assert.match(m.body, /still stopped/);
  // Resume all later lifts what is left, without touching the released ones again.
  resumeProject(f.deps, 'all');
  assert.equal(f.control.shouldHalt('kev'), false);
  assert.deepEqual(readStops(f.root), []);
});

test('releaseAgents lifts a hold from more than one stop, and a delivery pause set by hand', () => {
  const f = floor();
  stopProject(f.deps, 'web', 'afterStep');
  stopTask(f.deps, 'T-1', 'afterStep'); // Pam is halted by both stops
  assert.ok(readStops(f.root).every((s) => s.halted.includes('pam')));
  f.control.pauseAutoDelivery('kev', true);
  f.persisted.add('kev');
  const r = releaseAgents(f.deps, ['jim', 'pam', 'kev'], '');
  assert.equal(r.ok, true);
  assert.deepEqual([...r.released].sort(), ['jim', 'kev', 'pam']);
  for (const s of readStops(f.root)) {
    for (const id of ['jim', 'pam', 'kev']) {
      assert.ok(!s.halted.includes(id) && !s.deliveryPaused.includes(id), `${s.scope} no longer holds ${id}`);
    }
  }
  assert.equal(f.control.shouldHalt('pam'), false);
  assert.equal(f.control.isAutoDeliveryPaused('kev'), false);
  assert.ok(!f.persisted.has('kev'));
  assert.equal(f.control.shouldHalt('worker-a'), true, 'a temp the stops hold stays held');
  assert.match(f.mail.at(-1).body, /work for a meeting:/, 'no question: «a meeting»');
});

test('releaseAgents: an agent nobody holds is no release and no mail', () => {
  const f = floor();
  const r = releaseAgents(f.deps, ['kev'], 'meeting');
  assert.deepEqual(r, { ok: true, released: [] });
  assert.equal(f.mail.length, 0);
  stopProject(f.deps, 'web', 'afterStep');
  const r2 = releaseAgents(f.deps, ['kev'], 'meeting');
  assert.deepEqual(r2, { ok: true, released: [] });
  assert.equal(f.mail.length, 1, 'only the stop\'s own mail');
});

test('releaseAgents refuses bad input without side effects', () => {
  const f = floor();
  stopProject(f.deps, 'all', 'afterStep');
  const stops = JSON.stringify(readStops(f.root));
  const bad = [
    ['pam', 'meeting'], [null, 'meeting'], [[], 'meeting'], [[''], 'meeting'], [['  '], 'meeting'], [[42], 'meeting'],
    [Array.from({ length: 65 }, (_, i) => `a${i}`), 'meeting'], [['pam'], 'x'.repeat(201)], [['pam'], 42],
  ];
  for (const [ids, why] of bad) {
    const r = releaseAgents(f.deps, ids, why);
    assert.equal(r.ok, false, JSON.stringify([ids, why]).slice(0, 60));
    assert.equal(typeof r.error, 'string');
    assert.deepEqual(r.released, []);
  }
  assert.equal(f.control.shouldHalt('pam'), true);
  assert.equal(JSON.stringify(readStops(f.root)), stops);
  assert.equal(f.mail.length, 1);
  // At the edges: 64 ids and a 200-character reason are taken; the reason may be left out.
  assert.equal(releaseAgents(f.deps, Array.from({ length: 64 }, (_, i) => `a${i}`), 'x'.repeat(200)).ok, true);
  assert.equal(releaseAgents(f.deps, ['pam'], undefined).ok, true);
  assert.equal(f.control.shouldHalt('pam'), false);
});

test('the held list and the release reach the renderer (source)', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const ipc = read('src/main/ipc/controlIpc.ts');
  assert.match(ipc, /ipcMain\.handle\('control:heldAgents', \(\) => heldAgents\(stopDeps\)\)/);
  assert.match(ipc, /ipcMain\.handle\('control:releaseAgents', \(_evt, ids: unknown, why: unknown\) => releaseAgents\(stopDeps, ids, why\)\)/);
  const pre = read('src/preload/api/control.ts');
  assert.match(pre, /controlHeldAgents: \(\): Promise<string\[\]> =>\s*ipcRenderer\.invoke\('control:heldAgents'\)/);
  assert.match(pre, /controlReleaseAgents: \(ids: string\[\], why: string\): Promise<\{ ok: boolean; error\?: string; released: string\[\] \}> =>\s*ipcRenderer\.invoke\('control:releaseAgents', ids, why\)/);
});
