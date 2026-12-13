'use strict';

// Full Build (owner, 2026-12-09): src/shared/fullBuild.ts (state, progress, the keep-going decision and
// its loop guard), src/main/fullBuildStore.ts (build.json, the owner's buttons, the Stop hook's answer),
// the Stop hook in src/core/hookServer.ts, and the manager's rule in src/main/hive/agentPrompt.ts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const fb = loadTs('src/shared/fullBuild.ts');
const store = loadTs('src/main/fullBuildStore.ts');

const NOW = '2026-12-09T10:00:00.000Z';

function building(items, extra = {}) {
  return { ...fb.newBuildState('shop', 'Sell tea', NOW), phase: 'building', agreed: true, started: NOW, checklist: items, ...extra };
}
const item = (id, status = 'todo', evidence = '') => ({ id, title: `Item ${id}`, accept: 'works', status, evidence });

test('build.json is read leniently: bad fields dropped, strings are titles, ids unique, done needs evidence', () => {
  const s = fb.parseBuildState({
    phase: 'nonsense', agreed: 'yes', turns: -3,
    checklist: ['Login page', { title: 'Tests', status: 'Verified', evidence: 'srv run 12' }, { id: 'c1', title: 'Dup id' }, null, { status: 'done' }, { title: 'Pay', status: 'blocked', blocker: 'Stripe key' }],
  }, 'shop');
  assert.equal(s.phase, 'discuss');
  assert.equal(s.agreed, false);
  assert.equal(s.turns, 0);
  assert.deepEqual(s.checklist.map((i) => i.id), ['c1', 'c2', 'c1-2', 'c6']);
  assert.equal(s.checklist[1].status, 'done');
  assert.equal(fb.parseBuildState('x', 'shop'), null);
  const p = fb.buildProgress(s);
  assert.deepEqual([p.done, p.total, p.blocked, p.open], [1, 4, 1, 2]);
  assert.equal(fb.itemDone(item('a', 'done', '')), false, 'done without evidence is still open');
});

test('the Build it button: only while discussing, agreed, with a checklist', () => {
  const base = { ...fb.newBuildState('shop', 'g', NOW), checklist: [item('c1')] };
  assert.equal(fb.canStartBuild(base), false);
  assert.equal(fb.canStartBuild({ ...base, agreed: true }), true);
  assert.equal(fb.canStartBuild({ ...base, agreed: true, checklist: [] }), false);
  assert.equal(fb.canStartBuild({ ...base, agreed: true, phase: 'building' }), false);
  assert.equal(fb.headerState(null).kind, 'off');
  assert.deepEqual(fb.headerState(building([item('a', 'done', 'ok'), item('b')])), { kind: 'building', done: 1, total: 2, canBuild: false });
});

test('a turn that ends with items open and nothing in flight gets the next items; in flight it idles', () => {
  const s = building([item('a', 'done', 'ok'), item('b'), item('c', 'doing'), item('d'), item('e'), item('f', 'blocked')]);
  const idle = fb.onManagerStop(s, { inFlight: true, buildPath: 'H:/b.json', nowIso: NOW });
  assert.equal(idle.decision.kind, 'none');
  assert.equal(idle.state.turns, 1);
  assert.equal(idle.state.noProgress, 0, 'waiting on agents is not a turn without progress');
  const go = fb.onManagerStop(s, { inFlight: false, buildPath: 'H:/b.json', nowIso: NOW });
  assert.equal(go.decision.kind, 'continue');
  assert.match(go.decision.text, /^\[FULL BUILD\] "shop" is at 1\/6/);
  assert.match(go.decision.text, /\[b\] Item b/);
  assert.match(go.decision.text, /\[c\] Item c .*\[doing\]/);
  assert.ok(!go.decision.text.includes('[f]'), 'a blocked item is not pushed');
  assert.ok(!go.decision.text.includes('[e]'), `at most ${fb.NEXT_ITEMS} items`);
  assert.equal(go.state.prompts, 1);
  assert.equal(fb.onManagerStop({ ...s, phase: 'discuss' }, { inFlight: false, buildPath: '', nowIso: NOW }).decision.kind, 'none');
});

