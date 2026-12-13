'use strict';

// Full Build per agent (owner, 2026-12-09/10), the renderer's half: what the switch shows
// (src/renderer/src/components/agentBuildView.ts), which agents the owner has a message queued for
// (useOwnerQueueReport sends that list to main), and the switch's words in every locale.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const view = loadTs('src/renderer/src/components/agentBuildView.ts');

const NOW = '2026-12-10T10:00:00.000Z';
const state = (extra = {}) => ({
  agentId: 'karim', on: true, since: NOW, turns: 0, noProgress: 0, prompts: 0, approachChanges: 0, lastSig: '', cards: ['c1', 'c2'], ...extra,
});

test('switchView: off when there is no state or the switch is off', () => {
  assert.deepEqual(view.switchView(undefined, []), { kind: 'off' });
  assert.deepEqual(view.switchView(state({ on: false }), []), { kind: 'off' });
  assert.deepEqual(view.switchView(state({ on: false, finishedAt: NOW, waiting: true }), []), { kind: 'off' });
});

test('switchView: on shows the turn and the task cards done/total', () => {
  const board = [{ id: 'c1', status: 'done' }, { id: 'c2', status: 'doing' }, { id: 'c9', status: 'done' }];
  assert.deepEqual(view.switchView(state({ turns: 4 }), board), { kind: 'on', turn: 4, done: 1, total: 2 });
  assert.deepEqual(view.switchView(state({ cards: [], waiting: false }), board), { kind: 'on', turn: 0, done: 0, total: 0 });
});

test('switchView: paused wins over waiting; waiting (from main, the Stop rule) over on', () => {
  assert.deepEqual(view.switchView(state({ paused: 'restart' }), []), { kind: 'paused', reason: 'restart' });
  assert.deepEqual(view.switchView(state({ paused: 'stalled', waiting: true }), []), { kind: 'paused', reason: 'stalled' });
  assert.deepEqual(view.switchView(state({ waiting: true }), []), { kind: 'waiting' });
});

test('the renderer has no copy of the waiting rule: main computes it (item 6)', () => {
  assert.equal(view.waitingOnOthers, undefined);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/AgentBuildSwitch.tsx'), 'utf8');
  assert.doesNotMatch(src, /waitingOnOthers|heldByOthers/);
  assert.match(src, /switchView\(state, board\)/);
});

test('ownerQueuedAgents: sorted ids with a message from the owner', () => {
  assert.deepEqual(view.ownerQueuedAgents({ karim: [{ person: true }], ali: [{}], omar: [], hoda: [{}, { person: true }] }), ['hoda', 'karim']);
  assert.deepEqual(view.ownerQueuedAgents({}), []);
});

test('the switch words exist in all 11 locales', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'src', 'i18n', 'locales');
  const keys = [
    'label', 'on', 'off', 'turn', 'waiting', 'paused.stalled', 'paused.turnCap', 'paused.ownerStop', 'paused.restart',
    'resume', 'error.nothing', 'error.engine', 'hint',
  ];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  const get = (tree, dotted) => dotted.split('.').reduce((n, k) => (n && typeof n === 'object' ? n[k] : undefined), tree);
  for (const f of files) {
    const tree = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const k of keys) {
      const v = get(tree.agentBuild, k);
      assert.equal(typeof v, 'string', `${f}: agentBuild.${k}`);
      assert.ok(v.trim(), `${f}: agentBuild.${k} is empty`);
    }
    for (const p of ['{{turn}}', '{{done}}', '{{total}}']) assert.ok(get(tree.agentBuild, 'turn').includes(p), `${f}: agentBuild.turn has ${p}`);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8')).agentBuild;
  // «البناء الشامل» in Arabic, as the build's other strings say it (office cleanup 2026-12-10, audit F14).
  assert.equal(ar.label, 'البناء الشامل');
  assert.equal(ar.turn, 'البناء الشامل · شغّال · دور {{turn}} · {{done}}/{{total}}');
  assert.equal(ar.waiting, 'مستني غيره');
  assert.equal(ar.paused.restart, 'متوقّف بعد إعادة التشغيل');
  assert.equal(ar.paused.ownerStop, 'متوقّف بسببك');
  assert.equal(ar.paused.stalled, 'لفّ في دواير، اتوقّف');
  assert.equal(ar.paused.turnCap, 'وصل لحد الأدوار');
  assert.equal(ar.resume, 'استئناف');
  assert.equal(ar.error.nothing, 'مفيش حاجة يبنيها');
  assert.equal(ar.error.engine, 'المحرّك ده مش بيدعم البناء الشامل');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8')).agentBuild.error.engine, "This engine can't run Full Build");
  assert.equal(ar.hint, 'بيقرّر بالنيابة عنك، والحاجات المهمة قوي يبعتها لك من غير ما يقف');
});

