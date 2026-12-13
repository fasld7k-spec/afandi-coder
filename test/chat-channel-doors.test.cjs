'use strict';

// Every owner door types into the session (chat channel, Task 5; spec section 2 and 5).
// The order line, the Command Center's dispatch, the Journal's resend and the ASK ME
// notices queue the person's words into the agent's session (sendToAgent, the one send
// path: enqueueMessage with person: true); the mail reply boxes go (the Inbox's message
// section, the Messages tab's reply box). The app's own mail from `human` (opinion
// meeting, Full Build, founder turns, owner-queue items) is not one of these doors.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function memStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); }
  };
}

const row = (id, extra) => ({
  id, name: id, character: 'jim', accent: 'sky', description: 'worker', project: 'p', tmuxTarget: '',
  cwd: 'C:\\h', status: 'idle', action: 'idle', progress: 0, ptyId: `pty-${id}`, command: 'claude', provider: 'claude', ...extra
});

const notes = [];
global.window = {
  localStorage: memStorage(),
  addEventListener: () => {},
  removeEventListener: () => {},
  innerWidth: 1600,
  cth: {
    rosterReadSync: () => ({
      version: 1, savedAt: '2026-12-10T00:00:00.000Z',
      agents: [row('boss', { name: 'Eng. Sayed', isGod: true }), row('karim')],
      archived: [], restorable: [], queues: {}, selectedId: 'boss'
    }),
    harnessHomeSync: () => 'C:\\h',
    rosterWrite: async () => ({ ok: true }),
    wakeAgent: async () => ({ ok: true }),
    chatNoteSend: async (agentId, entry) => { notes.push({ agentId, ...entry }); return { ok: true }; }
  }
};

const { useStore } = loadTs('src/renderer/src/store/store.ts');
const { sendToAgent, sendToAgentWithId } = loadTs('src/renderer/src/views/chat/sendToAgent.ts');
const { onPersonSent } = loadTs('src/renderer/src/components/season/seasonEvents.ts');
const queued = (id) => (useStore.getState().messageQueues[id] ?? []).map((m) => ({ text: m.text, person: m.person, groupId: m.groupId }));
const personSent = [];
onPersonSent((id) => personSent.push(id));

test("sendToAgent: 'god' is the store's manager, queued as the person's words", () => {
  assert.equal(sendToAgent('god', 'Task from the human\nship it'), 'boss');
  assert.deepEqual(queued('boss'), [{ text: 'Task from the human\nship it', person: true, groupId: undefined }]);
  assert.equal(notes.at(-1).agentId, 'boss', 'his bubble in the chat (chatNoteSend)');
  assert.equal(queued('god').length, 0, 'nothing is filed under the literal id');
  assert.equal(personSent.at(-1), 'boss', 'sendToAgent tells the season it was a person\'s send, once');
});

test('sendToAgent: an agent id goes to that agent; a groupId rides along', () => {
  assert.equal(sendToAgent('karim', 'hello', { groupId: 'g1' }), 'karim');
  assert.deepEqual(queued('karim'), [{ text: 'hello', person: true, groupId: 'g1' }]);
});

test('sendToAgent: an id the floor does not hold goes to the manager, never to a queue nobody reads', () => {
  assert.equal(sendToAgent('gone-1', 'answer'), 'boss');
  assert.equal(queued('gone-1').length, 0);
  assert.equal(queued('boss').at(-1).text, 'answer');
});

test('sendToAgent: in a group, a member the floor does not hold gets nothing, and the manager does not take it', () => {
  const before = JSON.stringify(useStore.getState().messageQueues);
  const n = personSent.length;
  assert.equal(sendToAgent('gone-2', 'to the group', { groupId: 'g1' }), '');
  assert.equal(JSON.stringify(useStore.getState().messageQueues), before, 'nothing queued anywhere');
  assert.equal(personSent.length, n);
});

test('sendToAgentWithId: the queued send id (its sent-log entry), the bubble its text, the instruction typed', () => {
  const r = sendToAgentWithId('karim', '  group words ', { groupId: 'GR-AB12', instruction: '[Group "x"]\ngroup words' });
  const q = useStore.getState().messageQueues.karim.at(-1);
  assert.deepEqual(r, { agentId: 'karim', sendId: q.id });
  assert.equal(q.text, 'group words');
  assert.equal(q.instruction, '[Group "x"]\ngroup words');
  assert.equal(useStore.getState().sentLog.karim.at(-1).id, q.id);
  assert.equal(notes.at(-1).groupId, 'GR-AB12');
  assert.equal(sendToAgentWithId('gone-3', 'x', { groupId: 'GR-AB12' }), null, 'a member gone: nothing');
  assert.equal(sendToAgentWithId('karim', '   '), null, 'no words: nothing');
});

