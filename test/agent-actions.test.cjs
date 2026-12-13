'use strict';

// The one registry of agent actions (src/renderer/src/shell/agentActions.ts,
// Mission Control redesign 2026-12, blueprint 3.2 / 3.4): who may do what,
// the primary / menu grouping and its order, the toggled labels and icons, the
// right-click menu's sections, the restart plan and the kill confirm. The runs
// are driven through fake deps to pin that each one makes the same calls the
// classic surfaces made, and asks first where they asked.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const aa = loadTs('src/renderer/src/shell/agentActions.ts');
const root = path.resolve(__dirname, '..');

const worker = (extra = {}) => ({ id: 'w1', name: 'Pam', ptyId: 'pty-w1', ...extra });
const god = (extra = {}) => ({ id: 'g', name: 'Sayed', ptyId: 'pty-g', isGod: true, ...extra });
const all = aa.actionState({ canRestart: true, canSpeak: true, canCopy: true });
const ids = (list) => list.map((a) => a.id);

test('the registry: unique ids, both groups, every field an action needs', () => {
  const seen = new Set();
  for (const a of aa.AGENT_ACTIONS) {
    assert.ok(!seen.has(a.id), `duplicate ${a.id}`);
    seen.add(a.id);
    assert.ok(a.group === 'primary' || a.group === 'menu', a.id);
    assert.equal(typeof a.labelKey, 'string', a.id);
    assert.equal(typeof a.enabled, 'function', a.id);
    assert.equal(typeof a.run, 'function', a.id);
  }
  for (const want of ['steer', 'stopTools', 'hold', 'ide', 'edit', 'restart', 'archive', 'end', 'speak', 'copyId']) {
    assert.ok(seen.has(want), `missing ${want}`);
  }
  assert.equal(aa.agentAction('hold').id, 'hold');
  assert.throws(() => aa.agentAction('nope'));
});

test('every icon is a name Icon.tsx draws', () => {
  const src = fs.readFileSync(path.join(root, 'src/renderer/src/components/Icon.tsx'), 'utf8');
  const union = src.slice(src.indexOf('export type IconName'), src.indexOf(';', src.indexOf('export type IconName')));
  const names = new Set([...union.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]));
  for (const a of aa.AGENT_ACTIONS) {
    assert.ok(names.has(a.icon), `${a.id}: ${a.icon}`);
    if (a.activeIcon) assert.ok(names.has(a.activeIcon), `${a.id}: ${a.activeIcon}`);
  }
});

