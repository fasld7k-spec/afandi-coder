'use strict';

// The `afandi` MCP server (src/shared/gatewayMcpScript.ts), run as a real child
// process under node over stdio, against a fake gateway on loopback: the MCP
// handshake, the seven tools, hidden from office agents, the closed office, the
// token in the header only, and ask-and-wait.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { GATEWAY_MCP_SCRIPT } = loadTs('src/shared/gatewayMcpScript.ts');

const CLOSED = 'المكتب مقفول (Afandi Coder is not running). Open the app and try again.';
const TOKEN = 'mcp-test-token-abcdefabcdefabcdefabcdef';

/** Children started in a test; its temp folder is removed only after they exit (Windows holds a child's cwd). */
const kids = new Set();

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-mcp-'));
  t.after(async () => {
    for (const child of [...kids]) {
      if (child.exitCode === null && child.signalCode === null) {
        const gone = new Promise((r) => child.once('exit', r));
        try { child.kill(); } catch { /* gone */ }
        await gone;
      }
      kids.delete(child);
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return dir;
}

/** Start the script; returns rpc(method, params) → result/error, notify(), and the child. */
function startMcp(t, dir, env = {}) {
  const script = path.join(dir, 'afandi-mcp.cjs');
  fs.writeFileSync(script, GATEWAY_MCP_SCRIPT.replace('__AFANDI_VERSION__', '9.9.9'));
  const cwd = path.join(dir, 'my-project');
  fs.mkdirSync(cwd, { recursive: true });
  const cleanEnv = { ...process.env };
  delete cleanEnv.AGENT_DIR;
  delete cleanEnv.MD_BROKER_TOKEN;
  const child = spawn(process.execPath, [script], { cwd, env: { ...cleanEnv, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  kids.add(child);
  let buf = '';
  const waiting = new Map();
  const seen = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      seen.push(msg);
      if (msg.id !== undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  let n = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    const id = ++n;
    waiting.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n');
  });
  const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n');
  return { rpc, notify, child, seen, cwd };
}

async function handshake(m, version = '2025-06-18') {
  const r = await m.rpc('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  m.notify('notifications/initialized');
  return r;
}

/** A fake gateway: records requests; answers by the handlers given. */
async function fakeGateway(t, handlers) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
      const key = `${req.method} ${req.url.split('?')[0]}`;
      const h = handlers[key] ?? Object.entries(handlers).find(([k]) => k.endsWith('*') && key.startsWith(k.slice(0, -1)))?.[1];
      const out = h ? h(req, body ? JSON.parse(body) : null) : { status: 404, body: { error: 'no route' } };
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { calls, port: server.address().port };
}

function writeDiscovery(dir, port, pid = process.pid) {
  const file = path.join(dir, 'gateway.json');
  fs.writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}`, token: TOKEN, pid, version: '9.9.9', startedAt: new Date().toISOString() }));
  return file;
}

const textOf = (r) => r.result.content.map((c) => c.text).join('\n');

test('initialize answers the client version', async (t) => {
  const dir = tmp(t);
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: path.join(dir, 'none.json') });
  const r = await handshake(m);
  assert.equal(r.result.protocolVersion, '2025-06-18');
  assert.equal(r.result.serverInfo.name, 'afandi');
  assert.equal(r.result.serverInfo.version, '9.9.9');
  assert.ok(r.result.capabilities.tools);
  assert.match(r.result.instructions, /office_team/);
});

test('unknown version gets the newest known', async (t) => {
  const dir = tmp(t);
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: path.join(dir, 'none.json') });
  const r = await handshake(m, '1999-01-01');
  assert.equal(r.result.protocolVersion, '2025-11-25');
});

test('tools/list has the seven tools', async (t) => {
  const dir = tmp(t);
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: path.join(dir, 'none.json') });
  await handshake(m);
  const r = await m.rpc('tools/list', {});
  const names = r.result.tools.map((x) => x.name);
  assert.deepEqual(names, ['office_team', 'office_ask', 'office_wait', 'office_result', 'office_reply', 'office_list', 'office_cancel']);
  for (const tool of r.result.tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.description.length > 10);
  }
  const ask = r.result.tools.find((x) => x.name === 'office_ask');
  assert.deepEqual(ask.inputSchema.required.sort(), ['request', 'to']);
});

test('office agents get no tools', async (t) => {
  for (const env of [{ AGENT_DIR: 'C:/hive/agents/jim' }, { MD_BROKER_TOKEN: 'x' }]) {
    const dir = tmp(t);
    const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: path.join(dir, 'none.json'), ...env });
    const init = await handshake(m);
    assert.match(init.result.instructions, /office/i);
    const r = await m.rpc('tools/list', {});
    assert.deepEqual(r.result.tools, []);
    const call = await m.rpc('tools/call', { name: 'office_team', arguments: {} });
    assert.equal(call.result.isError, true);
  }
});

test('closed office', async (t) => {
  const dir = tmp(t);
  // No file.
  let m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: path.join(dir, 'none.json') });
  await handshake(m);
  let r = await m.rpc('tools/call', { name: 'office_team', arguments: {} });
  assert.equal(r.result.isError, true);
  assert.equal(textOf(r), CLOSED);
  // A dead pid.
  const dead = writeDiscovery(dir, 1, 2 ** 30);
  m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: dead });
  await handshake(m);
  r = await m.rpc('tools/call', { name: 'office_team', arguments: {} });
  assert.equal(textOf(r), CLOSED);
  // A live pid, a closed port.
  const probe = http.createServer();
  await new Promise((res) => probe.listen(0, '127.0.0.1', res));
  const port = probe.address().port;
  await new Promise((res) => probe.close(res));
  const closed = writeDiscovery(dir, port);
  m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: closed });
  await handshake(m);
  r = await m.rpc('tools/call', { name: 'office_ask', arguments: { to: 'god', request: 'hi' } });
  assert.equal(r.result.isError, true);
  assert.equal(textOf(r), CLOSED);
});

test('token goes in the header, not the args', async (t) => {
  const dir = tmp(t);
  const gw = await fakeGateway(t, {
    'GET /gateway/team': () => ({ status: 200, body: { team: [{ id: 'god-1', name: 'Sayed', engine: 'claude', isManager: true, state: 'idle' }, { id: 'jim', name: 'Jim', engine: 'claude', isManager: false, state: 'working' }] } })
  });
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: writeDiscovery(dir, gw.port) });
  await handshake(m);
  const r = await m.rpc('tools/call', { name: 'office_team', arguments: {} });
  assert.notEqual(r.result.isError, true);
  assert.equal(gw.calls[0].headers['x-md-gateway-token'], TOKEN);
  assert.match(textOf(r), /Sayed/);
  assert.match(textOf(r), /Jim/);
  assert.equal(textOf(r).includes(TOKEN), false);
  assert.equal(JSON.stringify(m.seen).includes(TOKEN), false);
});

test('office_team shows asleep, paid and mail-only; the texts offer any employee any task', async (t) => {
  const dir = tmp(t);
  const gw = await fakeGateway(t, {
    'GET /gateway/team': () => ({ status: 200, body: { team: [
      { id: 'god-1', name: 'Sayed', engine: 'claude', isManager: true, state: 'idle', paid: false, edits: 'folder' },
      { id: 'opus-api', name: 'Opus API', engine: 'claude', isManager: false, state: 'asleep', paid: true, edits: 'folder' },
      { id: 'pam', name: 'Pam', engine: 'opencode', isManager: false, state: 'asleep', paid: 'unknown', edits: 'folder' },
      { id: 'kevin', name: 'Kevin', engine: 'codex', isManager: false, state: 'working', paid: false, edits: 'mail-only' }
    ] } })
  });
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: writeDiscovery(dir, gw.port) });
  const init = await handshake(m);
  assert.match(init.result.instructions, /any employee/);
  assert.match(init.result.instructions, /works directly in this session's folder/);
  const list = await m.rpc('tools/list', {});
  const ask = list.result.tools.find((x) => x.name === 'office_ask');
  assert.match(ask.description, /any employee/);
  assert.match(ask.description, /splitting across people/);
  const r = await m.rpc('tools/call', { name: 'office_team', arguments: {} });
  const text = textOf(r);
  assert.match(text, /Opus API \(id opus-api, claude\): asleep, paid API key/);
  assert.match(text, /Pam \(id pam, opencode\): asleep, may use a paid API key/);
  assert.match(text, /Kevin \(id kevin, codex\): working, mail-only/);
  assert.match(text, /Sayed \(id god, the manager, claude\): idle$/m);
});

test('office_ask waits for a reply', async (t) => {
  const dir = tmp(t);
  let polls = 0;
  const gw = await fakeGateway(t, {
    'POST /gateway/ask': () => ({ status: 200, body: { id: 'GW-ABCDEF', delivered: true, to: 'god' } }),
    'GET /gateway/ask/*': () => {
      polls++;
      return polls < 2
        ? { status: 200, body: { id: 'GW-ABCDEF', to: 'god', title: 'say PONG', status: 'sent', replies: [] } }
        : { status: 200, body: { id: 'GW-ABCDEF', to: 'god', title: 'say PONG', status: 'answered', replies: [{ from: 'god-1', act: 'done', subject: 'GW-ABCDEF: done', body: 'PONG', at: '2026-12-11T12:00:00.000Z' }] } };
    }
  });
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: writeDiscovery(dir, gw.port) });
  await handshake(m);
  const r = await m.rpc('tools/call', { name: 'office_ask', arguments: { to: 'god', request: 'say PONG', wait_seconds: 5 } });
  assert.notEqual(r.result.isError, true);
  const text = textOf(r);
  assert.match(text, /PONG/);
  assert.match(text, /answered/);
  assert.match(text, /GW-ABCDEF/);
  const post = gw.calls.find((c) => c.method === 'POST');
  assert.equal(post.body.to, 'god');
  assert.equal(post.body.text, 'say PONG');
  assert.equal(post.body.session, 'my-project');
  assert.equal(fs.realpathSync(post.body.cwd), fs.realpathSync(m.cwd));
  assert.ok(gw.calls.some((c) => c.method === 'GET' && /wait=/.test(c.url)));
});

test('gateway errors pass through', async (t) => {
  const dir = tmp(t);
  const gw = await fakeGateway(t, {
    'POST /gateway/ask': () => ({ status: 403, body: { error: 'The owner has Oscar 1:1 (held); ask someone else.' } })
  });
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: writeDiscovery(dir, gw.port) });
  await handshake(m);
  const r = await m.rpc('tools/call', { name: 'office_ask', arguments: { to: 'oscar', request: 'hi' } });
  assert.equal(r.result.isError, true);
  assert.match(textOf(r), /Oscar 1:1/);
});

test('other tools hit their routes', async (t) => {
  const dir = tmp(t);
  const rec = { id: 'GW-ABCDEF', to: 'jim', title: 't', status: 'question', replies: [{ from: 'jim', act: 'query', subject: 's', body: 'which file?', at: 'x' }] };
  const gw = await fakeGateway(t, {
    'GET /gateway/ask/*': () => ({ status: 200, body: rec }),
    'POST /gateway/ask/GW-ABCDEF/reply': () => ({ status: 200, body: { id: 'GW-ABCDEF', delivered: true, to: 'jim' } }),
    'POST /gateway/ask/GW-ABCDEF/cancel': () => ({ status: 200, body: { id: 'GW-ABCDEF', status: 'cancelled' } }),
    'GET /gateway/asks': () => ({ status: 200, body: { asks: [{ id: 'GW-ABCDEF', to: 'jim', title: 't', status: 'question', replyCount: 1 }] } })
  });
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: writeDiscovery(dir, gw.port) });
  await handshake(m);
  assert.match(textOf(await m.rpc('tools/call', { name: 'office_result', arguments: { id: 'GW-ABCDEF' } })), /which file\?/);
  assert.match(textOf(await m.rpc('tools/call', { name: 'office_reply', arguments: { id: 'GW-ABCDEF', text: 'src/a.ts' } })), /GW-ABCDEF/);
  assert.match(textOf(await m.rpc('tools/call', { name: 'office_cancel', arguments: { id: 'GW-ABCDEF' } })), /cancelled/);
  assert.match(textOf(await m.rpc('tools/call', { name: 'office_list', arguments: { limit: 3 } })), /GW-ABCDEF/);
  const reply = gw.calls.find((c) => c.url === '/gateway/ask/GW-ABCDEF/reply');
  assert.deepEqual(reply.body, { text: 'src/a.ts' });
  assert.ok(gw.calls.some((c) => c.url === '/gateway/asks?limit=3'));
  const bad = await m.rpc('tools/call', { name: 'office_result', arguments: { id: '../etc' } });
  assert.equal(bad.result.isError, true);
});

test('ping and unknown method', async (t) => {
  const dir = tmp(t);
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: path.join(dir, 'none.json') });
  await handshake(m);
  assert.deepEqual((await m.rpc('ping')).result, {});
  const r = await m.rpc('foo/bar', {});
  assert.equal(r.error.code, -32601);
  const before = m.seen.length;
  m.notify('notifications/cancelled', { requestId: 99 });
  await m.rpc('ping');
  assert.equal(m.seen.length, before + 1);
});

test('office_list shows replies that matched no request', async (t) => {
  const dir = tmp(t);
  const gw = await fakeGateway(t, {
    'GET /gateway/asks': () => ({ status: 200, body: { asks: [], unmatched: [{ from: 'jim', act: 'done', subject: 'Re: x', body: 'the lost answer', at: 'x' }] } })
  });
  const m = startMcp(t, dir, { AFANDI_GATEWAY_FILE: writeDiscovery(dir, gw.port) });
  await handshake(m);
  const text = textOf(await m.rpc('tools/call', { name: 'office_list', arguments: {} }));
  assert.match(text, /the lost answer/);
  assert.match(text, /matched no request/i);
});
