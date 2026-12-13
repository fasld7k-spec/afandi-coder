'use strict';

// Plan 2026-12-09, part 1.3: a failure that loses hive state is written down
// (src/core/failureLog.ts), one short line, once a minute per place, the file
// capped at 1 MB with one old copy.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const registerOfficePaths = require('./fixtures/office-paths.cjs');

const {
  failureLine, rateDecision, shouldRotate, writeFailureLine, noteFailure, resetFailureRates,
  FAILURE_LINE_MAX, FAILURE_EVERY_MS, FAILURE_LOG_MAX_BYTES
} = loadTs('src/core/failureLog.ts');
const { setOfficePaths } = loadTs('src/core/paths.ts');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'md-failure-log-'));
const AT = Date.UTC(2026, 11, 9, 10, 20, 30, 400);

test('a line has the time, the place, the message and the code', () => {
  const err = Object.assign(new Error('EPERM: operation not permitted, rename \'a\' -> \'b\''), { code: 'EPERM' });
  assert.equal(
    failureLine(AT, 'agentRecords.setArchived', err),
    '2026-12-09T10:20:30.400Z agentRecords.setArchived: EPERM: operation not permitted, rename \'a\' -> \'b\' [EPERM]'
  );
});

test('no code, a thrown string, a thrown object, nothing at all', () => {
  assert.equal(failureLine(AT, 'x', new Error('boom')), '2026-12-09T10:20:30.400Z x: boom');
  assert.equal(failureLine(AT, 'x', 'plain words'), '2026-12-09T10:20:30.400Z x: plain words');
  assert.equal(failureLine(AT, 'x', { code: 42 }), '2026-12-09T10:20:30.400Z x: [object Object] [42]');
  assert.equal(failureLine(AT, 'x', undefined), '2026-12-09T10:20:30.400Z x: undefined');
  const bad = { toString() { throw new Error('no'); } };
  assert.equal(failureLine(AT, 'x', bad), '2026-12-09T10:20:30.400Z x: unprintable error');
});

test('a line is one line, held back lines are counted, and it stays under 300 chars', () => {
  assert.equal(failureLine(AT, 'x', new Error('two\nlines\there'), 3), '2026-12-09T10:20:30.400Z x: two lines here (+3 more)');
  const long = Object.assign(new Error('y'.repeat(2000)), { code: 'ENOSPC' });
  const line = failureLine(AT, 'z'.repeat(500), long, 12);
  assert.ok(line.length < FAILURE_LINE_MAX, `length ${line.length}`);
  assert.ok(!line.includes('\n'));
  assert.match(line, /… \[ENOSPC\] \(\+12 more\)$/);
});

test('at most once a minute per place; the held back ones are named on the next line', () => {
  let s;
  let d = rateDecision(s, 1000);
  assert.deepEqual([d.write, d.suppressed], [true, 0]);
  s = d.next;
  d = rateDecision(s, 2000); assert.equal(d.write, false); s = d.next;
  d = rateDecision(s, 1000 + FAILURE_EVERY_MS - 1); assert.equal(d.write, false); s = d.next;
  assert.equal(s.suppressed, 2);
  d = rateDecision(s, 1000 + FAILURE_EVERY_MS);
  assert.deepEqual([d.write, d.suppressed], [true, 2]);
  assert.deepEqual(d.next, { last: 1000 + FAILURE_EVERY_MS, suppressed: 0 });
  // A clock set back does not silence a place for good.
  assert.equal(rateDecision({ last: 10_000, suppressed: 1 }, 5_000).write, true);
});

test('the file is moved aside only past the cap', () => {
  assert.equal(shouldRotate(null), false);
  assert.equal(shouldRotate(0), false);
  assert.equal(shouldRotate(FAILURE_LOG_MAX_BYTES), false);
  assert.equal(shouldRotate(FAILURE_LOG_MAX_BYTES + 1), true);
});

test('past the cap the log becomes .1, an older .1 is replaced, and the new line starts a fresh file', () => {
  const dir = tmpDir();
  try {
    const logs = path.join(dir, 'logs');
    fs.mkdirSync(logs);
    const file = path.join(logs, 'main-errors.log');
    fs.writeFileSync(`${file}.1`, 'oldest\n');
    fs.writeFileSync(file, 'a'.repeat(101));
    writeFailureLine(dir, 'first', 100);
    assert.equal(fs.readFileSync(file, 'utf8'), 'first\n');
    assert.equal(fs.readFileSync(`${file}.1`, 'utf8'), 'a'.repeat(101));
    writeFailureLine(dir, 'second', 100);
    assert.equal(fs.readFileSync(file, 'utf8'), 'first\nsecond\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writing makes the logs folder and never throws', () => {
  const dir = tmpDir();
  try {
    writeFailureLine(path.join(dir, 'new', 'userData'), 'hello');
    assert.equal(fs.readFileSync(path.join(dir, 'new', 'userData', 'logs', 'main-errors.log'), 'utf8'), 'hello\n');
    // A file where the folder should be: nothing written, nothing thrown.
    fs.writeFileSync(path.join(dir, 'blocked'), 'x');
    assert.doesNotThrow(() => writeFailureLine(path.join(dir, 'blocked'), 'lost'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('noteFailure writes one line per place a minute, and nothing before the paths are set', () => {
  resetFailureRates();
  setOfficePaths(null);
  assert.doesNotThrow(() => noteFailure('storage.appendCostLedger', new Error('before paths')));
  const dir = tmpDir();
  try {
    registerOfficePaths(dir);
    const file = path.join(dir, 'logs', 'main-errors.log');
    noteFailure('storage.appendCostLedger', Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    noteFailure('storage.appendCostLedger', new Error('again'));
    noteFailure('storage.appendCostLedger', new Error('and again'));
    noteFailure('agentRecords.recordSession', new Error('other place'));
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z storage\.appendCostLedger: disk full \[ENOSPC\]$/);
    assert.match(lines[1], /agentRecords\.recordSession: other place$/);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('before paths'));
  } finally {
    setOfficePaths(null);
    resetFailureRates();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('noteFailure never throws, whatever the host answers', () => {
  resetFailureRates();
  setOfficePaths({ userData: () => { throw new Error('no folder'); }, bundled: () => '' });
  try {
    assert.doesNotThrow(() => noteFailure('x', new Error('y')));
    setOfficePaths({ userData: () => '', bundled: () => '' });
    assert.doesNotThrow(() => noteFailure('x', new Error('y')));
  } finally {
    setOfficePaths(null);
  }
});
