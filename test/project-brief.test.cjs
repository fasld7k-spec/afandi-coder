'use strict';

// The project brief and decision log (plan 2026-12-09: facts that arrived late as follow-up mail):
// src/shared/projectBrief.ts, src/main/projectBriefStore.ts, the "decision" field in normalize(),
// and the brief in an agent's per-turn context (src/core/hookServer.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const pb = loadTs('src/shared/projectBrief.ts');
const store = loadTs('src/main/projectBriefStore.ts');

test('a decision is one clean line; DECISION lines are read from a body, md-send\'s too', () => {
  assert.equal(pb.cleanDecision('  B2B\nfirst  '), 'B2B first');
  assert.equal(pb.cleanDecision(42), '');
  assert.equal(pb.cleanDecision('x'.repeat(500)).length, pb.DECISION_MAX);
  const body = 'Plan below.\nDECISION: B2B first\n- **DECISION:** no prod deploy without the owner\nnot a decision: x\n\nDecision: use the staging URL\nDECISION: B2B first';
  assert.deepEqual(pb.decisionLinesOf(body), ['B2B first', 'no prod deploy without the owner', 'use the staging URL']);
  assert.deepEqual(pb.decisionLinesOf('nothing here'), []);
  assert.equal(pb.decisionLine('2026-12-09T10:00:00.000Z', 'Sayed | god', 'B2B first'), '- 2026-12-09T10:00:00.000Z | Sayed / god | B2B first');
});

test('the context block: unfilled lines and the help line left out, capped, the newest five decisions', () => {
  const seed = pb.briefSeed({ id: 'shop', name: 'Shop', goal: 'Sell tea', cwd: 'D:/shop' });
  assert.match(seed, /- Live URL: _not set_/);
  const ctx = pb.briefForContext(seed);
  assert.match(ctx, /- Goal: Sell tea/);
  assert.match(ctx, /- Repo path: D:\/shop/);
  assert.ok(!ctx.includes('_not set_'));
  assert.ok(!ctx.includes('The manager keeps this current'));
  const long = pb.briefForContext(`# Brief\n${'- Fact: ' + 'ب'.repeat(3000)}`);
  assert.ok(Buffer.byteLength(long, 'utf8') <= pb.BRIEF_CONTEXT_MAX_BYTES);
  assert.match(long, /\[brief cut; read the whole file\]$/);
  const decisions = pb.decisionsSeed('Shop') + [1, 2, 3, 4, 5, 6, 7].map((i) => `- 2026-12-0${i}T00:00:00Z | god | d${i}`).join('\n');
  assert.deepEqual(pb.lastDecisions(decisions).map((l) => l.slice(-2)), ['d3', 'd4', 'd5', 'd6', 'd7']);
  const block = pb.briefContextBlock({ projectId: 'shop', projectName: 'Shop', brief: seed, decisions, briefPath: 'H:/p/brief.md', decisionsPath: 'H:/p/decisions.md' });
  assert.match(block, /^<project-brief project="shop">/);
  assert.match(block, /Latest decisions:\n- .* d3/);
  assert.match(block, /<\/project-brief>$/);
  assert.equal(pb.briefContextBlock({ projectId: 's', projectName: 'S', brief: '_x_\n- A: _not set_', decisions: '', briefPath: '', decisionsPath: '' }), null);
  assert.equal(pb.briefSignature(block), pb.briefSignature(String(block)));
  assert.notEqual(pb.briefSignature(block), pb.briefSignature(`${block} `));
});

test('the agent\'s project: its doing card first, done cards ignored, else its one team', () => {
  const projectOf = (c) => c.work;
  const cards = [
    { id: 'A-1', assignee: 'pam', status: 'done', work: 'old', updatedAt: '2026-12-09T00:00:00Z' },
    { id: 'A-2', assignee: 'pam', status: 'todo', work: 'later', updatedAt: '2026-12-08T00:00:00Z' },
    { id: 'A-3', assignee: 'pam', status: 'doing', work: 'shop', updatedAt: '2026-12-01T00:00:00Z' },
    { id: 'A-4', assignee: 'jim', status: 'doing', work: 'other' },
  ];
  assert.equal(pb.agentProjectFromCards('pam', cards, projectOf, () => 'team'), 'shop');
  assert.equal(pb.agentProjectFromCards('dwight', cards, projectOf, () => 'team'), 'team');
  assert.equal(pb.agentProjectFromCards('dwight', cards, projectOf, () => undefined), undefined);
});

