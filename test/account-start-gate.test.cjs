'use strict';

// Owner, 2026-12-12: four agents on Claude account 2 started in the same 2 seconds for a meeting; their concurrent
// OAuth refreshes of one rotating refresh token got the whole login revoked. Starts that share a Claude account now
// run one after another: src/shared/claudeAccountKey.ts names the account folder, src/main/accountStartGate.ts holds
// each start until the one before it finished its first API round trip (PreToolUse, PostToolUse, Stop or StopFailure;
// not SessionStart, which may come before a lazy token refresh), exited, failed to spawn, or 20 s passed. Every agent
// start (src/core/spawnAgent.ts, through src/main/agentStart.ts) and the secretary's headless runs go through it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const { claudeAccountKey, normalizeConfigFolder } = loadTs('src/shared/claudeAccountKey.ts');
const { SecretaryRuns } = loadTs('src/main/secretaryRuns.ts');
const { AccountStartGate, ACCOUNT_START_CAP_MS } = loadTs('src/main/accountStartGate.ts');

// ── the account key ──────────────────────────────────────────────────────────

const HOME = 'C:\\Users\\user';
const ENV = { USERPROFILE: HOME };

test('one key per real config folder: a launcher and a plain claude on the same folder share it', () => {
  const two = 'claude-config:c:\\users\\user\\.claude-2';
  assert.equal(claudeAccountKey('node C:\\Users\\user\\HarnessAgents\\bin\\claude-account.cjs 2 --model opus', ENV), two);
  assert.equal(claudeAccountKey('node "C:\\Program Files\\h\\claude-account.cjs" 2', ENV), two);
  // The launcher sets CLAUDE_CONFIG_DIR itself, whatever the env says.
  assert.equal(claudeAccountKey('node claude-account.cjs 2', { ...ENV, CLAUDE_CONFIG_DIR: 'D:\\other' }), two);
  assert.equal(claudeAccountKey('claude --model opus', { ...ENV, CLAUDE_CONFIG_DIR: 'C:\\Users\\USER\\.claude-2' }), two);
  assert.equal(claudeAccountKey('claude', { ...ENV, CLAUDE_CONFIG_DIR: 'c:/users/user/.claude-2/' }), two);
  assert.equal(claudeAccountKey('C:\\tools\\claude.exe', { ...ENV, CLAUDE_CONFIG_DIR: ' C:\\Users\\user\\.claude-2\\ ' }), two);
  // Home is USERPROFILE, else the home folder handed in (os.homedir() in the app), as the launcher does.
  assert.equal(claudeAccountKey('node claude-account.cjs 1', {}, undefined, 'C:\\Users\\user'), 'claude-config:c:\\users\\user\\.claude-1');
  assert.equal(normalizeConfigFolder('C:\\'), 'c:\\');
});

test('a plain claude with no CLAUDE_CONFIG_DIR is <home>\\.claude', () => {
  const dflt = 'claude-config:c:\\users\\user\\.claude';
  assert.equal(claudeAccountKey('claude', ENV), dflt);
  assert.equal(claudeAccountKey('claude', { ...ENV, CLAUDE_CONFIG_DIR: '  ' }), dflt);
  assert.equal(claudeAccountKey('"C:\\Program Files\\c\\claude.cmd" -c', ENV), dflt);
  assert.equal(claudeAccountKey('/usr/local/bin/claude', {}, undefined, 'C:\\Users\\user\\'), dflt);
  assert.equal(claudeAccountKey('C:\\Users\\user\\.claude-1\\..\\x\\claude.exe', ENV), dflt);
  // The provider says Claude whatever the binary is called.
  assert.equal(claudeAccountKey('my-wrapper --x', { ...ENV, CLAUDE_CONFIG_DIR: 'D:\\A' }, 'claude'), 'claude-config:d:\\a');
});

test('anything else has no key (never delayed)', () => {
  assert.equal(claudeAccountKey('codex --model gpt', ENV), null);
  assert.equal(claudeAccountKey('node other.cjs 2', ENV), null);
  assert.equal(claudeAccountKey('claudette', ENV), null);
  assert.equal(claudeAccountKey('agy', ENV, 'antigravity'), null);
  assert.equal(claudeAccountKey('', ENV), null);
});

