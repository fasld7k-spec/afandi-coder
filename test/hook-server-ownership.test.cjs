'use strict';

// The hook server's "is this path still ours?" check (src/core/hookServer.ts).
// On 9 Dec 2026 the real app's main loop stalled past the probe's 750 ms timeout;
// the probe read that as "a stranger took the pipe", abandoned our own listener
// still holding the name, and every re-bind failed EADDRINUSE until a restart.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { HookServer } = loadTs('src/core/hookServer.ts');

function sockFor(t) {
  if (process.platform === 'win32') return `\\\\.\\pipe\\md-hook-test-${process.pid}-${randomUUID().slice(0, 8)}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'h.sock');
}

/** A started server on its own path, its log, and a counter of probes. */
async function started(t) {
  const sock = sockFor(t);
  const log = [];
  const hs = new HookServer({ appendLog: (e) => log.push(e), root: () => path.dirname(sock), sockPath: () => sock }, () => null, () => ({}));
  t.after(() => hs.stop());
  const h = await hs.ensureListening();
  assert.equal(h.listening, true, `bound at ${sock}`);
  // POSIX skips the probe while the socket file is unchanged; force the probe like Windows.
  hs.mark = null;
  let probes = 0;
  const real = hs.probeDetail.bind(hs);
  hs.probeDetail = (...a) => { probes += 1; return real(...a); };
  return { hs, log, sock, probes: () => probes };
}

const lost = (log) => log.filter((e) => e.kind === 'hooks' && e.state === 'lost');
const busyWait = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* stall the loop */ } };

test('a check that finds our own listener keeps it', async (t) => {
  const { hs, log } = await started(t);
  const h = await hs.ensureListening();
  assert.equal(h.listening, true);
  assert.equal(h.orphans, 0);
  assert.deepEqual(lost(log), []);
});

test('a main-loop stall longer than the probe timeout is not a stranger', async (t) => {
  const { hs, log } = await started(t);
  const p = hs.ensureListening(); // the probe and its 750 ms timer start here
  busyWait(1000); // our own listener cannot answer while the loop is blocked
  const h = await p;
  assert.equal(h.listening, true, 'the listener is kept');
  assert.equal(h.orphans, 0, 'nothing abandoned');
  assert.equal(h.lastError, null);
  assert.deepEqual(lost(log), [], 'no "lost" line');
  // And it still answers afterwards.
  const again = await hs.ensureListening();
  assert.equal(again.listening, true);
});

test('no answer within a tiny timeout keeps the listener', async (t) => {
  const { hs, log } = await started(t);
  hs.probeTimeoutMs = 1;
  const h = await hs.ensureListening();
  assert.equal(h.listening, true);
  assert.equal(h.orphans, 0);
  assert.deepEqual(lost(log), []);
});

test('checks that run at the same moment share one probe', async (t) => {
  const { hs, log, probes } = await started(t);
  const all = await Promise.all([hs.ensureListening(), hs.ensureListening(), hs.ensureListening()]);
  assert.equal(probes(), 1);
  for (const h of all) assert.equal(h.listening, true);
  assert.deepEqual(lost(log), []);
});

test('a listener of ours that was abandoned is taken back, not fought with', async (t) => {
  const { hs, log } = await started(t);
  hs.detach(true); // the old wrong path: our own listener set aside, still holding the name
  assert.equal(hs.health().orphans, 1);
  assert.equal(hs.health().listening, false);
  const h = await hs.ensureListening();
  assert.equal(h.listening, true, 'listening again');
  assert.equal(h.orphans, 0, 'the orphan was adopted');
  assert.equal(h.lastError, null);
  const up = log.filter((e) => e.kind === 'hooks' && e.state === 'listening');
  assert.equal(up.at(-1).adopted, true);
  assert.equal(log.filter((e) => e.state === 'bind-failed').length, 0);
  // It still answers as us.
  hs.mark = null;
  assert.equal((await hs.ensureListening()).listening, true);
  assert.deepEqual(lost(log), []);
});