test('sendToAgent: no manager on the floor sends nothing and says so with an empty id', () => {
  const before = useStore.getState().agents;
  useStore.setState({ agents: before.filter((a) => !a.isGod) });
  try {
    const n = notes.length;
    assert.equal(sendToAgent('god', 'lost?'), '');
    assert.equal(notes.length, n, 'no bubble for a send that went nowhere');
    assert.ok(!Object.values(useStore.getState().messageQueues).flat().some((m) => m.text === 'lost?'));
  } finally {
    useStore.setState({ agents: before });
  }
});

const DOORS = [
  'src/renderer/src/shell/OrderLine.tsx',
  'src/renderer/src/components/CommandCenterPanel.tsx',
  'src/renderer/src/views/JournalView.tsx',
  'src/renderer/src/components/askMeActions.ts',
  'src/renderer/src/components/ThreadsPanel.tsx',
  'src/renderer/src/inbox/InboxItem.tsx'
];

test('no owner door sends mail any more', () => {
  for (const f of DOORS) assert.doesNotMatch(read(f), /hiveSend\(/, `${f} still sends mail`);
});

test('the order line, the dispatch box and the journal queue into the manager\'s session', () => {
  for (const f of DOORS.slice(0, 3)) {
    const src = read(f);
    assert.match(src, /import \{ sendToAgent \} from '@\/views\/chat\/sendToAgent';/, f);
    assert.match(src, /sendToAgent\('god', /, f);
    assert.match(src, /commandCenter\.sentToMichael/, `${f} still says it went to the manager`);
  }
  // The order log keeps its receipts; the mail id it stored is gone with the mail.
  for (const f of ['src/renderer/src/shell/OrderLine.tsx', 'src/renderer/src/views/JournalView.tsx']) {
    assert.doesNotMatch(read(f), /messageId/, f);
    // sendToAgent tells the season itself; the door does not say it twice.
    assert.doesNotMatch(read(f), /notePersonSent\(sentTo\)/, f);
  }
});

// The English locale as i18n.t reads it, for the person's line.
const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
const enT = (key, vars) => key.split('.').reduce((o, k) => o[k], en).replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k]);
const notice = loadTs('src/renderer/src/components/askNotice.ts');
const card = { id: 'HAG-3', title: 'Pick a database', status: 'blocked' };
const ask = { q: 'Which database?' };
const lastOf = (id) => (useStore.getState().messageQueues[id] ?? []).at(-1);

test('ASK ME answer: his bubble is a short line in his language, the protocol notice is what is typed', () => {
  const n = notes.length;
  assert.equal(notice.queueNotice('karim', notice.answerNoticeSend(enT, card, ask, 'Use Postgres', undefined, 'karim')), 'karim');
  const m = lastOf('karim');
  assert.equal(m.text, 'I answered the question on HAG-3: Use Postgres');
  assert.equal(m.person, true);
  assert.equal(m.instruction, 'HUMAN ANSWER on task "Pick a database"\nThe human answered the open question on task HAG-3 ("Pick a database"):\nQ: Which database?\nA: Use Postgres\n'
    + 'The answer is also recorded in the card\'s humanQA. Act on it, unblock the card, and continue the work.');
  assert.equal(notes.length, n + 1);
  assert.equal(notes.at(-1).text, 'I answered the question on HAG-3: Use Postgres', 'the chat shows his line, not the protocol');
});

test('ASK ME decline: his line with the reason, the decline notice typed', () => {
  assert.equal(notice.queueNotice('god', notice.declineNoticeSend(enT, card, ask, 'Not now', 'god')), 'boss');
  const m = lastOf('boss');
  assert.equal(m.text, 'I declined the question on HAG-3: Not now');
  assert.match(m.instruction, /^HUMAN DECLINED on task "Pick a database"\nThe human declined the open question on task HAG-3/);
  assert.match(m.instruction, /\nReason: Not now\n/);
});

test('a queued ASK ME notice reaches a busy agent mid-turn with the protocol notice, never its bubble line (Ruling 10)', () => {
  const { steerablePersonSend, steerText } = loadTs('src/renderer/src/hooks/queueDelivery.ts');
  const m = lastOf('karim');
  assert.equal(steerablePersonSend(m), true);
  assert.equal(steerText(m), m.instruction);
  assert.match(read('src/renderer/src/hooks/useHive.ts'), /window\.cth\.chatSteer\?\.\(agentId, m\.id, steerText\(m\), m\.groupId\)/);
  // Not steered (an idle agent, or the turn ended first): the drain types the instruction.
  assert.match(read('src/renderer/src/hooks/useHive.ts'), /next\.instruction \?\? next\.text/);
});

