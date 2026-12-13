'use strict';

// General chat groups on disk (src/main/chatGroupStore.ts): <userData>/chat/groups.json (written whole, tmp then
// rename) and one group-<id>.jsonl per group holding the owner's group messages. Members are checked against the live
// registry; an archived member leaves list()'s members but his past sends stay. And the wiring: IPC, preload, index.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { ChatGroupStore } = loadTs('src/main/chatGroupStore.ts');
const { GROUP_ID_RE } = loadTs('src/shared/chatLog.ts');

function withDir(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-chat-groups-'));
  const dir = path.join(root, 'chat');
  try { return fn(dir, root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

/** A store over `dir` whose registry is `live` (a Set of agent ids), with a clock, a change log and a count of
 *  registry reads. */
function storeOf(dir, live = new Set(['mona', 'karim', 'sara', 'god'])) {
  let t = 1000;
  const changed = [];
  const reads = { n: 0 };
  const store = new ChatGroupStore(() => dir, {
    liveCheck: () => { reads.n++; return (id) => live.has(id); },
    now: () => ++t,
    emit: (id) => changed.push(id)
  });
  return { store, live, changed, reads };
}

test('create, list, rename, add, remove: groups.json survives a reload', () => withDir((dir) => {
  const { store, changed } = storeOf(dir);
  const g = store.create('  Team  ', ['mona', 'karim', 'mona']);
  assert.ok(!('error' in g));
  assert.match(g.id, GROUP_ID_RE);
  assert.equal(g.name, 'Team');
  assert.deepEqual(g.members, ['mona', 'karim'], 'trimmed name, one of each member');
  assert.ok(g.createdAt > 0 && g.updatedAt === g.createdAt);
  assert.deepEqual(store.list(), [g]);
  assert.deepEqual(changed, [g.id]);

  const renamed = store.rename(g.id, 'Builders');
  assert.equal(renamed.name, 'Builders');
  assert.ok(renamed.updatedAt > g.updatedAt);
  assert.deepEqual(store.addMember(g.id, 'sara').members, ['mona', 'karim', 'sara']);
  assert.deepEqual(store.addMember(g.id, 'sara').members, ['mona', 'karim', 'sara'], 'adding twice changes nothing');
  assert.deepEqual(store.removeMember(g.id, 'mona').members, ['karim', 'sara']);

  // groups.json is on disk, no tmp left behind, and another store reads the same.
  assert.ok(fs.existsSync(path.join(dir, 'groups.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'groups.json.tmp')));
  const again = storeOf(dir).store;
  assert.deepEqual(again.list(), store.list());
  assert.equal(again.list()[0].name, 'Builders');
}));

test('create refuses a bad name or fewer than two live members; nothing is written', () => withDir((dir) => {
  const { store, changed } = storeOf(dir);
  assert.deepEqual(store.create('', ['mona', 'karim']), { error: 'chat.group.err.name' });
  assert.deepEqual(store.create('x'.repeat(61), ['mona', 'karim']), { error: 'chat.group.err.name' });
  assert.deepEqual(store.create('x', ['mona']), { error: 'chat.group.err.members' });
  // A member not in the live registry (or not a safe id) does not count.
  assert.deepEqual(store.create('x', ['mona', 'ghost']), { error: 'chat.group.err.members' });
  assert.deepEqual(store.create('x', ['mona', '../etc']), { error: 'chat.group.err.members' });
  assert.deepEqual(store.list(), []);
  assert.deepEqual(changed, []);
  assert.ok(!fs.existsSync(path.join(dir, 'groups.json')));
}));

test('rename, add and remove keep the rules; an unknown group is null', () => withDir((dir) => {
  const { store } = storeOf(dir);
  const g = store.create('Team', ['mona', 'karim']);
  assert.deepEqual(store.rename(g.id, ''), { error: 'chat.group.err.name' });
  assert.equal(store.rename('GR-ZZZZ', 'x'), null);
  assert.equal(store.rename('nope', 'x'), null);
  assert.equal(store.addMember(g.id, 'ghost'), null, 'not in the live registry');
  assert.equal(store.addMember('GR-ZZZZ', 'sara'), null);
  assert.deepEqual(store.removeMember(g.id, 'karim'), { error: 'chat.group.err.members' }, 'never below two');
  assert.equal(store.removeMember(g.id, 'sara'), null, 'not a member');
  assert.equal(store.list()[0].name, 'Team');
}));

test('sends: appended in order, read back, survive a reload; a broken line is skipped', () => withDir((dir) => {
  const { store, changed } = storeOf(dir);
  const g = store.create('Team', ['mona', 'karim']);
  const s1 = { id: 'gs1', at: 5000, text: 'first', sends: { mona: 'q1', karim: 'q2' } };
  const s2 = { id: 'gs2', at: 6000, text: 'second', sends: { mona: 'q3' } };
  assert.equal(store.appendSend(g.id, s1), true);
  fs.appendFileSync(path.join(dir, `group-${g.id}.jsonl`), '{broken\n');
  assert.equal(store.appendSend(g.id, s2), true);
  assert.deepEqual(store.sends(g.id), [s1, s2]);
  assert.deepEqual(storeOf(dir).store.sends(g.id), [s1, s2]);
  assert.equal(store.list()[0].updatedAt, 6000, 'the newest send moves the group up');
  assert.equal(store.appendSend('GR-ZZZZ', s1), false, 'no such group');
  assert.deepEqual(store.sends('GR-ZZZZ'), []);
  assert.deepEqual(changed.slice(-2), [g.id, g.id]);
}));

test('markRead keeps the newest time only', () => withDir((dir) => {
  const { store } = storeOf(dir);
  const g = store.create('Team', ['mona', 'karim']);
  assert.equal(store.list()[0].readAt, undefined);
  store.markRead(g.id, 500);
  store.markRead(g.id, 400);
  assert.equal(store.list()[0].readAt, 500);
  assert.equal(storeOf(dir).store.list()[0].readAt, 500);
}));

test('delete removes the group and its log; members\' own logs are not the store\'s', () => withDir((dir) => {
  const { store } = storeOf(dir);
  const g = store.create('Team', ['mona', 'karim']);
  const other = store.create('Other', ['mona', 'sara']);
  store.appendSend(g.id, { id: 'gs1', at: 5000, text: 'x', sends: { mona: 'q1' } });
  fs.writeFileSync(path.join(dir, 'mona.jsonl'), '{}\n');
  const log = path.join(dir, `group-${g.id}.jsonl`);
  assert.ok(fs.existsSync(log));
  assert.equal(store.delete(g.id), true);
  assert.ok(!fs.existsSync(log));
  assert.deepEqual(store.list().map((x) => x.id), [other.id]);
  assert.deepEqual(storeOf(dir).store.list().map((x) => x.id), [other.id]);
  assert.ok(fs.existsSync(path.join(dir, 'mona.jsonl')));
  assert.equal(store.delete(g.id), false, 'already gone');
}));

test('Review Focus 3: a member archived in the registry leaves list() members; his past send stays in sends()', () => withDir((dir) => {
  const { store, live } = storeOf(dir);
  const g = store.create('Team', ['mona', 'karim', 'sara']);
  const s = { id: 'gs1', at: 5000, text: 'x', sends: { mona: 'q1', karim: 'q2', sara: 'q3' } };
  store.appendSend(g.id, s);
  live.delete('karim');
  assert.deepEqual(store.list()[0].members, ['mona', 'sara']);
  assert.deepEqual(store.sends(g.id), [s]);
  assert.deepEqual(store.sends(g.id)[0].sends.karim, 'q2');
  // Back in the registry, back in the group.
  live.add('karim');
  assert.deepEqual(store.list()[0].members, ['mona', 'karim', 'sara']);
}));

test('a broken groups.json starts empty; no folder makes every call empty', () => withDir((dir) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'groups.json'), '{not json');
  assert.deepEqual(storeOf(dir).store.list(), []);
  fs.writeFileSync(path.join(dir, 'groups.json'), JSON.stringify([
    { id: 'GR-AAAA', name: 'ok', members: ['mona', 'karim'], createdAt: 1, updatedAt: 2 },
    { id: 'bad id', name: 'no', members: ['mona', 'karim'], createdAt: 1, updatedAt: 2 },
    { id: 'GR-BBBB', name: 'no', members: 'mona', createdAt: 1, updatedAt: 2 }
  ]));
  assert.deepEqual(storeOf(dir).store.list().map((g) => g.id), ['GR-AAAA']);
  const broken = fs.readdirSync(dir).filter((f) => f.startsWith('groups.json.broken-'));
  assert.equal(broken.length, 1, 'the first broken file was moved aside, not written over');
  assert.equal(fs.readFileSync(path.join(dir, broken[0]), 'utf8'), '{not json');
  const none = new ChatGroupStore(() => null);
  assert.deepEqual(none.list(), []);
  assert.deepEqual(none.create('x', ['a', 'b']), { error: 'chat.group.err.save' }, 'nowhere to keep it');
  assert.equal(none.delete('GR-AAAA'), false);
}));

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('wiring: main makes the store in <userData>/chat and registers the group IPC; the preload part is merged', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /new ChatGroupStore\(\(\) => join\(app\.getPath\('userData'\), 'chat'\)/);
  assert.match(index, /registerChatGroupIpc\(/);
  assert.match(index, /wc\.send\('group:changed'/);
  const ipc = read('src/main/ipc/chatGroupIpc.ts');
  for (const ch of ['list', 'create', 'rename', 'addMember', 'removeMember', 'delete', 'sends', 'recordSend', 'markRead']) {
    assert.match(ipc, new RegExp(`ipcMain\\.handle\\('group:${ch}'`), `group:${ch} is handled`);
  }
  const part = read('src/preload/api/chatGroups.ts');
  for (const name of ['groupList', 'groupCreate', 'groupRename', 'groupAddMember', 'groupRemoveMember', 'groupDelete',
    'groupSends', 'groupRecordSend', 'groupMarkRead', 'onGroupChanged']) {
    assert.match(part, new RegExp(`\\b${name}:`), `${name} is in the groups part`);
  }
  assert.match(part, /ipcRenderer\.on\('group:changed'/);
  const preload = read('src/preload/index.ts');
  assert.match(preload, /import \{ chatGroupsApi \} from '\.\/api\/chatGroups';/);
  assert.match(preload.slice(preload.indexOf('mergeApi(')), /\bchatGroupsApi\b/);
});

test('a broken groups.json is noted and moved aside before the next save writes a new one', () => withDir((dir) => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'groups.json');
  fs.writeFileSync(file, '[{"id":"GR-AAAA","name":"Team","members":["mona","karim"],"createdAt":1,"upd');
  const { store } = storeOf(dir);
  assert.deepEqual(store.list(), []);
  const aside = fs.readdirSync(dir).filter((f) => /^groups\.json\.broken-\d+$/.test(f));
  assert.equal(aside.length, 1);
  assert.match(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), /"GR-AAAA"/, 'what it held is kept');
  const g = store.create('New', ['mona', 'sara']);
  assert.ok(!('error' in g));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((x) => x.id), [g.id]);
  assert.match(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), /"GR-AAAA"/, 'still there after the save');
  // Valid JSON that is not a list is broken too.
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'groups.json'), '{"groups":[]}');
  assert.deepEqual(storeOf(other).store.list(), []);
  assert.equal(fs.readdirSync(other).filter((f) => f.startsWith('groups.json.broken-')).length, 1);
  assert.match(read('src/main/chatGroupStore.ts'), /noteFailure\('group\.broken', e\)/);
}));

