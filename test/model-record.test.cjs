'use strict';
/** Strong / weak notes per model family and the record learned from real work
 *  (src/shared/modelTraits.ts, src/shared/modelRecord.ts, src/shared/modelGuide.ts). */

const assert = require('node:assert');
const load = require('./load-ts.cjs');
const tr = load('src/shared/modelTraits.ts');
const mr = load('src/shared/modelRecord.ts');
const mg = load('src/shared/modelGuide.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}

test('each family has its notes; narrower families win', () => {
  assert.match(tr.familyTraits('claude-opus-5-5').strong, /design/);
  assert.match(tr.familyTraits('claude-haiku-4-5').strong, /cheap/);
  assert.match(tr.familyTraits('gpt-5.5-codex').weak, /literal/);
  assert.match(tr.familyTraits('gemini-3-pro').weak, /wander/);
  assert.match(tr.familyTraits('gemini-3-flash').strong, /fast/);
  assert.match(tr.familyTraits('deepseek-v4').weak, /multi-file/);
  assert.match(tr.familyTraits('opencode/minimax-m2.5-free').strong, /bulk/);
  assert.strictEqual(tr.familyTraits('big-pickle'), null);
  assert.strictEqual(tr.familyTraits(null), null);
});

test('the owner overrides a field by model id or a word in it; the longest key wins', () => {
  const o = tr.sanitizeModelNotes({ opus: { weak: 'slow here' }, 'claude-opus-5-5': { strong: 'everything' }, bad: 3, __proto__: {} });
  const t = tr.modelTraits('claude-opus-5-5', o);
  assert.strictEqual(t.strong, 'everything');
  assert.match(t.weak, /dearest/); // the longest key gave no weak: the written one stays
  assert.strictEqual(tr.modelTraits('claude-opus-4-1', o).weak, 'slow here');
  assert.deepStrictEqual(tr.modelTraits('mystery-1', { mystery: { strong: 'x' } }), { strong: 'x', weak: '' });
});

test('review verdicts: "no changes needed" passes, "changes needed" fails', () => {
  assert.strictEqual(mr.reviewVerdict('Omar reviewed it: changes needed'), 'fail');
  assert.strictEqual(mr.reviewVerdict('Review: no changes needed, ship it'), 'pass');
  assert.strictEqual(mr.reviewVerdict('HAG-3 passes review'), 'pass');
  assert.strictEqual(mr.reviewVerdict('does not pass yet'), 'fail');
  assert.strictEqual(mr.reviewVerdict('started on it'), null);
});

const DAY = 86400000;
const now = Date.parse('2026-12-09T12:00:00Z');
const iso = (daysAgo) => new Date(now - daysAgo * DAY).toISOString();

function inputs() {
  const models = { a: 'claude|claude-opus-5-5', b: 'codex|gpt-5.5', r: 'claude|claude-sonnet-5' };
  return {
    now,
    modelOf: (id) => models[id],
    cards: [
      { id: 'HAG-1', status: 'done', coder: 'a', reviewer: 'r', doneAt: iso(1) },
      { id: 'HAG-2', status: 'done', assignee: 'b', doneAt: iso(2) },
      { id: 'HAG-12', status: 'doing', coder: 'b', reviewer: 'r', createdAt: iso(1) },
      { id: 'HAG-9', status: 'done', assignee: 'a', doneAt: iso(40) }, // outside the window
      { id: 'HAG-5', status: 'done', assignee: 'ghost', doneAt: iso(1) } // no model known
    ],
    messages: [
      // HAG-1: passes at once (reviewer to god).
      { from: 'r', to: 'god', act: 'done', subject: 'HAG-1 review', body: 'passes', work: 'HAG-1', created_at: iso(1) },
      // HAG-2: no reviewer on the card; god relays a fail to the author, then the pass.
      { from: 'god', to: 'b', act: 'request', subject: 'Wave review, changes needed', body: 'HAG-2: fix 1 and 2', created_at: iso(3) },
      { from: 'r', to: 'god', act: 'inform', subject: 'review HAG-2', body: 'changes needed', created_at: iso(3) }, // to god: not counted twice
      { from: 'god', to: 'b', act: 'inform', subject: 'HAG-2 review passes', body: 'closing', created_at: iso(2) },
      // HAG-12 named in text must not be read as HAG-1; first verdict fails, no pass yet.
      { from: 'r', to: 'b', act: 'inform', subject: 'HAG-12', body: 'changes requested in the review', created_at: iso(1) },
      // The author's own word is not a review.
      { from: 'a', to: 'god', act: 'done', subject: 'HAG-1 review passes', work: 'HAG-1', created_at: iso(1) },
      // Too old.
      { from: 'r', to: 'a', act: 'inform', subject: 'HAG-1 review changes needed', created_at: iso(45) }
    ],
    events: [
      { ts: now - DAY, kind: 'limit-hit', agentId: 'b' },
      { ts: now - DAY, kind: 'codex-screen-stuck', agentId: 'b' },
      { ts: now - DAY, kind: 'agent-exit', agentId: 'a', abnormal: true },
      { ts: now - 40 * DAY, kind: 'limit-hit', agentId: 'a' },
      { ts: now - DAY, kind: 'spawn', agentId: 'a' }
    ]
  };
}

test('records per model: done, first review pass, rounds, stuck and limit hits over 30 days', () => {
  const recs = mr.computeModelRecords(inputs());
  const opus = recs.get('claude|claude-opus-5-5');
  assert.deepStrictEqual(opus, { done: 1, reviewed: 1, passedFirst: 1, rounds: 1, roundCards: 1, limitHits: 0, stuck: 1, byKind: { other: { cards: 1, done: 1, reviewed: 1, passedFirst: 1 } } });
  const gpt = recs.get('codex|gpt-5.5');
  assert.deepStrictEqual(gpt, { done: 1, reviewed: 2, passedFirst: 0, rounds: 2, roundCards: 1, limitHits: 1, stuck: 1, byKind: { other: { cards: 2, done: 1, reviewed: 2, passedFirst: 0 } } });
  assert.ok(!recs.has(undefined));
});

test('the record line is compact and leaves out what is not known', () => {
  const recs = mr.computeModelRecords(inputs());
  assert.strictEqual(mr.recordText(recs.get('claude|claude-opus-5-5')), 'record: 1 done, 100% pass first review of 1 (1 round), 1 stuck');
  assert.strictEqual(mr.recordText(recs.get('codex|gpt-5.5')), 'record: 1 done, 0% pass first review of 2 (2 rounds), 1 stuck, 1 limit hit');
  assert.strictEqual(mr.recordText(mr.emptyRecord()), null);
  assert.strictEqual(mr.recordText(undefined), null);
});

test('MODELS.md carries strong / weak notes and the record', () => {
  const text = mg.renderModelGuide([
    { provider: 'claude', model: 'claude-opus-5-5', agents: ['Hany'], profile: null, record: 'record: 3 done' },
    { provider: 'codex', model: 'gpt-5.5', agents: [], profile: null, traits: { strong: 'own note', weak: '' } },
    { provider: 'x', model: 'big-pickle', agents: [], profile: null }
  ]);
  assert.match(text, /claude-opus-5-5.*strong at: long careful code.*weak at: dearest.*record: 3 done/);
  assert.match(text, /gpt-5\.5.*strong at: own note/);
  assert.ok(!/gpt-5\.5.*weak at/.test(text));
  assert.ok(!/big-pickle.*strong at/.test(text));
  assert.match(text, /model-notes\.json/);
});

// G1 (2026-12-10): the record per kind of card, so the manager picks the model by the card's kind.
test('a card\'s kind: its "kind", else its labels, else its title, else the author\'s role, else other', () => {
  assert.deepStrictEqual([...mr.WORK_KINDS], ['frontend', 'backend', 'tests', 'review', 'docs', 'research', 'other']);
  // Explicit kind, names and common aliases.
  assert.strictEqual(mr.cardKind({ id: 'X-1', kind: 'Frontend', title: 'Write the API' }), 'frontend');
  assert.strictEqual(mr.cardKind({ id: 'X-1', kind: 'test', title: 'Write the API' }), 'tests');
  assert.strictEqual(mr.cardKind({ id: 'X-1', kind: 'QA' }), 'tests');
  assert.strictEqual(mr.cardKind({ id: 'X-1', kind: 'api' }), 'backend');
  // An unknown kind falls through to the labels and the title.
  assert.strictEqual(mr.cardKind({ id: 'X-1', kind: 'misc', title: 'Document the build steps' }), 'docs');
  assert.strictEqual(mr.cardKind({ id: 'X-1', labels: ['p1', 'ui'], title: 'Write the API' }), 'frontend');
  assert.strictEqual(mr.cardKind({ id: 'X-1', tags: ['database'] }), 'backend');
  // Title words; the first one in the title wins.
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Write tests for the API' }), 'tests');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Add the login page with tests' }), 'frontend');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Fix the DB migration' }), 'backend');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Review HAG-3' }), 'review');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Code review of the settings page' }), 'review');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Fix review findings on the settings page' }), 'frontend');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Reviewer notes on the API' }), 'backend'); // "Reviewer" is not "review"
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Reviewed docs' }), 'docs');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Investigate slow startup' }), 'research');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'Update README' }), 'docs');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'اختبار صفحة الدخول' }), 'tests');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'latest uid fix' }), 'other'); // no word inside another word
  // The author's role when the card says nothing.
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'HAG-4 follow up' }, 'frontend developer'), 'frontend');
  assert.strictEqual(mr.cardKind({ id: 'X-1', title: 'HAG-4 follow up' }, 'agent'), 'other');
  assert.strictEqual(mr.cardKind({ id: 'X-1' }), 'other');
  assert.strictEqual(mr.cardKind({ id: 'X-1', kind: 7, labels: 'ui', title: 42 }), 'other'); // junk on disk
});

