'use strict';

// The order line's log (src/main/ordersLog.ts): <hive>/orders.json, appended
// atomically, capped, and never throwing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const log = loadTs('src/main/ordersLog.ts');

function tempHive() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cth-orders-'));
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const NOW = new Date('2026-12-08T10:00:00.000Z');

test('no hive, no file, or a broken file reads as no orders', () => {
  assert.deepEqual(log.readOrders(null), []);
  assert.deepEqual(log.readOrders(undefined), []);
  const h = tempHive();
  try {
    assert.deepEqual(log.readOrders(h.dir), []);
    fs.writeFileSync(path.join(h.dir, 'orders.json'), '{ not json');
    assert.deepEqual(log.readOrders(h.dir), []);
    fs.writeFileSync(path.join(h.dir, 'orders.json'), JSON.stringify({ orders: 'nope' }));
    assert.deepEqual(log.readOrders(h.dir), []);
  } finally { h.done(); }
});

test('append writes the entry with an id and a time, and reads it back', () => {
  const h = tempHive();
  try {
    const res = log.appendOrder(h.dir, { text: 'review the build', target: { kind: 'god' }, intent: 'request', projectId: 'p1', messageId: 'm1' }, NOW);
    assert.equal(res.ok, true);
    assert.match(res.entry.id, /^o-/);
    assert.equal(res.entry.at, NOW.toISOString());
    const list = log.readOrders(h.dir);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], {
      id: res.entry.id,
      at: NOW.toISOString(),
      text: 'review the build',
      target: { kind: 'god' },
      intent: 'request',
      projectId: 'p1',
      messageId: 'm1'
    });
    const raw = JSON.parse(fs.readFileSync(path.join(h.dir, 'orders.json'), 'utf8'));
    assert.ok(Array.isArray(raw.orders), 'stored as { orders: [...] }');
    const leftovers = fs.readdirSync(h.dir).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'no temp file is left behind');
  } finally { h.done(); }
});

test('entries keep their order, oldest first; an agent target keeps its id', () => {
  const h = tempHive();
  try {
    log.appendOrder(h.dir, { text: 'one', target: { kind: 'god' }, intent: 'request' }, NOW);
    log.appendOrder(h.dir, { text: 'two', target: { kind: 'agent', id: 'a1' }, intent: 'query', taskIds: ['T-1', '', 5] }, NOW);
    const list = log.readOrders(h.dir);
    assert.deepEqual(list.map((o) => o.text), ['one', 'two']);
    assert.deepEqual(list[1].target, { kind: 'agent', id: 'a1' });
    assert.equal(list[1].intent, 'query');
    assert.deepEqual(list[1].taskIds, ['T-1']);
  } finally { h.done(); }
});

test('the file is capped at ORDERS_CAP, dropping the oldest', () => {
  const h = tempHive();
  try {
    const seed = [];
    for (let i = 0; i < log.ORDERS_CAP; i++) {
      seed.push({ id: `o-${i}`, at: NOW.toISOString(), text: `n${i}`, target: { kind: 'god' }, intent: 'request' });
    }
    fs.writeFileSync(path.join(h.dir, 'orders.json'), JSON.stringify({ orders: seed }));
    const res = log.appendOrder(h.dir, { text: 'newest', target: { kind: 'god' }, intent: 'inform' }, NOW);
    assert.equal(res.ok, true);
    const list = log.readOrders(h.dir);
    assert.equal(list.length, log.ORDERS_CAP);
    assert.equal(list[0].id, 'o-1', 'the oldest fell off');
    assert.equal(list[list.length - 1].text, 'newest');
  } finally { h.done(); }
});

test('invalid input is refused, not thrown', () => {
  const h = tempHive();
  try {
    for (const bad of [null, 'text', [], {}, { text: '', target: { kind: 'god' } }, { text: 'x' },
      { text: 'x', target: { kind: 'agent' } }, { text: 'x', target: { kind: 'robot' } }]) {
      const res = log.appendOrder(h.dir, bad, NOW);
      assert.equal(res.ok, false, JSON.stringify(bad));
    }
    assert.equal(log.appendOrder(null, { text: 'x', target: { kind: 'god' } }, NOW).ok, false);
    assert.equal(fs.existsSync(path.join(h.dir, 'orders.json')), false);
  } finally { h.done(); }
});

test('an unknown intent reads as request; long text is cut', () => {
  const h = tempHive();
  try {
    const long = 'x'.repeat(log.ORDER_TEXT_MAX + 50);
    const res = log.appendOrder(h.dir, { text: long, target: { kind: 'god' }, intent: 'shout' }, NOW);
    assert.equal(res.ok, true);
    assert.equal(res.entry.intent, 'request');
    assert.equal(res.entry.text.length, log.ORDER_TEXT_MAX);
  } finally { h.done(); }
});

test('the same id twice replaces, it does not duplicate', () => {
  const h = tempHive();
  try {
    log.appendOrder(h.dir, { id: 'o-same', text: 'first', target: { kind: 'god' }, intent: 'request' }, NOW);
    log.appendOrder(h.dir, { id: 'o-same', text: 'second', target: { kind: 'god' }, intent: 'request' }, NOW);
    const list = log.readOrders(h.dir);
    assert.equal(list.length, 1);
    assert.equal(list[0].text, 'second');
  } finally { h.done(); }
});

test('a missing hive folder is created; a write that cannot happen answers ok:false', () => {
  const h = tempHive();
  try {
    const nested = path.join(h.dir, 'deeper', 'hive');
    assert.equal(log.appendOrder(nested, { text: 'x', target: { kind: 'god' } }, NOW).ok, true);
    assert.equal(log.readOrders(nested).length, 1);
    // A FILE where the hive folder should be: mkdir and write both fail.
    const blocker = path.join(h.dir, 'blocker');
    fs.writeFileSync(blocker, 'not a folder');
    const res = log.appendOrder(blocker, { text: 'x', target: { kind: 'god' } }, NOW);
    assert.equal(res.ok, false);
    assert.equal(typeof res.error, 'string');
  } finally { h.done(); }
});

test('parseOrders accepts a bare array and drops bad entries', () => {
  const list = log.parseOrders([
    { id: 'a', at: NOW.toISOString(), text: 'ok', target: { kind: 'god' }, intent: 'inform' },
    { id: '', at: NOW.toISOString(), text: 'no id', target: { kind: 'god' } },
    'junk',
    { id: 'b', at: NOW.toISOString(), text: 'no target' }
  ]);
  assert.deepEqual(list.map((o) => o.id), ['a']);
});