test('ASK ME: the card is written first, then the notice is queued to the asker', () => {
  const src = read('src/renderer/src/components/askMeActions.ts');
  assert.match(src, /import i18n from '@\/i18n';/);
  assert.match(src, /queueNotice\(to, answerNoticeSend\(tr, task, open, text, chosen, to\)\)/);
  assert.match(src, /queueNotice\(to, declineNoticeSend\(tr, task, open, why, to\)\)/);
  assert.match(read('src/renderer/src/components/askNotice.ts'), /sendToAgent\(to, send\.text, \{ instruction: send\.instruction \}\)/);
  // Order: the ledger write, then the notice.
  const answer = src.slice(src.indexOf('export async function answerOpenQuestion'));
  assert.ok(answer.indexOf('await saveAnswer(') < answer.indexOf('await sendAnswerNotice('), 'answer: card first');
  const decline = src.slice(src.indexOf('export async function declineOpenQuestion'));
  assert.ok(decline.indexOf('await saveDismissal(') < decline.indexOf('queueNotice('), 'decline: card first');
});

test('the Inbox has no message section: no god-inbox read, no Messages chip, no reply box', () => {
  const inbox = read('src/renderer/src/inbox/useInbox.ts');
  assert.doesNotMatch(inbox, /hiveInbox/);
  assert.doesNotMatch(inbox, /InboxMessage|feeds\.messages|readMessages/);
  // The chips live in the pure model since the office cleanup (useInbox re-exports them).
  const model = read('src/renderer/src/inbox/inboxModel.ts');
  const filters = model.match(/export const INBOX_FILTERS: readonly InboxFilter\[\] = \[([^\]]*)\]/);
  assert.ok(filters, 'INBOX_FILTERS is declared');
  assert.doesNotMatch(filters[1], /'message'/);
  assert.doesNotMatch(model + inbox, /export type InboxFilter = [^;]*'message'/);
  assert.doesNotMatch(model, /export type InboxKind = [^;]*'message'/);
  assert.doesNotMatch(model, /InboxThread|threadEntry/);
  const item = read('src/renderer/src/inbox/InboxItem.tsx');
  assert.doesNotMatch(item, /MessageBody|data-mail-choices|inbox\.replyPlaceholder/);
  const panel = read('src/renderer/src/inbox/InboxPanel.tsx');
  assert.doesNotMatch(panel, /filter: 'message'/);
  assert.match(panel, /'inbox\.emptyChat'/, 'the empty Inbox points to the chat');
  assert.doesNotMatch(read('src/renderer/src/shell/MorningBrief.tsx'), /setFilter\('message'\)/);
});

test('the Messages tab reads threads only and opens the chat', () => {
  const src = read('src/renderer/src/components/ThreadsPanel.tsx');
  assert.doesNotMatch(src, /<textarea|threads\.replyPlaceholder|sendReply/);
  assert.match(src, /t\('chat\.view\.openChat'\)/);
  assert.match(src, /navigate\(\{ view: 'chat', agentId \}\)/);
});

test('inbox.emptyChat and the ASK ME lines are in all 11 locales', () => {
  const dir = path.join(root, 'src/renderer/src/i18n/locales');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  for (const f of files) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.equal(typeof data.inbox?.emptyChat, 'string', `${f}: inbox.emptyChat`);
    assert.ok(data.inbox.emptyChat.trim(), `${f}: inbox.emptyChat is not empty`);
    for (const [k, vars] of [['answered', ['ticket', 'answer']], ['declined', ['ticket', 'reason']]]) {
      const v = data.chat?.ask?.[k];
      assert.equal(typeof v, 'string', `${f}: chat.ask.${k}`);
      for (const name of vars) assert.ok(v.includes(`{{${name}}}`), `${f}: chat.ask.${k} keeps {{${name}}}`);
    }
  }
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json'));
  assert.equal(ar.inbox.emptyChat, 'مفيش حاجة هنا. رسايل الموظفين في الشات.');
  assert.equal(ar.chat.ask.answered, 'ردّيت على سؤال {{ticket}}: {{answer}}');
  assert.equal(ar.chat.ask.declined, 'رفضت سؤال {{ticket}}: {{reason}}');
  assert.equal(en.chat.ask.answered, 'I answered the question on {{ticket}}: {{answer}}');
  assert.equal(en.chat.ask.declined, 'I declined the question on {{ticket}}: {{reason}}');
});
