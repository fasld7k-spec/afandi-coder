'use strict';

// The chat view's log on disk (src/main/chatLogStore.ts): one JSONL file per
// seat in <userData>/chat, read back a page at a time, oldest first; capped at
// CHAT_LOG_CAP lines with one old copy; last-read times in read.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const registerOfficePaths = require('./fixtures/office-paths.cjs');

const { ChatLogStore } = loadTs('src/main/chatLogStore.ts');
const { CHAT_LOG_CAP } = loadTs('src/shared/chatLog.ts');
const { setOfficePaths } = loadTs('src/core/paths.ts');
const { resetFailureRates } = loadTs('src/core/failureLog.ts');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'md-chat-log-'));
const sys = (n) => ({ kind: 'system', id: `e${n}`, at: n, what: 'compacted' });
const ats = (entries) => entries.map((e) => e.at);

function withDir(fn) {
  const root = tmpDir();
  const dir = path.join(root, 'chat');
  try { return fn(dir, root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('three entries come back oldest first; latest is the newest', () => withDir((dir) => {
  const store = new ChatLogStore(() => dir);
  const owner = { kind: 'owner', id: 'o1', at: 10, text: 'hello', sendId: 's1' };
  const start = { kind: 'start', id: 's1', at: 20, origin: { kind: 'card', ticket: 'HMO-3', title: 'x' } };
  const finish = { kind: 'finish', id: 'f1', at: 30, words: 'done', tools: { edits: 1, commands: 0, reads: 2, other: 0 } };
  store.append('mona', owner);
  store.append('mona', start);
  store.append('mona', finish);
  assert.deepEqual(store.page('mona'), { entries: [owner, start, finish], atStart: true });
  assert.deepEqual(store.latest('mona'), finish);
  // Another store on the same folder reads the same from disk.
  const again = new ChatLogStore(() => dir);
  assert.deepEqual(again.page('mona'), { entries: [owner, start, finish], atStart: true });
  assert.deepEqual(again.latest('mona'), finish);
  // A seat with nothing yet.
  assert.deepEqual(store.page('nobody'), { entries: [], atStart: true });
  assert.equal(store.latest('nobody'), null);
}));

test('page({ before }) returns the older ones and says when it reached the start', () => withDir((dir) => {
  const store = new ChatLogStore(() => dir);
  for (let n = 1; n <= 10; n++) store.append('mona', sys(n));
  const last = store.page('mona', { limit: 3 });
  assert.deepEqual(ats(last.entries), [8, 9, 10]);
  assert.equal(last.atStart, false);
  const older = store.page('mona', { before: 8, limit: 3 });
  assert.deepEqual(ats(older.entries), [5, 6, 7]);
  assert.equal(older.atStart, false);
  const first = store.page('mona', { before: 4, limit: 3 });
  assert.deepEqual(ats(first.entries), [1, 2, 3]);
  assert.equal(first.atStart, true);
  assert.deepEqual(store.page('mona', { before: 1 }), { entries: [], atStart: true });
  // The default page is 200 entries.
  for (let n = 11; n <= 250; n++) store.append('mona', sys(n));
  const page = store.page('mona');
  assert.equal(page.entries.length, 200);
  assert.deepEqual([page.entries[0].at, page.entries[199].at, page.atStart], [51, 250, false]);
  const fresh = new ChatLogStore(() => dir).page('mona');
  assert.deepEqual([fresh.entries.length, fresh.entries[0].at, fresh.atStart], [200, 51, false]);
}));

const turnAt = (at) => [
  { kind: 'start', id: `s${at}`, at, origin: { kind: 'mail', from: 'god', subject: 'x' } },
  { kind: 'finish', id: `f${at}`, at, words: 'done', tools: { edits: 0, commands: 0, reads: 0, other: 0 } }
];

/** Every page from the newest back to the start, oldest first overall. */
function allPages(store, id, limit) {
  const pages = [];
  let page = store.page(id, { limit });
  pages.unshift(page.entries);
  while (!page.atStart) {
    page = store.page(id, { before: page.entries[0].at, limit });
    pages.unshift(page.entries);
  }
  return pages;
}

test('a turn\'s start and finish at the same time are never split across pages', () => withDir((dir) => {
  const store = new ChatLogStore(() => dir);
  for (let n = 1; n <= 4; n++) store.append('mona', sys(n));
  for (const e of turnAt(10)) store.append('mona', e);
  store.append('mona', sys(11));
  store.append('mona', sys(12));
  // The newest 3 would be [finish 10, 11, 12]: the page takes the start too.
  const newest = store.page('mona', { limit: 3 });
  assert.deepEqual(newest.entries.map((e) => e.id), ['s10', 'f10', 'e11', 'e12']);
  assert.equal(newest.atStart, false);
  for (const s of [store, new ChatLogStore(() => dir)]) {
    const ids = allPages(s, 'mona', 3).flat().map((e) => e.id);
    assert.deepEqual(ids, ['e1', 'e2', 'e3', 'e4', 's10', 'f10', 'e11', 'e12']);
  }
}));

test('a run of equal times at the edge of the memory cache is read whole from disk', () => withDir((dir) => {
  const store = new ChatLogStore(() => dir);
  for (let n = 1; n <= 10; n++) store.append('mona', sys(n));
  for (const e of turnAt(50)) store.append('mona', e);
  for (let n = 51; n <= 249; n++) store.append('mona', sys(n));
  // 211 entries: the cache holds the newest 200, from finish 50; start 50 is just older.
  for (const s of [store, new ChatLogStore(() => dir)]) {
    const page = s.page('mona');
    assert.equal(page.entries.length, 201);
    assert.deepEqual(page.entries.slice(0, 2).map((e) => e.id), ['s50', 'f50']);
    assert.equal(page.atStart, false);
    const older = s.page('mona', { before: 50 });
    assert.deepEqual(ats(older.entries), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(older.atStart, true);
    const ids = allPages(s, 'mona', 200).flat().map((e) => e.id);
    assert.equal(ids.length, 211);
    assert.equal(new Set(ids).size, 211);
  }
}));

test('past the cap the live file starts over and one old copy is kept', () => withDir((dir) => {
  const store = new ChatLogStore(() => dir);
  for (let n = 1; n <= CHAT_LOG_CAP + 5; n++) store.append('mona', sys(n));
  const file = path.join(dir, 'mona.jsonl');
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.length <= CHAT_LOG_CAP, `${lines.length} lines`);
  assert.ok(fs.existsSync(`${file}.1`));
  assert.equal(store.latest('mona').at, CHAT_LOG_CAP + 5);
  // The conversation does not lose its history at the turn.
  const page = new ChatLogStore(() => dir).page('mona', { before: CHAT_LOG_CAP + 1, limit: 3 });
  assert.deepEqual(ats(page.entries), [CHAT_LOG_CAP - 2, CHAT_LOG_CAP - 1, CHAT_LOG_CAP]);
  // A store opened on an existing file counts its lines before the next append.
  const fresh = new ChatLogStore(() => dir);
  for (let n = CHAT_LOG_CAP + 6; n <= 2 * CHAT_LOG_CAP + 10; n++) fresh.append('mona', sys(n));
  assert.ok(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length <= CHAT_LOG_CAP);
}));

test('skips a broken line', () => withDir((dir) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'mona.jsonl'),
    `${JSON.stringify(sys(1))}\n{"kind":"system","id":"e2",\n${JSON.stringify(sys(3))}\n["not","an","entry"]\n`
  );
  const store = new ChatLogStore(() => dir);
  assert.deepEqual(ats(store.page('mona').entries), [1, 3]);
  assert.deepEqual(ats(store.page('mona', { before: 4 }).entries), [1, 3]);
  store.append('mona', sys(5));
  assert.deepEqual(ats(new ChatLogStore(() => dir).page('mona').entries), [1, 3, 5]);
}));

