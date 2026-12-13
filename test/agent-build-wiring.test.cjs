'use strict';

// Full Build per agent, wired into the app (owner, 2026-12-09/10): the owner's queued messages (src/main/ownerQueue.ts),
// the notices for done and paused (src/main/attentionSources.ts), and, read as text, the Stop continuation and the
// restart pause in main, the three IPC channels and the preload methods.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { readMainSources } = require('./main-sources.cjs');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const oq = loadTs('src/main/ownerQueue.ts');
const S = loadTs('src/main/attentionSources.ts');

test('ownerQueue keeps the last set', () => {
  oq.setOwnerQueued(['karim']);
  assert.equal(oq.ownerQueued('karim'), true);
  assert.equal(oq.ownerQueued('omar'), false);
  oq.setOwnerQueued([]);
  assert.equal(oq.ownerQueued('karim'), false);
  oq.setOwnerQueued(['karim', 7, null, '']);
  assert.equal(oq.ownerQueued('karim'), true);
  oq.setOwnerQueued('junk');
  assert.equal(oq.ownerQueued('karim'), false);
});

test('ownerQueue: each window has its own list, and a closed window takes its list with it', () => {
  oq.setOwnerQueued(['karim'], 'wc:1');
  oq.setOwnerQueued(['omar'], 'wc:2');
  assert.equal(oq.ownerQueued('karim'), true);
  assert.equal(oq.ownerQueued('omar'), true);
  oq.setOwnerQueued([], 'wc:2');
  assert.equal(oq.ownerQueued('karim'), true, 'another window left it as it was');
  assert.equal(oq.ownerQueued('omar'), false);
  oq.clearOwnerQueued('wc:1');
  assert.equal(oq.ownerQueued('karim'), false);
});

test('attention: an agent build done or paused', () => {
  const nameOf = (id) => (id === 'karim' ? 'Karim' : undefined);
  const done = S.attentionFromLog({ kind: 'agentbuild-done', agentId: 'karim', turn: 4 }, nameOf);
  assert.deepEqual(done, {
    kind: 'build-done', agentId: 'karim', name: 'Karim', text: 'Karim', key: 'build-done|agent:karim',
    target: { view: 'agent', agentId: 'karim' }
  });
  const paused = S.attentionFromLog({ kind: 'agentbuild-paused', agentId: 'karim', turn: 9, reason: 'stalled' }, nameOf);
  assert.deepEqual(paused, {
    kind: 'build-paused', agentId: 'karim', name: 'Karim', text: 'Karim', key: 'build-paused|agent:karim',
    target: { view: 'agent', agentId: 'karim' }
  });
  // No display name: the id stands in.
  assert.equal(S.attentionFromLog({ kind: 'agentbuild-done', agentId: 'omar' }, nameOf).text, 'omar');
  // The switch's own lines are not news.
  for (const kind of ['agentbuild-on', 'agentbuild-off', 'agentbuild-resume', 'agentbuild-closed']) assert.equal(S.attentionFromLog({ kind, agentId: 'karim' }, nameOf), null);
  // The phone hears a finished agent build like a finished project build.
  assert.deepEqual(S.phoneAlertOf(done), { kind: 'fullBuildDone', facts: { project: 'Karim' } });
  // The manager's project build is as it was.
  assert.deepEqual(S.attentionFromLog({ kind: 'fullbuild-done', project: 'shop' }, nameOf, () => 'Shop'),
    { kind: 'build-done', text: 'Shop', project: 'shop', key: 'build-done|shop' });
});

