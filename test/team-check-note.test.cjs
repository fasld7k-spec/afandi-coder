'use strict';

// Super Plus (plan 2026-12-10, Task 3): each open card wants a reviewer on another engine than its
// writer's. The manager is told, in its turn context, which open cards lack one, once per change.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { teamCheckContext } = loadTs('src/main/projectBriefStore.ts');

/** agents: id -> extra registry fields (provider, archived, stopped). */
function hiveWith(cards, agents) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-check-'));
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ projects: [
    { id: 'p1', name: 'Site', goal: '', members: Object.keys(agents), createdAt: 'x', updatedAt: 'x' }
  ] }));
  const reg = { god: { name: 'Sayed', isGod: true, provider: 'gemini' }, helper: { name: 'Prep', isAssistant: true, provider: 'grok' } };
  for (const [id, extra] of Object.entries(agents)) reg[id] = { name: id.toUpperCase(), ...extra };
  return { root: () => root, registry: () => ({ godId: 'god', agents: reg }), tasks: () => ({ tasks: cards }), appendLog: () => {} };
}

const END = 'Set "reviewer" on each to an agent other than the writer, on another engine when one is free (L3-L4 for code), and tell both the card key; for risky pieces, after it passes, swap in a second reviewer on a third engine.';

test('an open card with no reviewer is named', () => {
  const hive = hiveWith([{ id: 'HAG-3', status: 'doing', coder: 'ali', project: 'p1' }], { ali: {}, hoda: { provider: 'codex' } });
  const got = teamCheckContext(hive, 'superPlus');
  assert.ok(got);
  assert.match(got.text, /\[TEAM CHECK\]/);
  assert.match(got.text, /HAG-3 \(Site\): no reviewer\./);
  assert.ok(got.text.endsWith(END));
  assert.equal(got.sig, 'HAG-3:none');
});