test('a last line cut short does not swallow the next entry', () => withDir((dir) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'mona.jsonl'), `${JSON.stringify(sys(1))}\n{"kind":"sys`);
  const store = new ChatLogStore(() => dir);
  store.append('mona', sys(2));
  assert.deepEqual(ats(new ChatLogStore(() => dir).page('mona').entries), [1, 2]);
}));

test('markRead keeps the newest time, in read.json', () => withDir((dir) => {
  const store = new ChatLogStore(() => dir);
  assert.equal(store.lastRead('a'), 0);
  store.markRead('a', 50);
  store.markRead('a', 40);
  assert.equal(store.lastRead('a'), 50);
  store.markRead('b', 7);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'read.json'), 'utf8')), { a: 50, b: 7 });
  const again = new ChatLogStore(() => dir);
  assert.equal(again.lastRead('a'), 50);
  assert.equal(again.lastRead('b'), 7);
  again.markRead('a', Number.NaN);
  assert.equal(again.lastRead('a'), 50);
}));

test('agent ids with /, \\ or .. are refused: no file outside the folder', () => withDir((dir, root) => {
  const store = new ChatLogStore(() => dir);
  for (const bad of ['../evil', 'a/b', 'a\\b', '..', '.', '', 'C:x', 'a b']) {
    assert.doesNotThrow(() => store.append(bad, sys(1)), bad);
    assert.deepEqual(store.page(bad), { entries: [], atStart: true }, bad);
    assert.equal(store.latest(bad), null, bad);
    store.markRead(bad, 99);
    assert.equal(store.lastRead(bad), 0, bad);
  }
  assert.deepEqual(fs.readdirSync(root), fs.existsSync(dir) ? ['chat'] : []);
  if (fs.existsSync(dir)) assert.deepEqual(fs.readdirSync(dir).filter((f) => f !== 'read.json'), []);
  // Ids made of the allowed characters are fine.
  store.append('codex-2.mona_x', sys(1));
  assert.ok(fs.existsSync(path.join(dir, 'codex-2.mona_x.jsonl')));
}));

