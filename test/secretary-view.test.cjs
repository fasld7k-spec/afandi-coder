'use strict';

// The secretary on screen (secretary plan, Task 7): the meeting sheet's research switch and length, the paper and
// the follow-up block in the meeting group, the skip button, and the Team view's «عيّن السكرتير» card that opens the
// add-agent dialog with the fixed id. Source checks, as test/meeting-sources.test.cjs does; the pure parts are in
// test/meeting-view-model.test.cjs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const LOCALES = ['ar', 'de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'tr', 'zh-CN'];

/** The text from `start` to the first line at `start`'s own indent that closes it (`};` or `}`). */
function block(src, start) {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `${start} is in the source`);
  const lineStart = src.lastIndexOf('\n', at) + 1;
  const indent = src.slice(lineStart, at).match(/^\s*/)[0];
  const end = src.slice(at).search(new RegExp(`\\n${indent}\\}[;)]?\\s*\\n`));
  assert.ok(end > 0, `${start} closes`);
  return src.slice(at, at + end);
}

test('the sheet sends research and its length to meetingStart, from the switch the model gives', () => {
  const sheet = read('src/renderer/src/shell/MeetingSheet.tsx');
  const body = block(sheet, 'async function startOpinion(');
  assert.match(body, /window\.cth\.meetingStart\(\{[^}]*\bresearch: research\.on\b[^}]*\}\)/, 'research comes from the switch');
  assert.match(body, /window\.cth\.meetingStart\(\{[^}]*\bresearchMs: researchMin \* 60_000\b[^}]*\}\)/, 'and its length');
  assert.match(sheet, /MEETING_RESEARCH_CHOICES_MIN/, 'the lengths offered are the shared ones');
  assert.match(sheet, /useState\(MEETING_RESEARCH_MS \/ 60_000\)/, 'the length defaults to MEETING_RESEARCH_MS');
  assert.match(sheet, /researchSwitch\(\{ hasSecretary, savingsMode: config\.savingsMode, chosen: researchChosen \}\)/);
  // Until the owner's config is read the switch is off and disabled: a quick Start under savings never asks for research.
  assert.match(sheet, /const research = config\s*\?\s*researchSwitch\([^)]*\)\s*:\s*\{ on: false, disabled: true \};/);
  assert.match(sheet, /setConfig\(\{ savingsMode: c\?\.savingsMode \}\)/);
  assert.match(sheet, /hasLiveSecretary\(agents\)/, 'only a live secretary turns the switch on');
  assert.match(sheet, /normalizeSavingsMode|savingsMode/);
  assert.match(sheet, /t\('mission\.meeting\.researchNeedsSecretary'\)/, 'the hint when there is none');
  assert.match(sheet, /disabled=\{research\.disabled\}/);
  assert.match(sheet, /\{research\.on && \(/, 'the length shows only while research is on');
});

test('the group shows the paper, the skip reasons, the skip button and the questions block', () => {
  const conv = read('src/renderer/src/views/chat/GroupConversation.tsx');
  assert.match(conv, /import \{ FollowUpBlock, ResearchBubble \} from '\.\/ResearchBubble';/);
  assert.match(conv, /researchLine\(rec\)/);
  assert.match(conv, /followUpView\(rec\)/);
  assert.match(conv, /<ResearchBubble\b/);
  // «كمّل من غير البحث» while the research step runs: it closes the step through meetingCloseRound.
  assert.match(conv, /rec\.step === 'research'/);
  assert.match(conv, /window\.cth\.meetingCloseRound\(rec\.id\)\); \}\}>\s*\{t\('chat\.group\.research\.skip'\)\}/);
  for (const why of ['off', 'noSecretary', 'deadline', 'owner']) {
    assert.ok(conv.includes(`'chat.group.research.skipped.${why}'`), `the ${why} line`);
  }
  assert.match(conv, /<FollowUpBlock items=\{followUps\.items\}/);
  assert.match(read('src/renderer/src/views/chat/ResearchBubble.tsx'), /className="mc-wa-followups" data-open=\{open \? 'true' : undefined\}/);
  assert.match(read('src/renderer/src/views/chat/chat.css'), /\.mc-wa-followups\[data-open="true"\] \.mc-chat-chev \{ transform: rotate\(90deg\); \}/, 'the chevron turns open');
  assert.match(read('src/renderer/src/views/chat/ResearchBubble.tsx'), /t\('chat\.group\.followUps\.title', \{ n: items\.length \}\)/, '«أسئلة للسكرتير (N)»');
  // Blind while the round runs: the block is drawn only from followUpView's own `show`.
  assert.match(conv, /if \(followUps\.show\)/);
});