test('a reviewer on the writer\'s engine is named while another engine is live', () => {
  const card = { id: 'HAG-4', status: 'review', coder: 'ali', reviewer: 'omar', project: 'p1' };
  const got = teamCheckContext(hiveWith([card], { ali: { provider: 'claude' }, omar: { provider: 'claude' }, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-4 \(Site\): reviewer OMAR is on claude, like the writer ALI; another engine is on the floor \(codex\)\./);
  assert.equal(got.sig, 'HAG-4:same:omar');
});

test('no note when the only other engine is archived or stopped, or the reviewer is on another engine', () => {
  const card = { id: 'HAG-4', status: 'doing', coder: 'ali', reviewer: 'omar', project: 'p1' };
  assert.equal(teamCheckContext(hiveWith([card], { ali: {}, omar: {}, hoda: { provider: 'codex', archived: true } }), 'superPlus'), null);
  assert.equal(teamCheckContext(hiveWith([card], { ali: {}, omar: {}, hoda: { provider: 'codex', stopped: true } }), 'superPlus'), null);
  assert.equal(teamCheckContext(hiveWith([card], { ali: {}, omar: { provider: 'codex' } }), 'superPlus'), null);
  // The god and the prep assistant are on other engines here, and do not count as the floor.
  assert.equal(teamCheckContext(hiveWith([card], { ali: {}, omar: {} }), 'superPlus'), null);
});

test('assignee stands in for coder; no provider reads as claude; several engines sorted', () => {
  const card = { id: 'HAG-5', status: 'doing', assignee: 'ali', reviewer: 'omar', projectId: 'p1' };
  const got = teamCheckContext(hiveWith([card], { ali: {}, omar: {}, zed: { provider: 'grok' }, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-5 \(Site\): reviewer OMAR is on claude, like the writer ALI; another engine is on the floor \(codex, grok\)\./);
  assert.equal(got.sig, 'HAG-5:same:omar');
});

test('a card with no writer is skipped; the project falls back to its id, then to "no project"', () => {
  const agents = { ali: {}, hoda: { provider: 'codex' } };
  assert.equal(teamCheckContext(hiveWith([{ id: 'HAG-6', status: 'doing', project: 'p1' }], agents), 'superPlus'), null);
  const got = teamCheckContext(hiveWith([
    { id: 'HAG-7', status: 'doing', coder: 'ali', project: 'gone' },
    { id: 'HAG-8', status: 'doing', coder: 'ali' },
  ], agents), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-7 \(gone\): no reviewer\./);
  assert.match(got.text, /HAG-8 \(no project\): no reviewer\./);
  assert.equal(got.sig, 'HAG-7:none|HAG-8:none');
});

test('only open cards (doing, review) and only Super Plus', () => {
  const agents = { ali: {}, hoda: { provider: 'codex' } };
  for (const status of ['todo', 'blocked', 'done']) {
    assert.equal(teamCheckContext(hiveWith([{ id: 'HAG-3', status, coder: 'ali', project: 'p1' }], agents), 'superPlus'), null, status);
  }
  const hive = hiveWith([{ id: 'HAG-3', status: 'doing', coder: 'ali', project: 'p1' }], agents);
  for (const mode of ['higherPlus', 'speed', 'normal']) assert.equal(teamCheckContext(hive, mode), null, mode);
});

// Final review fix wave (2026-12-10), item 1: reading, context, test-case and final-review cards carry
// only an assignee; only a piece card (with "coder") wants a reviewer.
test('an assignee-only card with no reviewer is not a piece and gets no line', () => {
  const agents = { ali: {}, hoda: { provider: 'codex' } };
  assert.equal(teamCheckContext(hiveWith([{ id: 'HAG-9', status: 'doing', assignee: 'ali', project: 'p1' }], agents), 'superPlus'), null);
  assert.equal(teamCheckContext(hiveWith([{ id: 'HAG-9', status: 'review', assignee: 'hoda', project: 'p1' }], agents), 'superPlus'), null);
  // The same card with a coder is a piece.
  const got = teamCheckContext(hiveWith([{ id: 'HAG-9', status: 'doing', assignee: 'ali', coder: 'ali', project: 'p1' }], agents), 'superPlus');
  assert.ok(got);
  assert.equal(got.sig, 'HAG-9:none');
});

// Item 6: rule 12, never the author, whatever engines are on the floor.
test('a card whose reviewer is its own writer is named, with no other engine on the floor', () => {
  const got = teamCheckContext(hiveWith([{ id: 'HAG-10', status: 'review', coder: 'ali', reviewer: 'ali', project: 'p1' }], { ali: {} }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-10 \(Site\): the reviewer is the writer ALI\./);
  assert.doesNotMatch(got.text, /another engine is on the floor \(/);
  assert.equal(got.sig, 'HAG-10:self');
  assert.ok(got.text.endsWith(END));
  // Live-check fix: an assignee-only card (the final-review card: assignee = reviewer, no coder) is not
  // self review, even with another engine on the floor.
  assert.equal(teamCheckContext(hiveWith([{ id: 'HAG-11', status: 'doing', assignee: 'omar', reviewer: 'omar', project: 'p1' }], { omar: {}, hoda: { provider: 'codex' } }), 'superPlus'), null);
  // A coder reviewing their own piece is still named, whoever the assignee is.
  const coderSelf = teamCheckContext(hiveWith([{ id: 'HAG-11', status: 'doing', assignee: 'hoda', coder: 'omar', reviewer: 'omar', project: 'p1' }], { omar: {}, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(coderSelf);
  assert.match(coderSelf.text, /HAG-11 \(Site\): the reviewer is the writer OMAR\./);
  assert.equal(coderSelf.sig, 'HAG-11:self');
});

// Item 7: rule 15 puts the project id in "work".
test('the project is read from "work" when "project" and "projectId" are missing', () => {
  const got = teamCheckContext(hiveWith([{ id: 'HAG-12', status: 'doing', coder: 'ali', work: 'p1' }], { ali: {}, hoda: { provider: 'codex' } }), 'superPlus');
  assert.ok(got);
  assert.match(got.text, /HAG-12 \(Site\): no reviewer\./);
  // "project" still wins over "work".
  const both = teamCheckContext(hiveWith([{ id: 'HAG-13', status: 'doing', coder: 'ali', project: 'gone', work: 'p1' }], { ali: {}, hoda: { provider: 'codex' } }), 'superPlus');
  assert.match(both.text, /HAG-13 \(gone\): no reviewer\./);
});

test('the manager gets it once per change', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'src/core/hookServer.ts'), 'utf8');
  assert.match(src, /teamCheckContext\(this\.hive, String\(this\.getConfig\(\)\.managerMode/);
  assert.match(src, /deliveredTeamCheckByAgent/);
  assert.match(src, /kind: 'team-check-note'/);
  assert.match(src, /\[style, identity, mode, roster, goal, brief, idle, team, checkpoint, steer\]/);
});
