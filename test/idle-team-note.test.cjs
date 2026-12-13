'use strict';

// Owner, 9 Dec 2026: Super Plus put 21 agents on a project and one card on the board; 20 sat idle.
// The manager is now told, in its turn context, which members have no open card.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { idleTeamContext } = loadTs('src/main/projectBriefStore.ts');

/** extra: id -> extra registry fields (archived, stopped). */
function hiveWith(cards, members, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-'));
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ projects: [
    { id: 'p1', name: 'Site', goal: '', members, createdAt: 'x', updatedAt: 'x' }
  ] }));
  const agents = { god: { name: 'Sayed', isGod: true } };
  for (const m of members) agents[m] = { name: m.toUpperCase(), ...(extra[m] ?? {}) };
  return { root: () => root, registry: () => ({ godId: 'god', agents }), tasks: () => ({ tasks: cards }), appendLog: () => {} };
}

test('names the members with no open card in the wide modes', () => {
  const hive = hiveWith([{ id: 'HAG-3', status: 'doing', assignee: 'ali', reviewer: 'omar', project: 'p1' }], ['ali', 'omar', 'hoda', 'jim', 'god']);
  const got = idleTeamContext(hive, 'superPlus');
  assert.ok(got);
  assert.match(got.text, /\[IDLE TEAM\]/);
  assert.match(got.text, /4 members, 2 with an open card, 1 open card\(s\)\. No card: HODA, JIM\./);
  assert.equal(got.sig, 'p1:hoda,jim');
  assert.equal(idleTeamContext(hive, 'normal'), null);
  assert.equal(idleTeamContext(hive, 'higher'), null);
});

test('says nothing when the project has no open work or fewer than two are idle', () => {
  assert.equal(idleTeamContext(hiveWith([{ status: 'done', assignee: 'ali', project: 'p1' }], ['ali', 'hoda', 'jim']), 'superPlus'), null);
  assert.equal(idleTeamContext(hiveWith([{ status: 'doing', assignee: 'ali', coder: 'hoda', project: 'p1' }], ['ali', 'hoda', 'jim']), 'superPlus'), null);
});

// Controller's ruling 7 (2026-12-10): in Super Plus the "Now:" line must not ask for a writer per idle
// member (the line and md-team-lead: never more writers than independent pieces).
test('Super Plus asks for writers only for independent pieces; the other wide modes keep their text', () => {
  const hive = hiveWith([{ id: 'HAG-3', status: 'doing', assignee: 'ali', reviewer: 'omar', project: 'p1' }], ['ali', 'omar', 'hoda', 'jim']);
  const sp = idleTeamContext(hive, 'superPlus');
  assert.ok(sp);
  assert.match(sp.text, /a writer only for an independent piece/);
  assert.doesNotMatch(sp.text, /one per idle member/);
  const hp = idleTeamContext(hive, 'higherPlus');
  assert.ok(hp);
  assert.match(hp.text, /one per idle member/);
  assert.doesNotMatch(hp.text, /a writer only for an independent piece/);
});

// Final review fix wave (2026-12-10), item 3: reviewers sit in a card's "reviewer" field.
test('Super Plus gives the rest a reviewer seat on an open card, not a card of their own to review', () => {
  const hive = hiveWith([{ id: 'HAG-3', status: 'doing', assignee: 'ali', reviewer: 'omar', project: 'p1' }], ['ali', 'omar', 'hoda', 'jim']);
  const sp = idleTeamContext(hive, 'superPlus');
  assert.match(sp.text, /everyone else reads, gathers context, finds test cases, is named reviewer on an open card \(rule 12\) or its second reviewer\./);
  assert.doesNotMatch(sp.text, /gives a second opinion/);
});

// Item 2: finished temps stay in the registry archived; they are gone, not idle.
test('archived and stopped members are not listed as idle', () => {
  const cards = [{ id: 'HAG-3', status: 'doing', assignee: 'ali', project: 'p1' }];
  const got = idleTeamContext(hiveWith(cards, ['ali', 'hoda', 'jim', 'temp1', 'sam'], { temp1: { archived: true }, sam: { stopped: true } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /3 members, 1 with an open card, 1 open card\(s\)\. No card: HODA, JIM\./);
  assert.equal(got.sig, 'p1:hoda,jim');
  // With them gone, one idle member is too few for a note.
  assert.equal(idleTeamContext(hiveWith(cards, ['ali', 'hoda', 'temp1', 'sam'], { temp1: { archived: true }, sam: { stopped: true } }), 'superPlus'), null);
});

test('a card whose project is only in "work" counts as the project\'s open work', () => {
  const got = idleTeamContext(hiveWith([{ id: 'HAG-3', status: 'doing', assignee: 'ali', work: 'p1' }], ['ali', 'hoda', 'jim']), 'superPlus');
  assert.ok(got);
  assert.equal(got.sig, 'p1:hoda,jim');
});

test('the manager gets it once per change', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'src/core/hookServer.ts'), 'utf8');
  assert.match(src, /idleTeamContext\(this\.hive, String\(this\.getConfig\(\)\.managerMode/);
  assert.match(src, /last\.sig !== got\.sig/);
  assert.match(src, /\[style, identity, mode, roster, goal, brief, idle, team, checkpoint, steer\]/);
});

test('the roster tells the manager what each model is good at', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'src/main/hive/agentPrompt.ts'), 'utf8');
  assert.match(src, /bits\.push\(`good at: /);
  assert.match(src, /a\.modelBestFor \|\| a\.modelCan/);
  assert.match(src, /const MAX = 40;/);
});

test('Full Build shows on the manager page with the chat pane closed', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'src/renderer/src/shell/AgentWorkspace.tsx'), 'utf8');
  assert.match(src, /\{!chatOn && agent\.isGod && <div [^>]*><FullBuildBar \/><\/div>\}/);
});
