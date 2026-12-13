'use strict';
/** The manager's control channel (plan 2026-12-09, Phase 3): shared/controlRequest.ts. */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const cr = loadTs('src/shared/controlRequest.ts');

const facts = (o = {}) => ({ isGod: false, known: true, sleeping: false, temp: false, live: true, ...o });

test('parse: the agent from "agent" or the file name; action checked; steer needs text', () => {
  assert.deepEqual(cr.parseControlRequest({ action: 'Halt', reason: ' looping\n on tests ' }, 'pam.json'),
    { ok: true, agent: 'pam', action: 'halt', reason: 'looping on tests', text: '' });
  assert.equal(cr.parseControlRequest({ agent: 'jim', action: 'restart' }, 'x.json').agent, 'jim');
  assert.equal(cr.parseControlRequest([], 'pam.json').ok, false);
  assert.equal(cr.parseControlRequest({ action: 'kill' }, 'pam.json').ok, false);
  assert.equal(cr.parseControlRequest({ action: 'halt' }, '../etc.json').ok, false);
  assert.match(cr.parseControlRequest({ action: 'steer' }, 'pam.json').error, /"text"/);
  const steer = cr.parseControlRequest({ action: 'steer', text: 'x'.repeat(cr.STEER_MAX_CHARS + 50) }, 'pam.json');
  assert.equal(steer.ok, true);
  assert.equal(steer.text.length, cr.STEER_MAX_CHARS);
});

test('refusal: never the manager, unknown, archived or sleeping agents', () => {
  const c = new cr.ControlRequests(() => 0);
  assert.match(c.refusal('god', 'halt', facts({ isGod: true })), /yourself/);
  assert.match(c.refusal('x', 'halt', facts({ known: false })), /No agent/);
  assert.match(c.refusal('x', 'steer', facts({ sleeping: true })), /sleeping/);
  assert.equal(c.refusal('pam', 'pause', facts()), null);
});

test('refusal: halt, pause, resume and steer need a live terminal; restart does not', () => {
  const c = new cr.ControlRequests(() => 0);
  for (const a of ['halt', 'pause', 'resume', 'steer']) assert.match(c.refusal('pam', a, facts({ live: false })), /restart it instead/);
  assert.equal(c.refusal('pam', 'restart', facts({ live: false })), null);
});

test('restart: never a temp, at most once per agent in 10 minutes', () => {
  const clock = { now: 1_000 };
  const c = new cr.ControlRequests(() => clock.now);
  assert.match(c.refusal('worker-a', 'restart', facts({ temp: true })), /temp/);
  assert.equal(c.refusal('pam', 'restart', facts()), null);
  c.accept('pam', 'restart');
  clock.now += cr.RESTART_GAP_MS - 1;
  assert.match(c.refusal('pam', 'restart', facts()), /10 minutes/);
  // Other actions are not rate limited, nor are other agents.
  assert.equal(c.refusal('pam', 'steer', facts()), null);
  assert.equal(c.refusal('jim', 'restart', facts()), null);
  clock.now += 1;
  assert.equal(c.refusal('pam', 'restart', facts()), null);
});
