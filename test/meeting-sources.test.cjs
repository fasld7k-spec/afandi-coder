'use strict';

// The opinion meeting's wiring (main/ipc/meetingIpc.ts, preload/api/meeting.ts, main/index.ts): the renderer
// reaches the store through window.cth, the router hands meeting replies to the store, the store picks up
// where it left off once the hive is up, and the manager and the agents are told how a meeting runs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const CHANNELS = [
  'meeting:start', 'meeting:list', 'meeting:get', 'meeting:estimate', 'meeting:ownerVotes', 'meeting:note', 'meeting:closeRound',
  'meeting:approve', 'meeting:requestChanges', 'meeting:pickOpinion', 'meeting:askAgain', 'meeting:end', 'meeting:archive', 'meeting:unarchive', 'meeting:markRead'
];
const CALLS = [
  'meetingStart', 'meetingList', 'meetingGet', 'meetingEstimate', 'meetingOwnerVotes', 'meetingNote', 'meetingCloseRound',
  'meetingApprove', 'meetingRequestChanges', 'meetingPickOpinion', 'meetingAskAgain', 'meetingEnd', 'meetingArchive', 'meetingUnarchive', 'meetingMarkRead',
  'onMeetingChanged'
];

test('every meeting channel is handled in main and invoked from the preload', () => {
  const ipc = read('src/main/ipc/meetingIpc.ts');
  const part = read('src/preload/api/meeting.ts');
  for (const ch of CHANNELS) {
    assert.ok(ipc.includes(`ipcMain.handle('${ch}'`), `${ch} is handled in meetingIpc.ts`);
    assert.ok(part.includes(`ipcRenderer.invoke('${ch}'`), `${ch} is invoked in preload/api/meeting.ts`);
  }
  for (const name of CALLS) assert.match(part, new RegExp(`\\b${name}:`), `${name} is in the meeting part`);
  assert.match(part, /ipcRenderer\.on\('meeting:changed'/);
  assert.match(part, /removeListener\('meeting:changed'/);
});

test('main checks every argument before it reaches the store', () => {
  const ipc = read('src/main/ipc/meetingIpc.ts');
  assert.match(ipc, /isMeetingId/);
  assert.match(ipc, /capped\(i\.question, QUESTION_MAX\)/, 'the question is capped at shared QUESTION_MAX');
  assert.match(read('src/shared/meeting.ts'), /export const QUESTION_MAX = 4000;/, '4,000 characters');
  assert.match(ipc, /\b2000\b|2_000/, 'notes are capped at 2,000 characters');
  assert.match(ipc, /Number\.isInteger/, 'picks are integers');
});

test('the preload part is merged into window.cth', () => {
  const index = read('src/preload/index.ts');
  assert.match(index, /import \{ meetingApi \} from '\.\/api\/meeting';/);
  assert.match(index.slice(index.indexOf('mergeApi(')), /\bmeetingApi\b/);
});

test('main builds the store, hands it the router intercept, resumes it and registers the IPC', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /new MeetingStore\(\{/);
  assert.match(index, /join\(app\.getPath\('userData'\), 'meetings'\)/);
  assert.match(index, /hive\.setMeetingIntercept\(\(m\) => meetingStore\.accept\(m\)\)/);
  assert.match(index, /meetingStore\.resume\(\)/);
  assert.ok(index.indexOf('meetingStore.resume()') > index.indexOf('bootstrapHiveServices();'), 'resumed after the hive is bootstrapped');
  assert.match(index, /registerMeetingIpc\(/);
  assert.match(index, /wc\.send\('meeting:changed', id\)/);
  assert.match(index, /\.unref\?\.\(\)/);
});

test('rule 15 tells the manager how an opinion meeting runs; PROTOCOL documents md-send --meeting', () => {
  const prompt = read('src/main/hive/agentPrompt.ts');
  assert.ok(prompt.includes('opinion meeting the app runs'));
  assert.ok(prompt.includes('Mail titled "Meeting MT-…" from the human is an opinion meeting the app runs: do only what that mail asks, answer with the md-send --meeting command it gives, and change nothing and make no cards for it until a request titled "Meeting <id>: … — approved" arrives; Full Build does not decide it.'));
  const docs = read('src/main/hive/docs.ts');
  assert.ok(docs.includes('--meeting'));
  assert.match(docs, /--opinion/);
  assert.match(docs, /--votes/);
  assert.match(docs, /--recommendation/);
});

// — the meeting room sheet and the floor (Task 5) —

const LOCALES = ['ar', 'de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'tr', 'zh-CN'];
const SHEET_KEYS = [
  'kind', 'kindOpinion', 'kindStatus', 'question', 'questionHint', 'questionNeeded', 'roundLength', 'whoJoins',
  'howItGoesOpinion', 'busy', 'openGroup', 'stepOpinions', 'stepVotes', 'endSure'
];

/** The body of `function <name>(…) { … }` in `src`, braces balanced. */
function functionBody(src, name) {
  const at = src.search(new RegExp(`function ${name}\\s*\\(`));
  assert.ok(at >= 0, `function ${name} exists`);
  const open = src.indexOf('{', src.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  throw new Error(`function ${name} never closes`);
}

test('every new meeting sheet string exists in all 11 locales, with the Arabic copy as given', () => {
  for (const loc of LOCALES) {
    const m = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}.json`)).mission.meeting;
    for (const k of SHEET_KEYS) assert.ok(typeof m[k] === 'string' && m[k].trim(), `${loc}: mission.meeting.${k}`);
    assert.ok(m.howItGoesOpinion.includes('{{godName}}'), `${loc}: the explainer names the manager`);
    for (const k of ['stepOpinions', 'stepVotes']) assert.ok(m[k].includes('{{answered}}') && m[k].includes('{{expected}}'), `${loc}: ${k} counts`);
  }
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json')).mission.meeting;
  assert.equal(ar.kindOpinion, 'اجتماع آراء');
  assert.equal(ar.kindStatus, 'اجتماع حالة');
  assert.equal(ar.question, 'السؤال');
  assert.equal(ar.questionNeeded, 'اكتب السؤال الأول');
  assert.equal(ar.roundLength, 'وقت كل جولة');
  assert.equal(ar.whoJoins, 'مين يحضر');
  assert.equal(ar.howItGoesOpinion, 'كل واحد يكتب رأيه من غير ما يشوف رأي غيره، وبعدين يصوّتوا، و{{godName}} يكتب توصية. مفيش تنفيذ قبل موافقتك.');
  assert.equal(ar.busy, 'فيه اجتماع شغال');
  assert.equal(ar.openGroup, 'افتح الجروب');
});

test('the opinion start goes through meetingStart, never saves the project, and opens the group', () => {
  const sheet = read('src/renderer/src/shell/MeetingSheet.tsx');
  const body = functionBody(sheet, 'startOpinion');
  assert.match(body, /window\.cth\.meetingStart\(/);
  assert.doesNotMatch(body, /projectsSave/, 'who joins is never saved to the project');
  assert.doesNotMatch(body, /projectsMeeting/);
  assert.match(body, /setMeeting\(\{[\s\S]*meetingId: rec\.id/);
  assert.match(body, /navigate\(\{ view: 'chat', meetingId: rec\.id \}\)/);
  // The status meeting keeps its door.
  assert.match(sheet, /window\.cth\.projectsMeeting\(/);
  assert.match(sheet, /maxLength=\{QUESTION_MAX\}/);
  assert.match(sheet, /import \{[^}]*\bQUESTION_MAX\b[^}]*\} from '@shared\/meeting'/, 'the cap is shared/meeting.ts\'s');
  assert.match(sheet, /MEETING_ROUND_CHOICES_MIN/);
  assert.match(sheet, /useState\(MEETING_ROUND_MS \/ 60_000\)/, 'the round defaults to MEETING_ROUND_MS');
  assert.match(sheet, /useState<Kind>\('opinion'\)/, 'the opinion meeting is the default kind');
  // Switching kinds starts the chips again from the project's team, so guests never reach the status meeting's save.
  assert.match(functionBody(sheet.replace(/const chooseKind = \(k: Kind\) =>/, 'function chooseKind(k: Kind)'), 'chooseKind'), /setMembers\(project\?\.members \?\? \[\]\)/);
  // One meeting at a time, of either kind: the open opinion meeting blocks the status kind too.
  assert.match(sheet, /const busyWith = openMeeting;/);
});

test('the banner ends an opinion meeting in main without window.confirm and links to its group', () => {
  const sheet = read('src/renderer/src/shell/MeetingSheet.tsx');
  const banner = sheet.slice(sheet.indexOf('export function MeetingBanner'));
  assert.match(banner, /window\.cth\.meetingEnd\(meetingId\)/);
  assert.doesNotMatch(sheet, /window\.confirm|\bconfirm\(/);
  assert.match(banner, /navigate\(\{ view: 'chat', meetingId \}\)/);
  assert.match(banner, /mission\.meeting\.openGroup/);
});

test('meetings.ts reads the list on meeting:changed and the stage keeps the floor in step', () => {
  const src = read('src/renderer/src/views/chat/meetings.ts');
  for (const name of ['useMeetings', 'refreshMeetings', 'useMeetingFloorSync']) {
    assert.match(src, new RegExp(`export function ${name}\\(`), `${name} is exported`);
  }
  assert.match(src, /window\.cth\.meetingList\(\)/);
  assert.match(src, /window\.cth\.onMeetingChanged/);
  assert.match(src, /useSyncExternalStore/);
  assert.match(src, /new Set\(\['opinions', 'votes'\]\)/);
  assert.match(src, /setMeeting\(null\)/);
  // After a reload the floor is seeded from the open meeting while a round runs.
  const sync = functionBody(src, 'useMeetingFloorSync');
  assert.match(sync, /window\.cth\.meetingList\(\)/);
  assert.match(sync, /ON_FLOOR\.has\(x\.step\)/);
  const stage = read('src/renderer/src/shell/Stage.tsx');
  assert.match(stage, /import \{ useMeetingFloorSync \} from '@\/views\/chat\/meetings';/);
  assert.match(stage, /useMeetingFloorSync\(\);/);
  const store = read('src/renderer/src/store/store.ts');
  assert.match(store, /meeting: \{ projectId: string; name: string; members: string\[\]; until: number; meetingId\?: string \} \| null;/);
});

test('nav carries a meeting id on the chat only, never with an agent', () => {
  const nav = require('./load-ts.cjs')('src/renderer/src/store/nav.ts');
  let n = nav.navigateNav(nav.initialNav(), { view: 'chat', meetingId: 'MT-AB12' });
  assert.equal(n.view, 'chat');
  assert.equal(n.meetingId, 'MT-AB12');
  assert.equal(n.agentId, undefined);
  n = nav.navigateNav(n, { view: 'chat', agentId: 'a1' });
  assert.equal(n.agentId, 'a1');
  assert.equal(n.meetingId, undefined, 'an agent clears the meeting');
  n = nav.navigateNav(n, { view: 'chat', meetingId: 'MT-AB12' });
  assert.equal(n.agentId, undefined, 'a meeting clears the agent');
  const board = nav.navigateNav(n, { view: 'board', meetingId: 'MT-AB12' });
  assert.equal(board.meetingId, undefined, 'other views drop it');
  assert.equal(nav.resolveNavigate(n, { view: 'chat', agentId: 'a1', meetingId: 'MT-AB12' }), null, 'never both');
  assert.equal(nav.resolveNavigate(n, { view: 'chat', meetingId: '' }), null);
  const back = nav.navBackNav(board);
  assert.equal(back.meetingId, 'MT-AB12', 'history keeps it');
  assert.equal(nav.initialNav({ view: 'board', meetingId: 'MT-AB12' }).meetingId, undefined);
  assert.equal(nav.initialNav({ view: 'chat', agentId: 'a1', meetingId: 'MT-AB12' }).meetingId, undefined);
  assert.equal(nav.initialNav({ view: 'chat', meetingId: 'MT-AB12' }).meetingId, 'MT-AB12');
});

// — the group in the Chat view (Task 7) —

/** Every chat.group key, with the placeholders it must keep, and the Arabic copy the spec fixes. */
const GROUP_KEYS = {
  'status.recommending': ['godName'], 'status.awaiting': [], 'status.godSilent': ['godName'], 'status.approved': [], 'status.ended': [],
  opened: ['question'], pending: [], opinionN: ['n'], readMore: [], readLess: [], vote: [], unvote: [], yourVote: [],
  votesTitle: ['count'], reasons: [], recommendation: [], replaced: [], approve: [], changes: [], changesHint: [], askAgain: [],
  pickOpinion: [], doThis: [], end: [], closeRound: [], silent: [], 'outcome.approved': ['godName'], 'outcome.picked': ['n'], 'outcome.pickedBy': ['name'], 'outcome.ended': [],
  'outcome.noOpinions': [], placeholder: ['godName'], gone: [], failed: []
};
const GROUP_AR = {
  'status.recommending': '{{godName}} بيكتب التوصية', 'status.awaiting': 'مستني موافقتك', 'status.godSilent': '{{godName}} ما ردّش',
  'status.approved': 'اتوافق', 'status.ended': 'انتهى', opened: 'فتحت اجتماع: {{question}}', pending: 'لسه', silent: 'ما ردّش', opinionN: 'رأي {{n}}',
  readMore: 'اقرا أكتر', vote: 'صوّت', unvote: 'شلت صوتي', yourVote: 'صوتك', replaced: 'اتغيّرت', approve: 'موافق', changes: 'عدّل',
  askAgain: 'اسأله تاني', pickOpinion: 'اختار رأي', doThis: 'نفّذ ده', end: 'إنهاء الاجتماع', closeRound: 'كمّل من غير الباقيين',
  'outcome.approved': 'اتوافق — {{godName}} بدأ التنفيذ', 'outcome.picked': 'اتنفّذ رأي {{n}}', 'outcome.pickedBy': 'اتاخد رأي {{name}}',
  'outcome.ended': 'الاجتماع انتهى من غير تنفيذ', 'outcome.noOpinions': 'محدش ردّ، الاجتماع اتقفل',
  placeholder: 'اكتب ملاحظة لـ{{godName}}…'
};
const dig = (o, key) => key.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);

test('every group string exists in all 11 locales with its placeholders, and the Arabic copy is as given', () => {
  for (const loc of LOCALES) {
    const group = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}.json`)).chat.group;
    for (const [k, vars] of Object.entries(GROUP_KEYS)) {
      const v = dig(group, k);
      assert.ok(typeof v === 'string' && v.trim(), `${loc}: chat.group.${k}`);
      for (const name of vars) assert.ok(v.includes(`{{${name}}}`), `${loc}: chat.group.${k} keeps {{${name}}}`);
    }
  }
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json')).chat.group;
  for (const [k, v] of Object.entries(GROUP_AR)) assert.equal(dig(ar, k), v, `ar: chat.group.${k}`);
});

test('the chat view opens the group on nav.meetingId and lists the groups among the contacts', () => {
  const view = read('src/renderer/src/views/chat/ChatView.tsx');
  assert.match(view, /import \{ GroupConversation \} from '\.\/GroupConversation';/);
  assert.match(view, /s\.nav\.view === 'chat' \? s\.nav\.meetingId : undefined/);
  assert.match(view, /<GroupConversation key=\{meetingId\} meetingId=\{meetingId\} \/>/);
  assert.match(view, /orderGroups\(meetings\)/);
  assert.match(view, /navigate\(\{ view: 'chat', meetingId: id \}\)/);
  const list = read('src/renderer/src/views/chat/ContactList.tsx');
  assert.match(list, /g\.question\.toLowerCase\(\)\.includes\(q\)/, 'the search matches a question');
  assert.match(list, /\{pinned\.map\(agentItem\)\}\s*\{slots\.map/, 'the open group sits right under the manager');
  assert.match(list, /contactSlots\(shown\.filter\(\(r\) => !r\.isGod\), shownGroups\)/, 'the ended groups sit among the agents by time');
  assert.match(list, /groupAvatarIds\(group\)/);
  assert.match(list, /groupStatusText\(group, t\)/);
  assert.match(list, /group\.unread > 0/);
  const rail = read('src/renderer/src/shell/ProjectRail.tsx');
  assert.match(rail, /const chatUnread = useChatUnread\(\) \+ useMeetingUnread\(\);/, 'the rail badge adds the groups');
  assert.match(read('src/renderer/src/views/chat/meetings.ts'), /export function useMeetingUnread\(\)/);
});

test('the group conversation reads its record live and acts only through window.cth', () => {
  const conv = read('src/renderer/src/views/chat/GroupConversation.tsx');
  assert.match(conv, /window\.cth\.meetingGet\(meetingId\)/);
  assert.match(conv, /onMeetingChanged\?\.\(\(id\) => \{ if \(id === meetingId\) soon\(\); \}\)/, 're-read on its own meeting:changed, coalesced');
  assert.match(conv, /window\.cth\.meetingMarkRead\(meetingId, at\)/);
  assert.match(conv, /shouldMarkRead\(\{ seen, atBottom, latestAt, readAt: readAt\.current \}\)/);
  assert.match(conv, /meetingOwnerVotes\(rec\.id, ownerToggle\(rec\.ownerVotes, n\)\)/);
  for (const call of ['meetingPickOpinion', 'meetingApprove', 'meetingRequestChanges', 'meetingAskAgain', 'meetingCloseRound', 'meetingEnd', 'meetingNote']) {
    assert.match(conv, new RegExp(`window\\.cth\\.${call}\\(rec\\.id`), `${call} is wired`);
  }
  assert.match(conv, /pendingMembers\(rec\)/);
  assert.match(conv, /t\('chat\.group\.opened', \{ question: iso\(rec\.question\) \}\)/, 'the opening line names no one: the owner opened it');
  assert.doesNotMatch(conv, /chat\.you/);
  assert.match(conv, /if \(!silentNow\) setPicking\(false\)/, '«اختار رأي» turns off once the manager answers');
  assert.match(conv, /readFailed \? t\('chat\.group\.failed'\)/, 'a failed first read is not «gone»');
  assert.match(conv, /pollRows\(rec\)/);
  assert.match(conv, /rec\.changeRequests < MEETING_CHANGE_CAP/, '«عدّل» goes after the cap');
  assert.match(conv, /rec\.step === 'opinions' \|\| rec\.step === 'votes'/, '«كمّل من غير الباقيين» only while a round is open');
  assert.match(conv, /const canVote = ownerMayVote\(rec\);/, 'the owner votes from the opinions round until he decides');
  assert.match(conv, /silentRounds\(rec\)/, '«ما ردّش» under a closed round');
  assert.match(conv, /t\('chat\.group\.silent'\)/);
  assert.match(conv, /disabled=\{!open\}/, 'the composer shuts once the meeting is over');
  assert.match(conv, /isComposingKey\(e\)/);
  assert.match(conv, /maxLength=\{NOTE_MAX\}/);
  const recBubble = read('src/renderer/src/views/chat/RecommendationBubble.tsx');
  assert.match(recBubble, /export const NOTE_MAX = 2000;/, 'notes stop where main cuts them');
  assert.match(recBubble, /maxLength=\{NOTE_MAX\}/);
  assert.match(recBubble, /isComposingKey\(e\)/);
  assert.match(recBubble, /const canSend = !p\.busy && !!note\.trim\(\);/, 'an empty «عدّل» note sends nothing');
  assert.match(recBubble, /if \(!canSend\) return;/);
  assert.match(recBubble, /disabled=\{!canSend\}/);
  const opinion = read('src/renderer/src/views/chat/OpinionBubble.tsx');
  assert.match(opinion, /row\.owner \? 'chat\.group\.unvote' : 'chat\.group\.vote'/, '«صوّت» / «شلت صوتي» follow PollRow.owner');
  assert.match(opinion, /<Text source=\{row\.text\} \/>/, 'markdown as the chat bubbles draw it');
  assert.match(opinion, /!p\.showPoll && p\.canVote/, 'the toggle shows before the votes round too');
  assert.doesNotMatch(conv + opinion + recBubble, /\.mine\b/, 'PollRow.mine is not used');
});

test('an ended group has a header menu with «أرشف» / «رجّعه»; the list hides archived groups behind «المؤرشفة (N)»', () => {
  const ipc = read('src/main/ipc/meetingIpc.ts');
  assert.match(ipc, /ipcMain\.handle\('meeting:archive', \(_evt, id: unknown\): OwnerResult => on\(id, \(m\) => store\(\)\.archive\(m\)\)\)/);
  assert.match(ipc, /ipcMain\.handle\('meeting:unarchive', \(_evt, id: unknown\): OwnerResult => on\(id, \(m\) => store\(\)\.unarchive\(m\)\)\)/);
  const conv = read('src/renderer/src/views/chat/GroupConversation.tsx');
  assert.match(conv, /window\.cth\.meetingArchive\(rec\.id\)/);
  assert.match(conv, /window\.cth\.meetingUnarchive\(rec\.id\)/);
  assert.match(conv, /!open && <ArchiveMenu/, 'the menu only on an ended group');
  assert.match(conv, /archived=\{rec\.archivedAt !== undefined\}/);
  assert.match(conv, /t\(archived \? 'chat\.group\.unarchive' : 'chat\.group\.archive'\)/);
  assert.match(conv, /openRefused \? t\('chat\.group\.archiveOpen'\)/, 'an open meeting\'s refusal says why');
  assert.match(conv, /className="mc-wa-menu-item"/, 'the ordinary group menu\'s look');
  const list = read('src/renderer/src/views/chat/ContactList.tsx');
  assert.match(list, /archivedGroups\(/);
  assert.match(list, /t\('chat\.group\.archivedRow', \{ n: fmt\(archived\.length\) \}\)/);
  assert.match(list, /t\('chat\.group\.archivedTag'\)/);
  assert.match(list, /aria-expanded=\{showArchived\}/);
  // The group shown in the conversation, once archived, keeps a marked row: the section opens for it.
  assert.match(list, /archived\.some\(\(g\) => seriesIdOf\(g\) === selectedSeries\)/);
  // Again each time the selected series changes to another archived one (keyed on the series id, not on a boolean).
  assert.match(list, /const archivedSelected = selectedArchived \? selectedSeries : undefined;/);
  assert.match(list, /useEffect\(\(\) => \{ if \(archivedSelected\) setShowArchived\(true\); \}, \[archivedSelected\]\)/);
  assert.match(read('src/renderer/src/views/chat/meetings.ts'), /if \(!m\.archived\) n \+= m\.unread;/, 'the rail badge leaves archived groups out');
  const dir = 'src/renderer/src/i18n/locales';
  const files = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 11);
  for (const f of files) {
    const g = JSON.parse(read(`${dir}/${f}`)).chat?.group ?? {};
    for (const k of ['archive', 'unarchive', 'archivedRow', 'archivedTag', 'archiveOpen']) {
      assert.equal(typeof g[k], 'string', `${f}: chat.group.${k}`);
      assert.ok(g[k].trim(), `${f}: chat.group.${k} is empty`);
    }
    assert.match(g.archivedRow, /\{\{n\}\}/, `${f}: archivedRow names the count`);
  }
  const ar = JSON.parse(read(`${dir}/ar.json`)).chat.group;
  assert.equal(ar.archive, 'أرشف');
  assert.equal(ar.unarchive, 'رجّعه');
  assert.equal(ar.archivedRow, 'المؤرشفة ({{n}})');
  assert.equal(ar.archivedTag, 'مؤرشف');
});

test('final fix wave: the folded line, savings mode when following, the refusal reset, one question cap', () => {
  const conv = read('src/renderer/src/views/chat/GroupConversation.tsx');
  // The folded line says how the earlier meeting ended (pastOutcome), else its status word.
  assert.match(conv, /const past = pastOutcome\(summary\);/);
  assert.match(conv, /outcome: past \? t\(past\.key, past\.name !== undefined \? \{ name: iso\(past\.name\) \} : undefined\) : groupStatusText\(summary, t\)/);
  // «اجتماع جديد هنا» reads the savings mode as the sheet does and asks for no research under it.
  assert.match(conv, /window\.cth\.getConfig\(\)/);
  assert.match(conv, /window\.cth\.meetingStart\(\{ followsId: rec\.id, question: q, \.\.\.followResearch\(config\), /);
  // Every owner action starts with no archive refusal on screen.
  const act = conv.slice(conv.indexOf('const act = useCallback'), conv.indexOf('}, []);', conv.indexOf('const act = useCallback')));
  assert.match(act, /setFailed\(false\);\s*setOpenRefused\(false\);/);
  // One question cap, in shared/meeting.ts.
  assert.match(read('src/shared/meeting.ts'), /export const QUESTION_MAX = 4000;/);
  for (const f of ['src/renderer/src/views/chat/GroupConversation.tsx', 'src/main/ipc/meetingIpc.ts', 'src/main/meetingStore.ts', 'src/renderer/src/shell/MeetingSheet.tsx']) {
    const src = read(f);
    assert.doesNotMatch(src, /const QUESTION_MAX = /, `${f} keeps no copy of the cap`);
    assert.match(src, /\bQUESTION_MAX\b[^;]*\} from '(@shared|\.\.\/\.\.\/shared|\.\.\/shared)\/meeting'/, `${f} imports the cap`);
  }
});

// Meetings and stopped work (owner, 2026-12-12).

test('the waiting row\'s words follow the step', () => {
  const conv = read('src/renderer/src/views/chat/GroupConversation.tsx');
  assert.match(conv, /label=\{t\(pendingLabelKey\(rec\.step\)\)\} kind="pending"/);
  assert.doesNotMatch(conv, /t\('chat\.group\.pending'\)/);
});

test('a start with held members warns and releases them first, from the sheet and from the group', () => {
  const shared = read('src/renderer/src/views/chat/meetings.ts');
  // (Its return type has braces of its own: the hook runs from its name to the next export.)
  const hook = shared.slice(shared.indexOf('export function useHeldMembers('), shared.indexOf('export async function releaseHeld('));
  assert.ok(hook.length > 0, 'useHeldMembers comes before releaseHeld');
  assert.match(hook, /window\.cth\.controlHeldAgents\(\)/);
  assert.match(hook, /\.catch\(\(\) => \[\]\)/, 'a failed read is nobody held');
  assert.match(hook, /heldAmong\(memberIds, all\)/);
  // At Start who is held is read again (a Stop all pressed while the box was open); a failed read keeps the cached list.
  const release = functionBody(shared, 'releaseHeld');
  assert.match(release, /let now: readonly string\[\] = cached;/);
  assert.match(release, /try \{\s*const fresh = await window\.cth\.controlHeldAgents\(\);/);
  assert.match(release, /const held = heldAmong\(memberIds, now\);/);
  assert.ok(release.indexOf('controlHeldAgents()') < release.indexOf('controlReleaseAgents('), 'read again before the release');
  assert.match(release, /window\.cth\.controlReleaseAgents\(held, releaseWhy\(question\)\)/, 'the manager reads the question');
  const sheet = read('src/renderer/src/shell/MeetingSheet.tsx');
  assert.match(sheet, /useHeldMembers\(members, !openMeeting\)/);
  assert.match(sheet, /const openMeeting = openMeetingOf\(useMeetings\(\)\);/);
  assert.match(sheet, /t\('mission\.meeting\.heldWarn', \{ names: /);
  assert.match(sheet, /t\('mission\.meeting\.startRelease'\)/);
  // Both kinds release before they start; a refused release is shown and starts nothing; a busy start releases nobody.
  const first = functionBody(sheet, 'releaseFirst');
  assert.match(first, /if \(openMeeting\) return true;/);
  assert.ok(first.indexOf('if (openMeeting) return true;') < first.indexOf('releaseHeld('), 'busy: no release');
  // Only the members the meeting starts with («ابدأ من غيرهم» leaves some out) are released.
  assert.match(first, /const refused = await releaseHeld\(ids, held, why\);/);
  assert.match(sheet, /async function releaseFirst\(why: string, ids: readonly string\[\] = members\)/);
  assert.match(first, /if \(refused\) \{ refuse\(refused\); return false; \}/);
  for (const [fn, call, startCall] of [
    ['startOpinion', 'if (!(await releaseFirst(q, ids))) return;', 'window.cth.meetingStart('],
    ['start', 'if (!(await releaseFirst(agenda.trim() || p.name))) return;', 'window.cth.projectsMeeting(']
  ]) {
    const body = functionBody(sheet.replace(/const start = async \(\) =>/, 'async function start()'), fn);
    const rel = body.indexOf(call);
    assert.ok(rel >= 0, `${fn} releases the held members`);
    assert.ok(rel < body.indexOf(startCall), `${fn} releases before it starts`);
  }
  const conv = read('src/renderer/src/views/chat/GroupConversation.tsx');
  const box = functionBody(conv, 'NewMeetingHere');
  assert.match(box, /const openMeeting = openMeetingOf\(useMeetings\(\)\);/);
  assert.match(box, /useHeldMembers\(liveIds, shown && !openMeeting\)/);
  assert.match(box, /t\('mission\.meeting\.heldWarn', \{ names: /);
  assert.match(box, /t\('mission\.meeting\.startRelease'\)/);
  const gate = box.indexOf('if (!openMeeting) {');
  const rel = box.indexOf('const refused = await releaseHeld(ids, held, q);');
  assert.ok(gate >= 0 && gate < rel, 'a busy start releases nobody');
  assert.ok(rel >= 0 && rel < box.indexOf('window.cth.meetingStart('), 'released before the start');
  assert.match(box, /if \(refused\) \{ setNote\(refused\); return; \}/, 'a refused release starts nothing');
});