test('loop guard: no progress for N turns asks for another approach, then the build pauses as stalled', () => {
  let s = building([item('a'), item('b')]);
  const kinds = [];
  for (let i = 0; i < fb.STALL_TURNS + 2; i++) {
    const r = fb.onManagerStop(s, { inFlight: false, buildPath: 'b', nowIso: NOW });
    kinds.push(r.decision.kind === 'continue' && r.decision.approach ? 'approach' : r.decision.kind);
    s = r.state;
  }
  assert.equal(kinds[fb.NO_PROGRESS_TURNS - 1], 'approach');
  assert.equal(kinds[fb.NO_PROGRESS_TURNS - 2], 'continue');
  assert.equal(kinds[fb.STALL_TURNS - 1], 'pause');
  assert.equal(kinds[fb.STALL_TURNS], 'none', 'paused: no more prompts');
  assert.equal(s.paused, 'stalled');
  assert.ok(s.approachChanges >= 2);
  // Progress resets the count.
  const moved = fb.onManagerStop({ ...building([item('a', 'done', 'ok'), item('b')]), noProgress: 2 }, { inFlight: false, buildPath: 'b', nowIso: NOW });
  assert.equal(moved.state.noProgress, 0);
  assert.equal(fb.onManagerStop(building([item('a')], { turns: fb.MAX_BUILD_TURNS - 1 }), { inFlight: false, buildPath: 'b', nowIso: NOW }).decision.reason, 'turnCap');
});

test('all done (blocked ones aside): done phase and one final report that names the blockers', () => {
  const s = building([item('a', 'done', 'srv tests green'), { ...item('b', 'blocked'), blocker: 'the Stripe live key' }]);
  const r = fb.onManagerStop(s, { inFlight: true, buildPath: 'H:/b.json', nowIso: NOW });
  assert.equal(r.decision.kind, 'report');
  assert.equal(r.state.phase, 'done');
  assert.equal(r.state.finished, NOW);
  assert.match(r.decision.text, /final report/);
  assert.match(r.decision.text, /\[b\] Item b: the Stripe live key/);
  assert.equal(fb.onManagerStop(r.state, { inFlight: false, buildPath: '', nowIso: NOW }).decision.kind, 'none');
});

test('the requests say what the phase needs', () => {
  const d = fb.discussRequest({ projectId: 'shop', projectName: 'Shop', goal: 'Sell tea', buildPath: 'H:/p/build.json', briefPath: 'H:/p/brief.md', decisionsPath: 'H:/p/decisions.md' });
  assert.equal(d.subject, 'Full Build: Shop');
  assert.match(d.body, /1 to 3 agents/);
  assert.match(d.body, /"agreed": true/);
  assert.match(d.body, /H:\/p\/build\.json/);
  const b = fb.buildStartRequest(building([item('a')]), { projectName: 'Shop', buildPath: 'H:/p/build.json' });
  assert.match(b.body, /do not ask the owner/);
  assert.match(b.body, /\[MANAGER MODE\]/);
  assert.match(b.body, /no production deploy unless the spec allows it/);
  assert.match(b.body, /"blocked"/);
});

function fakeHive(t, { cards = [], inbox = [], provider = 'claude' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-full-build-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  const sent = [];
  const log = [];
  const hive = {
    root: () => root,
    registry: () => ({ godId: 'god', agents: { god: { id: 'god', isGod: true, provider }, pam: { id: 'pam' } } }),
    tasks: () => ({ tasks: cards }),
    appendLog: (e) => log.push(e),
    send: (m, from) => { sent.push({ ...m, from }); return m; },
    inbox: () => inbox,
  };
  return { hive, root, sent, log };
}

test('store: start (new goal makes a project), Build it only once agreed, the Stop hook continues, Stop', (t) => {
  const { hive, root, sent, log } = fakeHive(t);
  assert.equal(store.fullBuildStart(hive, {}).ok, false);
  const started = store.fullBuildStart(hive, { goal: 'A tea shop site. With checkout' }, NOW);
  assert.equal(started.ok, true);
  const id = started.state.projectId;
  assert.equal(id, 'a-tea-shop-site');
  assert.ok(fs.existsSync(path.join(root, 'projects', id, 'brief.md')));
  assert.equal(sent[0].to, 'god');
  assert.equal(sent[0].work, id);
  assert.match(sent[0].subject, /^Full Build: /);
  assert.equal(store.fullBuildStart(hive, { projectId: id }).ok, false, 'already on');
  assert.equal(store.fullBuildBuild(hive, id).ok, false, 'not agreed yet');

  // The manager writes the checklist and agrees.
  const file = store.buildPath(root, id);
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...s, agreed: true, spec: 'Shop', checklist: [item('c1'), item('c2')] }));
  assert.equal(store.fullBuildBuild(hive, id, NOW).ok, true);
  assert.equal(store.readBuild(root, id).phase, 'building');
  assert.match(sent.at(-1).body, /building phase/);

  // Not the manager: nothing. The manager, nothing in flight: the next items.
  assert.equal(store.fullBuildOnStop(hive, 'pam'), null);
  const more = store.fullBuildOnStop(hive, 'god', {}, NOW);
  assert.match(more, /\[c1\] Item c1/);
  assert.equal(store.readBuild(root, id).turns, 1);
  assert.ok(log.some((e) => e.kind === 'fullbuild-continue'));

  // The manager edited the checklist meanwhile: the app's write keeps it.
  const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
  cur.checklist[0] = item('c1', 'done', 'srv: 40 tests pass; reviewed by pam');
  fs.writeFileSync(file, JSON.stringify(cur));
  store.fullBuildOnStop(hive, 'god', {}, NOW);
  const after = store.readBuild(root, id);
  assert.equal(after.checklist[0].status, 'done');
  assert.equal(after.lastDone, 1);

  assert.equal(store.fullBuildStop(hive, id, NOW).ok, true);
  assert.equal(store.readBuild(root, id).phase, 'stopped');
  assert.match(sent.at(-1).subject, /^Full Build stopped/);
  assert.equal(store.fullBuildOnStop(hive, 'god'), null);
  assert.equal(store.fullBuildList(hive).length, 1);
});

