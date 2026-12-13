'use strict';

// 9 Dec 2026: after the Afandi Coder install the manager vanished. roster.json went from 24 agents
// (god first) to 23 with no god: at boot reconcileWithLivePtys dropped his row (his terminal died
// with the last run, and he is never made restorable), and useHive's boot, his only way back, failed
// because Windows refused his ~35,800 character start line. The roster was then saved without him.
//
// A boot with a roster that has god must keep god, whatever his start does.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

function memStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
    data
  };
}

const row = (id, extra) => ({
  id, name: id, character: 'jim', accent: 'sky', description: 'worker', project: 'p', tmuxTarget: '',
  cwd: 'C:\\h', status: 'idle', action: 'idle', progress: 0, ptyId: `pty-${id}`, command: 'claude', provider: 'claude', ...extra
});

const HOME = 'C:\\Users\\someone\\HarnessAgents';
const savedRoster = {
  version: 1,
  savedAt: '2026-12-09T00:16:56.682Z',
  agents: [
    row('god', { name: 'Eng. Sayed', character: 'michael', accent: 'lemon', isGod: true, cwd: HOME }),
    row('yasser-1'),
    row('amr-1'),
    row('mona-1')
  ],
  archived: [],
  restorable: [],
  queues: {},
  selectedId: 'god'
};

const writes = [];
global.window = {
  localStorage: memStorage(),
  addEventListener: () => {},
  removeEventListener: () => {},
  innerWidth: 1600,
  cth: {
    rosterReadSync: () => JSON.parse(JSON.stringify(savedRoster)),
    harnessHomeSync: () => HOME,
    rosterWrite: async (snap) => { writes.push(JSON.parse(JSON.stringify(snap))); return { ok: true }; }
  }
};

const { useStore } = loadTs('src/renderer/src/store/store.ts');
const lastWrite = () => writes[writes.length - 1];
const flush = () => new Promise((r) => setTimeout(r, 600)); // the roster mirror's 500 ms debounce

test('the roster with god loads with god', () => {
  assert.deepEqual(useStore.getState().agents.map((a) => a.id), ['god', 'yasser-1', 'amr-1', 'mona-1']);
});

test('a boot where no terminal of the last run is alive keeps god, and the saved roster keeps him', async () => {
  // App.tsx's reconcile at launch: main has no live pty yet (god's boot has not started him).
  useStore.getState().reconcileWithLivePtys([], []);
  const s = useStore.getState();
  assert.deepEqual(s.agents.map((a) => a.id), ['god'], 'god stays; the workers wait on the restorable list');
  assert.equal(s.agents[0].isGod, true);
  assert.equal(s.agents[0].action, 'starting up');
  assert.deepEqual(s.restorableAgents.map((a) => a.id), ['yasser-1', 'amr-1', 'mona-1']);
  assert.equal(s.restorableAgents.some((a) => a.isGod), false, 'god is never made restorable');
  assert.equal(s.selectedId, 'god');
  await flush();
  const w = lastWrite();
  assert.ok(w, 'the roster was written');
  assert.deepEqual(w.agents.map((a) => a.id), ['god']);
  assert.equal(w.selectedId, 'god');
});

test('the workers coming back (the automatic restore) keep god first, and nothing is lost', async () => {
  for (const a of useStore.getState().restorableAgents) {
    useStore.getState().addAgent({ ...a, sleeping: true, status: 'sleeping', action: 'Sleeping' }, { keepSelection: true });
  }
  await flush();
  const w = lastWrite();
  assert.deepEqual(w.agents.map((a) => a.id), ['god', 'yasser-1', 'amr-1', 'mona-1']);
  assert.deepEqual(w.restorable, []);
  assert.deepEqual(w.archived, []);
  const god = w.agents[0];
  for (const k of ['name', 'character', 'accent', 'isGod', 'cwd', 'command', 'provider', 'ptyId']) {
    assert.deepEqual(god[k], savedRoster.agents[0][k], `god's ${k} survives`);
  }
});

test('a start that worked replaces the kept row (useHive: removeAgent then addAgent)', async () => {
  useStore.getState().removeAgent('god', { keepQueue: true });
  useStore.getState().addAgent(row('god', { name: 'Eng. Sayed', isGod: true, character: 'michael', accent: 'lemon' }), { keepSelection: true });
  await flush();
  assert.deepEqual(lastWrite().agents.map((a) => a.id), ['god', 'yasser-1', 'amr-1', 'mona-1']);
});

test('a later reconcile that finds his terminal alive keeps him too', () => {
  useStore.getState().reconcileWithLivePtys(['pty-god'], []);
  assert.equal(useStore.getState().agents[0].id, 'god');
});

test('Windows: a start line over 32,767 characters is refused before the spawn, with a reason', () => {
  const { windowsCommandLineRefusal, WINDOWS_COMMAND_LINE_MAX } = loadTs('src/main/winCommandLine.ts');
  assert.equal(WINDOWS_COMMAND_LINE_MAX, 32767);
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const base = ['C:\\h\\bin\\claude-account.cjs', '1', '--append-system-prompt'];
  assert.equal(windowsCommandLineRefusal(node, [...base, 'x'.repeat(20000)]), null, 'a 20,000 character prompt fits');
  const why = windowsCommandLineRefusal(node, [...base, 'a "quoted" line\n'.repeat(2200)]);
  assert.match(why ?? '', /characters long and Windows starts nothing longer than 32766/);
  // A cmd.exe string form is measured too.
  assert.match(windowsCommandLineRefusal('cmd.exe', `/d /s /c "${'y'.repeat(33000)}"`) ?? '', /Windows starts nothing longer/);
});