function kindInputs() {
  const models = { a: 'claude|claude-opus-5-5', b: 'codex|gpt-5.5', r: 'claude|claude-sonnet-5' };
  const roles = { b: 'backend developer' };
  const card = (id, title, by, extra = {}) => ({ id, title, status: 'done', coder: by, reviewer: 'r', doneAt: iso(1), ...extra });
  const pass = (id, to = 'god') => ({ from: 'r', to, act: 'done', subject: `${id} review`, body: 'passes', work: id, created_at: iso(1) });
  const fail = (id, to) => ({ from: 'r', to, act: 'request', subject: `${id} review`, body: 'changes needed', work: id, created_at: iso(2) });
  return {
    now,
    modelOf: (id) => models[id],
    roleOf: (id) => roles[id],
    cards: [
      card('K-1', 'Settings page layout', 'a'), card('K-2', 'Fix the dialog CSS', 'a'), card('K-3', 'New button', 'a', { kind: 'frontend' }),
      card('K-4', 'Write tests for the API', 'a'), card('K-5', 'Add the API endpoint', 'a'),
      card('K-6', 'Fix the queue', 'b'), card('K-7', 'HAG-7 follow up', 'b'), card('K-8', 'Speed up startup', 'b', { labels: ['backend'] }),
      { id: 'K-9', title: 'Wire the DB', status: 'doing', coder: 'b', reviewer: 'r', createdAt: iso(1) }
    ],
    messages: [
      pass('K-1'), fail('K-2', 'a'), pass('K-2'), pass('K-3'),
      fail('K-6', 'b'), pass('K-6'), pass('K-7'), fail('K-9', 'b')
    ],
    events: []
  };
}

