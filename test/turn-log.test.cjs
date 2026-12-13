'use strict';

// The work card above each employee on the floor (spec
// docs/superpowers/specs/2026-12-11-floor-work-card-design.md). src/core/turnLog.ts keeps the turn ends
// (Stop / StopFailure) in memory for hive:workCards: seeded from log.jsonl at each cost-table rebuild,
// one live mark added at each turn end in between, the last week only, at most TURN_CAP marks.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const tl = loadTs('src/core/turnLog.ts');

const NOW = Date.parse('2026-12-11T10:00:00Z');
const MIN = 60 * 1000;

/** An empty store with no live turns: a seed whose newest turn is newer than any test's drops the live ones,
 *  then an empty seed far in the future drops that one. */
const fresh = () => {
  tl.seedTurns([{ agentId: 'reset', ts: 1e15 }], 0);
  tl.seedTurns([], 1e15 + 2 * tl.TURN_KEEP_MS);
  assert.deepEqual(tl.recentTurns(-Infinity), []);
};

test('a seeded log and a live turn end both come back, oldest first', () => {
  fresh();
  tl.seedTurns([{ agentId: 'pam', ts: NOW - 2 * MIN }, { agentId: 'zed', ts: NOW - 5 * MIN }], NOW);
  tl.noteTurnEnd('pam', NOW + MIN);
  assert.deepEqual(tl.recentTurns(NOW - 10 * MIN), [
    { agentId: 'zed', ts: NOW - 5 * MIN },
    { agentId: 'pam', ts: NOW - 2 * MIN },
    { agentId: 'pam', ts: NOW + MIN }
  ]);
  // `since` is inclusive and cuts the older ones.
  assert.deepEqual(tl.recentTurns(NOW - 2 * MIN), [
    { agentId: 'pam', ts: NOW - 2 * MIN },
    { agentId: 'pam', ts: NOW + MIN }
  ]);
});

test('turns older than TURN_KEEP_MS are dropped', () => {
  fresh();
  assert.equal(tl.TURN_KEEP_MS, 7 * 24 * 3600 * 1000);
  tl.seedTurns([{ agentId: 'old', ts: NOW - tl.TURN_KEEP_MS - 1 }, { agentId: 'new', ts: NOW - MIN }], NOW);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'new', ts: NOW - MIN }]);
  // A live turn a week after the last one pushes it out as well.
  tl.noteTurnEnd('later', NOW - MIN + tl.TURN_KEEP_MS + 1);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'later', ts: NOW - MIN + tl.TURN_KEEP_MS + 1 }]);
});

test('past TURN_CAP the oldest go', () => {
  fresh();
  assert.equal(tl.TURN_CAP, 20000);
  const many = Array.from({ length: tl.TURN_CAP + 5 }, (_, i) => ({ agentId: 'pam', ts: NOW - (tl.TURN_CAP + 5 - i) }));
  tl.seedTurns(many, NOW);
  let got = tl.recentTurns(0);
  assert.equal(got.length, tl.TURN_CAP);
  assert.equal(got[0].ts, many[5].ts);
  tl.noteTurnEnd('zed', NOW);
  got = tl.recentTurns(0);
  assert.equal(got.length, tl.TURN_CAP);
  assert.equal(got[0].ts, many[6].ts);
  assert.deepEqual(got[got.length - 1], { agentId: 'zed', ts: NOW });
});

test('a second seed replaces the store: a turn noted live and later read from the log counts once', () => {
  fresh();
  tl.seedTurns([{ agentId: 'pam', ts: NOW - 3 * MIN }], NOW);
  tl.noteTurnEnd('pam', NOW - MIN);
  // The next rebuild reads the same turn from log.jsonl.
  tl.seedTurns([{ agentId: 'pam', ts: NOW - 3 * MIN }, { agentId: 'pam', ts: NOW - MIN }], NOW);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'pam', ts: NOW - 3 * MIN }, { agentId: 'pam', ts: NOW - MIN }]);
});

