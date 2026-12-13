'use strict';

// The workspace's Skills & MCP tab (main/agentCapabilities.ts): which servers
// and skills one agent has, grouped by where they come from, and how often its
// transcript shows it used each. The redaction cases pin the rule the tab is
// built on: names, sources and the program only, never an env value, header,
// argument or token.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const cap = loadTs('src/main/agentCapabilities.ts');

const line = (rec) => JSON.stringify(rec) + '\n';
const claudeCall = (name, input, ts = '2026-12-09T10:00:00Z') =>
  line({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name, input }] } });

/** A throwaway home; os.homedir() reads USERPROFILE on Windows, HOME elsewhere. */
function withHome(run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-caps-'));
  const homeEnv = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const prev = { home: process.env[homeEnv], cfg: process.env.CLAUDE_CONFIG_DIR };
  process.env[homeEnv] = home;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    return run(home);
  } finally {
    if (prev.home === undefined) delete process.env[homeEnv]; else process.env[homeEnv] = prev.home;
    if (prev.cfg !== undefined) process.env.CLAUDE_CONFIG_DIR = prev.cfg;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('Claude records: a Skill call and an MCP call are counted, other tools are not', () => {
  const skill = cap.usageFromRecord('claude', JSON.parse(claudeCall('Skill', { skill: 'ponytail', args: 'x' })));
  assert.deepEqual(skill.map((h) => [h.kind, h.name]), [['skill', 'ponytail']]);
  const legacy = cap.usageFromRecord('claude', JSON.parse(claudeCall('Skill', { command: '/blender' })));
  assert.deepEqual(legacy.map((h) => h.name), ['blender']);
  const mcp = cap.usageFromRecord('claude', JSON.parse(claudeCall('mcp__claude-in-chrome__navigate', { url: 'https://x' })));
  assert.deepEqual(mcp.map((h) => [h.kind, h.name, h.tool]), [['mcp', 'claude-in-chrome', 'navigate']]);
  assert.equal(mcp[0].at, Date.parse('2026-12-09T10:00:00Z'));
  assert.deepEqual(cap.usageFromRecord('claude', JSON.parse(claudeCall('Bash', { command: 'ls' }))), []);
  assert.deepEqual(cap.usageFromRecord('claude', { type: 'user', message: { content: 'mcp__a__b' } }), []);
});

test('Codex: one call written twice (function_call and item event) counts once', () => {
  withHome((home) => {
    const file = path.join(home, 'rollout.jsonl');
    const ts = '2026-12-09T11:00:00Z';
    fs.writeFileSync(file,
      line({ timestamp: ts, type: 'response_item', payload: { type: 'function_call', name: 'mcp__node_repl__eval', arguments: '{}' } }) +
      line({ timestamp: ts, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', server: 'node_repl', tool: 'eval' } } }) +
      line({ timestamp: ts, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', server: 'node_repl', tool: 'run' } } }));
    const res = new cap.UsageScanner().scan('a1', 'codex', file);
    assert.equal(res.complete, true);
    assert.equal(res.tallies.length, 1);
    assert.equal(cap.usesOf(res.tallies[0]), 2);
    assert.deepEqual(res.tallies[0].tools, ['eval', 'run']);
  });
});

test('the scan is incremental: a second look reads only what was appended', () => {
  withHome((home) => {
    const file = path.join(home, 's.jsonl');
    fs.writeFileSync(file, claudeCall('Skill', { skill: 'ship' }) + claudeCall('mcp__auggie__codebase-retrieval', {}));
    const scanner = new cap.UsageScanner();
    let res = scanner.scan('a1', 'claude', file);
    const uses = (r, name) => cap.usesOf(r.tallies.find((t) => t.name === name) ?? { by: { call: 0, item: 0, end: 0 } });
    assert.equal(uses(res, 'ship'), 1);
    assert.equal(uses(res, 'auggie'), 1);
    // Nothing new: the same counts, not doubled.
    res = scanner.scan('a1', 'claude', file);
    assert.equal(uses(res, 'ship'), 1);
    fs.appendFileSync(file, claudeCall('Skill', { skill: 'ship' }, '2026-12-09T12:00:00Z'));
    res = scanner.scan('a1', 'claude', file);
    assert.equal(uses(res, 'ship'), 2);
    assert.equal(res.tallies.find((t) => t.name === 'ship').lastUsed, Date.parse('2026-12-09T12:00:00Z'));
    // A line still being written is not counted until it ends.
    fs.appendFileSync(file, claudeCall('Skill', { skill: 'ship' }).trimEnd());
    res = scanner.scan('a1', 'claude', file);
    assert.equal(uses(res, 'ship'), 2);
    fs.appendFileSync(file, '\n');
    res = scanner.scan('a1', 'claude', file);
    assert.equal(uses(res, 'ship'), 3);
    // Replaced by a shorter file: counted again from the start.
    fs.writeFileSync(file, claudeCall('Skill', { skill: 'other' }));
    res = scanner.scan('a1', 'claude', file);
    assert.equal(uses(res, 'ship'), 0);
    assert.equal(uses(res, 'other'), 1);
  });
});

test('the scan is capped: a long transcript is read from its recent part, a bit per look', () => {
  withHome((home) => {
    const file = path.join(home, 'long.jsonl');
    let body = '';
    for (let i = 0; i < 200; i++) body += claudeCall('Skill', { skill: 'ship' });
    fs.writeFileSync(file, body);
    const size = fs.statSync(file).size;
    // The window is half the file: the older half is never counted.
    const windowed = new cap.UsageScanner({ window: Math.floor(size / 2) }).scan('a1', 'claude', file);
    assert.equal(windowed.fromStart, false);
    assert.equal(windowed.complete, true);
    const n = cap.usesOf(windowed.tallies[0]);
    assert.ok(n > 90 && n < 110, `about half counted, got ${n}`);
    // A small cap per look: not complete at first, complete after more looks, never double counted.
    const scanner = new cap.UsageScanner({ cap: 4096, step: 4096 });
    let res = scanner.scan('a1', 'claude', file);
    assert.equal(res.complete, false);
    for (let i = 0; i < 1000 && !res.complete; i++) res = scanner.scan('a1', 'claude', file);
    assert.equal(res.complete, true);
    assert.equal(cap.usesOf(res.tallies[0]), 200);
  });
});

test('~/.claude.json: user scope, and this folder only under either slash form', () => {
  const cwd = process.platform === 'win32' ? 'C:\\Work\\Proj' : '/work/proj';
  const otherForm = process.platform === 'win32' ? 'c:/work/proj' : '/work/proj/';
  const json = {
    mcpServers: { auggie: { type: 'stdio', command: 'auggie', args: ['--mcp'] }, web: { type: 'http', url: 'https://bridge.example.com/mcp' } },
    projects: {
      [otherForm]: { mcpServers: { db: { command: 'dbhub' } }, enabledMcpjsonServers: ['shared'], disabledMcpjsonServers: ['bad'] },
      '/elsewhere': { mcpServers: { nope: { command: 'x' } } }
    }
  };
  const r = cap.claudeJsonServers(json, cwd);
  assert.deepEqual(r.rows.map((x) => [x.source, x.name, x.transport, x.command ?? x.host]), [
    ['user', 'auggie', 'stdio', 'auggie'],
    ['user', 'web', 'http', 'bridge.example.com'],
    ['local', 'db', 'stdio', 'dbhub']
  ]);
  assert.deepEqual([...r.approved], ['shared']);
  assert.deepEqual([...r.denied], ['bad']);
});

test('Codex config.toml: tables and inline tables, enabled = false kept', () => {
  const toml = [
    'model = "gpt-5"',
    '[mcp_servers.node_repl]',
    'command = "node"',
    'args = ["repl.js", "--token", "tok-SECRET-1"]',
    '[mcp_servers.node_repl.env]',
    'API_KEY = "sk-SECRET-2"',
    '[mcp_servers."remote one"]',
    'url = "https://user:pw@mcp.example.org/path?key=SECRET3"',
    'bearer_token_env_var = "SECRET_NAME"',
    'enabled = false',
    '[mcp_servers]',
    'inline = { command = "uvx", args = ["x"], env = { K = "SECRET4" } }',
    'nested = { env = { command = "SECRET5" }, command = "real" }',
    '[profiles.x]',
    'command = "not-a-server"'
  ].join('\n');
  const rows = cap.parseCodexMcpToml(toml, 'codex-user');
  assert.deepEqual(rows.map((r) => [r.name, r.transport, r.command ?? r.host, r.enabled]), [
    ['node_repl', 'stdio', 'node', true],
    ['remote one', 'http', 'mcp.example.org', false],
    ['inline', 'stdio', 'uvx', true],
    ['nested', 'stdio', 'real', true]
  ]);
  const text = JSON.stringify(rows);
  for (const secret of ['SECRET', 'pw@', '--token', 'repl.js']) assert.ok(!text.includes(secret), `leaked ${secret}`);
});

test('a command written with its arguments keeps the program only', () => {
  assert.equal(cap.serverRow('w', { command: 'C:\\Program Files\\x\\tool.exe --key SECRET6' }, 'user').command, 'C:\\Program Files\\x\\tool.exe');
  assert.equal(cap.serverRow('q', { command: '"C:\\My Tools\\t.cmd" --key SECRET7' }, 'user').command, 'C:\\My Tools\\t.cmd');
  assert.equal(cap.serverRow('n', { command: 'npx -y pkg --key SECRET8' }, 'user').command, 'npx');
});

test('Codex: reading a skill\'s SKILL.md counts as using it', () => {
  const rec = { timestamp: '2026-12-09T11:00:00Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['cat', 'C:\\Users\\me\\.agents\\skills\\ship\\SKILL.md'] }) } };
  assert.deepEqual(cap.usageFromRecord('codex', rec).map((h) => [h.kind, h.name]), [['skill', 'ship']]);
  const item = { timestamp: '2026-12-09T11:00:00Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['bash', '-lc', 'sed -n 1,80p ~/.codex/skills/lint-it/SKILL.md'] } } };
  assert.deepEqual(cap.usageFromRecord('codex', item).map((h) => [h.kind, h.name, h.via]), [['skill', 'lint-it', 'item']]);
});

test('redaction: the IPC answer carries no env value, header, argument, URL path or token', () => {
  withHome((home) => {
    const cwd = path.join(home, 'proj');
    const agentDir = path.join(home, 'hive', 'agents', 'a1');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(path.join(cwd, '.claude', 'skills', 'lint-it'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.claude', 'skills', 'lint-it', 'SKILL.md'), '---\nname: lint-it\ndescription: Lints.\n---\n');
    fs.mkdirSync(path.join(home, '.claude', 'skills', 'ship'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'skills', 'ship', 'SKILL.md'), '---\nname: ship\ndescription: Ships.\n---\n');
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
      mcpServers: {
        keyed: { type: 'stdio', command: 'npx', args: ['-y', 'pkg', '--api-key', 'sk-ARG-SECRET'], env: { GITHUB_TOKEN: 'ghp_ENV_SECRET' } },
        oneString: { command: 'npx -y pkg --token TOKEN_IN_COMMAND' },
        remote: { type: 'http', url: 'https://bob:PASS_SECRET@api.example.com/v1/mcp?apikey=QUERY_SECRET', headers: { Authorization: 'Bearer HEADER_SECRET' } }
      },
      projects: { [cwd]: { mcpServers: { local1: { command: 'tool', env: { DB_URL: 'postgres://u:DBPASS_SECRET@h/db' } } } } },
      oauthAccount: { accessToken: 'OAUTH_SECRET' }
    }));
    fs.writeFileSync(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { shared: { command: 'node', args: ['s.js', 'PROJECT_ARG_SECRET'], env: { K: 'PROJECT_ENV_SECRET' } } } }));
    fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ mcpServers: { 'munder-time': { command: 'uvx', args: ['x'], env: { T: 'SETTINGS_SECRET' } } } }));
    const transcript = path.join(home, 't.jsonl');
    fs.writeFileSync(transcript, claudeCall('Skill', { skill: 'ship' }) + claudeCall('mcp__keyed__do', { token: 'CALL_ARG_SECRET' }) + claudeCall('mcp__munder-time__now', {}));

    const svc = new cap.CapabilityService({
      agent: (id) => (id === 'a1' ? { provider: 'claude', cwd } : null),
      agentDir: () => agentDir,
      config: () => ({ agentSkillsOff: { a1: ['lint-it'] }, agentMcp: { a1: { github: { enabled: true } } } }),
      transcript: () => ({ provider: 'claude', file: transcript }),
      codexHomeFor: () => null,
      bundledSkillsDir: () => null,
      home: () => home
    });
    const out = svc.get('a1');
    assert.equal(out.ok, true);
    const text = JSON.stringify(out);
    for (const secret of ['SECRET', 'sk-', 'ghp_', 'Bearer', 'PASS', 'apikey', '/v1/mcp', '--api-key', 'TOKEN_IN_COMMAND', 'postgres://']) {
      assert.ok(!text.includes(secret), `the answer holds ${secret}`);
    }

    const by = (source, name) => out.mcp.find((m) => m.source === source && m.name === name);
    assert.equal(by('user', 'keyed').command, 'npx');
    assert.equal(by('user', 'keyed').uses, 1);
    assert.equal(by('user', 'oneString').command, 'npx');
    assert.equal(by('user', 'remote').host, 'api.example.com');
    assert.equal(by('local', 'local1').command, 'tool');
    assert.equal(by('project', 'shared').approval, 'unset');
    assert.equal(by('project', 'shared').enabled, false);
    // App catalog: the per-agent row, the floor default, and what the agent was started with.
    assert.equal(by('app', 'munder-github').enabled, true);
    assert.equal(by('app', 'munder-github').ownRow, true);
    assert.equal(by('app', 'munder-github').active, false);
    assert.equal(by('app', 'munder-time').active, true);
    assert.equal(by('app', 'munder-time').uses, 1);

    // Skills: Claude's only, the one turned off marked, usage joined by name.
    assert.deepEqual(out.skills.map((s) => [s.name, s.scope, s.off, s.uses]), [['lint-it', 'project', true, 0], ['ship', 'user', false, 1]]);
    assert.equal(out.skillsToggle, true);
    assert.equal(out.mcpToggle, true);
    assert.deepEqual(out.used.map((u) => [u.kind, u.name, u.uses]).sort(), [['mcp', 'keyed', 1], ['mcp', 'munder-time', 1], ['skill', 'ship', 1]]);
    assert.equal(out.folder, 'proj');
    assert.ok(!text.includes(home), 'no full path of the machine leaves');
  });
});

test('a Codex agent gets its Codex servers and no switches; an unknown id gets nothing', () => {
  withHome((home) => {
    const codexHome = path.join(home, 'agent-codex');
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(path.join(codexHome, 'config.toml'), '[mcp_servers.node_repl]\ncommand = "node"\n[mcp_servers.node_repl.env]\nX = "ENV_SECRET"\n');
    const svc = new cap.CapabilityService({
      agent: (id) => (id === 'c1' ? { provider: 'codex', cwd: home } : null),
      agentDir: () => null,
      config: () => ({}),
      transcript: () => ({ reason: 'no-transcript' }),
      codexHomeFor: () => codexHome,
      bundledSkillsDir: () => null,
      home: () => home
    });
    const out = svc.get('c1');
    assert.equal(out.ok, true);
    assert.deepEqual(out.mcp.map((m) => [m.source, m.name, m.command]), [['codex-user', 'node_repl', 'node']]);
    assert.equal(out.mcpToggle, false);
    assert.equal(out.skillsToggle, false);
    assert.deepEqual(out.usage, { scanned: false, reason: 'no-transcript' });
    assert.ok(!JSON.stringify(out).includes('ENV_SECRET'));
    assert.deepEqual(svc.get('nobody'), { ok: false, reason: 'no-agent' });
    assert.deepEqual(svc.get('../x'), { ok: false, reason: 'no-agent' });
  });
});