test('records count per kind: cards, done, reviewed and first review passes', () => {
  const recs = mr.computeModelRecords(kindInputs());
  assert.deepStrictEqual(recs.get('claude|claude-opus-5-5').byKind, {
    frontend: { cards: 3, done: 3, reviewed: 3, passedFirst: 2 },
    tests: { cards: 1, done: 1, reviewed: 0, passedFirst: 0 },
    backend: { cards: 1, done: 1, reviewed: 0, passedFirst: 0 }
  });
  // K-7 has no word: the author's role says backend. K-9 is not done but was reviewed.
  assert.deepStrictEqual(recs.get('codex|gpt-5.5').byKind, { backend: { cards: 4, done: 3, reviewed: 3, passedFirst: 1 } });
  // Without roleOf the role step is skipped.
  const noRoles = mr.computeModelRecords({ ...kindInputs(), roleOf: undefined });
  assert.deepStrictEqual(noRoles.get('codex|gpt-5.5').byKind.other, { cards: 1, done: 1, reviewed: 1, passedFirst: 1 });
});

test('per-kind counts add up to the overall done, reviewed and first passes', () => {
  for (const inp of [inputs(), kindInputs(), { ...kindInputs(), roleOf: undefined }]) {
    for (const [key, r] of mr.computeModelRecords(inp)) {
      const sum = (f) => Object.values(r.byKind).reduce((n, kr) => n + kr[f], 0);
      assert.strictEqual(sum('done'), r.done, `${key} done`);
      assert.strictEqual(sum('reviewed'), r.reviewed, `${key} reviewed`);
      assert.strictEqual(sum('passedFirst'), r.passedFirst, `${key} passedFirst`);
      for (const kr of Object.values(r.byKind)) assert.ok(kr.cards >= Math.max(kr.done, kr.reviewed) && kr.cards <= kr.done + kr.reviewed);
    }
  }
});

