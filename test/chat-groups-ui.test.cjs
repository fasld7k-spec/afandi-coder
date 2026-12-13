'use strict';

// General chat groups, the UI (chat channel, Task 10; spec section 4): the group model's pure decisions
// (groupViewModel: the merged tick, replies to a send, the digest, unread, typing members, the contact order), the
// nav's `groupId`, the contact rows and the new-group sheet, the group conversation (prompts, recorded sends, the
// one delete confirm), and the new strings in all 11 locales.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const vm = () => loadTs('src/renderer/src/views/chat/groupViewModel.ts');
const CHAT = 'src/renderer/src/views/chat/';

const G = 'GR-AB12';
const send = (id, at, sends, text = 'hi') => ({ id, at, text, sends });
const finish = (id, at, text, groupSendId, extra = {}) =>
  ({ kind: 'finish', id, at, words: text.slice(0, 20), text, tools: { edits: 0, commands: 0, reads: 0, other: 0 }, groupId: G, groupSendId, ...extra });

test('groupTick: the least advanced tick, how many were reached of how many were sent', () => {
  const { groupTick } = vm();
  assert.deepEqual(groupTick(['blue', 'one', 'two']), { tick: 'one', reached: 3, of: 3 });
  assert.equal(groupTick(['failed', 'blue']).tick, 'failed');
  assert.deepEqual(groupTick(['failed', 'blue']), { tick: 'failed', reached: 1, of: 2 });
  assert.deepEqual(groupTick(['dropped', 'two']), { tick: 'two', reached: 1, of: 1 });
  assert.deepEqual(groupTick(['clock', 'two', 'blue']), { tick: 'clock', reached: 2, of: 3 });
  assert.equal(groupTick(['dropped']).tick, 'dropped', 'all taken back');
  assert.equal(groupTick([]).of, 0);
});

test('groupCandidates: every live agent and the manager; not an archived one, not the prep assistant', () => {
  const { groupCandidates } = vm();
  const agents = [
    { id: 'god', isGod: true }, { id: 'mona' }, { id: 'old', archived: true }, { id: 'prep', isAssistant: true }, { id: 'sara' }
  ];
  assert.deepEqual(groupCandidates(agents).map((a) => a.id), ['god', 'mona', 'sara']);
});

test('a reply answers the send id it carries: groupSendId on finish and mail, sendId on a steered reply', () => {
  const { answers } = vm();
  assert.equal(answers(finish('f', 5, 'x', 'q1'), 'q1'), true);
  assert.equal(answers(finish('f', 5, 'x', 'q2'), 'q1'), false);
  assert.equal(answers({ kind: 'reply', id: 'r', at: 5, text: 'x', sendId: 'q1', groupId: G }, 'q1'), true);
  assert.equal(answers({ kind: 'mail', id: 'm', at: 5, text: 'x', subject: '', mailId: 'm1', groupId: G, groupSendId: 'q1' }, 'q1'), true);
});

test('the digest: the OTHER members\' replies to the previous group message, (no reply yet) for the silent', () => {
  const { digestFor, previousGroupSend } = vm();
  const prev = send('S1', 100, { a: 'qa', b: 'qb', c: 'qc' });
  const replies = [
    { agentId: 'a', entry: finish('fa', 110, 'A says yes', 'qa') },
    { agentId: 'b', entry: finish('fb', 120, 'B old answer to something else', 'zz') }
  ];
  const nameOf = (id) => ({ a: 'Mona', b: 'Karim', c: 'Sara' }[id]);
  assert.deepEqual(digestFor(prev, replies, 'c', nameOf), [
    { name: 'Mona', reply: 'A says yes' },
    { name: 'Karim', reply: null }
  ]);
  assert.deepEqual(digestFor(prev, replies, 'a', nameOf).map((d) => d.name), ['Karim', 'Sara'], 'never his own');
  assert.deepEqual(digestFor(undefined, replies, 'a', nameOf), [], 'nothing before the first message');
  // A choices block at a reply's end is the owner's buttons: the other members get the words only.
  const withChoices = [{ agentId: 'b', entry: finish('fc', 125, 'Signed.\n\n```choices\n*Upload now\nWait\n```', 'qb') }];
  assert.deepEqual(digestFor(prev, withChoices, 'a', nameOf), [{ name: 'Karim', reply: 'Signed.' }, { name: 'Sara', reply: null }]);
  // A choice line (one member, «↩») is not a group message.
  const choice = send('S2', 130, { a: 'qx' }, '↩ Mona: Yes');
  assert.equal(previousGroupSend([prev, choice]).id, 'S1');
  assert.equal(previousGroupSend([]), undefined);
});

