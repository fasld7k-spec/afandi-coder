'use strict';

// What sits on a desk (src/renderer/src/scene/office/deskProps.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const dp = require('./load-ts.cjs')('src/renderer/src/scene/office/deskProps.ts');

test('the cup stack grows with tool calls, up to three', () => {
  assert.equal(dp.deskProps({ status: 'working', toolCalls: 0 }).cups, 0);
  assert.equal(dp.deskProps({ status: 'working', toolCalls: 39 }).cups, 0);
  assert.equal(dp.deskProps({ status: 'working', toolCalls: 40 }).cups, 1);
  assert.equal(dp.deskProps({ status: 'working', toolCalls: 150 }).cups, 2);
  assert.equal(dp.deskProps({ status: 'working', toolCalls: 400 }).cups, 3);
  assert.equal(dp.deskProps({ status: 'working', toolCalls: 5000 }).cups, 3);
  assert.equal(dp.deskProps({ status: 'working', toolCalls: Number.NaN }).cups, 0);
  assert.equal(dp.deskProps({ status: 'working' }).cups, 0);
});

test('a long idle tidies the cups away', () => {
  assert.equal(dp.deskProps({ status: 'idle', toolCalls: 500, idleMs: dp.TIDY_AFTER_MS - 1 }).cups, 3);
  assert.equal(dp.deskProps({ status: 'idle', toolCalls: 500, idleMs: dp.TIDY_AFTER_MS }).cups, 0);
});

test('sticky notes while blocked', () => {
  assert.equal(dp.deskProps({ status: 'blocked' }).notes, 2);
  assert.equal(dp.deskProps({ status: 'looping' }).notes, 1);
  assert.equal(dp.deskProps({ status: 'working' }).notes, 0);
});

test('a check card once a task is done, not while blocked', () => {
  assert.equal(dp.deskProps({ status: 'idle', doneTasks: 0 }).check, false);
  assert.equal(dp.deskProps({ status: 'idle', doneTasks: 1 }).check, true);
  assert.equal(dp.deskProps({ status: 'blocked', doneTasks: 3 }).check, false);
});

test('the key changes only with what is drawn', () => {
  const a = dp.deskPropsKey(dp.deskProps({ status: 'working', toolCalls: 41 }));
  const b = dp.deskPropsKey(dp.deskProps({ status: 'working', toolCalls: 120 }));
  const c = dp.deskPropsKey(dp.deskProps({ status: 'working', toolCalls: 151 }));
  assert.equal(a, b);
  assert.notEqual(b, c);
});