test('the manager keeps his project build; every other agent gets the switch, in both headers', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const head = read('src/renderer/src/views/chat/Conversation.tsx');
  assert.match(head, /<FullBuildBar \/>/);
  assert.match(head, /<AgentBuildSwitch agentId=\{agentId\} \/>/);
  const status = read('src/renderer/src/components/ChatStatusHeader.tsx');
  assert.match(status, /isGod \? <FullBuildBar \/> : <AgentBuildSwitch agentId=\{agentId\} \/>/);
  assert.match(read('src/renderer/src/App.tsx'), /useOwnerQueueReport\(\)/);
});

test('errorKey: "nothing" has its own words, every other refusal or failure the shared "could not" (minor 7)', () => {
  assert.equal(view.errorKey('nothing'), 'agentBuild.error.nothing');
  assert.equal(view.errorKey('engine'), 'agentBuild.error.engine');
  for (const e of ['unknown-agent', 'manager', 'no-hive', 'EACCES: permission denied, open agent-builds.json', undefined, null, 42]) {
    assert.equal(view.errorKey(e), 'fullBuild.failed', String(e));
  }
});

test('liveKeys: the live region names the state kind only, never the turn counter (minor 7)', () => {
  assert.deepEqual(view.liveKeys({ kind: 'off' }), ['agentBuild.off']);
  assert.deepEqual(view.liveKeys({ kind: 'on', turn: 4, done: 1, total: 2 }), ['agentBuild.on']);
  assert.deepEqual(view.liveKeys({ kind: 'on', turn: 5, done: 2, total: 2 }), ['agentBuild.on'], 'a new turn says nothing new');
  assert.deepEqual(view.liveKeys({ kind: 'waiting' }), ['agentBuild.on', 'agentBuild.waiting']);
  assert.deepEqual(view.liveKeys({ kind: 'paused', reason: 'ownerStop' }), ['agentBuild.paused.ownerStop']);
});

test('stateKey: changes when the switch turns on, off, pauses or resumes; not on a new turn (minor 7)', () => {
  const k = view.stateKey;
  assert.equal(k(undefined), k(undefined));
  assert.notEqual(k(undefined), k(state()));
  assert.equal(k(state({ turns: 1 })), k(state({ turns: 2 })));
  assert.notEqual(k(state()), k(state({ paused: 'restart' })));
  assert.notEqual(k(state()), k(state({ on: false })));
  assert.notEqual(k(state({ paused: 'restart' })), k(state({ since: '2026-12-10T11:00:00.000Z' })), 'Resume');
});

test('the switch: disabled until its first list answer, the error cleared on a change of state, aria-live on the kind only (minor 7)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/AgentBuildSwitch.tsx'), 'utf8');
  assert.match(src, /disabled=\{busy \|\| !loaded\}/);
  assert.match(src, /setLoaded\(true\)/);
  assert.match(src, /setError\(t\(errorKey\(/);
  assert.doesNotMatch(src, /setError\(String\(e\)\)/);
  assert.doesNotMatch(src, /: r\.error\b/, 'no raw error text shown');
  assert.equal((src.match(/aria-live=/g) ?? []).length, 1);
  assert.match(src, /aria-live="polite"[^>]*>\{live\}</);
  assert.match(src, /stateKey\(state\)/);
});