test('the per-kind line: kinds with 3 or more cards, most cards first; the roster form is capped', () => {
  const recs = mr.computeModelRecords(kindInputs());
  assert.strictEqual(mr.kindRecordText(recs.get('claude|claude-opus-5-5')), 'by kind: frontend 3 done 2/3');
  assert.strictEqual(mr.kindRecordText(recs.get('codex|gpt-5.5')), 'by kind: backend 3 done 1/3');
  const r = mr.emptyRecord();
  r.byKind = {
    docs: { cards: 3, done: 3, reviewed: 0, passedFirst: 0 },
    tests: { cards: 5, done: 4, reviewed: 5, passedFirst: 5 },
    other: { cards: 9, done: 9, reviewed: 2, passedFirst: 1 },
    frontend: { cards: 4, done: 4, reviewed: 4, passedFirst: 3 },
    backend: { cards: 2, done: 2, reviewed: 0, passedFirst: 0 }
  };
  // MODELS.md: every kind with enough cards.
  assert.strictEqual(mr.kindRecordText(r), 'by kind: other 9 done 1/2, tests 4 done 5/5, frontend 4 done 3/4, docs 3 done');
  // The roster: the top 2, never "other".
  assert.strictEqual(mr.kindRecordText(r, mr.ROSTER_KINDS), 'by kind: tests 4 done 5/5, frontend 4 done 3/4');
  const onlyOther = mr.emptyRecord();
  onlyOther.byKind = { other: { cards: 5, done: 5, reviewed: 0, passedFirst: 0 } };
  assert.strictEqual(mr.kindRecordText(onlyOther, mr.ROSTER_KINDS), null);
  assert.strictEqual(mr.kindRecordText(mr.emptyRecord()), null);
  assert.strictEqual(mr.kindRecordText(undefined), null);
  // The line: the record, then the per-kind part.
  assert.strictEqual(mr.recordLine(recs.get('claude|claude-opus-5-5')), 'record: 5 done, 67% pass first review of 3 (1.3 rounds); by kind: frontend 3 done 2/3');
  r.done = 22;
  assert.strictEqual(mr.recordLine(r, mr.ROSTER_KINDS), 'record: 22 done; by kind: tests 4 done 5/5, frontend 4 done 3/4');
  assert.strictEqual(mr.recordLine(mr.emptyRecord()), null);
});

test('MODELS.md, the manager\'s rule and the team lead skill explain the per-kind record', () => {
  const text = mg.renderModelGuide([]);
  assert.match(text, /"by kind:"/);
  assert.match(text, /frontend, backend, tests, review, docs, research, other/);
  assert.match(text, /a\/b = passed first review \/ reviewed/);
  const fs = require('node:fs');
  const path = require('node:path');
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'hive', 'agentPrompt.ts'), 'utf8');
  assert.match(prompt, /"by kind:"[^`]*a\/b = passed first review \/ reviewed/);
  assert.match(prompt, /7\. TASKS\.JSON:[^']*and "kind" \(rule 10\)/);
  assert.match(prompt, /"by kind:"[^`]*among models that fit the card's level[^`]*best first-review pass rate on that kind \(more done cards breaks ties\)/);
  assert.doesNotMatch(prompt, /set "kind" on every card/); // said once, in rule 7
  const skill = fs.readFileSync(path.join(__dirname, '..', 'resources', 'skills', 'md-team-lead', 'SKILL.md'), 'utf8');
  assert.match(skill, /"by kind:"/);
});

test('the record reads archived cards too: a card done and archived still counts, once', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const store = load('src/main/modelRecordStore.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-record-'));
  try {
    const models = { a: 'claude|claude-opus-5-5' };
    fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks: [{ id: 'HAG-1', status: 'done', assignee: 'a', doneAt: iso(1) }] }));
    fs.writeFileSync(path.join(root, 'tasks-archive.json'), JSON.stringify({ tasks: [
      { id: 'HAG-2', status: 'done', assignee: 'a', doneAt: iso(4), archivedAt: iso(2) },
      { id: 'HAG-1', status: 'done', assignee: 'a', doneAt: iso(1) } // mid-move: in both files, counted once
    ] }));
    const recs = store.readModelRecords(root, (id) => models[id], now);
    assert.strictEqual(recs.get('claude|claude-opus-5-5').done, 2);
    assert.deepStrictEqual(store.readAllCards(root).map((c) => c.id), ['HAG-1', 'HAG-2']);
    assert.strictEqual(store.readAllCards(path.join(root, 'missing')).length, 0);
    // The cost table reads the same cards through the same reader.
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'modelCostStore.ts'), 'utf8'), /const cards = readAllCards\(root\)/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
