'use strict';

// The office gateway's routes on the loopback broker (src/main/integrationBroker.ts):
// a token of their own (never a worker's), a Host check, the switch, the body cap,
// the long poll's clamp, and each path's method.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const loadTs = require('./load-ts.cjs');

const { IntegrationBroker } = loadTs('src/main/integrationBroker.ts');

const TOKEN = 'gw-test-token-0123456789abcdef0123456789abcdef';

function fakeGateway(over = {}) {
  const calls = [];
  const gw = {
    on: true,
    token: () => TOKEN,
    team: () => { calls.push(['team']); return { status: 200, body: { team: [] } }; },
    ask: (body) => { calls.push(['ask', body]); return { status: 200, body: { id: 'GW-AAAAAA', delivered: true, to: 'god' } }; },
    get: async (id, waitS) => { calls.push(['get', id, waitS]); return { status: 200, body: { id } }; },
    reply: (id, body) => { calls.push(['reply', id, body]); return { status: 200, body: { id } }; },
    cancel: (id) => { calls.push(['cancel', id]); return { status: 200, body: { id } }; },
    list: (limit) => { calls.push(['list', limit]); return { status: 200, body: { asks: [] } }; },
    ...over
  };
  return { calls, routes: { ...gw, on: () => gw.on }, gw };
}

async function startBroker(t, gateway) {
  const broker = new IntegrationBroker({
    getRecord: () => undefined,
    getSecret: () => undefined,
    limits: async () => ({ ok: true }),
    ...(gateway ? { gateway } : {})
  });
  const r = await broker.start(0);
  assert.ok(r.ok);
  t.after(() => broker.stop());
  return { broker, port: r.port };
}

function call(port, method, path, { token, host, body, raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined;
    const headers = { host: host ?? `127.0.0.1:${port}` };
    if (token) headers['x-md-gateway-token'] = token;
    if (data !== undefined) { headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, json, text, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

test('gateway routes need the gateway token', async (t) => {
  const { routes } = fakeGateway();
  const { broker, port } = await startBroker(t, routes);
  assert.equal((await call(port, 'GET', '/gateway/team')).status, 401);
  const worker = broker.grant('w', []);
  assert.equal((await call(port, 'GET', '/gateway/team', { token: worker })).status, 401);
  const ok = await call(port, 'GET', '/gateway/team', { token: TOKEN });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { team: [] });
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(ok.text.includes(TOKEN), false);
});

test('gateway token opens nothing else', async (t) => {
  const { routes } = fakeGateway();
  const { port } = await startBroker(t, routes);
  const limits = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/limits', headers: { authorization: `Bearer ${TOKEN}` } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(limits, 401);
  const i = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/i', headers: { 'x-md-broker-token': TOKEN } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(i, 401);
});

test('bad Host is refused', async (t) => {
  const { routes } = fakeGateway();
  const { port } = await startBroker(t, routes);
  const bad = await call(port, 'GET', '/gateway/team', { token: TOKEN, host: `evil.example:${port}` });
  assert.equal(bad.status, 403);
  assert.equal(bad.json.code, 'bad_host');
  assert.equal((await call(port, 'GET', '/gateway/team', { token: TOKEN, host: `localhost:${port}` })).status, 200);
});

test('gateway off', async (t) => {
  const { routes, gw } = fakeGateway();
  gw.on = false;
  const { port } = await startBroker(t, routes);
  const r = await call(port, 'GET', '/gateway/team', { token: TOKEN });
  assert.equal(r.status, 403);
  assert.equal(r.json.code, 'gateway_off');
});

test('no gateway dep', async (t) => {
  const { port } = await startBroker(t, null);
  assert.equal((await call(port, 'GET', '/gateway/team', { token: TOKEN })).status, 404);
});

test('body over 128 KB and bad JSON', async (t) => {
  const { routes, calls } = fakeGateway();
  const { port } = await startBroker(t, routes);
  const big = await call(port, 'POST', '/gateway/ask', { token: TOKEN, raw: JSON.stringify({ to: 'god', text: 'x'.repeat(130 * 1024) }) });
  assert.equal(big.status, 413);
  const bad = await call(port, 'POST', '/gateway/ask', { token: TOKEN, raw: '{nope' });
  assert.equal(bad.status, 400);
  assert.equal(calls.filter((c) => c[0] === 'ask').length, 0);
  const ok = await call(port, 'POST', '/gateway/ask', { token: TOKEN, body: { to: 'god', text: 'hi' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls.find((c) => c[0] === 'ask')[1], { to: 'god', text: 'hi' });
});

test('wait is clamped and ids are passed', async (t) => {
  const { routes, calls } = fakeGateway();
  const { port } = await startBroker(t, routes);
  await call(port, 'GET', '/gateway/ask/GW-AAAAAA?wait=999', { token: TOKEN });
  await call(port, 'GET', '/gateway/ask/GW-BBBBBB', { token: TOKEN });
  await call(port, 'POST', '/gateway/ask/GW-AAAAAA/reply', { token: TOKEN, body: { text: 'more' } });
  await call(port, 'POST', '/gateway/ask/GW-AAAAAA/cancel', { token: TOKEN, body: {} });
  await call(port, 'GET', '/gateway/asks?limit=7', { token: TOKEN });
  assert.deepEqual(calls.filter((c) => c[0] !== 'team'), [
    ['get', 'GW-AAAAAA', 120],
    ['get', 'GW-BBBBBB', 0],
    ['reply', 'GW-AAAAAA', { text: 'more' }],
    ['cancel', 'GW-AAAAAA'],
    ['list', 7]
  ]);
});

test('long poll wakes only its own request', async (t) => {
  const pending = new Map();
  const { routes } = fakeGateway({
    get: (id) => new Promise((resolve) => pending.set(id, () => resolve({ status: 200, body: { id } })))
  });
  const { port } = await startBroker(t, routes);
  const a = call(port, 'GET', '/gateway/ask/GW-AAAAAA?wait=60', { token: TOKEN });
  const b = call(port, 'GET', '/gateway/ask/GW-BBBBBB?wait=60', { token: TOKEN });
  let bDone = false;
  b.then(() => { bDone = true; });
  while (pending.size < 2) await new Promise((r) => setTimeout(r, 10));
  pending.get('GW-AAAAAA')();
  const ra = await a;
  assert.equal(ra.json.id, 'GW-AAAAAA');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(bDone, false);
  pending.get('GW-BBBBBB')();
  assert.equal((await b).json.id, 'GW-BBBBBB');
});

test('unknown gateway path and wrong method', async (t) => {
  const { routes } = fakeGateway();
  const { port } = await startBroker(t, routes);
  assert.equal((await call(port, 'GET', '/gateway/nope', { token: TOKEN })).status, 404);
  assert.equal((await call(port, 'GET', '/gateway/ask/not-an-id', { token: TOKEN })).status, 404);
  assert.equal((await call(port, 'POST', '/gateway/team', { token: TOKEN, body: {} })).status, 405);
  assert.equal((await call(port, 'GET', '/gateway/ask', { token: TOKEN })).status, 405);
  assert.equal((await call(port, 'DELETE', '/gateway/ask/GW-AAAAAA', { token: TOKEN })).status, 405);
});