test('every label key is in en.json and ar.json', () => {
  const get = (obj, key) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
  const keys = new Set();
  for (const a of aa.AGENT_ACTIONS) { keys.add(a.labelKey); if (a.activeLabelKey) keys.add(a.activeLabelKey); }
  const plan = aa.restartPlan(worker({ model: 'a' }), { model: 'b' });
  const fresh = aa.restartPlan(worker({ model: 'a' }), { provider: 'codex', model: 'b' });
  for (const spec of [plan.confirm, fresh.confirm, aa.endConfirmSpec(worker(), { id: 'T1', title: 'x' }),
    aa.endConfirmSpec(worker(), null, 'archive')]) {
    keys.add(spec.titleKey); keys.add(spec.bodyKey); keys.add(spec.confirmLabelKey);
  }
  keys.add('agentActions.copied');
  for (const lang of ['en', 'ar']) {
    const json = JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${lang}.json`), 'utf8'));
    for (const k of keys) assert.equal(typeof get(json, k), 'string', `${lang}: ${k}`);
  }
});

test('primary group: steer, stop tools, 1:1, IDE, in that order (the workspace header)', () => {
  assert.deepEqual(ids(aa.actionsIn('primary', worker(), all)), ['steer', 'stopTools', 'hold', 'ide']);
});

test('menu group: registry order, the dangerous ones last', () => {
  const menu = aa.actionsIn('menu', worker(), all);
  assert.deepEqual(ids(menu), ['chat', 'edit', 'restart', 'halt', 'focus', 'speak', 'copyId', 'makeManager', 'archive', 'end']);
  const firstDanger = menu.findIndex((a) => a.danger);
  assert.ok(firstDanger > 0);
  assert.ok(menu.slice(firstDanger).every((a) => a.danger), 'nothing safe after a dangerous item');
  assert.deepEqual(ids(menu.filter((a) => a.danger)), ['archive', 'end']);
});

test('the orchestrator is never held, edited, archived or ended', () => {
  const primary = ids(aa.actionsIn('primary', god(), all));
  const menu = ids(aa.actionsIn('menu', god(), all));
  assert.ok(!primary.includes('hold'));
  for (const id of ['edit', 'archive', 'end']) assert.ok(!menu.includes(id), id);
  // He still has a workspace: steer, tools, the IDE and Restart & Continue.
  assert.deepEqual(primary, ['steer', 'stopTools', 'ide']);
  assert.ok(menu.includes('restart'));
});

test('no process: nothing that talks to one, but it can still be archived and edited', () => {
  const a = worker({ ptyId: undefined });
  assert.deepEqual(ids(aa.actionsIn('primary', a, all)), ['hold', 'ide']);
  const menu = ids(aa.actionsIn('menu', a, all));
  for (const id of ['restart', 'halt', 'focus', 'end']) assert.ok(!menu.includes(id), id);
  assert.ok(menu.includes('archive'));
  assert.ok(menu.includes('edit'));
});

test('archived agents offer nothing that changes them', () => {
  const a = worker({ archived: true, ptyId: undefined });
  assert.deepEqual(ids(aa.actionsIn('primary', a, all)), []);
  assert.deepEqual(ids(aa.actionsIn('menu', a, all)), ['copyId']);
});

test('restart, voice and copy wait for their doors', () => {
  const none = aa.actionState();
  const menu = ids(aa.actionsIn('menu', worker(), none));
  for (const id of ['restart', 'speak', 'copyId']) assert.ok(!menu.includes(id), id);
  assert.deepEqual(aa.actionState({ paused: 1 }), { paused: false, canRestart: false, canSpeak: false, canCopy: false });
});

test('toggled labels and icons: tools blocked reads Resume, a 1:1 reads Release', () => {
  const stop = aa.agentAction('stopTools');
  const hold = aa.agentAction('hold');
  assert.equal(aa.actionLabelKey(stop, worker(), all), 'agentMenu.pauseTools');
  assert.equal(aa.actionLabelKey(stop, worker(), aa.actionState({ paused: true })), 'agentMenu.resumeTools');
  assert.equal(aa.actionIcon(stop, worker(), all), 'pause');
  assert.equal(aa.actionIcon(stop, worker(), aa.actionState({ paused: true })), 'play');
  assert.equal(aa.actionLabelKey(hold, worker(), all), 'agentMenu.hold');
  assert.equal(aa.actionLabelKey(hold, worker({ onHold: true }), all), 'agentMenu.release');
  // 1:1 has its own glyph in both states: never a second play/pause beside Stop tools.
  assert.equal(aa.actionIcon(hold, worker(), all), 'person');
  assert.equal(aa.actionIcon(hold, worker({ onHold: true }), all), 'person');
  assert.equal(aa.actionLabelKey(aa.agentAction('ide'), worker(), all), 'agentDetail.ide');
});

test('the right-click menu: Pause and Hold, then Edit…, then Archive', () => {
  assert.deepEqual(ids(aa.contextMenuActions('control', worker(), all)), ['stopTools', 'hold']);
  assert.deepEqual(ids(aa.contextMenuActions('identity', worker(), all)), ['edit']);
  assert.deepEqual(ids(aa.contextMenuActions('danger', worker(), all)), ['archive']);
  // The orchestrator: tools only.
  assert.deepEqual(ids(aa.contextMenuActions('control', god(), all)), ['stopTools']);
  assert.deepEqual(ids(aa.contextMenuActions('identity', god(), all)), []);
  assert.deepEqual(ids(aa.contextMenuActions('danger', god(), all)), []);
  // The rows keep the data-menu-item names they had before the registry.
  assert.equal(aa.agentAction('stopTools').menuData, 'pause');
  assert.equal(aa.agentAction('hold').menuData, 'hold');
  assert.equal(aa.agentAction('archive').menuData, 'archive');
  assert.equal(aa.agentAction('archive').danger, true);
});

test('restart plan: nothing picked is Restart & Continue on the same model, unconfirmed', () => {
  const a = worker({ model: 'claude-sonnet-4-6' });
  for (const to of [undefined, { model: 'claude-sonnet-4-6' }, { model: 'claude-sonnet-4-6', provider: 'claude' }]) {
    const plan = aa.restartPlan(a, to);
    assert.deepEqual(plan.opts, { model: 'claude-sonnet-4-6', resume: true });
    assert.equal(plan.confirm, null);
  }
});

test('restart plan: a new model on the same engine resumes, softly, after a confirm about the cost', () => {
  const plan = aa.restartPlan(worker({ model: 'claude-sonnet-4-6' }), { model: 'claude-opus-4-1' });
  assert.deepEqual(plan.opts, { model: 'claude-opus-4-1', provider: 'claude', resume: true, resumeOptional: true });
  assert.equal(plan.confirm.bodyKey, 'agentActions.restartBodyResume');
  assert.deepEqual(plan.confirm.vars, { name: 'Pam', from: 'claude-sonnet-4-6', to: 'claude-opus-4-1' });
});

test('restart plan: another engine starts fresh, and says so', () => {
  const plan = aa.restartPlan(worker({ model: 'claude-sonnet-4-6' }), { provider: 'codex', model: undefined });
  assert.deepEqual(plan.opts, { model: undefined, provider: 'codex', resume: false, resumeOptional: true });
  assert.equal(plan.confirm.bodyKey, 'agentActions.restartBodyFresh');
  assert.equal(plan.confirm.vars.to, 'Codex · GPT');
  // The engine is read from the command when the record has none.
  const codex = aa.restartPlan(worker({ command: 'codex', model: 'gpt-5' }), { provider: 'codex', model: 'gpt-5' });
  assert.equal(codex.confirm, null);
});

test('the kill confirm names the running card, else keeps the classic words', () => {
  const spec = aa.endConfirmSpec(worker(), { id: 'HES-118', title: 'write tests' });
  assert.equal(spec.bodyKey, 'agentActions.endBodyTask');
  assert.deepEqual(spec.vars, { name: 'Pam', task: 'HES-118 · write tests' });
  assert.equal(spec.titleKey, 'agentActions.endTitle');
  const plain = aa.endConfirmSpec(worker(), null, 'archive');
  assert.equal(plain.bodyKey, 'agentDetail.killConfirm');
  assert.equal(plain.titleKey, 'agentActions.archiveTitle');
  assert.equal(plain.confirmLabelKey, 'agentMenu.archive');
});

/* ---- the runs, through fake deps ------------------------------------------ */

function fakeDeps({ mission = false, confirmAnswer = true, agents = [worker()], task = null, holdOk = true, snapshot = { paused: false } } = {}) {
  const calls = [];
  const log = (name) => (...args) => { calls.push([name, ...args]); };
  const overlays = [];
  const store = {
    agents,
    updateAgent: log('updateAgent'),
    archiveAgent: log('archiveAgent'),
    setIdeOpen: log('setIdeOpen'),
    setFullscreen: log('setFullscreen'),
    select: log('select'),
    navigate: log('navigate'),
    openOverlay: (kind, props) => { calls.push(['openOverlay', kind]); overlays.push({ kind, props }); return `ov-${overlays.length}`; }
  };
  const deps = {
    store: () => store,
    cth: {
      controlSnapshot: async (id) => { calls.push(['controlSnapshot', id]); return snapshot; },
      controlPause: async (...a) => { calls.push(['controlPause', ...a]); return null; },
      controlResume: async (...a) => { calls.push(['controlResume', ...a]); return null; },
      controlHalt: async (...a) => { calls.push(['controlHalt', ...a]); return null; },
      controlSteer: async (...a) => { calls.push(['controlSteer', ...a]); return null; },
      hiveSetAgentHold: async (...a) => { calls.push(['hiveSetAgentHold', ...a]); return holdOk ? { ok: true } : { ok: false, error: 'no' }; },
      killPty: async (...a) => { calls.push(['killPty', ...a]); return { ok: true }; },
      copyToClipboard: async (...a) => { calls.push(['copyToClipboard', ...a]); return { ok: true }; }
    },
    t: (key, vars) => (vars ? `${key}(${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(',')})` : key),
    disposeTerminal: log('disposeTerminal'),
    runningTask: () => task,
    isMission: () => mission,
    confirm: (msg) => { calls.push(['confirm', msg]); return confirmAnswer; },
    toast: log('toast'),
    speak: log('speak'),
    requestSteerBox: log('requestSteerBox')
  };
  aa.setAgentActionDeps(deps);
  return { calls, overlays, names: () => calls.map((c) => c[0]), deps };
}

const settle = () => new Promise((r) => setImmediate(r));

test('stop tools: block, or give back, as the menu did; asks the snapshot when not told', async () => {
  let f = fakeDeps();
  await aa.agentAction('stopTools').run('w1', { paused: false });
  assert.deepEqual(f.calls, [['controlPause', 'w1', true]]);
  f = fakeDeps();
  await aa.agentAction('stopTools').run('w1', { paused: true });
  assert.deepEqual(f.calls, [['controlResume', 'w1']]);
  f = fakeDeps({ snapshot: { paused: true } });
  await aa.agentAction('stopTools').run('w1');
  assert.deepEqual(f.calls, [['controlSnapshot', 'w1'], ['controlResume', 'w1']]);
});

test('hold: the store follows only after main says yes', async () => {
  let f = fakeDeps();
  await aa.agentAction('hold').run('w1');
  assert.deepEqual(f.calls, [['hiveSetAgentHold', 'w1', true], ['updateAgent', 'w1', { onHold: true }]]);
  f = fakeDeps({ agents: [worker({ onHold: true })], holdOk: false });
  await aa.agentAction('hold').run('w1');
  assert.deepEqual(f.calls, [['hiveSetAgentHold', 'w1', false]]);
  f = fakeDeps({ agents: [god()] });
  await aa.agentAction('hold').run('g');
  assert.deepEqual(f.calls, []);
});

test('archive, classic: window.confirm with the old words, then kill, dispose, archive', async () => {
  let f = fakeDeps({ confirmAnswer: false });
  await aa.agentAction('archive').run('w1');
  assert.deepEqual(f.names(), ['confirm']);
  assert.equal(f.calls[0][1], 'agentDetail.killConfirm(name=Pam)');
  f = fakeDeps({ confirmAnswer: true });
  await aa.agentAction('archive').run('w1');
  assert.deepEqual(f.calls.slice(1), [['killPty', 'pty-w1'], ['disposeTerminal', 'pty-w1'], ['archiveAgent', 'w1']]);
  // No process: nothing to confirm.
  f = fakeDeps({ agents: [worker({ ptyId: undefined })] });
  await aa.agentAction('archive').run('w1');
  assert.deepEqual(f.calls, [['archiveAgent', 'w1']]);
});

test('end, mission: a confirm overlay naming the card; its yes kills and archives', async () => {
  const f = fakeDeps({ mission: true, task: { id: 'HES-118', title: 'write tests' } });
  await aa.agentAction('end').run('w1');
  assert.deepEqual(f.names(), ['openOverlay']);
  const { kind, props } = f.overlays[0];
  assert.equal(kind, 'confirm');
  assert.equal(props.titleKey, 'agentActions.endTitle');
  assert.equal(props.bodyKey, 'agentActions.endBodyTask');
  assert.equal(props.confirmLabelKey, 'agentActions.endConfirm');
  assert.equal(props.onConfirmActionId, 'end');
  assert.equal(props.agentId, 'w1');
  assert.equal(props.danger, true);
  assert.match(props.message, /task=HES-118 · write tests/);
  props.onConfirm();
  await settle();
  assert.deepEqual(f.calls.slice(1), [['killPty', 'pty-w1'], ['disposeTerminal', 'pty-w1'], ['archiveAgent', 'w1']]);
});

test('end never touches the orchestrator', async () => {
  const f = fakeDeps({ agents: [god()] });
  await aa.agentAction('end').run('g');
  await aa.agentAction('archive').run('g');
  assert.deepEqual(f.calls, []);
});

test('restart: nothing until a surface provides it; then Restart & Continue runs straight', async () => {
  let f = fakeDeps({ agents: [worker({ model: 'm1' })] });
  await aa.agentAction('restart').run('w1');
  assert.deepEqual(f.calls, []);
  const got = [];
  const off = aa.provideAgentRestart(async (id, opts) => { got.push([id, opts]); });
  try {
    assert.equal(aa.hasAgentRestart(), true);
    await aa.agentAction('restart').run('w1');
    assert.deepEqual(got, [['w1', { model: 'm1', resume: true }]]);
  } finally { off(); }
  assert.equal(aa.hasAgentRestart(), false);
});

test('restart to another model, mission: a confirm overlay first, the picker\'s call after the yes', async () => {
  const f = fakeDeps({ mission: true, agents: [worker({ model: 'claude-sonnet-4-6' })] });
  const got = [];
  const off = aa.provideAgentRestart(async (id, opts) => { got.push([id, opts]); });
  try {
    await aa.agentAction('restart').run('w1', { restartTo: { model: 'claude-opus-4-1' } });
    assert.deepEqual(got, []);
    const { kind, props } = f.overlays[0];
    assert.equal(kind, 'confirm');
    assert.equal(props.onConfirmActionId, 'restart');
    assert.equal(props.bodyKey, 'agentActions.restartBodyResume');
    props.onConfirm();
    await settle();
    assert.deepEqual(got, [['w1', { model: 'claude-opus-4-1', provider: 'claude', resume: true, resumeOptional: true }]]);
  } finally { off(); }
});

test('restart to another model, classic: window.confirm, and a no restarts nothing', async () => {
  fakeDeps({ confirmAnswer: false, agents: [worker({ model: 'a' })] });
  const got = [];
  const off = aa.provideAgentRestart(async (id, opts) => { got.push([id, opts]); });
  try {
    await aa.agentAction('restart').run('w1', { restartTo: { model: 'b' } });
    assert.deepEqual(got, []);
  } finally { off(); }
});

test('edit: the surface\'s editor when it has one, else the editor overlay', async () => {
  let f = fakeDeps();
  const opened = [];
  await aa.agentAction('edit').run('w1', { openEditor: (id) => opened.push(id) });
  assert.deepEqual(opened, ['w1']);
  assert.deepEqual(f.calls, []);
  f = fakeDeps({ mission: true });
  await aa.agentAction('edit').run('w1');
  assert.deepEqual(f.overlays, [{ kind: 'edit', props: { agentId: 'w1' } }]);
});

test('steer: a note goes to controlSteer; without one the workspace opens its steer box', async () => {
  let f = fakeDeps();
  await aa.agentAction('steer').run('w1', { text: '  use the cache  ' });
  assert.deepEqual(f.calls, [['controlSteer', 'w1', 'use the cache']]);
  f = fakeDeps({ mission: true });
  await aa.agentAction('steer').run('w1');
  assert.deepEqual(f.calls, [['navigate', { view: 'workspace', agentId: 'w1', sub: 'terminal' }], ['requestSteerBox', 'w1']]);
  f = fakeDeps();
  await aa.agentAction('steer').run('w1');
  assert.deepEqual(f.calls, [['select', 'w1'], ['requestSteerBox', 'w1']]);
});

test('the plain doors: IDE, halt, focus, voice, copy id, chat', async () => {
  let f = fakeDeps();
  await aa.agentAction('ide').run('w1');
  await aa.agentAction('halt').run('w1');
  await aa.agentAction('focus').run('w1');
  await aa.agentAction('speak').run('w1');
  await aa.agentAction('copyId').run('w1');
  await aa.agentAction('chat').run('w1');
  assert.deepEqual(f.calls, [
    ['setIdeOpen', true, 'w1'],
    ['controlHalt', 'w1'],
    ['setFullscreen', 'w1'],
    ['speak', 'w1'],
    ['copyToClipboard', 'w1'],
    ['toast', 'agentActions.copied(id=w1)'],
    ['navigate', { view: 'chat', agentId: 'w1' }]
  ]);
  f = fakeDeps({ mission: true });
  await aa.agentAction('focus').run('w1');
  assert.deepEqual(f.calls, [['navigate', { view: 'workspace', agentId: 'w1' }]]);
});

/* ---- make another agent the manager (owner, 2026-12-08) ------------------- */

test('make manager: a live lasting employee on an engine that can lead', () => {
  const on = (a) => aa.agentAction('makeManager').enabled(a, all);
  assert.equal(on(worker()), true, 'claude by default');
  assert.equal(on(worker({ provider: 'codex', command: 'codex' })), true);
  assert.equal(on(god()), false);
  assert.equal(on(worker({ archived: true, ptyId: undefined })), false);
  assert.equal(on(worker({ ptyId: undefined })), false);
  assert.equal(on(worker({ id: 'worker-1' })), false);
  assert.equal(on(worker({ role: 'temp' })), false);
  assert.equal(on(worker({ isAssistant: true })), false);
  assert.equal(on(worker({ provider: 'copilot', command: 'copilot' })), false);
  assert.equal(on(worker({ provider: 'kimi', command: 'kimi' })), false);
  assert.equal(on(worker({ provider: 'custom', command: 'my-tool' })), false);
  assert.equal(aa.agentAction('makeManager').icon, 'crown');
  // Not in the right-click sections: the menu (⋯) and Command Center only.
  for (const s of Object.keys(aa.CONTEXT_MENU_SECTIONS)) assert.ok(!aa.CONTEXT_MENU_SECTIONS[s].includes('makeManager'));
});

test('make manager: checks with main, asks, then runs the window steps', async () => {
  const f = fakeDeps({ agents: [worker({ provider: 'codex', command: 'codex' }), god()] });
  const steps = [];
  aa.setAgentActionDeps({
    ...f.deps,
    cth: { ...f.deps.cth, hiveMakeManager: async (id, req) => { steps.push(['hiveMakeManager', id, req]); return { ok: true, warnings: ['no-live-roster'] }; } },
    makeManager: async (id, opts) => { steps.push(['makeManager', id, opts]); }
  });
  await aa.agentAction('makeManager').run('w1');
  assert.deepEqual(steps[0], ['hiveMakeManager', 'w1', { model: undefined, command: 'codex', dryRun: true }]);
  // Classic: the confirm, then the tick box as a second yes/no.
  const confirms = f.calls.filter((c) => c[0] === 'confirm');
  assert.equal(confirms.length, 2);
  assert.match(confirms[0][1], /agentMenu\.makeManagerConfirm\(name=Pam,old=Sayed,engine=/);
  assert.match(confirms[0][1], /makeManager\.warn\.noLiveRoster/);
  assert.deepEqual(steps[1], ['makeManager', 'w1', { resumeOld: true }]);
});

test('make manager, mission: one overlay with the tick box; its state reaches the run', async () => {
  const f = fakeDeps({ mission: true, agents: [worker(), god()] });
  const steps = [];
  aa.setAgentActionDeps({
    ...f.deps,
    cth: { ...f.deps.cth, hiveMakeManager: async () => ({ ok: true, warnings: [] }) },
    makeManager: async (id, opts) => { steps.push([id, opts]); }
  });
  await aa.agentAction('makeManager').run('w1');
  assert.equal(f.overlays.length, 1);
  const props = f.overlays[0].props;
  assert.equal(typeof props.checkLabel, 'string');
  props.onConfirm(false);
  await settle();
  assert.deepEqual(steps, [['w1', { resumeOld: false }]]);
});

test('make manager: refused by main or mid-turn, nothing runs', async () => {
  const steps = [];
  let f = fakeDeps({ agents: [worker({ status: 'working' }), god()] });
  aa.setAgentActionDeps({ ...f.deps, makeManager: async () => { steps.push('run'); } });
  await aa.agentAction('makeManager').run('w1');
  f = fakeDeps({ agents: [worker(), god()] });
  aa.setAgentActionDeps({
    ...f.deps,
    cth: { ...f.deps.cth, hiveMakeManager: async () => ({ ok: false, error: 'no' }) },
    makeManager: async () => { steps.push('run'); }
  });
  await aa.agentAction('makeManager').run('w1');
  assert.deepEqual(steps, []);
});