test('store: work in flight (a doing card on the project, mail for the manager) means no re-prompt; another engine gets mail', (t) => {
  const cards = [{ id: 'S-1', assignee: 'pam', status: 'doing', work: 'shop' }];
  const { hive, root } = fakeHive(t, { cards });
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ projects: [{ id: 'shop', name: 'Shop', goal: 'g', members: ['pam'], createdAt: NOW, updatedAt: NOW }] }));
  fs.mkdirSync(path.join(root, 'projects', 'shop'), { recursive: true });
  fs.writeFileSync(store.buildPath(root, 'shop'), JSON.stringify(building([item('a')])));
  assert.equal(store.workInFlight(hive, 'shop', [{ id: 'shop', name: 'Shop', goal: '', members: ['pam'], color: 'sky', createdAt: NOW, updatedAt: NOW }]), true);
  assert.equal(store.fullBuildOnStop(hive, 'god', {}, NOW), null);
  cards[0].status = 'done';
  const mailed = fakeHive(t, { cards, provider: 'codex' });
  fs.writeFileSync(path.join(mailed.root, 'projects.json'), fs.readFileSync(path.join(root, 'projects.json')));
  fs.mkdirSync(path.join(mailed.root, 'projects', 'shop'), { recursive: true });
  fs.writeFileSync(store.buildPath(mailed.root, 'shop'), JSON.stringify(building([item('a')])));
  assert.equal(store.fullBuildOnStop(mailed.hive, 'god', { viaMail: true }, NOW), null);
  assert.match(mailed.sent.at(-1).body, /\[FULL BUILD\]/);
  const inboxFull = fakeHive(t, { inbox: [{ id: 'm1' }] });
  assert.equal(store.workInFlight(inboxFull.hive, 'shop', []), true);
});

test('store: a card solved twice is in flight through either writer before the pick, only the winner after', (t) => {
  // The assignee is the manager (or missing): the writers still work on it until the pick.
  const shop = [{ id: 'shop', name: 'Shop', goal: '', members: ['ali', 'hoda'], color: 'sky', createdAt: NOW, updatedAt: NOW }];
  const card = { id: 'S-9', status: 'doing', solveTwice: true, coders: ['ali', 'hoda'], assignee: 'god' };
  assert.equal(store.workInFlight(fakeHive(t, { cards: [card] }).hive, 'shop', shop), true);
  assert.equal(store.workInFlight(fakeHive(t, { cards: [{ ...card, assignee: undefined }] }).hive, 'shop', shop), true);
  // After the pick "coder" names the winner; the writers no longer count by themselves.
  assert.equal(store.workInFlight(fakeHive(t, { cards: [{ ...card, coder: 'ali' }] }).hive, 'shop', shop), false);
  assert.equal(store.workInFlight(fakeHive(t, { cards: [{ ...card, coder: 'ali', assignee: 'ali' }] }).hive, 'shop', shop), true);
});

test('hook server: the Stop hook blocks with the continuation text, and only for Stop', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'hookServer.ts'), 'utf8');
  assert.match(src, /setStopContinuation\(cb/);
  assert.match(src, /event === 'Stop' && this\.stopContinuation/);
  assert.match(src, /return \{ decision: 'block', reason: more \}/);
  const i = src.indexOf("event === 'Stop' && this.stopContinuation");
  assert.ok(i > 0 && i < src.indexOf('if (p.stop_hook_active)'), 'before the stop_hook_active early return');
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  assert.match(idx, /hookServer\.setStopContinuation\(/);
});

test('the manager has the Full Build rule', (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-full-build-god-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  const p = hive.injectedPrompt({ id: 'god', name: 'M', provider: 'claude', cwd: home, isGod: true }, path.join(root, 'agents', 'god'), root, false, false);
  assert.match(p, /\d+\. FULL BUILD\. A request titled "Full Build: <project>"/);
  assert.match(p, /set "agreed": true there when the human agrees/);
  assert.match(p, /spend money or deploy to production unless the spec allows it/);
  assert.match(p, /"NO PROGRESS" in it means change approach/);
});
