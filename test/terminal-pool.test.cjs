'use strict';

// The terminal pool's contract (src/renderer/src/components/terminalPool.ts),
// pinned before the Mission Control redesign touches the views that use it
// (blueprint 7, phase 2: "tests for the terminal pool before any deletion").
//
//   - one live terminal per pty id, reused by every view (acquire is idempotent);
//   - it subscribes to the pty stream ONCE, at creation, and keeps filling while
//     no view shows it; output before the grid is known is held, then drawn;
//   - attach re-parents its host into a view and opens xterm on the first attach
//     only, taking a WebGL lease; detach drops the lease and unparents the host,
//     and is a no-op for a view that no longer holds it;
//   - one startup redraw per terminal, shared by pre-warming and attach;
//   - exit, reset and dispose: alive or not, re-armed in place, torn down for good.
//
// terminalPool.ts imports xterm, React and CSS, so load-ts cannot load it as is.
// This file carries a small loader of its own that hands it fakes for those
// (a fake Terminal, addons and DOM), and the real pure helpers beside it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

/* ---- fakes ----------------------------------------------------------------- */

class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.style = {};
    this.children = [];
    this.parentElement = null;
    this.listeners = [];
    const set = new Set();
    this.classList = { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c) };
    this.clientWidth = 800;
    this.clientHeight = 600;
  }
  get isConnected() { return !!this.parentElement; }
  addEventListener(type, fn, capture) { this.listeners.push({ type, fn, capture }); }
  removeEventListener(type, fn, capture) {
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  appendChild(child) {
    // The DOM moves a node that already has a parent.
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i < 0) throw new Error('removeChild: not a child');
    this.children.splice(i, 1);
    child.parentElement = null;
    return child;
  }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  querySelectorAll() { return []; }
}

const terminals = [];
class FakeTerminal {
  constructor(options) {
    this.options = { ...options };
    this.cols = 80;
    this.rows = 24;
    this.written = [];
    this.addons = [];
    this.openCount = 0;
    this.resetCount = 0;
    this.disposed = false;
    this.element = undefined;
    this.unicode = { activeVersion: '6' };
    this.buffer = { active: { viewportY: 0, baseY: 0, getLine: () => undefined } };
    this.parser = { registerOscHandler() {}, registerCsiHandler() {} };
    this.joiners = 0;
    terminals.push(this);
  }
  loadAddon(addon) { this.addons.push(addon); }
  registerLinkProvider() {}
  attachCustomKeyEventHandler() {}
  onData(cb) { this.dataCb = cb; }
  open(host) { this.openCount += 1; this.element = host; }
  write(data, cb) { this.written.push(data); if (cb) cb(); }
  writeln(data) { this.written.push(`${data}\r\n`); }
  reset() { this.resetCount += 1; }
  dispose() { this.disposed = true; }
  resize(cols, rows) { this.cols = cols; this.rows = rows; }
  refresh() {}
  paste(text) { this.written.push(`paste:${text}`); }
  hasSelection() { return false; }
  scrollToBottom() {}
  clearTextureAtlas() {}
  registerCharacterJoiner() { this.joiners += 1; return this.joiners; }
  deregisterCharacterJoiner() {}
}
class FakeFit { fit() {} }
class FakeUnicode11 {}
const webgls = [];
class FakeWebgl {
  constructor() { this.disposed = false; webgls.push(this); }
  onContextLoss(cb) { this.lost = cb; }
  dispose() { this.disposed = true; }
}

const arabic = { on: false };

/** The pty side: stream subscriptions by kind and id, and what the pool asked for. */
const pty = {
  subs: new Map(),
  redraws: [],
  writes: [],
  grid: new Map(),
  /** When set, listPtys waits on this promise (a grid nobody knows yet). */
  gate: null
};
function on(kind) {
  return (id, cb) => {
    const key = `${kind}:${id}`;
    pty.subs.set(key, cb);
    return () => { if (pty.subs.get(key) === cb) pty.subs.delete(key); };
  };
}
function emit(kind, id, payload) {
  const cb = pty.subs.get(`${kind}:${id}`);
  assert.ok(cb, `no ${kind} subscription for ${id}`);
  cb(payload);
}

const rafQueue = [];
function runFrames() {
  // Two frames: scheduleWebglRecovery asks for a frame inside a frame.
  for (let i = 0; i < 4 && rafQueue.length; i++) rafQueue.splice(0).forEach((f) => f());
}