test('the registry is read once per list or change, not once per member', () => withDir((dir) => {
  const { store, reads } = storeOf(dir);
  const a = store.create('A', ['mona', 'karim', 'sara']);
  store.create('B', ['mona', 'karim', 'sara', 'god']);
  store.create('C', ['karim', 'sara']);
  reads.n = 0;
  assert.equal(store.list().length, 3);
  assert.equal(reads.n, 1, 'one read for three groups of nine members');
  reads.n = 0;
  store.rename(a.id, 'A2');
  assert.equal(reads.n, 1);
  reads.n = 0;
  store.removeMember(a.id, 'mona');
  assert.equal(reads.n, 1);
  reads.n = 0;
  store.addMember(a.id, 'god');
  assert.equal(reads.n, 1);
  assert.equal(store.addMember(a.id, 'ghost'), null, 'still checked against the registry');
  reads.n = 0;
  store.create('D', ['mona', 'karim', 'sara']);
  assert.equal(reads.n, 1);
  assert.match(read('src/main/index.ts'), /liveCheck: \(\) => \{ const agents = hive\.registry\(\)\.agents; return \(id\) =>/);
  // A registry that throws leaves everyone in.
  const t = new ChatGroupStore(() => dir, { liveCheck: () => { throw new Error('no registry'); } });
  assert.deepEqual(t.list().find((g) => g.id === a.id).members, ['karim', 'sara', 'god']);
}));

test('readers: every stored member (one out of the registry too) and anyone a send went to', () => withDir((dir) => {
  const { store, live } = storeOf(dir);
  const g = store.create('Team', ['mona', 'karim']);
  store.appendSend(g.id, { id: 'gs1', at: 5000, text: 'x', sends: { mona: 'q1', karim: 'q2', sara: 'q3' } });
  live.delete('karim');
  assert.deepEqual(store.readers(g.id).sort(), ['karim', 'mona', 'sara']);
  assert.deepEqual(store.readers('GR-ZZZZ'), []);
}));

test('group:replies: main reads every reader\'s whole log for the group; the renderer uses it, not the newest pages', () => {
  const ipc = read('src/main/ipc/chatGroupIpc.ts');
  assert.match(ipc, /ipcMain\.handle\('group:replies'[\s\S]*?store\(\)\.readers\(id\)[\s\S]*?deps\.chatLog\.groupEntries\(m, id\)[\s\S]*?return groupReplies\(id, logs\);/);
  assert.match(read('src/preload/api/chatGroups.ts'), /groupReplies: \(id: string\)[^\n]*ipcRenderer\.invoke\('group:replies', id\)/);
  const hook = read('src/renderer/src/views/chat/chatGroups.ts');
  assert.match(hook, /await window\.cth\.groupReplies\(g\.id\)/);
  assert.match(hook, /if \(logIds\(\[g\], data\.sends\)\.has\(id\)\) dirtyReplies\.add\(g\.id\)/, 'a member\'s new entry reads his groups\' replies again');
  for (const f of ['ChatView.tsx', 'GroupChat.tsx']) {
    const src = read(`src/renderer/src/views/chat/${f}`);
    assert.match(src, /groupRepliesOf\(/, `${f} reads the group's replies from main`);
    assert.doesNotMatch(src, /groupReplies\(/, `${f} no longer reads replies off the newest pages`);
  }
});
