'use strict';

// Every agent's updates to the person: English only (whatever language the
// person writes in), a status line first, then Done, Now, Next, Needs you.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { PERSON_LINE } = loadTs('src/shared/hiveNudge.ts');

function prompt(t, meta) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reply-format-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  return () => hive.injectedPrompt({ provider: 'claude', cwd: home, ...meta }, path.join(root, 'agents', meta.id), root, false, false);
}

const RULE = /REPLY FORMAT: .*always reply to the person in English \(on screen\), plain and short\. Every update to the person opens with one status line "\*\*<stage>\*\* · <card key\/title> · <progress, e\.g\. 3\/7>", then short sections with plain headings in this order: Done, Now, Next, Needs you \(only if something does\)\. Bullets, no filler, at most about 12 lines unless asked\. A final report also says where the work is \(branch, files, PR\) and what was checked\./;

test('workers and the manager carry the reply format, in English', (t) => {
  const worker = prompt(t, { id: 'pam-1', name: 'Pam' })();
  const god = prompt(t, { id: 'god', name: 'M', isGod: true })();
  assert.match(worker, RULE);
  assert.match(god, RULE);
  assert.equal(worker.match(/REPLY FORMAT:/g).length, 1);
});

test('rule 11 answers and reports in English and points at the reply format', (t) => {
  const god = prompt(t, { id: 'god', name: 'M', isGod: true })();
  const rule = god.slice(god.indexOf('11. PLAN FIRST'), god.indexOf('12. REVIEW BEFORE DONE'));
  assert.match(rule, /answer in English \(understand their Arabic or any language, but always reply in English, plain and short\)/);
  assert.match(rule, /report to the human in English/);
  assert.match(rule, /follow REPLY FORMAT below/);
  assert.doesNotMatch(god, /in their language|in the same language/);
});

test('the rule is a stable prefix: the same on every build', (t) => {
  const make = prompt(t, { id: 'pam-1', name: 'Pam' });
  const line = (s) => s.split('\n').find((l) => l.startsWith('REPLY FORMAT:'));
  assert.ok(line(make()));
  assert.equal(line(make()), line(make()));
});

test('a wake from the person asks for the answer in English', () => {
  assert.match(PERSON_LINE, /Write your answer to them in English \(whatever language they wrote in\)/);
  // Chat channel: the answer goes on the screen only; the app's own mail from "human" says what it wants.
  assert.match(PERSON_LINE, /who reads your screen in the chat/);
  assert.match(PERSON_LINE, /Mail "from": "human" that is the app's own \(a meeting, Full Build\) says what it wants: do that\./);
  assert.doesNotMatch(PERSON_LINE, /by mail|Inbox|Messages|md-send|outbox/);
});