test('the paper bubble is the secretary\'s, folded, marked, and its links open outside the app', () => {
  const bubble = read('src/renderer/src/views/chat/ResearchBubble.tsx');
  assert.match(bubble, /<Text source=\{/, 'markdown as the chat draws it: links go through window.cth.openExternal (MarkdownPreview)');
  assert.match(read('src/renderer/src/markdown/MarkdownPreview.tsx'), /window\.cth\.openExternal\?\.\(h\)/);
  assert.doesNotMatch(bubble, /window\.open\(|location\.href|location\.assign|<a\s/, 'never navigates the window itself');
  assert.match(bubble, /SpritePortrait|<Face\b/, 'the secretary\'s portrait');
  for (const k of ['chat.group.research.readAll', 'chat.group.research.late', 'chat.group.research.noSources']) {
    assert.ok(bubble.includes(`'${k}'`), `${k} is used`);
  }
});

test('the Team view offers «عيّن السكرتير» while there is none, and the dialog hires it with the fixed id and flag', () => {
  const table = read('src/renderer/src/views/fleet/EmployeesTable.tsx');
  assert.match(table, /const restorable = useStore\(\(s\) => s\.restorableAgents\);/);
  assert.match(table, /\{!hasLiveSecretary\(agents, restorable\) && <SecretaryHireCard \/>\}/, 'a restorable secretary hides the card too');
  assert.match(table, /openSecretaryHire\(\)/);
  assert.match(table, /t\('fleet\.secretary\.hire'\)/);
  const store = read('src/renderer/src/store/store.ts');
  assert.match(store, /openSecretaryHire: \(\) => set\(\{ addAgentOpen: true, addAgentSecretary: true \}\)/);
  assert.match(store, /setAddAgentOpen: \(open\) => set\(\{ addAgentOpen: open, addAgentSecretary: false \}\)/, 'every other door opens a plain hire');
  const app = read('src/renderer/src/App.tsx');
  assert.match(app, /secretary=\{addAgentSecretary\}/);

  const modal = read('src/renderer/src/components/AddAgentModal.tsx');
  assert.match(modal, /import \{ SECRETARY_ID, SECRETARY_ROLE, secretaryIdTaken \} from '@shared\/officeStaff';/);
  const submit = block(modal, 'const submit = async () => {');
  // A plain agent under the fixed id is refused with a clear error before anything is spawned.
  const guard = submit.indexOf("secretaryIdTaken([...st.agents, ...st.restorableAgents, ...st.archivedAgents])");
  assert.ok(guard > 0, 'the hire checks every list for a plain agent under the fixed id');
  assert.ok(guard < submit.indexOf('setBusy(true)') && guard < submit.indexOf('window.cth.spawnPty'), 'before anything starts');
  assert.match(submit, /setError\(tr\('hireSheet\.secretaryIdTaken'\)\); return;/);
  assert.match(submit, /const id = secretary \? SECRETARY_ID : uniqueId\(name\);/, 'the id is fixed');
  assert.match(submit, /hive: \{[\s\S]*\.\.\.\(secretary \? \{ isSecretary: true as const \} : \{\}\)[\s\S]*\}/, 'the spawn hive block carries the flag');
  const finish = block(modal, 'const finishStart = async (');
  assert.match(finish, /\.\.\.\(a\.secretary \? \{ isSecretary: true \} : \{\}\)/, 'the renderer agent carries the flag');
  assert.match(finish, /!a\.secretary && projectCwd/, 'the office home is never promoted to a project');
  // Prefilled: the localized name, Pam, Claude, the office home, the role line (locked).
  assert.match(modal, /tr\('fleet\.secretary\.name'\)/);
  assert.match(modal, /'pam'/);
  assert.match(modal, /config\.harnessHome/);
  assert.match(modal, /SECRETARY_ROLE/);
  const sheet = read('src/renderer/src/shell/HireSheet.tsx');
  assert.match(sheet, /roleLocked/, 'the role field is locked in the sheet');
  assert.match(read('src/shared/officeStaff.ts'), /export const SECRETARY_ROLE = '/);
});

/** Every new key, with its Arabic copy (the spec's words where it gives them). */
const NEW_AR = {
  'chat.group.status.research': 'السكرتير بيدوّر…',
  'chat.group.research.name': 'السكرتير',
  'chat.group.research.tag': 'ورقة البحث',
  'chat.group.research.readAll': 'اقرأ الكل',
  'chat.group.research.late': 'وصل متأخر',
  'chat.group.research.noSources': 'من غير مصادر',
  'chat.group.research.skip': 'كمّل من غير البحث',
  'chat.group.research.skipped.off': 'الاجتماع ده من غير بحث السكرتير',
  'chat.group.research.skipped.noSecretary': 'مفيش سكرتير، فالاجتماع ماشي من غير بحث',
  'chat.group.research.skipped.deadline': 'وقت البحث خلص، فالآراء بدأت من غير ورقة البحث',
  'chat.group.research.skipped.owner': 'كمّلت من غير البحث',
  'chat.group.followUps.title': 'أسئلة للسكرتير ({{n}})',
  'chat.group.followUps.failed': 'السكرتير ماقدرش يجاوب',
  'mission.meeting.research': 'بحث السكرتير',
  'mission.meeting.researchNeedsSecretary': 'عيّن السكرتير الأول',
  'mission.meeting.researchLength': 'وقت البحث',
  'mission.meeting.researchHint': 'السكرتير بيجمع الحقائق بمصادرها قبل الآراء، ومابيدّيش رأي.',
  'fleet.secretary.name': 'السكرتير',
  'fleet.secretary.hire': 'عيّن السكرتير',
  'fleet.secretary.hireBody': 'بيدوّر على الحقائق بمصادرها لاجتماعات الآراء وللمدير. مابيدّيش رأي ولا بيعدّل ملفات.',
  'hireSheet.secretaryFolder': 'السكرتير بيشتغل من مجلد المكتب، زي المدير.',
  'hireSheet.secretaryRole': 'دور السكرتير ثابت.',
  'hireSheet.secretaryIdTaken': 'فيه موظف تاني شايل معرّف السكرتير «secretary». شيله الأول، وبعدين عيّن السكرتير.'
};
const dig = (o, key) => key.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);
const vars = (s) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((x) => x[1]).sort();

test('every new string is in all 11 locales with the same placeholders, and the Arabic copy is as given', () => {
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json'));
  for (const [k, v] of Object.entries(NEW_AR)) assert.equal(dig(ar, k), v, `ar: ${k}`);
  for (const loc of LOCALES) {
    const json = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}.json`));
    for (const [k, v] of Object.entries(NEW_AR)) {
      const s = dig(json, k);
      assert.ok(typeof s === 'string' && s.trim(), `${loc}: ${k}`);
      assert.deepEqual(vars(s), vars(v), `${loc}: ${k} has exactly the placeholders ${vars(v).join(', ') || '(none)'}`);
    }
  }
});