// ── the gate ─────────────────────────────────────────────────────────────────

function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    timers: {
      now: () => now,
      setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
      clearTimeout: (id) => { timers.delete(id); }
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await settle();
      }
      now = end;
      await settle();
    },
    pending: () => timers.size
  };
}
const settle = () => new Promise((r) => setImmediate(r));

function track(gate, key, agentId, started) {
  const entry = { agentId, turn: null };
  gate.enter(key, agentId).then((turn) => { entry.turn = turn; started.push(agentId); });
  return entry;
}

test('four starts on one key run in order: released by a round-trip hook, the 20 s cap, a failed spawn or an exit', async () => {
  const clock = fakeClock();
  const logs = [];
  const gate = new AccountStartGate({ timers: clock.timers, log: (e) => logs.push(e) });
  const started = [];
  const key = 'claude-config:c:\\users\\user\\.claude-2';
  track(gate, key, 'yasser', started);
  track(gate, key, 'hany', started);
  const c = track(gate, key, 'adel', started);
  track(gate, key, 'sherif', started);
  track(gate, key, 'amr', started);
  await settle();
  assert.deepEqual(started, ['yasser']);
  assert.equal(ACCOUNT_START_CAP_MS, 20_000);

  // SessionStart and UserPromptSubmit can come before the token refresh (it may wait for the first API request).
  gate.noteHook('yasser', 'SessionStart');
  gate.noteHook('yasser', 'UserPromptSubmit');
  gate.noteHook('yasser', undefined);
  gate.noteHook('hany', 'Stop');
  await settle();
  assert.deepEqual(started, ['yasser'], 'no round trip yet, and a hook of someone else frees nothing');
  await clock.advance(3_000);
  gate.noteHook('yasser', 'PreToolUse');
  await settle();
  assert.deepEqual(started, ['yasser', 'hany']);

  await clock.advance(19_999);
  assert.deepEqual(started, ['yasser', 'hany']);
  await clock.advance(1);
  assert.deepEqual(started, ['yasser', 'hany', 'adel'], 'the 20 s cap');

  c.turn.failed();
  await settle();
  assert.deepEqual(started, ['yasser', 'hany', 'adel', 'sherif'], 'a failed spawn frees at once');

  gate.exited('sherif');
  await settle();
  assert.deepEqual(started, ['yasser', 'hany', 'adel', 'sherif', 'amr'], 'an exit before any round trip frees at once');

  assert.deepEqual(logs, [
    { kind: 'start-staggered', agentId: 'hany', key, waitedMs: 3_000 },
    { kind: 'start-staggered', agentId: 'adel', key, waitedMs: 23_000 },
    { kind: 'start-staggered', agentId: 'sherif', key, waitedMs: 23_000 },
    { kind: 'start-staggered', agentId: 'amr', key, waitedMs: 23_000 }
  ]);
  for (const ev of ['PostToolUse']) gate.noteHook('amr', ev);
  assert.equal(clock.pending(), 0, 'no timer left once the last holder made its round trip');
});

test('Stop and StopFailure release too', async () => {
  for (const ev of ['Stop', 'StopFailure', 'PostToolUse']) {
    const clock = fakeClock();
    const gate = new AccountStartGate({ timers: clock.timers, log: () => {} });
    const started = [];
    track(gate, 'k', 'a', started);
    track(gate, 'k', 'b', started);
    await settle();
    gate.noteHook('a', ev);
    await settle();
    assert.deepEqual(started, ['a', 'b'], ev);
  }
});

test('close (the app quitting) refuses every waiting start and every later one', async () => {
  const clock = fakeClock();
  const gate = new AccountStartGate({ timers: clock.timers, log: () => {} });
  const turns = [];
  for (const id of ['a', 'b', 'c']) gate.enter('k', id).then((t) => turns.push([id, t.refused]));
  await settle();
  assert.deepEqual(turns, [['a', false]]);
  gate.close();
  await settle();
  assert.deepEqual(turns, [['a', false], ['b', true], ['c', true]]);
  assert.equal(clock.pending(), 0, 'no cap timer left');
  assert.equal((await gate.enter('k', 'd')).refused, true);
  assert.equal((await gate.enter(null, 'e')).refused, true, 'even a start with no key');
  gate.close();
});