test('main: the agent build follows the manager build at Stop, and switches come back paused once at start', () => {
  const idx = read('src/main/index.ts');
  const at = idx.indexOf('hookServer.setStopContinuation(');
  assert.ok(at > 0, 'setStopContinuation is called');
  const block = idx.slice(at, idx.indexOf('\n});', at));
  const full = block.indexOf('fullBuildOnStop(');
  const agent = block.indexOf('agentBuildOnStop(');
  assert.ok(full > 0, 'the manager build is asked');
  assert.ok(agent > full, 'the agent build is asked after it');
  assert.match(block, /\?\?\s*agentBuildOnStop\(/);
  assert.match(block, /ownerQueued/);
  assert.match(block, /wakeFiling\.wasShown\(/);
  assert.match(block, /viaMail = !!provider && provider !== 'claude'/);

  const main = readMainSources();
  assert.equal((main.match(/agentBuildRestartPause\(/g) ?? []).length, 1, 'one call to agentBuildRestartPause');
  // In the bootstrap, after the hive exists and before the router (the first spawns) starts.
  const svc = read('src/main/hiveServices.ts');
  const p = svc.indexOf('agentBuildRestartPause(');
  assert.ok(p > svc.indexOf('deps.hive.ensureHive();'), 'after ensureHive');
  assert.ok(p < svc.indexOf('deps.hive.startRouter();'), 'before the router');
});

test('IPC and preload: the three agentbuild channels', () => {
  const ipc = read('src/main/ipc/hiveIpc.ts');
  for (const ch of ['agentbuild:list', 'agentbuild:set', 'agentbuild:ownerQueued']) {
    assert.match(ipc, new RegExp(`ipcMain\\.handle\\('${ch}'`), ch);
  }
  const pre = read('src/preload/api/projects.ts');
  assert.match(pre, /agentBuildList: \(\): Promise<AgentBuildEntry\[\]> => ipcRenderer\.invoke\('agentbuild:list'\)/);
  assert.match(pre, /agentBuildSet: \(agentId: string, on: boolean\)[^\n]*\n?[^\n]*ipcRenderer\.invoke\('agentbuild:set', agentId, on\)/);
  assert.match(pre, /agentBuildOwnerQueued: \(agentIds: string\[\]\): Promise<void> =>\s*ipcRenderer\.invoke\('agentbuild:ownerQueued', agentIds\)/);
});

test('main: a control prompt waiting for the agent (askedCompact / accepted askedClear) holds the agent build at Stop (Ruling 22)', () => {
  const idx = read('src/main/index.ts');
  const at = idx.indexOf('hookServer.setStopContinuation(');
  const block = idx.slice(at, idx.indexOf('\n});', at));
  const agent = block.slice(block.indexOf('agentBuildOnStop('));
  assert.match(agent, /controlPromptWaiting: \(a\) => askedCompact\.waiting\(\)\.includes\(a\) \|\| askedClear\.waiting\(\)\.includes\(a\)/);
  assert.match(idx, /import \{[^}]*\baskedClear\b[^}]*\} from '\.\/contextRequests'/);
});

test('main: the owner stop pauses switches at stop time; the worker beat reports for idle agents (Rulings 18, 19)', () => {
  const ctl = read('src/main/ipc/controlIpc.ts');
  const deps = ctl.slice(ctl.indexOf('const stopDeps: StopDeps = {'), ctl.indexOf('\n  };', ctl.indexOf('const stopDeps: StopDeps = {')));
  assert.match(deps, /onStopped: \(ids\) => agentBuildOwnerStop\(deps\.hive, ids\)/);
  const stop = read('src/main/stopWork.ts');
  assert.match(stop, /deps\.onStopped\?\.\(/);
  const svc = read('src/main/hiveServices.ts');
  const beat = svc.slice(svc.indexOf('function runWorkerWakeBeat('), svc.indexOf('\nfunction armAlwaysOnBeats('));
  assert.match(beat, /agentBuildIdleSweep\(deps\.hive, \(id\) => deps\.workerWake\.openTurn\(id\)\)/);
});

// ─── follow-up fixes (owner, 10 Dec 2026) ───────────────────────────────────

const os = require('node:os');

test('3. the files an agent writes during its build: next to checkpoints.noteTool, and into the Stop deps', () => {
  const idx = read('src/main/index.ts');
  const obs = idx.slice(idx.indexOf('hookServer.setCheckpointObserver('), idx.indexOf('\n});', idx.indexOf('hookServer.setCheckpointObserver(')));
  assert.match(obs, /checkpoints\.noteTool\(agentId, tool, toolInput\);\s*agentBuildFiles\.note\(agentId, tool, toolInput\)/);
  const at = idx.indexOf('hookServer.setStopContinuation(');
  const block = idx.slice(at, idx.indexOf('\n});', at));
  assert.match(block.slice(block.indexOf('agentBuildOnStop(')), /touchedFiles: \(a\) => agentBuildFiles\.files\(a\)/);
});

test('3. AgentBuildFiles: only while the switch is on, 500 at most, a new build starts empty', (t) => {
  const { AgentBuildFiles, AGENT_BUILD_FILES_MAX } = loadTs('src/main/agentBuildFiles.ts');
  assert.equal(AGENT_BUILD_FILES_MAX, 500);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-agent-build-files-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const builds = (v) => fs.writeFileSync(path.join(home, 'agent-builds.json'), JSON.stringify(v));
  const entry = (extra = {}) => ({ agentId: 'karim', on: true, since: '2026-12-10T10:00:00.000Z', turns: 0, noProgress: 0, prompts: 0, approachChanges: 0, lastSig: '', cards: [], ...extra });
  const files = new AgentBuildFiles({ root: () => home, cwdOf: () => home });
  const write = (p) => files.note('karim', 'Write', { file_path: path.join(home, p) });
  write('a.txt');
  assert.deepEqual(files.files('karim'), [], 'switch off: nothing kept');
  builds({ karim: entry() });
  write('a.txt');
  files.note('karim', 'Read', { file_path: path.join(home, 'r.txt') });
  write('../outside.txt');
  assert.deepEqual(files.files('karim'), ['a.txt']);
  for (let i = 0; i < 600; i++) write(`f${i}.txt`);
  assert.equal(files.files('karim').length, 500);
  builds({ karim: entry({ on: false }) });
  assert.deepEqual(files.files('karim'), [], 'switched off: cleared');
  builds({ karim: entry({ since: '2026-12-10T11:00:00.000Z' }) });
  write('b.txt');
  assert.deepEqual(files.files('karim'), ['b.txt'], 'a new build starts empty');
  // Never throws.
  const bad = new AgentBuildFiles({ root: () => { throw new Error('boom'); }, cwdOf: () => home });
  bad.note('karim', 'Write', { file_path: 'x' });
  assert.deepEqual(bad.files('karim'), []);
});

test('4. the agent\'s own prompt carries the FULL BUILD line only while its switch is on and not paused', (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-agent-build-prompt-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  const prompt = () => hive.injectedPrompt({ id: 'pam', name: 'Pam', provider: 'claude', cwd: home }, path.join(root, 'agents', 'pam'), root, false, false);
  const LINE = 'FULL BUILD is on for you: keep going until your cards are done; decide for the owner and write DECISION lines on the card; binding things (money, secrets, irreversible deletes, publishing, production, scope) go to the owner as mail "Full Build: needs you" and you go on with the rest.';
  const entry = (extra = {}) => ({ agentId: 'pam', on: true, since: '2026-12-10T10:00:00.000Z', turns: 0, noProgress: 0, prompts: 0, approachChanges: 0, lastSig: '', cards: [], ...extra });
  const builds = (v) => fs.writeFileSync(path.join(root, 'agent-builds.json'), JSON.stringify(v));
  assert.ok(!prompt().includes('FULL BUILD is on for you'), 'no file');
  builds({ pam: entry() });
  assert.equal(prompt().split('\n').filter((l) => l === LINE).length, 1);
  builds({ pam: entry({ paused: 'restart' }) });
  assert.ok(!prompt().includes('FULL BUILD is on for you'), 'paused');
  builds({ pam: entry({ on: false }) });
  assert.ok(!prompt().includes('FULL BUILD is on for you'), 'off');
  builds({ other: entry({ agentId: 'other' }) });
  assert.ok(!prompt().includes('FULL BUILD is on for you'), 'someone else\'s switch');
  fs.writeFileSync(path.join(root, 'agent-builds.json'), '{');
  assert.ok(!prompt().includes('FULL BUILD is on for you'), 'a damaged file never throws');
});

test('5. read-only tools by name or ending, any engine or MCP server, are not the agent\'s writes', () => {
  const { readOnlyTool } = loadTs('src/main/agentBuildFiles.ts');
  for (const t of ['Read', 'NotebookRead', 'Grep', 'Glob', 'mcp__fs__read_file', 'mcp__gh__search', 'mcp__x__list_files', 'web_search', 'read_many_files']) {
    assert.equal(readOnlyTool(t), true, t);
  }
  for (const t of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'write_file', 'replace', 'mcp__fs__write_file', undefined, 7]) {
    assert.equal(readOnlyTool(t), false, String(t));
  }
});

test('6. the shared-folder signature says what it cannot see', () => {
  const src = read('src/main/agentBuildStore.ts');
  const sig = src.slice(src.indexOf('function signature('), src.indexOf('\n}\n', src.indexOf('function signature(')));
  assert.match(sig, /shell-written files \(Bash, codegen, commits\) are invisible here/);
});
