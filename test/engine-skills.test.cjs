'use strict';
/** Every engine reaches every skill (src/shared/agentSkills.ts, src/main/skillsSync.ts), and the
 *  model record store reads a hive (src/main/modelRecordStore.ts). Temp folders only: the real home
 *  is never passed in. */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const load = require('./load-ts.cjs');
const sk = load('src/shared/agentSkills.ts');
const sync = load('src/main/skillsSync.ts');
const store = load('src/main/modelRecordStore.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.stack}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-engine-skills-'));
const realHome = os.homedir();
const skill = (root, folder, name, desc) => {
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  fs.writeFileSync(path.join(root, folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nbody\n`);
};

test('each engine reaches the skills its CLI reads', () => {
  assert.strictEqual(sk.skillsReach('claude'), 'claude');
  assert.strictEqual(sk.skillsReach(undefined), 'claude');
  assert.strictEqual(sk.skillsReach('opencode'), 'claude');
  for (const p of ['codex', 'gemini', 'antigravity', 'qwen']) assert.strictEqual(sk.skillsReach(p), 'agents');
  for (const p of ['grok', 'kimi', 'crush', 'pi', 'copilot', 'cursor', 'custom']) assert.strictEqual(sk.skillsReach(p), 'index');
});

test('the brief line: index engines read SKILLS.md; turned off skills are named; Claude gets none without extras', () => {
  const idx = 'H:/hive/SKILLS.md';
  const line = sk.skillsPromptLine('kimi', idx, ['ponytail', 'bad name!']);
  assert.strictEqual(line, `SKILLS: read ${idx}; when a skill fits, open its SKILL.md and follow it. Turned off for you, do not use: ponytail.`);
  assert.match(sk.skillsPromptLine('codex', idx, []), /~\/\.agents\/skills/);
  assert.strictEqual(sk.skillsPromptLine('claude', idx, ['x']), '');
  assert.match(sk.skillsPromptLine('claude', idx, [], 3), /3 of them are not in your own list/);
  assert.strictEqual(sk.skillsPromptLine('opencode', idx, ['x']), 'SKILLS: Turned off for you, do not use: x.');
  assert.strictEqual(sk.skillsPromptLine('opencode', idx, []), '');
});

test('mirror links only the missing skills, never touches what is there, and is idempotent', () => {
  const home = path.join(tmp, 'home1');
  const claude = sync.claudeSkillsDir(home);
  const agents = sync.agentsSkillsDir(home);
  skill(claude, 'alpha', 'alpha', 'A skill.');
  skill(claude, 'beta', 'beta', 'B skill.');
  fs.mkdirSync(path.join(claude, 'not-a-skill'), { recursive: true }); // no SKILL.md
  skill(agents, 'beta', 'beta', 'The owner\'s own beta.');
  const first = sync.mirrorSkills(claude, agents);
  assert.deepStrictEqual(first.linked, ['alpha']);
  assert.deepStrictEqual(first.failed, []);
  assert.ok(fs.lstatSync(path.join(agents, 'alpha')).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(agents, 'alpha', 'SKILL.md')));
  assert.match(fs.readFileSync(path.join(agents, 'beta', 'SKILL.md'), 'utf8'), /owner's own beta/);
  assert.ok(!fs.existsSync(path.join(agents, 'not-a-skill')));
  assert.deepStrictEqual(sync.mirrorSkills(claude, agents).linked, []);
  // The source is untouched.
  assert.deepStrictEqual(fs.readdirSync(claude).sort(), ['alpha', 'beta', 'not-a-skill']);
});

test('prepareEngineSkills: links for an ~/.agents engine, writes SKILLS.md, logs, counts what is outside', () => {
  const home = path.join(tmp, 'home2');
  const root = path.join(tmp, 'hive2');
  fs.mkdirSync(root, { recursive: true });
  skill(sync.claudeSkillsDir(home), 'alpha', 'Alpha', 'Does alpha things.');
  skill(sync.agentsSkillsDir(home), 'gamma', 'gamma', 'Only in agents.');
  const logs = [];
  // Claude: nothing linked, SKILLS.md written, gamma is outside its folder.
  const c = sync.prepareEngineSkills('claude', { root, home, log: (e) => logs.push(e), mirror: true });
  assert.strictEqual(c.extra, 1);
  assert.ok(!fs.existsSync(path.join(sync.agentsSkillsDir(home), 'alpha')));
  const text = fs.readFileSync(path.join(root, 'SKILLS.md'), 'utf8');
  assert.match(text, /`Alpha` — Does alpha things\. — .*alpha[\\/]SKILL\.md/);
  assert.match(text, /`gamma`/);
  assert.strictEqual(sync.lastSkillsExtra('claude'), 1);
  // Codex: alpha is linked into ~/.agents/skills, and the link is logged.
  const x = sync.prepareEngineSkills('codex', { root, home, log: (e) => logs.push(e), mirror: true });
  assert.deepStrictEqual(x.mirror.linked, ['alpha']);
  assert.strictEqual(x.extra, 0);
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].kind, 'skills-linked');
  // Index engines: everything is outside.
  assert.strictEqual(sync.prepareEngineSkills('kimi', { root, home, mirror: true }).extra, 2);
  // Outside the app (no Electron) and with no explicit `mirror`, nothing is linked.
  const home3 = path.join(tmp, 'home3');
  skill(sync.claudeSkillsDir(home3), 'delta', 'delta', 'd');
  const y = sync.prepareEngineSkills('gemini', { root, home: home3 });
  assert.strictEqual(y.mirror, undefined);
  assert.ok(!fs.existsSync(sync.agentsSkillsDir(home3)));
});

test('the model record store reads tasks, mail and the log of a hive', () => {
  const root = path.join(tmp, 'hive4');
  const now = Date.now();
  fs.mkdirSync(path.join(root, 'agents', 'r', 'outbox', '.sent'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks: [{ id: 'HAG-1', status: 'done', coder: 'a', reviewer: 'r', doneAt: new Date(now).toISOString() }] }));
  fs.writeFileSync(path.join(root, 'agents', 'r', 'outbox', '.sent', 'm1.json'), JSON.stringify({ from: 'r', to: 'god', act: 'done', subject: 'review', body: 'passes', work: 'HAG-1', created_at: new Date(now).toISOString() }));
  fs.writeFileSync(path.join(root, 'log.jsonl'), [
    JSON.stringify({ ts: now, kind: 'spawn', agentId: 'a' }),
    'not json "limit-hit"',
    JSON.stringify({ ts: now, kind: 'limit-hit', agentId: 'a' })
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(root, 'model-notes.json'), JSON.stringify({ opus: { weak: 'w' } }));
  const recs = store.readModelRecords(root, (id) => (id === 'a' ? 'claude|claude-opus-5-5' : undefined), now);
  assert.deepStrictEqual(recs.get('claude|claude-opus-5-5'), { done: 1, reviewed: 1, passedFirst: 1, rounds: 1, roundCards: 1, limitHits: 1, stuck: 0, byKind: { other: { cards: 1, done: 1, reviewed: 1, passedFirst: 1 } } });
  assert.deepStrictEqual(store.readModelNotes(root), { opus: { weak: 'w' } });
  assert.deepStrictEqual(store.readModelNotes(path.join(tmp, 'nope')), {});
  store.setModelRecordLines(new Map([['claude|claude-opus-5-5', 'record: 1 done']]));
  assert.strictEqual(store.modelRecordOf('claude', 'claude-opus-5-5'), 'record: 1 done');
  assert.strictEqual(store.modelRecordOf(undefined, 'claude-opus-5-5'), 'record: 1 done');
  assert.strictEqual(store.modelRecordOf('claude', null), undefined);
});

assert.strictEqual(os.homedir(), realHome);
fs.rmSync(tmp, { recursive: true, force: true });
if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