test('different keys and keyless starts are never delayed', async () => {
  const clock = fakeClock();
  const logs = [];
  const gate = new AccountStartGate({ timers: clock.timers, log: (e) => logs.push(e) });
  const started = [];
  track(gate, 'claude-account:1', 'sayed', started);
  track(gate, 'claude-account:2', 'yasser', started);
  track(gate, 'claude-config:default', 'amr', started);
  track(gate, null, 'omar', started);
  track(gate, null, 'ali', started);
  await settle();
  assert.deepEqual(started, ['sayed', 'yasser', 'amr', 'omar', 'ali']);
  assert.deepEqual(logs, []);
});

test('a failed spawn frees the gate at once; a late failed(), hook or exit does not free the next holder', async () => {
  const clock = fakeClock();
  const gate = new AccountStartGate({ timers: clock.timers, log: () => {} });
  const started = [];
  const a = track(gate, 'k', 'a', started);
  track(gate, 'k', 'b', started);
  track(gate, 'k', 'c', started);
  await settle();
  a.turn.failed();
  await settle();
  assert.deepEqual(started, ['a', 'b']);
  a.turn.failed();
  gate.noteHook('a', 'Stop');
  gate.exited('a');
  gate.noteHook('nobody', 'Stop');
  await settle();
  assert.deepEqual(started, ['a', 'b'], 'b still holds the key');
  await clock.advance(ACCOUNT_START_CAP_MS);
  assert.deepEqual(started, ['a', 'b', 'c']);
});

test('the same agent started again gives up its own hold (its old run is being replaced)', async () => {
  const clock = fakeClock();
  const gate = new AccountStartGate({ timers: clock.timers, log: () => {} });
  const started = [];
  track(gate, 'k', 'a', started);
  await settle();
  track(gate, 'k', 'a', started);
  await settle();
  assert.deepEqual(started, ['a', 'a'], 'a restart does not wait on its own old run');
  track(gate, 'k', 'b', started);
  await settle();
  assert.deepEqual(started, ['a', 'a']);
  gate.noteHook('a', 'Stop');
  await settle();
  assert.deepEqual(started, ['a', 'a', 'b']);
});

// ── wired into the one start path ────────────────────────────────────────────

