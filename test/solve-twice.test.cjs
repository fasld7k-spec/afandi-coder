'use strict';

/**
 * G3 (office cleanup 2026-12-10): two solutions for a hard card. The manager may mark a hard or
 * risky card "solveTwice" with "coders": [a, b]: two writers on different engines solve it alone in
 * their own worktrees and branches, one reviewer (neither of them) compares both against "doneWhen"
 * and picks or merges, the winner becomes "coder", the other branch is deleted. Never in Super
 * savings; it counts as two writers against the caps.
 *
 * Pinned here: the tolerant reader (src/shared/solveTwice.ts), the ledger parser keeping it, the
 * Super Plus team notes knowing it (one mechanism with the second reviewer), the manager's rule,
 * the savings lines, PROTOCOL.md, the md-team-lead skill, the board card, the task sheet and the
 * strings in every locale.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const st = loadTs('src/shared/solveTwice.ts');
const { parseTasks } = loadTs('src/renderer/src/store/taskLedger.ts');
const { teamCheckContext, idleTeamContext } = loadTs('src/main/projectBriefStore.ts');
const L = loadTs('src/shared/savingsLines.ts');

/* ---- the reader ----------------------------------------------------------- */

test('the writers: a list or one text, trimmed, deduped, at most two', () => {
  assert.deepEqual(st.parseCoders([' ali ', 'omar']), ['ali', 'omar']);
  assert.deepEqual(st.parseCoders(['ali', 7, null, '', 'ali', 'omar', 'hoda']), ['ali', 'omar']);
  assert.deepEqual(st.parseCoders('ali, omar'), ['ali', 'omar']);
  assert.deepEqual(st.parseCoders('ali & omar'), ['ali', 'omar']);
  assert.deepEqual(st.parseCoders('ali\nomar;hoda'), ['ali', 'omar']);
  for (const raw of [undefined, null, 42, {}, [], '', '  ']) assert.deepEqual(st.parseCoders(raw), [], JSON.stringify(raw));
  assert.equal(st.SOLVE_TWICE_WRITERS, 2);
});

test('a card is solved twice only with the flag', () => {
  assert.deepEqual(st.parseSolveTwice({ solveTwice: true, coders: ['ali', 'omar'] }), { coders: ['ali', 'omar'] });
  assert.deepEqual(st.parseSolveTwice({ solve_twice: 'yes', coders: 'ali omar' }), { coders: ['ali', 'omar'] });
  assert.deepEqual(st.parseSolveTwice({ solveTwice: 'True' }), { coders: [] });
  assert.deepEqual(st.parseSolveTwice({ solveTwice: true, coders: ['ali'] }), { coders: ['ali'] });
});

test('an ordinary card reads as null, never a throw', () => {
  for (const card of [undefined, null, 3, 'x', [], {}, { coder: 'ali' }, { coders: ['ali'] }, { solveTwice: 1 }, { solveTwice: 'maybe' }]) {
    assert.equal(st.parseSolveTwice(card), null, JSON.stringify(card));
  }
  // Fix round 1, item 6: the flag is required; two names in "coders" alone do not turn it on.
  for (const card of [{ coders: ['ali', 'omar'] }, { coders: 'ali omar' }, { solveTwice: false, coders: ['ali', 'omar'] }, { solveTwice: 'no', coders: ['ali', 'omar'] }]) {
    assert.equal(st.parseSolveTwice(card), null, JSON.stringify(card));
  }
});

test('both writers own the card until the pick sets "coder"; then nobody but the winner', () => {
  assert.deepEqual(st.writersBeforePick({ solveTwice: true, coders: ['ali', 'omar'], assignee: 'ali' }), ['ali', 'omar']);
  assert.deepEqual(st.writersBeforePick({ solveTwice: true, coders: ['ali', 'omar'], coder: 'omar', assignee: 'omar' }), []);
  assert.deepEqual(st.writersBeforePick({ coders: ['ali', 'omar'] }), []);
  assert.deepEqual(st.writersBeforePick(null), []);
});