test('no folder: every call is a no-op or empty', () => {
  const store = new ChatLogStore(() => null);
  assert.doesNotThrow(() => store.append('mona', sys(1)));
  assert.deepEqual(store.page('mona'), { entries: [], atStart: true });
  assert.equal(store.latest('mona'), null);
  assert.doesNotThrow(() => store.markRead('mona', 5));
  assert.equal(store.lastRead('mona'), 0);
});

test('an append that cannot be written never throws and is written down', () => withDir((dir, root) => {
  resetFailureRates();
  const userData = path.join(root, 'userData');
  registerOfficePaths(userData);
  try {
    // A file where the chat folder should be.
    fs.writeFileSync(dir, 'x');
    const store = new ChatLogStore(() => dir);
    assert.doesNotThrow(() => store.append('mona', sys(1)));
    assert.match(fs.readFileSync(path.join(userData, 'logs', 'main-errors.log'), 'utf8'), / chat\.append: /);
  } finally {
    setOfficePaths(null);
    resetFailureRates();
  }
}));

test('I10: a second rotation replaces the old copy by the rename alone (it is never deleted first)', () => withDir((dir) => {
  const store = new ChatLogStore(() => dir);
  for (let n = 1; n <= 2 * CHAT_LOG_CAP + 1; n++) store.append('mona', sys(n));
  const file = path.join(dir, 'mona.jsonl');
  const old = fs.readFileSync(`${file}.1`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).at);
  assert.equal(old[0], CHAT_LOG_CAP + 1);
  assert.equal(old.length, CHAT_LOG_CAP);
  assert.equal(store.latest('mona').at, 2 * CHAT_LOG_CAP + 1);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/chatLogStore.ts'), 'utf8');
  assert.doesNotMatch(src, /rmSync\(/, 'a crash between a delete and the rename would lose the old copy');
}));

test('groupEntries: a group\'s finish, reply and mail entries past the newest page, from the old copy too, within the cap', () => withDir((dir) => {
  const store = new ChatLogStore(() => dir);
  const tools = { edits: 0, commands: 0, reads: 0, other: 0 };
  const finish = (n, groupId) => ({ kind: 'finish', id: `f${n}`, at: n, words: `w${n}`, tools, ...(groupId ? { groupId } : {}) });
  const total = CHAT_LOG_CAP + 100; // one rotation: the old copy holds 1..CAP, the live file the rest
  for (let n = 1; n <= total; n++) {
    if (n === 1) store.append('mona', finish(n, 'GR-AAAA')); // past the cap: no longer read
    else if (n === 150) store.append('mona', finish(n, 'GR-AAAA')); // in the old copy, far past the newest page
    else if (n === 151) store.append('mona', { kind: 'reply', id: 'r151', at: n, text: 'steered answer', sendId: 'q', groupId: 'GR-AAAA' });
    else if (n === 152) store.append('mona', { kind: 'owner', id: 'o152', at: n, text: 'to the group', sendId: 'q2', groupId: 'GR-AAAA' });
    else if (n === 153) store.append('mona', { kind: 'mail', id: 'm153', at: n, text: 'by mail', subject: 's', mailId: 'x', groupId: 'GR-BBBB' });
    else if (n === total) store.append('mona', finish(n, 'GR-AAAA'));
    else store.append('mona', sys(n));
  }
  assert.ok(fs.existsSync(path.join(dir, 'mona.jsonl.1')), 'rotated once');
  assert.ok(!store.page('mona').entries.some((e) => e.id === 'f150'), 'not on the newest page');
  const fresh = new ChatLogStore(() => dir);
  for (const s of [store, fresh]) {
    assert.deepEqual(s.groupEntries('mona', 'GR-AAAA').map((e) => e.id), ['f150', 'r151', `f${total}`],
      'the owner\'s own line is not a reply; the oldest past the cap is not read');
    assert.deepEqual(s.groupEntries('mona', 'GR-BBBB').map((e) => e.id), ['m153']);
  }
  assert.deepEqual(store.groupEntries('mona', 'GR-CCCC'), []);
  assert.deepEqual(store.groupEntries('nobody', 'GR-AAAA'), []);
  assert.deepEqual(store.groupEntries('../x', 'GR-AAAA'), [], 'a bad id reads nothing');
  // A short log, all in memory, reads the same.
  store.append('sara', finish(7, 'GR-AAAA'));
  assert.deepEqual(store.groupEntries('sara', 'GR-AAAA').map((e) => e.id), ['f7']);
}));