/** A hive root on disk with one project, its team and a board; a stub HiveManager over it. */
function fixture(t, tasks = []) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-brief-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ projects: [
    { id: 'shop', name: 'Tea Shop', goal: 'Sell tea online', cwd: 'D:/shop', members: ['pam'] },
    { id: 'blog', name: 'Blog', goal: '', members: ['jim'] },
  ] }));
  const log = [];
  const hive = {
    root: () => root,
    registry: () => ({ godId: 'god', agents: { god: { id: 'god', name: 'Sayed', isGod: true }, pam: { id: 'pam', name: 'Pam', cwd: 'D:/shop/web' }, jim: { id: 'jim', name: 'Jim' }, dwight: { id: 'dwight', name: 'Dwight' } } }),
    tasks: () => ({ tasks }),
    appendLog: (e) => log.push(e),
  };
  return { root, hive, log };
}

test('decisions from mail go to the project\'s decisions.md once, in the hive, never in the repo', (t) => {
  const { root, hive, log } = fixture(t);
  const iso = '2026-12-09T10:00:00.000Z';
  assert.equal(store.recordMailDecisions(hive, { from: 'god', work: 'shop', body: 'Go.\nDECISION: B2B first', decision: 'No prod deploy without the owner' }, iso), 2);
  // The same DECISION line in mail to a second agent is not logged twice.
  assert.equal(store.recordMailDecisions(hive, { from: 'god', work: 'shop', body: 'DECISION: B2B first' }, iso), 0);
  // A worker's decision field lands in its own project when the mail names none.
  assert.equal(store.recordMailDecisions(hive, { from: 'pam', body: 'done', decision: 'Prices from the live site' }, iso), 1);
  const text = fs.readFileSync(path.join(root, 'projects', 'shop', 'decisions.md'), 'utf8');
  assert.match(text, /^# Decisions: Tea Shop/);
  assert.deepEqual(pb.lastDecisions(text), [
    '- 2026-12-09T10:00:00.000Z | Sayed (god) | No prod deploy without the owner',
    '- 2026-12-09T10:00:00.000Z | Sayed (god) | B2B first',
    '- 2026-12-09T10:00:00.000Z | Pam (pam) | Prices from the live site',
  ]);
  assert.ok(fs.existsSync(path.join(root, 'projects', 'shop', 'brief.md')));
  // No project to put it in: logged, nothing written.
  assert.equal(store.recordMailDecisions(hive, { from: 'god', body: 'DECISION: something' }, iso), 0);
  assert.ok(log.some((e) => e.kind === 'decision-no-project'));
  assert.equal(store.recordMailDecisions(hive, { from: 'god', work: 'shop', body: 'no decisions' }, iso), 0);
});

test('the brief block goes to the project\'s agents, not to the manager; the seed is never written over', (t) => {
  const { root, hive } = fixture(t, [{ id: 'B-1', assignee: 'jim', status: 'doing', work: 'shop' }]);
  const pam = store.projectBriefContext(hive, 'pam');
  assert.equal(pam.projectId, 'shop');
  assert.match(pam.text, /- Goal: Sell tea online/);
  assert.match(pam.text, /- Repo path: D:\/shop/);
  // Jim's open card is on the shop, though his team is the blog.
  assert.equal(store.projectBriefContext(hive, 'jim').projectId, 'shop');
  assert.equal(store.projectBriefContext(hive, 'god'), null);
  assert.equal(store.projectBriefContext(hive, 'dwight'), null);
  const bp = path.join(root, 'projects', 'shop', 'brief.md');
  fs.writeFileSync(bp, '# Brief\n- Live URL: https://tea.example\n- Git: not a git repo\n');
  store.ensureProjectFiles(root, { id: 'shop', name: 'Tea Shop', goal: 'x' });
  assert.match(fs.readFileSync(bp, 'utf8'), /not a git repo/);
  assert.match(store.projectBriefContext(hive, 'pam').text, /- Live URL: https:\/\/tea\.example/);
  assert.equal(store.ensureProjectFiles(root, { id: '../evil', name: 'x' }), false);
});

test('normalize keeps a clean "decision"; routing a mail appends it', (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-brief-hive-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ projects: [{ id: 'shop', name: 'Tea Shop', members: [] }] }));
  const m = hive.normalize({ to: 'god', body: 'x', decision: '  B2B\nfirst ' }, 'human');
  assert.equal(m.decision, 'B2B first');
  assert.equal(hive.normalize({ to: 'god', decision: '   ' }, 'human').decision, undefined);
  hive.send({ to: 'god', act: 'inform', subject: 's', body: 'x', work: 'shop', decision: 'Arabic first' }, 'human');
  assert.match(fs.readFileSync(path.join(root, 'projects', 'shop', 'decisions.md'), 'utf8'), /\| human \| Arabic first$/m);
});
