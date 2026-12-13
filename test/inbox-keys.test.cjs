'use strict';

// The inbox's keyboard triage (src/renderer/src/inbox/inboxKeys.ts):
// J/K, Enter/Space, 1-9, Ctrl+Enter, A/X/R/E/S/P, the snooze menu, and the
// rule that text fields and terminals keep their keys.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const keys = loadTs('src/renderer/src/inbox/inboxKeys.ts');
const { inboxKeyAction, digitOf, letterOf, tomorrowAt9, SNOOZE_CHOICES } = keys;

const idle = { typing: null };
const open = { typing: null, expanded: true };
const k = (key, extra) => ({ key, ...(extra || {}) });

test('J and K move, also by the physical key on the Arabic layout', () => {
  assert.deepEqual(inboxKeyAction(k('j', { code: 'KeyJ' }), idle), { type: 'move', delta: 1 });
  assert.deepEqual(inboxKeyAction(k('k', { code: 'KeyK' }), idle), { type: 'move', delta: -1 });
  // Arabic layout: the J key types 'ت', the K key types 'ن'.
  assert.deepEqual(inboxKeyAction(k('ت', { code: 'KeyJ' }), idle), { type: 'move', delta: 1 });
  assert.deepEqual(inboxKeyAction(k('ن', { code: 'KeyK' }), idle), { type: 'move', delta: -1 });
  assert.deepEqual(inboxKeyAction(k('ArrowDown'), idle), { type: 'move', delta: 1 });
  assert.deepEqual(inboxKeyAction(k('ArrowUp'), idle), { type: 'move', delta: -1 });
});

test('Enter and Space open the row', () => {
  assert.deepEqual(inboxKeyAction(k('Enter'), idle), { type: 'toggle' });
  assert.deepEqual(inboxKeyAction(k(' ', { code: 'Space' }), idle), { type: 'toggle' });
});

test("Enter and Space on another control are that control's", () => {
  const ctl = { typing: null, onControl: true };
  assert.equal(inboxKeyAction(k('Enter'), ctl), null);
  assert.equal(inboxKeyAction(k(' ', { code: 'Space' }), ctl), null);
  // The triage letters still work there.
  assert.equal(inboxKeyAction(k('j', { code: 'KeyJ' }), ctl).type, 'move');
});

test('the letters', () => {
  const want = { a: 'approve', x: 'reject', r: 'reply', e: 'archive', s: 'snoozeMenu', p: 'pin' };
  for (const [letter, type] of Object.entries(want)) {
    assert.equal(inboxKeyAction(k(letter, { code: `Key${letter.toUpperCase()}` }), idle).type, type, letter);
  }
  // Without a code (a synthetic event): the key itself.
  assert.equal(inboxKeyAction(k('e'), idle).type, 'archive');
  // Unknown letters are not the inbox's.
  assert.equal(inboxKeyAction(k('q', { code: 'KeyQ' }), idle), null);
});

test('digits pick a choice only on an open row', () => {
  assert.deepEqual(inboxKeyAction(k('1', { code: 'Digit1' }), open), { type: 'pick', index: 0 });
  assert.deepEqual(inboxKeyAction(k('9', { code: 'Digit9' }), open), { type: 'pick', index: 8 });
  assert.equal(inboxKeyAction(k('3', { code: 'Digit3' }), idle), null);
  // Arabic-Indic digit without a code.
  assert.deepEqual(inboxKeyAction(k('٣'), open), { type: 'pick', index: 2 });
});

test('Ctrl+Enter sends, also from the note box', () => {
  assert.deepEqual(inboxKeyAction(k('Enter', { ctrlKey: true }), idle), { type: 'send' });
  assert.deepEqual(inboxKeyAction(k('Enter', { metaKey: true }), { typing: 'field' }), { type: 'send' });
});

test('text fields keep their keys, terminals keep all of them', () => {
  const field = { typing: 'field', expanded: true };
  assert.equal(inboxKeyAction(k('j', { code: 'KeyJ' }), field), null);
  assert.equal(inboxKeyAction(k('1', { code: 'Digit1' }), field), null);
  assert.equal(inboxKeyAction(k('Enter'), field), null);
  assert.deepEqual(inboxKeyAction(k('Escape'), field), { type: 'close' });
  const term = { typing: 'xterm' };
  assert.equal(inboxKeyAction(k('Enter', { ctrlKey: true }), term), null);
  assert.equal(inboxKeyAction(k('Escape'), term), null);
  assert.equal(inboxKeyAction(k('j', { code: 'KeyJ' }), term), null);
});

test('modifiers and IME composition are not the inbox\'s', () => {
  assert.equal(inboxKeyAction(k('j', { code: 'KeyJ', ctrlKey: true }), idle), null);
  assert.equal(inboxKeyAction(k('e', { code: 'KeyE', altKey: true }), idle), null);
  assert.equal(inboxKeyAction(k('E', { code: 'KeyE', shiftKey: true }), idle), null);
  assert.equal(inboxKeyAction(k('Enter', { isComposing: true }), idle), null);
});

test('the snooze menu: digits pick 1 hour, agent idle, task done, tomorrow', () => {
  const menu = { typing: null, snoozeMenuOpen: true, expanded: true };
  assert.deepEqual(SNOOZE_CHOICES, ['hour', 'agentIdle', 'taskDone', 'tomorrow']);
  assert.deepEqual(inboxKeyAction(k('1', { code: 'Digit1' }), menu), { type: 'snooze', choice: 'hour' });
  assert.deepEqual(inboxKeyAction(k('2', { code: 'Digit2' }), menu), { type: 'snooze', choice: 'agentIdle' });
  assert.deepEqual(inboxKeyAction(k('3', { code: 'Digit3' }), menu), { type: 'snooze', choice: 'taskDone' });
  assert.deepEqual(inboxKeyAction(k('4', { code: 'Digit4' }), menu), { type: 'snooze', choice: 'tomorrow' });
  assert.equal(inboxKeyAction(k('5', { code: 'Digit5' }), menu), null);
  assert.deepEqual(inboxKeyAction(k('Escape'), menu), { type: 'close' });
  assert.deepEqual(inboxKeyAction(k('s', { code: 'KeyS' }), menu), { type: 'snoozeMenu' });
  // Other keys do nothing while the menu is open.
  assert.equal(inboxKeyAction(k('j', { code: 'KeyJ' }), menu), null);
});

test('digitOf and letterOf', () => {
  assert.equal(digitOf(k('x', { code: 'Numpad7' })), 7);
  assert.equal(digitOf(k('۵')), 5);
  assert.equal(digitOf(k('0', { code: 'Digit0' })), null);
  assert.equal(letterOf(k('ش', { code: 'KeyA' })), 'a');
  assert.equal(letterOf(k('ش')), null);
});

test('tomorrow 9:00 is the next day at nine, local time', () => {
  const now = new Date(2026, 11, 8, 22, 30).getTime();
  const t = new Date(tomorrowAt9(now));
  assert.equal(t.getDate(), 9);
  assert.equal(t.getHours(), 9);
  assert.equal(t.getMinutes(), 0);
});
