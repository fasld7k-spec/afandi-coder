'use strict';

// The office gateway's discovery file (src/main/gatewayDiscovery.ts): where it is,
// that it is written whole, that a live owner's file is left alone, and that only
// the app that wrote it removes it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { discoveryPath, writeDiscovery, removeDiscovery, pidAlive } = loadTs('src/main/gatewayDiscovery.ts');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gw-disc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const info = (pid) => ({ url: 'http://127.0.0.1:1234', token: 'tok', pid, version: '1.0.0', startedAt: '2026-12-11T12:00:00.000Z' });

test('path', () => {
  assert.equal(discoveryPath({ AFANDI_GATEWAY_FILE: 'X:/g.json' }, 'C:/Users/u', true), 'X:/g.json');
  assert.equal(discoveryPath({ AFANDI_GATEWAY_FILE: 'X:/g.json' }, 'C:/Users/u', false), 'X:/g.json');
  assert.equal(discoveryPath({}, 'C:/Users/u', true), path.join('C:/Users/u', '.config', 'afandi-coder', 'gateway.json'));
  assert.equal(discoveryPath({}, 'C:/Users/u', false), null);
  assert.equal(discoveryPath({ AFANDI_GATEWAY_FILE: '  ' }, 'C:/Users/u', false), null);
});

test('atomic write and content', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'sub', 'gateway.json');
  assert.equal(writeDiscovery(file, info(process.pid), () => false), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), info(process.pid));
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')), []);
  // Rewritten by the same process (a broker restart on a new port).
  assert.equal(writeDiscovery(file, { ...info(process.pid), url: 'http://127.0.0.1:9999' }, () => true), true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).url, 'http://127.0.0.1:9999');
});

test("a live owner's file is left alone", (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'gateway.json');
  fs.writeFileSync(file, JSON.stringify(info(4242)));
  assert.equal(writeDiscovery(file, info(process.pid), (pid) => pid === 4242), false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, 4242);
  assert.equal(writeDiscovery(file, info(process.pid), () => false), true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
});

test('a corrupt file is replaced', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'gateway.json');
  fs.writeFileSync(file, '{bad');
  assert.equal(writeDiscovery(file, info(process.pid), () => true), true);
});

test('remove only own', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'gateway.json');
  fs.writeFileSync(file, JSON.stringify(info(2)));
  removeDiscovery(file, 1);
  assert.equal(fs.existsSync(file), true);
  fs.writeFileSync(file, JSON.stringify(info(1)));
  removeDiscovery(file, 1);
  assert.equal(fs.existsSync(file), false);
  removeDiscovery(file, 1);
});

test('pidAlive', () => {
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(0), false);
  assert.equal(pidAlive(2 ** 30), false);
});

test('a reused pid whose port is dead is replaced', async (t) => {
  const { publishDiscovery } = loadTs('src/main/gatewayDiscovery.ts');
  const http = require('node:http');
  const dir = tmp(t);
  const file = path.join(dir, 'gateway.json');
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const deadPort = probe.address().port;
  await new Promise((r) => probe.close(r));
  fs.writeFileSync(file, JSON.stringify({ ...info(4242), url: `http://127.0.0.1:${deadPort}` }));
  assert.equal(await publishDiscovery(file, info(process.pid), () => true), true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
});

test('a live owner that is serving is kept', async (t) => {
  const { publishDiscovery, ownerServing } = loadTs('src/main/gatewayDiscovery.ts');
  const http = require('node:http');
  const dir = tmp(t);
  const file = path.join(dir, 'gateway.json');
  const server = http.createServer((req, res) => { res.writeHead(401); res.end('{}'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await ownerServing(url, 2000), true);
  fs.writeFileSync(file, JSON.stringify({ ...info(4242), url }));
  assert.equal(await publishDiscovery(file, info(process.pid), () => true), false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, 4242);
  assert.equal(await ownerServing('not a url', 500), false);
});
