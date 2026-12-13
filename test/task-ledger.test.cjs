'use strict';

/**
 * Data-loss guarantee for hive/tasks.json.
 *
 * The ledger is hand-written by the god and carries whatever fields a card
 * needs — `result` (the outcome reported back to the user), `repo`,
 * `origin`, `commit`, string priorities, a `deps` key instead of `dependsOn`.
 * Every UI surface that writes the ledger back holds only a PARTIAL model of a
 * card, and `hive:writeTasks` replaced the file wholesale, so one edit through
 * the UI stripped every unmodelled field from EVERY card on the board.
 *
 * Two legs, and both are needed — the merge alone does not fix a normalized
 * write, because a coerced value is a real value and wins the merge:
 *   - mergeTaskLedger  : a field the writer never mentioned keeps its disk value
 *   - patchTaskInLedger: the writer never emits a coerced value in the first place
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { mergeTaskLedger, patchTaskInLedger } = loadTs('src/shared/taskLedger.ts');
const { HiveManager } = loadTs('src/main/hive.ts');

/** A card as the god actually writes one — most of it outside any UI model. */
const richCard = () => ({
  id: 'vxr-onboarding-review',
  title: 'Review the onboarding doc',
  status: 'blocked',
  deps: ['vxr-intake'],
  priority: 'high',
  createdAt: '2026-08-14T09:00:00.000Z',
  repo: 'vxretail-migration',
  origin: 'mission',
  scope: 'docs/onboarding/**',
  deliverable: 'a reviewed doc + summary',
  commit: 'a1b2c3d',
  result: 'Reviewed. Three gaps found — reported to the user.',
  humanQA: [{ q: 'Which branch should I read?', askedAt: '2026-08-14T09:05:00.000Z' }]
});

// ── mergeTaskLedger ──────────────────────────────────────────────────────────

test('a field the writer never mentioned survives the write', () => {
  const disk = [richCard()];
  // What the ASK ME view sends: the same card with its question answered.
  const incoming = [{
    id: 'vxr-onboarding-review',
    title: 'Review the onboarding doc',
    status: 'blocked',
    humanQA: [{ q: 'Which branch should I read?', a: 'main', answeredAt: '2026-08-16T10:00:00.000Z' }]
  }];

  const [merged] = mergeTaskLedger(disk, incoming);

  assert.equal(merged.result, 'Reviewed. Three gaps found — reported to the user.');
  assert.equal(merged.repo, 'vxretail-migration');
  assert.equal(merged.origin, 'mission');
  assert.equal(merged.scope, 'docs/onboarding/**');
  assert.equal(merged.deliverable, 'a reviewed doc + summary');
  assert.equal(merged.commit, 'a1b2c3d');
  assert.deepEqual(merged.deps, ['vxr-intake']);
  assert.equal(merged.humanQA[0].a, 'main', 'the field the writer DID send must win');
});

test('deleting a card still deletes it — merging protects fields, not membership', () => {
  const disk = [richCard(), { id: 'other', title: 'Other', status: 'todo' }];

  assert.deepEqual(
    mergeTaskLedger(disk, [{ id: 'other', title: 'Other', status: 'todo' }]).map((t) => t.id),
    ['other'],
    'a card dropped from the incoming list is gone'
  );
  assert.deepEqual(mergeTaskLedger(disk, []), [], 'clearing the board still clears it');
});

test('an explicit null clears a field — a missing key never does', () => {
  const disk = [{ id: 'a', title: 'A', status: 'blocked', blockedOn: 'the human' }];

  assert.equal(mergeTaskLedger(disk, [{ id: 'a', blockedOn: null }])[0].blockedOn, null);
  assert.equal(mergeTaskLedger(disk, [{ id: 'a', status: 'doing' }])[0].blockedOn, 'the human',
    'not mentioning a field means "I do not model it", never "remove it"');
});

test('a card the god wrote without an id passes through instead of being dropped', () => {
  const incoming = [{ title: 'no id here', status: 'todo' }];
  assert.deepEqual(mergeTaskLedger([], incoming), incoming);
});

test('a brand new card is added untouched', () => {
  const fresh = { id: 'new', title: 'New', status: 'todo', scope: 'docs/**', deliverable: 'a note' };
  const out = mergeTaskLedger([richCard()], [richCard(), fresh]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[1], fresh);
});

// ── patchTaskInLedger ────────────────────────────────────────────────────────

test('moving a card does not normalize the rest of it', () => {
  // The corruption the merge CANNOT catch: parseTasks coerces `priority: "high"`
  // to the number 3 and emits `dependsOn: []` for a card that spells it `deps`.
  // Those are real values, so they beat the merge. Patching the raw entry is
  // what stops them from ever being produced.
  const [moved] = patchTaskInLedger([richCard()], 'vxr-onboarding-review', { status: 'done' });

  assert.equal(moved.status, 'done');
  assert.equal(moved.priority, 'high', 'a string priority must not be coerced to a number');
  assert.deepEqual(moved.deps, ['vxr-intake']);
  assert.equal(moved.dependsOn, undefined, 'no phantom dependsOn grafted on');
  assert.equal(moved.result, 'Reviewed. Three gaps found — reported to the user.');
});