global.window = {
  cth: {
    onPtyData: on('data'),
    onPtyExit: on('exit'),
    onPtyRelaunch: on('relaunch'),
    onPtyCliMissing: on('cliMissing'),
    onPtyCliSetup: on('cliSetup'),
    onPtyLogin: on('login'),
    sleepScreen: async () => null,
    cliMissingState: async () => null,
    cliSetupState: async () => null,
    listPtys: async () => {
      if (pty.gate) await pty.gate;
      return [...pty.grid.entries()].map(([id, g]) => ({ id, ...g }));
    },
    redrawPty: (id) => { pty.redraws.push(id); return Promise.resolve({ ok: true }); },
    writePty: (id, data) => { pty.writes.push([id, data]); },
    resizePty: () => {}
  }
};
global.document = { createElement: (tag) => new FakeEl(tag) };
global.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length; };

/* ---- a loader that hands terminalPool.ts its fakes ------------------------- */

const STUBS = {
  react: { __esModule: true, useEffect() {}, useState: (v) => [v, () => {}] },
  '@xterm/xterm': { Terminal: FakeTerminal },
  '@xterm/addon-fit': { FitAddon: FakeFit },
  '@xterm/addon-webgl': { WebglAddon: FakeWebgl },
  '@xterm/addon-unicode11': { Unicode11Addon: FakeUnicode11 },
  '@xterm/xterm/css/xterm.css': {},
  '@/i18n': { __esModule: true, default: { t: (k) => k }, isRtlLanguage: () => false },
  '@/terminal/arabicSetting': { isArabicTerminalEnabled: () => arabic.on },
  '@/terminal/arabicJoiner': { arabicJoinRanges: () => [] },
  '@/terminal/arabicSpacingFix': { attachArabicSpacingFix: () => () => {} },
  '@/ide/ownerOfPath': { ownerOfPath: () => null },
  '../ide/ideShortcutRules': { ideChordOpens: () => false, coveredAboveIde: () => false }
};
/** Not there in a test: the pool's lazy store import must fail quietly. */
const ABSENT = new Set(['@/store/store']);

const cache = new Map();
function resolveTs(fromDir, request) {
  let base;
  if (request.startsWith('@shared/')) base = path.join(root, 'src/shared', request.slice('@shared/'.length));
  else if (request.startsWith('@/')) base = path.join(root, 'src/renderer/src', request.slice(2));
  else if (request.startsWith('.')) base = path.resolve(fromDir, request);
  else return null;
  for (const c of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}
function loadFile(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true },
    fileName: filename
  });
  const mod = { exports: {} };
  cache.set(filename, mod);
  const localRequire = (request) => {
    if (Object.prototype.hasOwnProperty.call(STUBS, request)) return STUBS[request];
    if (ABSENT.has(request)) throw new Error(`${request} is not loaded in this test`);
    const resolved = resolveTs(path.dirname(filename), request);
    if (resolved) return loadFile(resolved);
    return require(request);
  };
  new Function('module', 'exports', 'require', '__filename', '__dirname', out.outputText)(
    mod, mod.exports, localRequire, filename, path.dirname(filename));
  return mod.exports;
}

const pool = loadFile(path.join(root, 'src/renderer/src/components/terminalPool.ts'));

const tick = () => new Promise((r) => setImmediate(r));
let seq = 0;
/** A fresh pty id whose grid is known, so pre-warming settles at once. */
function freshPty(grid = { cols: 100, rows: 30 }) {
  const id = `pty-${++seq}`;
  if (grid) pty.grid.set(id, grid);
  return id;
}

/* ---- the contract ---------------------------------------------------------- */

test('acquire: one terminal per pty id, reused; a new id gets its own', async () => {
  const id = freshPty();
  const before = terminals.length;
  const a = pool.acquireTerminal(id);
  const b = pool.acquireTerminal(id);
  assert.equal(a, b, 'the same entry for the same pty');
  assert.equal(terminals.length, before + 1, 'one xterm made');
  assert.equal(a.ptyId, id);
  assert.equal(a.opened, false, 'not opened until a view attaches it');
  assert.equal(a.exited, false);
  const other = pool.acquireTerminal(freshPty());
  assert.notEqual(other, a);
  await tick();
  pool.disposeTerminal(id);
  pool.disposeTerminal(other.ptyId);
});

