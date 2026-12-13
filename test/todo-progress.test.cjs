'use strict';

// To-do progress on the hook event (plan 2026-12-09, phase 6): shared/todoProgress.ts
// counts a TodoWrite / update_plan list (counts only, never the text), and
// shared/hookEvents.ts lets exactly { done, total } cross to the renderer.

const test = require('node:test');
const assert = require('node:assert/strict');
const tp = require('./load-ts.cjs')('src/shared/todoProgress.ts');
const he = require('./load-ts.cjs')('src/shared/hookEvents.ts');

test('TodoWrite counts its completed items', () => {
  const input = { todos: [
    { content: 'a', status: 'completed', activeForm: 'A' },
    { content: 'b', status: 'in_progress', activeForm: 'B' },
    { content: 'c', status: 'pending', activeForm: 'C' },
    { content: 'd', status: 'completed', activeForm: 'D' }
  ] };
  assert.deepEqual(tp.todoCounts('TodoWrite', input), { done: 2, total: 4 });
});

test('Codex update_plan counts the same way', () => {
  const input = { explanation: 'x', plan: [{ step: 'a', status: 'completed' }, { step: 'b', status: 'in_progress' }] };
  assert.deepEqual(tp.todoCounts('update_plan', input), { done: 1, total: 2 });
});

test('anything else is no count; a cleared list is 0 of 0', () => {
  assert.equal(tp.todoCounts('Bash', { todos: [] }), null);
  assert.equal(tp.todoCounts(undefined, undefined), null);
  assert.equal(tp.todoCounts('TodoWrite', null), null);
  assert.equal(tp.todoCounts('TodoWrite', { todos: 'x' }), null);
  assert.equal(tp.todoCounts('update_plan', { todos: [] }), null);
  assert.equal(tp.todoCounts('constructor', {}), null);
  assert.deepEqual(tp.todoCounts('TodoWrite', { todos: [] }), { done: 0, total: 0 });
  assert.deepEqual(tp.todoCounts('TodoWrite', { todos: [null, 3, { status: 'completed' }] }), { done: 1, total: 1 });
});

test('the count carries no text', () => {
  const c = tp.todoCounts('TodoWrite', { todos: [{ content: 'secret plan', status: 'completed' }] });
  assert.deepEqual(Object.keys(c).sort(), ['done', 'total']);
  assert.ok(!JSON.stringify(c).includes('secret'));
});

test('the hook event lets a todo count cross, and nothing else under that name', () => {
  assert.equal(he.validateHookEvent({ event: 'PreToolUse', tool: 'TodoWrite', todo: { done: 1, total: 3 } }), true);
  assert.equal(he.validateHookEvent({ event: 'PreToolUse', todo: { done: 0, total: 0 } }), true);
  assert.equal(he.validateHookEvent({ event: 'PreToolUse' }), true);
  assert.equal(he.validateHookEvent({ event: 'PreToolUse', todo: { done: 4, total: 3 } }), false);
  assert.equal(he.validateHookEvent({ event: 'PreToolUse', todo: { done: -1, total: 3 } }), false);
  assert.equal(he.validateHookEvent({ event: 'PreToolUse', todo: { done: 1.5, total: 3 } }), false);
  assert.equal(he.validateHookEvent({ event: 'PreToolUse', todo: { done: 1, total: 3, items: ['x'] } }), false);
  assert.equal(he.validateHookEvent({ event: 'PreToolUse', todo: [1, 3] }), false);
  assert.equal(he.validateHookEvent({ event: 'PreToolUse', todo: null }), false);
});