test('patching one card leaves its neighbours byte-identical', () => {
  const neighbour = richCard();
  neighbour.id = 'neighbour';
  const out = patchTaskInLedger([richCard(), neighbour], 'vxr-onboarding-review', { status: 'done' });
  assert.deepEqual(out[1], neighbour);
});

// ── end to end through the real persistence path ─────────────────────────────

test('answering a question through hive.writeTasks preserves the whole board', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-task-ledger-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const ledger = () => JSON.parse(fs.readFileSync(path.join(home, 'hive', 'tasks.json'), 'utf8')).tasks;

  const second = richCard();
  second.id = 'hive-delivery-pump-down';
  second.result = 'Root-caused and fixed; replied in thread.';
  hive.writeTasks([richCard(), second]);

  // The ASK ME view answers the question on the first card, sending the partial
  // model it holds. The second card is sent as the view last read it.
  hive.writeTasks([
    {
      id: 'vxr-onboarding-review',
      title: 'Review the onboarding doc',
      status: 'blocked',
      humanQA: [{ q: 'Which branch should I read?', a: 'main', answeredAt: '2026-08-16T10:00:00.000Z' }]
    },
    { id: 'hive-delivery-pump-down', title: second.title, status: 'blocked' }
  ]);

  const [answered, untouched] = ledger();
  assert.equal(answered.humanQA[0].a, 'main', 'the answer is recorded');
  assert.equal(answered.result, 'Reviewed. Three gaps found — reported to the user.',
    'the result text must survive an answer — this is what was destroyed live');
  assert.equal(answered.commit, 'a1b2c3d');
  assert.equal(answered.priority, 'high');
  assert.equal(untouched.result, 'Root-caused and fixed; replied in thread.',
    'a card nobody edited must not be collateral damage');
  assert.deepEqual(untouched.deps, ['vxr-intake']);
});

test('hive.writeTasks can still empty the ledger', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-task-ledger-del-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const ledger = () => JSON.parse(fs.readFileSync(path.join(home, 'hive', 'tasks.json'), 'utf8')).tasks;

  hive.writeTasks([richCard(), { id: 'other', title: 'Other', status: 'todo' }]);
  hive.writeTasks([{ id: 'other', title: 'Other', status: 'todo' }]);
  assert.deepEqual(ledger().map((t) => t.alias), ['other']);

  hive.writeTasks([]);
  assert.deepEqual(ledger(), []);
});

// ── the renderer's one reader: store/taskLedger parseTasks ───────────────────
//
// TasksKanban, TaskDetailOverlay and ASK ME each had a reader of hive:tasks;
// ASK ME's kept every object entry raw, the others normalized. They now all
// read through store/taskLedger.parseTasks. These pin what it tolerates, so a
// hand-written or half-written ledger never empties a board or crashes a view.

const { parseTasks } = loadTs('src/renderer/src/store/taskLedger.ts');
const { waitsOnHuman } = loadTs('src/shared/humanAsk.ts');

test('parseTasks: a broken or half-written ledger reads as an empty board, never a throw', () => {
  for (const raw of [null, undefined, '', '{"tasks": [', 'not json', 42, true, [], {}, { tasks: null },
    { tasks: 'x' }, { tasks: { id: 'a' } }]) {
    assert.deepEqual(parseTasks(raw), [], `input ${JSON.stringify(raw)}`);
  }
});

test('parseTasks: an entry that is not an object is dropped, its neighbours stay', () => {
  const out = parseTasks({ tasks: [null, 'x', 7, true, { id: 'a', title: 'A', status: 'doing' }, undefined, { id: 'b' }] });
  assert.deepEqual(out.map((t) => t.id), ['a', 'b']);
  assert.equal(out[0].status, 'doing');
});

test('parseTasks: a card with nothing but braces gets every default', () => {
  const [card] = parseTasks({ tasks: [{}] });
  assert.match(card.id, /^t-[0-9a-z]+$/);
  assert.equal(card.title, '(untitled)');
  assert.equal(card.status, 'todo');
  assert.deepEqual(card.dependsOn, []);
  assert.equal(card.priority, 3);
  assert.equal(typeof card.createdAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(card.createdAt)));
  assert.equal(card.description, undefined);
  assert.equal(card.assignee, undefined);
  assert.equal(card.humanQA, undefined);
  // Optional stamps and the result are left OFF, not set to undefined: a key
  // holding undefined would ride a spread over the on-disk card.
  for (const key of ['alias', 'result', 'updatedAt', 'completedAt', 'doneAt', 'startedAt', 'reopenedAt',
    'archivedAt', 'archiveReason', 'archiveNote', 'coder', 'reviewer']) {
    assert.equal(key in card, false, `${key} must be absent`);
  }
});