test('a live turn newer than the newest seeded one is kept, once', () => {
  fresh();
  tl.noteTurnEnd('pam', 100);
  // The log was read before the turn came: its newest turn is at 90.
  tl.seedTurns([{ agentId: 'zed', ts: 80 }, { agentId: 'pam', ts: 90 }], 100);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'zed', ts: 80 }, { agentId: 'pam', ts: 90 }, { agentId: 'pam', ts: 100 }]);
  // The next read has it: once, not twice.
  tl.seedTurns([{ agentId: 'zed', ts: 80 }, { agentId: 'pam', ts: 90 }, { agentId: 'pam', ts: 100 }], 100);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'zed', ts: 80 }, { agentId: 'pam', ts: 90 }, { agentId: 'pam', ts: 100 }]);
  // And it is no longer live: a later seed without it (a trimmed log) does not bring it back.
  tl.seedTurns([{ agentId: 'pam', ts: 120 }], 120);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'pam', ts: 120 }]);
});

// The hook server stamps the log line and the live mark with one Date.now() (core/hookServer.ts), so the
// next seed holds the live turn at the same ts and it counts once.
test('a live turn read back from the log at the same ts counts once', () => {
  fresh();
  tl.noteTurnEnd('pam', NOW);
  tl.seedTurns([{ agentId: 'pam', ts: NOW }], NOW);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'pam', ts: NOW }]);
  // And it stays once at the seeds after, until a newer turn is logged.
  tl.seedTurns([{ agentId: 'pam', ts: NOW }], NOW + MIN);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'pam', ts: NOW }]);
});

test('the hook server stamps the hook-seen line and the live turn mark with one time', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src/core/hookServer.ts'), 'utf8');
  assert.match(src, /const ts = Date\.now\(\);\s+if \(LOGGED_HOOKS\.has\(event\)\) try \{\s+this\.hive\.appendLog\(\{ kind: 'hook-seen', ts,/);
  assert.match(src, /noteTurnEnd\(agentId, ts\)/);
});

test('what recentTurns hands out does not change the store', () => {
  fresh();
  tl.seedTurns([{ agentId: 'pam', ts: NOW - MIN }], NOW);
  const got = tl.recentTurns(0);
  got.push({ agentId: 'x', ts: NOW });
  got[0].agentId = 'changed';
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'pam', ts: NOW - MIN }]);
});

// Final review (5b): a rebuild that could not read log.jsonl ('') keeps the week in memory; a log replaces it.
test('readModelCosts seeds the turns from the log, and keeps them when the log reads empty', async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const store = loadTs('src/main/modelCostStore.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-turnlog-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fresh();
  tl.seedTurns([{ agentId: 'pam', ts: NOW - 2 * MIN }], NOW);
  await store.readModelCosts(root, () => undefined, () => false, NOW);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'pam', ts: NOW - 2 * MIN }], 'no log.jsonl: the store is kept');
  fs.writeFileSync(path.join(root, 'log.jsonl'), '');
  await store.readModelCosts(root, () => undefined, () => false, NOW);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'pam', ts: NOW - 2 * MIN }], 'an empty log.jsonl: the store is kept');
  fs.writeFileSync(path.join(root, 'log.jsonl'), `${JSON.stringify({ ts: NOW - MIN, kind: 'hook-seen', event: 'Stop', agentId: 'zed' })}\n`);
  await store.readModelCosts(root, () => undefined, () => false, NOW);
  assert.deepEqual(tl.recentTurns(0), [{ agentId: 'zed', ts: NOW - MIN }], 'a log replaces the store');
});

// Final review (5f): the header says the window is what log.jsonl still holds (trimmed to 4 MB), not always a week.
test('the turn log header names the 4 MB trim of log.jsonl', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src/core/turnLog.ts'), 'utf8');
  const header = src.slice(0, src.indexOf('*/'));
  assert.match(header.replace(/\s*\*\s*/g, ' '), /what log\.jsonl still holds/);
  assert.match(header, /4 MB/);
});