test('parseTasks keeps the flag and both writers, and leaves the keys off an ordinary card', () => {
  const [a, b, c] = parseTasks({ tasks: [
    { id: 'a', solveTwice: true, coders: ['ali', 'omar'] },
    { id: 'b', solve_twice: 'yes' },
    { id: 'c', coders: ['ali', 'omar'] }
  ] });
  assert.equal(a.solveTwice, true);
  assert.deepEqual(a.coders, ['ali', 'omar']);
  assert.equal(b.solveTwice, true);
  assert.equal('coders' in b, false);
  // Absent, not undefined: a key holding undefined would ride a spread over the on-disk card.
  assert.equal('solveTwice' in c, false);
  assert.equal('coders' in c, false);
});

/* ---- the team notes: one mechanism with Super Plus ------------------------ */

/** Fix round 1, item 7: each test's temp hive is removed when the test ends. */
function hiveWith(t, cards, agents) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'solve-twice-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ projects: [
    { id: 'p1', name: 'Site', goal: '', members: Object.keys(agents), createdAt: 'x', updatedAt: 'x' }
  ] }));
  const reg = { god: { name: 'Sayed', isGod: true, provider: 'gemini' } };
  for (const [id, extra] of Object.entries(agents)) reg[id] = { name: id.toUpperCase(), ...extra };
  return { root: () => root, registry: () => ({ godId: 'god', agents: reg }), tasks: () => ({ tasks: cards }), appendLog: () => {} };
}

const TWICE_END = 'A card solved twice ("solveTwice") needs two writers on different engines in "coders" and one reviewer who is neither.';

test('a card solved twice by two engines, reviewed by a third agent, is fine', (t) => {
  const card = { id: 'HAG-20', status: 'doing', solveTwice: true, coders: ['ali', 'hoda'], assignee: 'ali', reviewer: 'zed', project: 'p1' };
  const agents = { ali: {}, hoda: { provider: 'codex' }, zed: { provider: 'grok' } };
  assert.equal(teamCheckContext(hiveWith(t, [card], agents), 'superPlus'), null);
});