test('parseTasks: a card without an id gets the SAME synthetic id on every read', () => {
  const raw = { tasks: [{ title: 'No id', createdAt: '2026-12-01T00:00:00.000Z' }, { id: '', title: 'Empty id' }] };
  const first = parseTasks(raw);
  const again = parseTasks(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(first.map((t) => t.id), again.map((t) => t.id));
  assert.notEqual(first[0].id, first[1].id);
  assert.match(first[1].id, /^t-/, 'an empty id is no id');
});

test('parseTasks: an unknown status reads as todo, and its open ask still reaches ASK ME', () => {
  const [review, odd, done] = parseTasks({ tasks: [
    { id: 'r', status: 'review', humanQA: [{ q: 'Ship it?' }] },
    { id: 'o', status: 42 },
    { id: 'd', status: 'done', humanQA: [{ q: 'Old question' }] }
  ] });
  assert.equal(review.status, 'todo');
  assert.equal(odd.status, 'todo');
  assert.equal(waitsOnHuman(review), true, 'ASK ME read raw cards before; a non-done card with an open ask must still wait');
  assert.equal(done.status, 'done');
  assert.equal(waitsOnHuman(done), false, 'a done card holds history, not a pending ask');
});

test('parseTasks: wrongly typed fields fall back instead of leaking through', () => {
  const [card] = parseTasks({ tasks: [{
    id: 'w', alias: '', title: 7, description: 3, assignee: null, priority: 'high',
    dependsOn: ['a', 2, null, 'b'], created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-02T00:00:00.000Z',
    result: '   ', archiveReason: 'bogus', doneAt: 5
  }] });
  assert.equal(card.title, '(untitled)');
  assert.equal(card.description, undefined);
  assert.equal(card.assignee, undefined);
  assert.equal(card.priority, 3);
  assert.deepEqual(card.dependsOn, ['a', 'b']);
  assert.equal(card.createdAt, '2026-11-01T00:00:00.000Z', 'snake_case created_at is read');
  assert.equal(card.updatedAt, '2026-11-02T00:00:00.000Z', 'snake_case updated_at is read');
  for (const key of ['alias', 'result', 'archiveReason', 'doneAt']) assert.equal(key in card, false, key);
  assert.deepEqual(parseTasks({ tasks: [{ id: 'x', dependsOn: 'a' }] })[0].dependsOn, []);
});

test('parseTasks: the fields a card does carry are kept', () => {
  const [card] = parseTasks({ tasks: [{
    id: 'k', alias: 'bmt-12', title: 'Keep', description: 'd', assignee: 'ag1', status: 'blocked',
    dependsOn: ['z'], priority: 1, createdAt: '2026-10-01T00:00:00.000Z', result: 'Done well.',
    doneAt: '2026-10-03T00:00:00.000Z', archiveReason: 'stale', archiveNote: 'n'
  }] });
  assert.equal(card.alias, 'bmt-12');
  assert.equal(card.assignee, 'ag1');
  assert.equal(card.status, 'blocked');
  assert.equal(card.priority, 1);
  assert.equal(card.result, 'Done well.');
  assert.equal(card.doneAt, '2026-10-03T00:00:00.000Z');
  assert.equal(card.archiveReason, 'stale');
  assert.equal(card.archiveNote, 'n');
});

test('parseTasks: the card\'s coder and reviewer are read (the Plan tab names them), only as non-empty strings', () => {
  const [both, bad] = parseTasks({ tasks: [
    { id: 'a', coder: 'a-ali', reviewer: 'a-omar' },
    { id: 'b', coder: '', reviewer: 7 }
  ] });
  assert.equal(both.coder, 'a-ali');
  assert.equal(both.reviewer, 'a-omar');
  assert.equal('coder' in bad, false);
  assert.equal('reviewer' in bad, false);
});

test('parseTasks: humanQA keeps every entry with a question, choices as stored', () => {
  const options = [{ label: 'A' }, 'not an option', { label: 'C' }];
  const [card] = parseTasks({ tasks: [{ id: 'q', status: 'blocked', humanQA: [
    { a: 'no question here' },
    null,
    { q: 'First?', a: 'yes', answeredAt: '2026-12-01T00:00:00.000Z' },
    { q: 'Skipped?', dismissedAt: '2026-12-02T00:00:00.000Z' },
    { q: 'Pick one', from: 'ag2', options, recommended: 9, multi: 'no', chosen: [7] },
    { q: 'Still open?', dismissedAt: true, from: '  ' }
  ] }] });
  assert.deepEqual(card.humanQA.map((e) => e.q), ['First?', 'Skipped?', 'Pick one', 'Still open?']);
  assert.equal(card.humanQA[1].dismissedAt, '2026-12-02T00:00:00.000Z', 'a dismissal survives the re-read');
  const pick = card.humanQA[2];
  assert.equal(pick.from, 'ag2');
  assert.equal(pick.options, options, 'options are kept as stored, never cleaned (indexes would shift)');
  assert.equal(pick.recommended, 9);
  assert.equal(pick.multi, 'no');
  assert.deepEqual(pick.chosen, [7]);
  const last = card.humanQA[3];
  assert.equal(last.dismissedAt, undefined, 'a non-text dismissal closes nothing');
  assert.equal('from' in last, false, 'a blank asker is no asker');
  assert.equal(waitsOnHuman(card), true);
  assert.equal(parseTasks({ tasks: [{ id: 'n', humanQA: 'not a list' }] })[0].humanQA, undefined);
});
