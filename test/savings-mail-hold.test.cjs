'use strict';

// Savings mode: the god's report mail waits until 20 s with no new mail (90 s at
// most) and goes as one turn; anything urgent releases the batch at once.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const H = loadTs('src/shared/savingsMailHold.ts');
const NOW = 1_000_000;
const report = (id) => ({ id, from: 'jim-1', act: 'report', subject: 'done', body: 'ok' });
const hold = (fresh, firstSeenAt, savingsMode = 'save') => H.godMailHold({ savingsMode, fresh, firstSeenAt, godId: 'god', now: NOW });

test('the numbers are the spec\'s', () => {
  assert.equal(H.GOD_MAIL_QUIET_MS, 20_000);
  assert.equal(H.GOD_MAIL_MAX_HOLD_MS, 90_000);
});

test('off sends at once, even a fresh report', () => {
  assert.equal(hold([report('a')], { a: NOW - 1000 }, 'off'), 'send');
});

test('a fresh report waits; 20 s of quiet sends it', () => {
  assert.equal(hold([report('a')], { a: NOW - 5000 }), 'hold');
  assert.equal(hold([report('a')], { a: NOW - 20_000 }), 'send');
});

test('reports that keep coming are sent once the oldest has waited 90 s', () => {
  const fresh = [report('a'), report('b'), report('c')];
  assert.equal(hold(fresh, { a: NOW - 90_000, b: NOW - 10_000, c: NOW - 1000 }), 'send');
  assert.equal(hold(fresh, { a: NOW - 80_000, b: NOW - 10_000, c: NOW - 1000 }), 'hold');
});

test('person mail, a request, a query, system mail or a STOP releases the whole batch', () => {
  const seen = { a: NOW - 1000, u: NOW - 1000 };
  for (const urgent of [
    { id: 'u', from: 'human', act: 'report', subject: 's', body: 'b' },
    { id: 'u', from: 'jim-1', act: 'request', subject: 's', body: 'b' },
    { id: 'u', from: 'jim-1', act: 'query', subject: 's', body: 'b' },
    { id: 'u', from: 'system', act: 'report', subject: 'limit', body: 'b' },
    { id: 'u', from: 'jim-1', act: 'report', subject: 'STOP', body: 'STOP' }
  ]) {
    assert.equal(hold([report('a'), urgent], seen), 'send', JSON.stringify(urgent));
  }
});

test('a quiet note that never wakes the god does not count toward the 90 s (review finding 2)', () => {
  const quiet = { id: 'q', from: 'jim-1', act: 'note', subject: '[status] standing by', body: 'standing by' };
  const H2 = loadTs('src/shared/hiveNudge.ts');
  assert.equal(H2.wakesReceiver(quiet, NOW), false, 'fixture is a quiet note');
  assert.equal(hold([quiet, report('a')], { q: NOW - 600_000, a: NOW - 5000 }), 'hold');
});

test('an id never seen before counts as seen now; nothing fresh sends', () => {
  assert.equal(hold([report('x')], {}), 'hold');
  assert.equal(hold([], {}), 'send');
});

test('the god\'s inbox poll asks godMailHold before it queues a wake', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'src/renderer/src/hooks/useHive.ts'), 'utf8');
  assert.match(src, /godMailHold\(\{/);
  assert.match(src, /savingsModeRef\.current = config\?\.savingsMode/);
});
