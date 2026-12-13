'use strict';

// The chat pane switch: unset follows the app language (on for Arabic), a set
// value persists and outlives a language switch, and broken storage is harmless.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { createChatPaneStore, CHAT_PANE_KEY } = loadTs('src/renderer/src/terminal/chatPaneStore.ts');

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); }
  };
}

test('with nothing stored it follows the language', () => {
  let rtl = true;
  const s = createChatPaneStore({ storage: () => memoryStorage(), languageRtl: () => rtl });
  assert.equal(s.isOn(), true);
  assert.equal(s.isFollowingLanguage(), true);
  rtl = false;
  assert.equal(s.isOn(), false);
});

test('a set value persists and outlives a language switch', () => {
  let rtl = true;
  const mem = memoryStorage();
  const s = createChatPaneStore({ storage: () => mem, languageRtl: () => rtl });
  s.set(false);
  assert.equal(mem.data.get(CHAT_PANE_KEY), '0');
  assert.equal(s.isOn(), false);
  rtl = false;
  s.set(true);
  assert.equal(s.isOn(), true);
  // A fresh store (an app restart) reads it back.
  const again = createChatPaneStore({ storage: () => mem, languageRtl: () => false });
  assert.equal(again.isOn(), true);
  assert.equal(again.isFollowingLanguage(), false);
  again.clear();
  assert.equal(mem.data.has(CHAT_PANE_KEY), false);
  assert.equal(again.isOn(), false);
});

test('storage that throws is handled', () => {
  const broken = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
    removeItem: () => { throw new Error('denied'); }
  };
  const s = createChatPaneStore({ storage: () => broken, languageRtl: () => true });
  assert.equal(s.isOn(), true);
  s.set(false);
  assert.equal(s.isOn(), false);
  s.clear();
  assert.equal(s.isOn(), true);
  const none = createChatPaneStore({ storage: () => { throw new Error('no window'); }, languageRtl: () => false });
  assert.equal(none.isOn(), false);
});

test('listeners hear a change, and a language change only while unset', () => {
  const s = createChatPaneStore({ storage: () => memoryStorage(), languageRtl: () => false });
  let calls = 0;
  const off = s.subscribe(() => { calls += 1; });
  s.languageChanged();
  assert.equal(calls, 1);
  s.set(true);
  assert.equal(calls, 2);
  s.languageChanged();
  assert.equal(calls, 2);
  off();
  s.set(false);
  assert.equal(calls, 2);
});

test('the app wiring reads the selected language, never the OS locale', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/terminal/chatPaneSetting.ts'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /navigator/);
  assert.match(code, /isRtlLanguage\(i18n\.language\)/);
  assert.match(code, /useSyncExternalStore/);
});