test('a card solved twice with no reviewer is named, though it has no "coder" yet', (t) => {
  const card = { id: 'HAG-21', status: 'doing', solveTwice: true, coders: ['ali', 'hoda'], assignee: 'ali', project: 'p1' };
  const got = teamCheckContext(hiveWith(t, [card], { ali: {}, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-21 \(Site\): no reviewer\./);
  assert.equal(got.sig, 'HAG-21:none');
  assert.ok(got.text.endsWith(TWICE_END));
});

test('the reviewer may be neither writer', (t) => {
  const card = { id: 'HAG-22', status: 'review', solveTwice: true, coders: ['ali', 'hoda'], assignee: 'ali', reviewer: 'hoda', project: 'p1' };
  const got = teamCheckContext(hiveWith(t, [card], { ali: {}, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-22 \(Site\): the reviewer is the writer HODA\./);
  assert.equal(got.sig, 'HAG-22:self');
});

test('two writers on one engine are named while another engine is on the floor', (t) => {
  const card = { id: 'HAG-23', status: 'doing', solveTwice: true, coders: ['ali', 'omar'], reviewer: 'hoda', project: 'p1' };
  const got = teamCheckContext(hiveWith(t, [card], { ali: {}, omar: {}, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-23 \(Site\): both writers ALI and OMAR are on claude; another engine is on the floor \(codex\)\./);
  assert.equal(got.sig, 'HAG-23:twin');
  // With no other engine on the floor it is the best there is.
  assert.equal(teamCheckContext(hiveWith(t, [card], { ali: {}, omar: {}, hoda: {} }), 'superPlus'), null);
});

test('a reviewer on a writer\'s engine is named only while an engine neither writer uses is free', (t) => {
  const card = { id: 'HAG-24', status: 'doing', solveTwice: true, coders: ['ali', 'hoda'], reviewer: 'omar', project: 'p1' };
  const got = teamCheckContext(hiveWith(t, [card], { ali: {}, hoda: { provider: 'codex' }, omar: {}, zed: { provider: 'grok' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-24 \(Site\): reviewer OMAR is on claude, like the writer ALI; another engine is on the floor \(grok\)\./);
  assert.equal(got.sig, 'HAG-24:same:omar');
  // Only the writers' two engines on the floor: the reviewer shares one of them, and that is fine.
  assert.equal(teamCheckContext(hiveWith(t, [card], { ali: {}, hoda: { provider: 'codex' }, omar: {} }), 'superPlus'), null);
});

test('a card flagged but short of two writers is named', (t) => {
  const card = { id: 'HAG-25', status: 'doing', solveTwice: true, coders: ['ali'], reviewer: 'hoda', project: 'p1' };
  const got = teamCheckContext(hiveWith(t, [card], { ali: {}, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-25 \(Site\): solved twice, but "coders" does not name two writers\./);
  assert.equal(got.sig, 'HAG-25:coders');
});

test('after the pick ("coder" set to the winner) the card is checked as one piece', (t) => {
  const card = { id: 'HAG-26', status: 'review', solveTwice: true, coders: ['ali', 'omar'], coder: 'ali', reviewer: 'ali', project: 'p1' };
  const got = teamCheckContext(hiveWith(t, [card], { ali: {}, omar: {}, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-26 \(Site\): the reviewer is the writer ALI\./);
  // The writers' engines no longer matter: the other branch is gone.
  assert.doesNotMatch(got.text, /both writers/);
  assert.equal(got.sig, 'HAG-26:self');
  // An ordinary card's note keeps its old ending.
  assert.ok(!got.text.endsWith(TWICE_END));
});

test('both writers of an open card solved twice count as busy until the pick', (t) => {
  const card = { id: 'HAG-27', status: 'doing', solveTwice: true, coders: ['ali', 'hoda'], assignee: 'ali', reviewer: 'omar', project: 'p1' };
  const got = idleTeamContext(hiveWith(t, [card], { ali: {}, hoda: {}, omar: {}, jim: {}, zed: {} }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /No card: JIM, ZED\./);
  assert.equal(got.sig, 'p1:jim,zed');
});

// Fix round 1, item 3: after the pick ("coder" and "assignee" the winner) the loser has no card.
test('after the pick only the winner is busy; the other writer is idle again', (t) => {
  const card = { id: 'HAG-28', status: 'review', solveTwice: true, coders: ['ali', 'hoda'], coder: 'ali', assignee: 'ali', reviewer: 'omar', project: 'p1' };
  const got = idleTeamContext(hiveWith(t, [card], { ali: {}, hoda: {}, omar: {}, jim: {} }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /No card: HODA, JIM\./);
  assert.equal(got.sig, 'p1:hoda,jim');
});

/* ---- Full Build (fix round 1, item 2) ------------------------------------------- */

function buildHive(t, cards) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'solve-twice-build-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  const sent = [];
  const log = [];
  const agents = { god: { id: 'god', isGod: true }, ali: { id: 'ali', cwd: home }, hoda: { id: 'hoda', cwd: home } };
  const hive = {
    root: () => root,
    registry: () => ({ godId: 'god', agents }),
    tasks: () => ({ tasks: cards }),
    inbox: () => [],
    send: (m, from) => { sent.push({ ...m, from }); log.push({ kind: 'message', from, to: m.to, act: m.act }); return m; },
    appendLog: (e) => log.push(e),
    logTail: (n = 200) => log.slice(-n),
  };
  return { hive, sent };
}

const twiceCard = (extra = {}) => ({ id: 'HAG-30', title: 'Parser', status: 'doing', solveTwice: true, coders: ['ali', 'hoda'], assignee: 'ali', dependsOn: [], ...extra });

test('Full Build: before the pick the writer who is not the assignee has the card, never "make one"', (t) => {
  const { openCardsOf, agentStartText } = loadTs('src/shared/agentBuild.ts');
  const view = { id: 'HAG-30', title: 'Parser', status: 'doing', assignee: 'ali', coders: ['ali', 'hoda'], dependsOn: [] };
  assert.deepEqual(openCardsOf('hoda', [view]), ['HAG-30']);
  assert.deepEqual(openCardsOf('ali', [view]), ['HAG-30']);
  assert.doesNotMatch(agentStartText([view]), /You have no card for this task yet/);
  const store = loadTs('src/main/agentBuildStore.ts');
  const f = buildHive(t, [twiceCard()]);
  const r = store.agentBuildSet(f.hive, 'hoda', true, '2026-12-10T10:00:00.000Z');
  assert.equal(r.ok, true);
  assert.ok(f.sent[0].body.includes('HAG-30'), f.sent[0].body);
  assert.doesNotMatch(f.sent[0].body, /You have no card for this task yet/);
});

test('Full Build: after the pick only the winner has the card', (t) => {
  const store = loadTs('src/main/agentBuildStore.ts');
  const picked = twiceCard({ coder: 'hoda', assignee: 'hoda' });
  assert.equal(store.agentBuildSet(buildHive(t, [picked]).hive, 'ali', true, '2026-12-10T10:00:00.000Z').ok, false);
  assert.equal(store.agentBuildSet(buildHive(t, [picked]).hive, 'hoda', true, '2026-12-10T10:00:00.000Z').ok, true);
});

/* ---- the recovery handoff (fix round 1, item 4) ---------------------------------- */

test('a writer hands on its place in "coders", and "assignee" only when it holds it', () => {
  const { handoffPatch, doingCardsOf } = loadTs('src/shared/recovery.ts');
  const card = { id: 'HAG-31', status: 'doing', solveTwice: true, coders: ['ali', 'hoda'], assignee: 'ali' };
  assert.deepEqual(handoffPatch(card, 'hoda', 'hoda2'), { coders: ['ali', 'hoda2'] });
  assert.deepEqual(handoffPatch(card, 'ali', 'ali2'), { assignee: 'ali2', coders: ['ali2', 'hoda'] });
  // Never to the other writer before the pick: the two solutions stay apart.
  assert.equal(handoffPatch(card, 'hoda', 'ali'), null);
  // After the pick (writersBeforePick is empty) the winner's card may go to the other writer; "coders" stays as it is.
  const picked = { ...card, coder: 'hoda', assignee: 'hoda' };
  assert.deepEqual(handoffPatch(picked, 'hoda', 'ali'), { assignee: 'ali', coder: 'ali' });
  assert.deepEqual(handoffPatch(picked, 'ali', 'zed'), { coders: ['zed', 'hoda'] });
  // An ordinary card is as before.
  assert.deepEqual(handoffPatch({ id: 'X', assignee: 'a', coder: 'a' }, 'a', 'b'), { assignee: 'b', coder: 'b' });
  // The writer who is not the assignee is on the card, so a stall or a limit hit hands it on too.
  assert.deepEqual(doingCardsOf('hoda', [card]).map((c) => c.id), ['HAG-31']);
  // After the pick only the winner is.
  assert.deepEqual(doingCardsOf('hoda', [{ ...card, coder: 'ali' }]), []);
  const src = read('src/main/autoRecover.ts');
  assert.match(src, /const patch = handoffPatch\(card, from\.id, to\.id\);/);
});

/* ---- the board filter (ruling 13 B) ------------------------------------------- */

test('the board\'s agent filter finds a card solved twice by either writer', () => {
  const bm = loadTs('src/renderer/src/views/boardModel.ts');
  const base = { title: 'x', status: 'doing', dependsOn: [], priority: 3, createdAt: '2026-12-10T00:00:00Z' };
  const tasks = [
    { ...base, id: 'a', assignee: 'ali', solveTwice: true, coders: ['ali', 'hoda'] },
    { ...base, id: 'b', assignee: 'omar' }
  ];
  const ctx = { now: Date.parse('2026-12-10T12:00:00Z'), projectOf: () => undefined };
  const pick = (assignee) => bm.filterTasks(tasks, { ...bm.DEFAULT_FILTER, assignee }, ctx).map((x) => x.id);
  assert.deepEqual(pick('hoda'), ['a']);
  assert.deepEqual(pick('ali'), ['a']);
  assert.deepEqual(pick('omar'), ['b']);
  assert.deepEqual(bm.cardAgents(tasks[0]), ['ali', 'hoda']);
  assert.match(read('src/renderer/src/views/BoardView.tsx'), /for \(const id of cardAgents\(task\)\) ids\.add\(id\)/);
});

test('the board after the pick: only the winner holds the card and the two-writers line goes; Unassigned means nobody holds it', () => {
  const bm = loadTs('src/renderer/src/views/boardModel.ts');
  const base = { title: 'x', status: 'doing', dependsOn: [], priority: 3, createdAt: '2026-12-10T00:00:00Z' };
  const before = { ...base, id: 'a', assignee: 'ali', solveTwice: true, coders: ['ali', 'hoda'] };
  const picked = { ...before, id: 'p', coder: 'hoda', assignee: 'hoda' };
  const unnamed = { ...base, id: 'u', solveTwice: true }; // flag set, writers not named yet
  const writersOnly = { ...base, id: 'w', solveTwice: true, coders: ['ali', 'hoda'] }; // no assignee yet
  const plain = { ...base, id: 'n' };
  assert.deepEqual(bm.cardAgents(picked), ['hoda']);
  assert.deepEqual(bm.cardWriters(before), ['ali', 'hoda']);
  assert.equal(bm.cardWriters(picked), undefined);
  assert.deepEqual(bm.cardWriters(unnamed), []);
  assert.equal(bm.cardWriters(plain), undefined);
  const ctx = { now: Date.parse('2026-12-10T12:00:00Z'), projectOf: () => undefined };
  const pick = (assignee) => bm.filterTasks([before, picked, unnamed, writersOnly, plain], { ...bm.DEFAULT_FILTER, assignee }, ctx).map((x) => x.id);
  assert.deepEqual(pick('ali'), ['a', 'w']);
  // A card held only through its writers is not unassigned.
  assert.deepEqual(pick(bm.UNASSIGNED), ['u', 'n']);
  assert.match(read('src/renderer/src/views/BoardView.tsx'), /writers=\{cardWriters\(task\)\?\.map\(/);
});

/* ---- what the manager is told ------------------------------------------------ */

test('the manager\'s rule 12: when, in two sentences; the fields in rule 7; the steps in PROTOCOL.md', () => {
  const prompt = read('src/main/hive/agentPrompt.ts');
  const rule = /'12\. REVIEW BEFORE DONE\.([^'\\]|\\.)*'/.exec(prompt);
  assert.ok(rule, 'rule 12');
  const r = rule[0];
  const two = r.slice(r.indexOf('TWO SOLUTIONS'));
  assert.ok(two.length > 0 && two.length < 600, `short: ${two.length}`);
  assert.match(two, /TWO SOLUTIONS \(fields in rule 7\)/);
  assert.match(two, /different engines/);
  assert.match(two, /own worktree and branch and report only to you/);
  assert.match(two, /a public interface/);
  assert.match(two, /fix loop failed three times/);
  assert.match(two, /neither writer/);
  assert.match(two, /two writers against the caps/);
  assert.match(two, /never when your \[SAVINGS MODE\] line forbids it/);
  assert.match(two, /PROTOCOL\.md \("Two solutions for a hard card"\) has the steps from the pick to the cleanup, in order\./);
  // The steps are said once, in PROTOCOL.md (the next test), not again here.
  assert.doesNotMatch(r, /git worktree remove|"coders"|"solveTwice"/);
  // Rule 7 has the card's fields together.
  const r7 = /'7\. TASKS\.JSON:([^'\\]|\\.)*'/.exec(prompt)[0];
  assert.match(r7, /"doneWhen": 1 to 5 short, measurable checks/);
  assert.match(r7, /and "kind" \(rule 10\)/);
  assert.match(r7, /A card solved twice \(rule 12\) gets "solveTwice": true, "coders": \[its two writers\] instead of one "coder", and "assignee" = the first writer until the pick\./);
});

// Ruling 13 A: a manager mode other than Normal overrides savings, so the ban holds only while Super savings is in force.
test('the ban rides only the Super savings line in force (the Normal manager mode)', () => {
  assert.match(L.SUPER_LINE_GOD, /No card is solved twice/);
  assert.equal(L.savingsLineFor({ savingsMode: 'super', managerMode: 'normal' }, true), L.SUPER_LINE_GOD);
  assert.equal(L.WASTE_SUPER_LINE_GOD, undefined);
  for (const m of ['higher', 'higherPlus', 'superPlus', 'speed']) {
    assert.equal(L.savingsLineFor({ savingsMode: 'super', managerMode: m }, true), L.WASTE_LINE_GOD, m);
  }
  assert.doesNotMatch(L.SAVINGS_LINE_GOD, /solved twice/);
  assert.doesNotMatch(L.WASTE_LINE_GOD, /solved twice/);
});

test('PROTOCOL.md tells every agent how a card solved twice runs, in the same order', () => {
  const docs = read('src/main/hive/docs.ts');
  assert.ok(docs.includes('## Two solutions for a hard card'));
  const sec = docs.slice(docs.indexOf('## Two solutions for a hard card'));
  // The source escapes the template literal's backticks; lines are joined.
  const body = sec.slice(0, sec.indexOf('\n## ', 4)).replace(/\\`/g, '`').replace(/\s+/g, ' ');
  assert.match(body, /`"solveTwice": true`/);
  assert.match(body, /`"coders"/);
  assert.match(body, /own worktree and branch/);
  assert.match(body, /equal terms/);
  assert.match(body, /does not read the other's branch or mail anyone but god about the card/);
  assert.match(body, /reports done only to god/);
  assert.match(body, /neither writer/);
  assert.match(body, /Its `Verdict:` line judges the picked branch: `Verdict: changes needed` starts the fix loop on it/);
  assert.match(body, /When neither branch meets every check, it says so and picks the closer one/);
  // "Colleagues talk directly" names the one exception, so the two sections do not contradict each other.
  const peers = docs.slice(docs.indexOf('## Colleagues talk directly'));
  const peerBody = peers.slice(0, peers.indexOf('\n## ', 4));
  assert.match(peerBody, /One exception: before the pick, the two writers of a card solved twice mail only god about it \(above\)\./);
  const order = [
    /`Pick: <writer id>` and what the winner should take from the other branch/,
    /God sets `"coder"` and `"assignee"` to the winner/,
    /who folds in what was named/,
    /loop above runs on the winner's branch/,
    /After the merge god tells the other writer to stop/,
    /removes its worktree \(`git worktree remove`\), then deletes its branch/
  ].map((re) => { const m = re.exec(body); assert.ok(m, String(re)); return m.index; });
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in this order');
});

test('the team lead skill has two solutions beside the second reviewer, as one method', () => {
  const skill = read('resources/skills/md-team-lead/SKILL.md');
  assert.match(skill, /\*\*Two solutions\.\*\*/);
  assert.match(skill, /"solveTwice": true/);
  assert.match(skill, /"coders"/);
  assert.match(skill, /reporting only to you/);
  assert.match(skill, /counts as two writers/);
  assert.match(skill, /PROTOCOL\.md/);
  // The skill is for Super Plus, which always overrides savings (ruling 13 A): no Super savings ban in it.
  assert.doesNotMatch(skill, /Super savings/);
  const bullet = /\*\*Two solutions\.\*\*[^\n]*/.exec(skill)[0];
  const order = [
    /picks one and what to take from the other/,
    /the winner becomes "coder" and "assignee"/,
    /folds that in/,
    /the loop runs on its branch/,
    /After the merge, stop the other writer/,
    /remove its worktree and branch/
  ].map((re) => { const m = re.exec(bullet); assert.ok(m, String(re)); return m.index; });
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in this order');
  // The fix loop's third failed round may turn to it.
  assert.match(skill, /After the third failed round[^\n]*solve it twice/);
  // One method: the risky-piece bullet offers both.
  assert.match(skill, /second reviewer[^\n]*or two solutions/);
});

/* ---- the board and the sheet ---------------------------------------------------- */

test('the board card and the task sheet show both writers', () => {
  const board = read('src/renderer/src/views/BoardView.tsx');
  assert.match(board, /cardWriters\(task\)/); // both writers until the pick (boardModel.cardWriters)
  assert.match(board, /t\('board\.solveTwice', \{ names:/);
  const css = read('src/renderer/src/views/board.css');
  assert.match(css, /\.mc-board-card-twice\b/);
  const sheet = read('src/renderer/src/components/TasksKanban.tsx');
  assert.match(sheet, /task\.solveTwice/);
  assert.match(sheet, /t\('kanban\.solveTwice'\)/);
  const overlay = read('src/renderer/src/components/TaskDetailOverlay.tsx');
  assert.match(overlay, /coderNames=/);
});

test('every locale carries the two-solution strings', () => {
  const dir = path.join(ROOT, 'src/renderer/src/i18n/locales');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    assert.equal(typeof j.kanban.solveTwice, 'string', `${file} kanban.solveTwice`);
    assert.match(j.board.solveTwice, /\{\{names\}\}/, `${file} board.solveTwice`);
  }
  const ar = JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8'));
  assert.match(ar.kanban.solveTwice, /[؀-ۿ]/, 'Arabic is written in Arabic');
  assert.match(ar.board.solveTwice, /[؀-ۿ]/, 'Arabic is written in Arabic');
});