test('acquire subscribes to the pty streams once, for the terminal\'s whole life', async () => {
  const id = freshPty();
  pool.acquireTerminal(id);
  const first = pty.subs.get(`data:${id}`);
  pool.acquireTerminal(id);
  assert.equal(pty.subs.get(`data:${id}`), first, 'a second acquire does not subscribe again');
  for (const kind of ['data', 'exit', 'relaunch', 'cliMissing', 'cliSetup', 'login']) {
    assert.ok(pty.subs.has(`${kind}:${id}`), kind);
  }
  await tick();
  pool.disposeTerminal(id);
});

test('pre-warm: an unopened terminal is sized to the process grid, asks for one redraw, and draws live output', async () => {
  const id = freshPty({ cols: 120, rows: 40 });
  const e = pool.acquireTerminal(id);
  await tick();
  assert.equal(e.term.cols, 120);
  assert.equal(e.term.rows, 40);
  assert.equal(e.gridSized, true);
  assert.equal(e.held, null, 'nothing held once the grid is known');
  assert.deepEqual(pty.redraws.filter((r) => r === id), [id]);
  const seen = [];
  e.onData = (chunk) => seen.push(chunk);
  emit('data', id, 'hello');
  assert.ok(e.term.written.includes('hello'), 'drawn while no view shows it');
  assert.deepEqual(seen, ['hello'], 'the current consumer hears it too');
  pool.disposeTerminal(id);
});

test('output before the grid is known is held, then drawn at the right size', async () => {
  const id = freshPty(null);
  let open;
  pty.gate = new Promise((r) => { open = r; });
  try {
    const e = pool.acquireTerminal(id);
    emit('data', id, 'early ');
    emit('data', id, 'bytes');
    assert.deepEqual(e.held, ['early ', 'bytes']);
    assert.equal(e.term.written.length, 0, 'not drawn at a guessed size');
    pty.grid.set(id, { cols: 90, rows: 20 });
    open();
    await tick();
    await tick();
    assert.equal(e.held, null);
    assert.equal(e.term.cols, 90);
    assert.deepEqual(e.term.written, ['early bytes']);
  } finally {
    pty.gate = null;
  }
  pool.disposeTerminal(id);
});

test('attach: re-parents the host, opens xterm once, takes a WebGL lease; one redraw in all', async () => {
  const id = freshPty();
  const e = pool.acquireTerminal(id);
  await tick();
  const view = new FakeEl('div');
  pool.attachTerminal(e, view);
  assert.equal(e.host.parentElement, view);
  assert.equal(e.opened, true);
  assert.equal(e.term.openCount, 1);
  assert.equal(e.term.element, e.host);
  assert.ok(e.webgl instanceof FakeWebgl, 'a WebGL lease while on screen');
  assert.ok(e.term.addons.includes(e.webgl));
  await tick();
  assert.equal(pty.redraws.filter((r) => r === id).length, 1, 'pre-warm and attach share one redraw');
  pool.disposeTerminal(id);
});

test('detach: drops the lease and unparents the host; the buffer and subscriptions stay', async () => {
  const id = freshPty();
  const e = pool.acquireTerminal(id);
  await tick();
  const view = new FakeEl('div');
  pool.attachTerminal(e, view);
  const lease = e.webgl;
  emit('data', id, 'kept');
  pool.detachTerminal(e, view);
  assert.equal(e.host.parentElement, null);
  assert.equal(view.children.length, 0);
  assert.equal(lease.disposed, true);
  assert.equal(e.webgl, undefined);
  assert.equal(e.needsRendererRepaint, true, 'the next attach repaints');
  assert.equal(e.term.disposed, false);
  assert.ok(pty.subs.has(`data:${id}`), 'still subscribed');
  emit('data', id, 'while hidden');
  assert.ok(e.term.written.includes('while hidden'));
  assert.equal(pool.terminalAlive(id), true);
  pool.disposeTerminal(id);
});

test('reuse: a second view takes the same terminal, never reopened; the old view\'s late detach is a no-op', async () => {
  const id = freshPty();
  const e = pool.acquireTerminal(id);
  await tick();
  const sidebar = new FakeEl('div');
  const fullscreen = new FakeEl('div');
  pool.attachTerminal(e, sidebar);
  // React can mount the new owner before the old one's cleanup runs.
  pool.attachTerminal(pool.acquireTerminal(id), fullscreen);
  assert.equal(e.host.parentElement, fullscreen);
  assert.equal(sidebar.children.length, 0);
  const lease = e.webgl;
  pool.detachTerminal(e, sidebar);
  assert.equal(e.host.parentElement, fullscreen, 'the late detach did not take it from the new owner');
  assert.equal(e.webgl, lease, 'nor its renderer');
  assert.equal(lease.disposed, false);
  assert.equal(e.term.openCount, 1, 'opened once, ever');
  pool.disposeTerminal(id);
});