test('unread: replies newer than the group\'s readAt; the latest of sends and replies', () => {
  const { groupUnread, groupLatest } = vm();
  const replies = [
    { agentId: 'a', entry: finish('fa', 110, 'one', 'qa') },
    { agentId: 'b', entry: finish('fb', 130, 'two', 'qb') }
  ];
  assert.equal(groupUnread(replies, undefined), 2);
  assert.equal(groupUnread(replies, 110), 1);
  assert.equal(groupUnread(replies, 200), 0);
  const sends = [send('S1', 100, { a: 'qa', b: 'qb' }, 'question'), send('S2', 140, { a: 'qa2', b: 'qb2' }, 'next')];
  assert.deepEqual(groupLatest(sends, replies), { at: 140, text: 'next' });
  assert.deepEqual(groupLatest(sends.slice(0, 1), replies), { at: 130, text: 'two', agentId: 'b' });
  assert.equal(groupLatest([], []), null);
});

test('typing in a group: a member at work whose latest owner entry carries this group', () => {
  const { typingMembers } = vm();
  const logs = {
    a: [{ kind: 'owner', id: 'o1', at: 1, text: 'x', groupId: G }],
    b: [{ kind: 'owner', id: 'o2', at: 1, text: 'x', groupId: G }, { kind: 'owner', id: 'o3', at: 2, text: 'direct' }],
    c: [{ kind: 'owner', id: 'o4', at: 1, text: 'x', groupId: G }]
  };
  const working = new Set(['a', 'b']);
  assert.deepEqual(typingMembers(G, ['a', 'b', 'c'], logs, (id) => working.has(id)), ['a']);
});

test('chat groups sit among the agents by their latest time, under the open meetings', () => {
  const { placeChatGroups } = vm();
  const slots = [
    { kind: 'group', group: { id: 'MT-1', latestAt: 999, step: 'opinions' }, open: true },
    { kind: 'agent', row: { id: 'x', lastAt: 300 } },
    { kind: 'agent', row: { id: 'y', lastAt: 100 } }
  ];
  const out = placeChatGroups(slots, [{ id: 'GR-1', lastAt: 200 }, { id: 'GR-2', lastAt: 1000 }], (s) => s.open === true);
  assert.deepEqual(out.map((s) => (s.kind === 'chat' ? s.row.id : s.kind === 'agent' ? s.row.id : s.group.id)), ['MT-1', 'GR-2', 'x', 'GR-1', 'y']);
});

test('nav carries a group id on the chat only, never with an agent or a meeting', () => {
  const nav = loadTs('src/renderer/src/store/nav.ts');
  let n = nav.navigateNav(nav.initialNav(), { view: 'chat', groupId: G });
  assert.equal(n.view, 'chat');
  assert.equal(n.groupId, G);
  n = nav.navigateNav(n, { view: 'chat', agentId: 'a1' });
  assert.equal(n.groupId, undefined, 'an agent clears the group');
  n = nav.navigateNav(n, { view: 'chat', groupId: G });
  assert.equal(n.agentId, undefined, 'a group clears the agent');
  assert.equal(nav.navigateNav(n, { view: 'chat', meetingId: 'MT-AB12' }).groupId, undefined, 'a meeting clears the group');
  assert.equal(nav.navigateNav(n, { view: 'board', groupId: G }).groupId, undefined, 'other views drop it');
  assert.equal(nav.resolveNavigate(n, { view: 'chat', agentId: 'a1', groupId: G }), null, 'never with an agent');
  assert.equal(nav.resolveNavigate(n, { view: 'chat', meetingId: 'MT-AB12', groupId: G }), null, 'never with a meeting');
  assert.equal(nav.resolveNavigate(n, { view: 'chat', groupId: '' }), null);
  assert.equal(nav.navBackNav(nav.navigateNav(n, { view: 'board' })).groupId, G, 'history keeps it');
  assert.equal(nav.initialNav({ view: 'chat', groupId: G, agentId: 'a1' }).groupId, undefined);
});

test('the chat view opens a group on nav.groupId and wires «في جروب <name>»', () => {
  const view = read(CHAT + 'ChatView.tsx');
  assert.match(view, /s\.nav\.view === 'chat' \? s\.nav\.groupId : undefined/);
  assert.match(view, /<GroupChat key=\{groupId\} groupId=\{groupId\} \/>/);
  assert.match(view, /navigate\(\{ view: 'chat', groupId: id \}\)/);
  assert.match(view, /groupName=\{groupName\}/);
  assert.match(view, /useChatGroups\(\)/);
});

