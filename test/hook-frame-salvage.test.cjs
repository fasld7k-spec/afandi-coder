'use strict';
// A hook signal bigger than the frame limit (an image or a PDF read carries the whole tool result, 310 to 330 KB)
// was refused outright, so the app never saw that tool finish and showed the employee "using view_image" for hours.
// Over http it is now read whole (tool result dropped); over the socket, and past the http cap, its head names it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const loadTs = require('./load-ts.cjs');

function makeServer(t) {
  let mod;
  try { mod = loadTs('src/core/hookServer.ts'); } catch (e) { t.skip(`hookServer does not load here: ${e.message}`); return null; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hookframe-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  const log = [];
  const events = [];
  const hive = {
    root: () => root,
    registry: () => ({ godId: 'god', agents: { god: { id: 'god', name: 'G', isGod: true }, pam: { id: 'pam', name: 'Pam' } } }),
    tasks: () => ({ tasks: [] }),
    appendLog: (e) => log.push(e),
    inboxPath: (id) => path.join(root, 'agents', id, 'inbox'),
    isGod: (id) => id === 'god',
    sockPath: () => null,
    sessionIdentity: () => null,
    recordSession: () => {},
    rosterContext: () => null,
    appendCostLedger: () => {},
  };
  const server = new mod.HookServer(hive, () => null, () => ({ notifications: false }), undefined, undefined, undefined,
    (agentId, event, _m, tool) => events.push({ agentId, event, tool }));
  return { mod, server, log, events };
}

const bigImageRead = (extra = {}) => JSON.stringify({
  session_id: 's1', transcript_path: 'C:/x.jsonl', cwd: 'C:/w', permission_mode: 'bypassPermissions',
  hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'C:/frames/a01.png' },
  tool_response: { type: 'image', file: { base64: 'A'.repeat(330 * 1024) } }, tool_use_id: 'toolu_1', ...extra,
});

test('the head of an oversized frame names its event, tool, session and agent', (t) => {
  const s = makeServer(t); if (!s) return;
  const head = bigImageRead({ agent_id: 'pam' }).slice(0, 64 * 1024);
  assert.deepEqual(s.mod.salvageHookHead(head), { hook_event_name: 'PostToolUse', tool_name: 'Read', session_id: 's1' });
  assert.equal(s.mod.salvageHookHead('{"hook_event_name":"Sto').hook_event_name, undefined, 'a cut value names nothing');
  assert.deepEqual(s.mod.salvageHookHead('{"tool_input":{"x":1}}'), {});
  // A shim adds the agent id last, after the tool result: the tail names it.
  assert.equal(s.mod.salvageHookHead(head, bigImageRead({ agent_id: 'pam' }).slice(-1024)).agent_id, 'pam');
});

test('http: a 330 KB image read reaches the app (tool result dropped), nothing is refused', async (t) => {
  const s = makeServer(t); if (!s) return;
  const ep = await s.server.startHttp();
  t.after(() => s.server.stopHttp());
  assert.ok(ep, 'the http listener binds');
  const body = bigImageRead();
  assert.ok(Buffer.byteLength(body) > 256 * 1024);
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: ep.port, path: '/hook/pam', method: 'POST',
      headers: { authorization: `Bearer ${ep.token}`, 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(body);
  });
  assert.equal(status, 200);
  assert.deepEqual(s.events.filter((e) => e.event === 'PostToolUse'), [{ agentId: 'pam', event: 'PostToolUse', tool: 'Read' }]);
  assert.ok(!s.log.some((e) => e.kind === 'hook-frame-rejected'), 'not refused');
});

test('socket: a frame over 256 KB is still handled from its head, and logged as salvaged', async (t) => {
  const s = makeServer(t); if (!s) return;
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\md-hookframe-${process.pid}-${Date.now()}` : path.join(os.tmpdir(), `md-hf-${process.pid}.sock`);
  const listener = net.createServer((conn) => s.server.serve(conn, 'test'));
  await new Promise((r) => listener.listen(pipe, r));
  t.after(() => listener.close());
  const reply = await new Promise((resolve, reject) => {
    let data = '';
    const c = net.createConnection(pipe, () => c.write(bigImageRead({ agent_id: 'pam' }) + '\n'));
    c.setEncoding('utf8');
    c.on('data', (d) => { data += d; });
    c.on('end', () => resolve(data));
    c.on('error', reject);
  });
  assert.doesNotThrow(() => JSON.parse(reply), 'a JSON reply, not a dropped connection');
  assert.deepEqual(s.events.filter((e) => e.event === 'PostToolUse'), [{ agentId: 'pam', event: 'PostToolUse', tool: 'Read' }]);
  const salvaged = s.log.find((e) => e.kind === 'hook-frame-salvaged');
  assert.ok(salvaged && salvaged.event === 'PostToolUse' && salvaged.agentId === 'pam' && salvaged.bytes > 256 * 1024);
  assert.ok(!s.log.some((e) => e.kind === 'hook-frame-rejected'));
});

test('socket: an oversized frame that names no event is still refused', async (t) => {
  const s = makeServer(t); if (!s) return;
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\md-hookframe2-${process.pid}-${Date.now()}` : path.join(os.tmpdir(), `md-hf2-${process.pid}.sock`);
  const listener = net.createServer((conn) => s.server.serve(conn, 'test'));
  await new Promise((r) => listener.listen(pipe, r));
  t.after(() => listener.close());
  await new Promise((resolve) => {
    const c = net.createConnection(pipe, () => c.write(JSON.stringify({ junk: 'B'.repeat(300 * 1024) }) + '\n'));
    c.on('close', resolve);
    c.on('error', () => {});
    c.resume();
  });
  assert.ok(s.log.some((e) => e.kind === 'hook-frame-rejected'));
  assert.deepEqual(s.events, []);
});