test('re-attach after a detach: a fresh lease, and the repaint is scheduled and done', async () => {
  const id = freshPty();
  const e = pool.acquireTerminal(id);
  await tick();
  const a = new FakeEl('div');
  const b = new FakeEl('div');
  pool.attachTerminal(e, a);
  const firstLease = e.webgl;
  pool.detachTerminal(e, a);
  pool.attachTerminal(e, b);
  assert.ok(e.webgl && e.webgl !== firstLease, 'a new lease');
  assert.equal(e.term.openCount, 1);
  runFrames();
  assert.equal(e.needsRendererRepaint, false);
  pool.disposeTerminal(id);
});

test('Arabic mode keeps the DOM renderer: no WebGL lease, the bidi class on the host', async () => {
  arabic.on = true;
  try {
    const id = freshPty();
    const e = pool.acquireTerminal(id);
    await tick();
    pool.attachTerminal(e, new FakeEl('div'));
    assert.equal(e.webgl, undefined);
    assert.ok(e.arabic, 'Arabic rendering on');
    assert.ok(e.host.classList.contains('cth-bidi'));
    pool.disposeTerminal(id);
  } finally {
    arabic.on = false;
  }
});

test('exit: the terminal stops being alive and takes no paste; reset re-arms it in place', async () => {
  const id = freshPty();
  const e = pool.acquireTerminal(id);
  await tick();
  assert.equal(pool.terminalAlive(id), true);
  assert.equal(pool.pasteIntoTerminal(id, 'hi'), true);
  emit('exit', id, { exitCode: 1 });
  assert.equal(e.exited, true);
  assert.equal(pool.terminalAlive(id), false);
  assert.equal(pool.pasteIntoTerminal(id, 'hi'), false);
  pool.resetTerminal(id);
  assert.equal(pool.acquireTerminal(id), e, 'the same terminal, not a new one');
  assert.equal(pool.terminalAlive(id), true);
  assert.equal(e.term.resetCount, 1, 'a fresh session gets a clean grid');
  pool.resetTerminal(id, { preserveScrollback: true });
  assert.equal(e.term.resetCount, 1, 'a resume keeps the scrollback');
  assert.match(e.term.written[e.term.written.length - 1], /resuming existing session/);
  pool.disposeTerminal(id);
});

test('dispose: releases every subscription and the renderer, removes the host, forgets the id', async () => {
  const id = freshPty();
  const e = pool.acquireTerminal(id);
  await tick();
  const view = new FakeEl('div');
  pool.attachTerminal(e, view);
  const lease = e.webgl;
  pool.disposeTerminal(id);
  for (const kind of ['data', 'exit', 'relaunch', 'cliMissing', 'cliSetup', 'login']) {
    assert.ok(!pty.subs.has(`${kind}:${id}`), `${kind} released`);
  }
  assert.equal(e.host.listeners.filter((l) => ['mousedown', 'mouseup', 'mousemove'].includes(l.type)).length, 0);
  assert.equal(lease.disposed, true);
  assert.equal(e.term.disposed, true);
  assert.equal(e.host.parentElement, null);
  assert.equal(view.children.length, 0);
  assert.equal(pool.terminalAlive(id), false);
  assert.equal(pool.answerTerminalProbe({ ptyId: id, cols: 100, rows: 30 }).pooled, false);
  const again = pool.acquireTerminal(id);
  assert.notEqual(again, e, 'a later acquire builds a new terminal');
  await tick();
  pool.disposeTerminal(id);
  assert.doesNotThrow(() => pool.disposeTerminal(id), 'disposing twice is harmless');
  assert.doesNotThrow(() => pool.disposeTerminal('pty-never'), 'an unknown id is harmless');
});

test('a pty with no pooled terminal: safe for automation, nothing to read, not pooled', () => {
  assert.equal(pool.isTerminalAutomationSafe('pty-none'), true);
  assert.equal(pool.terminalScreenLines('pty-none'), null);
  assert.deepEqual(pool.answerTerminalProbe({ ptyId: 'pty-none', cols: 80, rows: 24 }), { lines: null, safe: true, pooled: false });
  assert.equal(pool.pasteIntoTerminal('pty-none', 'x'), false);
});