test('the spawn core waits its account turn right before the agent pty; refused when quitting; a failed spawn frees it', () => {
  const core = read('src/core/spawnAgent.ts');
  const turnAt = core.indexOf('d.accountStartTurn');
  const spawnAt = core.indexOf('ptyManager.spawn(opts, owner)');
  assert.ok(turnAt > 0 && spawnAt > turnAt, 'the turn is taken before the final spawn');
  const tail = core.slice(turnAt, spawnAt + 400);
  assert.match(tail, /if \(turn\?\.refused\) return \{ ok: false, error: 'the app is quitting' \}/);
  assert.match(tail, /workerWake\.noteSpawn\(opts\.id\)[\s\S]*ptyManager\.spawn/, 'the boot grace starts after the wait');
  assert.match(tail, /\} finally \{[\s\S]*if \(!res\.ok\) turn\?\.failed\(\)/);
  const start = read('src/main/agentStart.ts');
  assert.match(start, /claudeAccountKey\(command, env, provider, homedir\(\)\)/);
  assert.match(start, /new AccountStartGate\(/);
  assert.match(start, /accountStartTurn\b/);
  const index = read('src/main/index.ts');
  assert.match(index, /\(agentId, event, message, tool, source\) => \{\s*(\/\/[^\n]*\s*)*if \(agentId\) \{ try \{ accountHookSeen\(agentId, event\); \} catch/, 'first in the hook sink, in a try');
  assert.doesNotMatch(index, /accountSessionStarted/);
  assert.match(index, /turn: \(runId, bin, args\) => accountStartTurn\(runId/, 'the secretary runs wait their account turn too');
  const teardown = index.slice(index.indexOf('function teardownAndQuit'));
  assert.ok(teardown.indexOf('closeAccountGate()') > 0 && teardown.indexOf('closeAccountGate()') < teardown.indexOf('ptyManager.killAll()'));
  const willQuit = index.slice(index.indexOf("app.on('will-quit', (e) =>"));
  assert.ok(willQuit.indexOf('closeAccountGate()') > 0 && willQuit.indexOf('closeAccountGate()') < willQuit.indexOf('secretaryRuns.cancelAll()'));
  const exit = read('src/main/ptyExit.ts');
  const handler = exit.indexOf('setExitHandler(');
  assert.ok(exit.indexOf('accountPtyExited(deps.ptyToAgent.get(id) ?? id)') > handler);
  assert.ok(exit.indexOf('accountPtyExited(') < exit.indexOf('recordAgentExit('), 'before teardown drops the mapping');
});

// ── the secretary's headless follow-up runs ──────────────────────────────────

function secretary(clock, gate) {
  const calls = [];
  const turnIds = [];
  const runs = new SecretaryRuns({
    start(bin, args) {
      let resolve;
      const done = new Promise((r) => { resolve = r; });
      const call = { bin, args, resolve, kills: 0 };
      call.handle = { done, kill() { call.kills += 1; resolve(null); } };
      calls.push(call);
      return call.handle;
    },
    engine: () => ({ bin: 'C:/bin/claude.cmd' }),
    setTimer: () => ({}),
    clearTimer: () => {},
    now: () => 0,
    turn: (runId, bin, args) => { turnIds.push(runId); return gate.enter(claudeAccountKey([bin, ...args].join(' '), ENV, 'claude'), runId); }
  });
  return { runs, calls, turnIds };
}
const sjob = (q, got) => ({ meetingId: 'MT-1', q, prompt: `q${q}`, cwd: 'C:/x', now: 0, until: 10 * 60_000, onDone: (a) => got.push(a) });

test('secretary runs on one account start one after another: released by the run ending or the 20 s cap', async () => {
  const clock = fakeClock();
  const logs = [];
  const gate = new AccountStartGate({ timers: clock.timers, log: (e) => logs.push(e) });
  const s = secretary(clock, gate);
  const got = [];
  for (const q of [1, 2, 3]) s.runs.enqueue(sjob(q, got));
  await settle();
  assert.equal(s.calls.length, 1, 'only the first run started');
  assert.equal(s.runs.running(), 3, 'the waiting runs keep their slots');
  assert.equal(new Set(s.turnIds).size, 3, 'each run has its own id, so none frees another');
  s.calls[0].resolve('one');
  await settle();
  assert.equal(s.calls.length, 2, 'the first run ended: the second starts');
  await clock.advance(19_999);
  assert.equal(s.calls.length, 2);
  await clock.advance(1);
  assert.equal(s.calls.length, 3, 'the second still runs; after 20 s the third starts');
  assert.deepEqual(got, ['one']);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].key, 'claude-config:c:\\users\\user\\.claude');
});

test('a secretary run cancelled while it waits never starts, and gives its turn back', async () => {
  const clock = fakeClock();
  const gate = new AccountStartGate({ timers: clock.timers, log: () => {} });
  const s = secretary(clock, gate);
  const got = [];
  s.runs.enqueue(sjob(1, got));
  s.runs.enqueue(sjob(2, got));
  await settle();
  s.runs.cancel('MT-1');
  await settle();
  assert.deepEqual(got.sort(), [null, null]);
  assert.equal(s.runs.running(), 0);
  await clock.advance(ACCOUNT_START_CAP_MS);
  assert.equal(s.calls.length, 1, 'the cancelled waiting run never started');
  // The key is free again: a new run goes at once.
  s.runs.enqueue({ ...sjob(3, got), meetingId: 'MT-2' });
  await settle();
  assert.equal(s.calls.length, 2);
});

test('secretary runs waiting their turn are refused when the app quits, and later ones never start', async () => {
  const clock = fakeClock();
  const gate = new AccountStartGate({ timers: clock.timers, log: () => {} });
  const s = secretary(clock, gate);
  const got = [];
  s.runs.enqueue(sjob(1, got));
  s.runs.enqueue(sjob(2, got));
  await settle();
  assert.equal(s.calls.length, 1);
  gate.close();
  await settle();
  assert.deepEqual(got, [null], 'the waiting run is answered null, never started');
  s.runs.enqueue({ ...sjob(3, got), meetingId: 'MT-2' });
  await settle();
  assert.equal(s.calls.length, 1, 'nothing starts after close');
  assert.deepEqual(got, [null, null]);
  assert.equal(s.runs.running(), 1, 'only the run already going');
});
