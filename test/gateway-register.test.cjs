'use strict';

// The office gateway's registration (src/main/gatewayRegister.ts): the MCP script
// written on change only, the user-scope `afandi` entry and the `claude mcp`
// command lines, and when registration adds, removes or leaves it alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { writeMcpScript, mcpEntryFor, entryOf, sameEntry, safeForCmd, addCommandLine, removeCommandLine, ensureRegistered } = loadTs('src/main/gatewayRegister.ts');

const EXE = 'C:\\P\\Afandi Coder\\Afandi Coder.exe';
const SCRIPT = 'C:\\U\\.config\\afandi-coder\\gateway\\afandi-mcp.cjs';
const CLAUDE = 'C:\\npm\\claude.cmd';

function fakeDeps({ json = {}, claude = CLAUDE, code = 0 } = {}) {
  const runs = [];
  const logs = [];
  return {
    runs, logs,
    deps: {
      readClaudeJson: () => json,
      claudePath: async () => claude,
      run: async (line) => { runs.push(line); return { code }; },
      log: (e) => logs.push(e)
    }
  };
}

test('script written only when changed', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-reg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'gateway', 'afandi-mcp.cjs');
  assert.equal(writeMcpScript(file, "const V = '__AFANDI_VERSION__';\n", '1.2.3'), true);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text, "const V = '1.2.3';\n");
  assert.equal(writeMcpScript(file, "const V = '__AFANDI_VERSION__';\n", '1.2.3'), false);
  assert.equal(writeMcpScript(file, "const V = '__AFANDI_VERSION__';\n", '1.2.4'), true);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')), []);
});

test('entry shape', () => {
  assert.deepEqual(mcpEntryFor(EXE, SCRIPT), { type: 'stdio', command: EXE, args: [SCRIPT], env: { ELECTRON_RUN_AS_NODE: '1' } });
});

test('entryOf and sameEntry', () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  assert.equal(entryOf({}), undefined);
  assert.equal(entryOf(null), undefined);
  assert.deepEqual(entryOf({ mcpServers: { afandi: e } }), e);
  assert.equal(sameEntry(e, e), true);
  assert.equal(sameEntry({ command: EXE, args: [SCRIPT], env: { ELECTRON_RUN_AS_NODE: '1' } }, e), true, 'a missing type reads as stdio');
  assert.equal(sameEntry({ ...e, command: 'C:\\old.exe' }, e), false);
  assert.equal(sameEntry({ ...e, args: ['other.cjs'] }, e), false);
  assert.equal(sameEntry({ ...e, env: {} }, e), false);
  assert.equal(sameEntry(undefined, e), false);
});

test('add command line', () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  assert.equal(addCommandLine(CLAUDE, e), `"${CLAUDE}" mcp add --scope user afandi -e ELECTRON_RUN_AS_NODE=1 -- "${EXE}" "${SCRIPT}"`);
  assert.equal(removeCommandLine(CLAUDE), `"${CLAUDE}" mcp remove --scope user afandi`);
  assert.equal(addCommandLine(CLAUDE, mcpEntryFor('C:\\100%\\a.exe', SCRIPT)), null);
  assert.equal(addCommandLine(CLAUDE, mcpEntryFor(EXE, 'C:\\a"b.cjs')), null);
  assert.equal(safeForCmd('C:\\Program Files\\x'), true);
  for (const bad of ['a&b', 'a|b', 'a<b', 'a>b', 'a^b', 'a%b', 'a"b', 'a\nb']) assert.equal(safeForCmd(bad), false, bad);
});

test('unchanged when it matches', async () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  const f = fakeDeps({ json: { mcpServers: { afandi: e } } });
  assert.equal(await ensureRegistered(f.deps, e, true), 'unchanged');
  assert.deepEqual(f.runs, []);
});

test('differs: remove then add', async () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  const f = fakeDeps({ json: { mcpServers: { afandi: { ...e, command: 'C:\\old.exe' } } } });
  assert.equal(await ensureRegistered(f.deps, e, true), 'added');
  assert.deepEqual(f.runs, [removeCommandLine(CLAUDE), addCommandLine(CLAUDE, e)]);
});

test('missing: add only', async () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  const f = fakeDeps({ json: { mcpServers: { other: {} } } });
  assert.equal(await ensureRegistered(f.deps, e, true), 'added');
  assert.deepEqual(f.runs, [addCommandLine(CLAUDE, e)]);
});

test('switch off: remove', async () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  const present = fakeDeps({ json: { mcpServers: { afandi: e } } });
  assert.equal(await ensureRegistered(present.deps, e, false), 'removed');
  assert.deepEqual(present.runs, [removeCommandLine(CLAUDE)]);
  const absent = fakeDeps({ json: {} });
  assert.equal(await ensureRegistered(absent.deps, e, false), 'unchanged');
  assert.deepEqual(absent.runs, []);
});

test('no claude', async () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  const f = fakeDeps({ claude: null });
  assert.equal(await ensureRegistered(f.deps, e, true), 'no-claude');
  assert.equal(f.logs.length, 1);
  assert.deepEqual(f.runs, []);
});

test('unsafe path', async () => {
  const e = mcpEntryFor('C:\\100%\\a.exe', SCRIPT);
  const f = fakeDeps();
  assert.equal(await ensureRegistered(f.deps, e, true), 'unsafe-path');
  assert.deepEqual(f.runs, []);
});

test('failed run', async () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  const f = fakeDeps({ code: 1 });
  assert.equal(await ensureRegistered(f.deps, e, true), 'failed');
});

test('the logs carry no token', async () => {
  const e = mcpEntryFor(EXE, SCRIPT);
  const f = fakeDeps({ code: 1 });
  await ensureRegistered(f.deps, e, true);
  for (const l of f.logs) assert.equal(/token/i.test(JSON.stringify(l)), false);
});

test('claude on Windows: the .exe, then the .cmd, never the bare shim', () => {
  const { claudeCandidates, pickClaude } = loadTs('src/main/gatewayRegister.ts');
  assert.deepEqual(claudeCandidates('win32'), ['claude.exe', 'claude.cmd']);
  assert.deepEqual(claudeCandidates('linux'), ['claude']);
  assert.equal(pickClaude(new Map([['claude.exe', null], ['claude.cmd', 'C:\\npm\\claude.cmd']]), 'win32'), 'C:\\npm\\claude.cmd');
  assert.equal(pickClaude(new Map([['claude.exe', 'C:\\b\\claude.exe'], ['claude.cmd', 'C:\\npm\\claude.cmd']]), 'win32'), 'C:\\b\\claude.exe');
  assert.equal(pickClaude(new Map([['claude.exe', null], ['claude.cmd', null]]), 'win32'), null);
  assert.equal(pickClaude(new Map([['claude', '/usr/bin/claude']]), 'linux'), '/usr/bin/claude');
});