test('the contact list has «جروب جديد» on top, the sheet, and group rows with faces, status and unread', () => {
  const list = read(CHAT + 'ContactList.tsx');
  assert.match(list, /<NewGroupSheet\s/);
  assert.match(list, /chat\.group\.new/);
  assert.match(list, /<GroupAvatar ids=\{row\.group\.members\.slice\(0, 3\)\} \/>/);
  assert.match(list, /chat\.group\.typing/);
  assert.match(list, /chat\.group\.count/);
  assert.match(list, /row\.unread > 0/);
  assert.match(list, /placeChatGroups\(/);
  // A preview takes its direction from its own text in every UI language (sealed check: an Arabic line in the English
  // UI was cut at its start and read end first).
  assert.equal((list.match(/className="mc-wa-contact-preview" dir="auto"/g) ?? []).length, 2);
  assert.doesNotMatch(list, /mc-wa-contact-preview" dir=\{rtl/);
  const sheet = read(CHAT + 'NewGroupSheet.tsx');
  assert.match(sheet, /window\.cth\.groupCreate\(/);
  assert.match(sheet, /validGroup\(/);
  assert.match(sheet, /maxLength=\{GROUP_NAME_MAX\}/);
  assert.match(sheet, /const live = groupCandidates\(agents\);/, 'every live agent, the manager included, not the prep assistant');
});

test('the group conversation prompts each live member, records the send, and deletes after one confirm', () => {
  const chat = read(CHAT + 'GroupChat.tsx');
  const model = read(CHAT + 'groupViewModel.ts');
  assert.match(model, /groupPrompt\(\{/, 'GroupChat builds each prompt through memberPrompt → groupPrompt');
  assert.match(model, /digest: digestFor\(o\.prev, o\.replies, /);
  assert.match(chat, /mailFallback: !hasTranscript\(/);
  assert.match(chat, /sendToAgentWithId\(m, text, \{ groupId, instruction: memberPrompt\(/, 'his words are the bubble, the prompt is typed');
  assert.match(chat, /window\.cth\.groupRecordSend\(groupId, /);
  assert.match(chat, /groupRepliesOf\(data, groupId\)/, 'every reply, from main (group:replies)');
  assert.match(chat, /groupTick\(/);
  assert.match(chat, /chat\.group\.reached/);
  assert.match(chat, /message: t\('chat\.group\.deleteConfirm'\)/);
  assert.match(chat, /window\.cth\.groupDelete\(/);
  assert.match(chat, /window\.cth\.groupAddMember\(/);
  assert.match(chat, /window\.cth\.groupRemoveMember\(/);
  assert.match(chat, /window\.cth\.groupRename\(/);
  assert.match(chat, /window\.cth\.groupMarkRead\(groupId, /);
  assert.match(chat, /shouldMarkRead\(/);
  assert.match(chat, /chat\.group\.choiceLine/, 'a tapped choice shows as «↩ <member>: <label>»');
  assert.match(chat, /memberInk\(/);
  assert.match(chat, /<ChatComposer /);
  const hook = read(CHAT + 'chatGroups.ts');
  assert.match(hook, /window\.cth\.groupList\(\)/);
  assert.match(hook, /window\.cth\.onGroupChanged/);
  assert.match(hook, /window\.cth\.chatList\(/);
  assert.match(hook, /export function useChatGroups\(\)/);
});

test('sendToAgentWithId returns the queued send id; sendToAgent keeps its shape', () => {
  const src = read(CHAT + 'sendToAgent.ts');
  assert.match(src, /export function sendToAgentWithId\(/);
  assert.match(src, /export function sendToAgent\(to: string, text: string, opts\?: \{ groupId\?: string; instruction\?: string \}\): string/);
  const composer = read(CHAT + 'ChatComposer.tsx');
  assert.match(composer, /onSend\?: \(body: string\) => boolean \| Promise<boolean>/);
});

const KEYS = {
  'chat.group.new': [],
  'chat.group.nameLabel': [],
  'chat.group.membersLabel': [],
  'chat.group.membersHint': [],
  'chat.group.create': [],
  'chat.group.count_one': ['count'],
  'chat.group.count_other': ['count'],
  'chat.group.recordFailed': [],
  'chat.group.typing': ['names'],
  'chat.group.memberTyping': ['name'],
  'chat.group.reached': ['reached', 'of'],
  'chat.group.menu': [],
  'chat.group.addMember': [],
  'chat.group.removeMember': [],
  'chat.group.rename': [],
  'chat.group.delete': [],
  'chat.group.deleteConfirm': [],
  'chat.group.choiceLine': ['name', 'label'],
  'chat.group.empty': [],
  'chat.group.groupGone': [],
  'chat.group.former': [],
  'chat.group.sendFailed': [],
  'chat.group.err.name': [],
  'chat.group.err.members': [],
  'chat.group.err.save': []
};

test('the new group strings are in all 11 locales, placeholders kept', () => {
  const dir = path.join(root, 'src/renderer/src/i18n/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  for (const f of files) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const [key, vars] of Object.entries(KEYS)) {
      const v = key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), data);
      assert.equal(typeof v, 'string', `${f}: ${key}`);
      assert.ok(v.trim(), `${f}: ${key} is not empty`);
      for (const name of vars) assert.ok(v.includes(`{{${name}}}`), `${f}: ${key} keeps {{${name}}}`);
    }
  }
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json')).chat.group;
  assert.equal(ar.new, 'جروب جديد');
  assert.equal(ar.deleteConfirm, 'تمسح الجروب؟ رسايل كل عضو في الشات بتاعه هتفضل');
  assert.equal(ar.reached, 'وصلت {{reached}}/{{of}}');
  assert.equal(ar.typing, 'بيكتب: {{names}}');
});

test('the member count has every Arabic plural form (a 2-member group is «عضوين», 11 is «11 عضو»)', () => {
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json')).chat.group;
  assert.equal(ar.count, undefined, 'no bare key: i18next picks the plural forms');
  assert.equal(ar.count_zero, 'مفيش أعضاء');
  assert.equal(ar.count_one, '{{count}} عضو');
  assert.equal(ar.count_two, 'عضوين');
  assert.equal(ar.count_few, '{{count}} أعضاء');
  assert.equal(ar.count_many, '{{count}} عضو');
  assert.equal(ar.count_other, '{{count}} عضو');
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).chat.group;
  assert.equal(en.count_one, '{{count}} member');
  assert.equal(en.count_other, '{{count}} members');
});

test('memberPrompt: the others by id, never a same-named member dropped; his own name never among them', () => {
  const { memberPrompt, promptNames } = vm();
  const live = [{ id: 'a1', name: 'Mona' }, { id: 'b2', name: 'Mona' }, { id: 'c3', name: 'Karim' }];
  assert.deepEqual([...promptNames(live)], [['a1', 'Mona (a1)'], ['b2', 'Mona (b2)'], ['c3', 'Karim']]);
  const prev = send('S1', 100, { a1: 'qa', b2: 'qb', c3: 'qc' });
  const replies = [{ agentId: 'b2', entry: finish('fb', 110, 'the other Mona says yes', 'qb') }];
  const p = memberPrompt({ groupName: 'Team', live, member: 'a1', prev, replies, text: 'next?', mailFallback: false, nameOf: (id) => id });
  assert.match(p, /^\[Group "Team" · from the owner · also sent to: Mona \(b2\), Karim\]/);
  assert.match(p, /- Mona \(b2\): the other Mona says yes/, 'the other Mona\'s reply reaches the first');
  assert.match(p, /- Karim: \(no reply yet\)/);
  assert.doesNotMatch(p, /Mona \(a1\)/, 'never himself');
  assert.match(p, /next\?$/);
  const one = memberPrompt({ groupName: 'Team', live: live.slice(1), member: 'c3', prev: undefined, replies: [], text: 'hi', mailFallback: true, nameOf: (id) => id });
  assert.equal(one, '[Group "Team" · from the owner · also sent to: Mona · answer with md-send --to human]\nhi');
});

test('fix round 1: a queued send never asks to be sent again; the box waits; a failed read is tried again', () => {
  const chat = read(CHAT + 'GroupChat.tsx');
  assert.match(chat, /if \(!reached\) \{ setFailed\('chat\.group\.sendFailed'\); return false; \}/, 'the text stays only when nobody got it');
  assert.match(chat, /if \(!recorded\) setFailed\('chat\.group\.recordFailed'\);/);
  assert.match(chat, /memberPrompt\(\{/);
  const composer = read(CHAT + 'ChatComposer.tsx');
  assert.match(composer, /readOnly=\{sending\}/, 'nothing typed during a group send is lost');
  assert.match(composer, /if \(sendingRef\.current\) return;/);
  const hook = read(CHAT + 'chatGroups.ts');
  assert.match(hook, /else if \(groupsDirty \|\| dirtyLogs\.size \|\| dirtyReplies\.size\) \{ soon\(retryMs\);/);
});
