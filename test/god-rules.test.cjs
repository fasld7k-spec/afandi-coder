'use strict';

// The manager's rules after the 8 Dec Sayed Afandy task (design/plan-2026-12-09.md,
// Phase 1): full say with a short list for the human, bolder routing, look
// first, clean handoffs, and a failed review that reopens the card.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

function godPrompt(t, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-god-rules-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  const dir = path.join(root, 'agents', 'god');
  const make = () => hive.injectedPrompt({ id: 'god', name: 'M', provider: 'claude', cwd: home, isGod: true, ...extra }, dir, root, false, false);
  return { hive, make };
}

test('rule 4: what the manager decides alone and what goes to the human, never as a terminal menu', (t) => {
  const p = godPrompt(t).make();
  assert.match(p, /4\. FULL SAY\./);
  assert.match(p, /another account of the same model/);
  assert.match(p, /spending real money, deleting data, a production deploy, a change of scope/);
  assert.match(p, /ASK ME card with options \(rule 8\)/);
  assert.match(p, /never with AskUserQuestion, ExitPlanMode/);
  assert.ok(!p.includes('NO APPROVAL QUEUE'));
});

test('routing: code to L3+, review on another engine, "no reading yet" is usable', (t) => {
  const p = godPrompt(t).make();
  assert.match(p, /Writing or changing code, and hard, long or risky work, go to L3 or L4/);
  assert.match(p, /"no reading yet" means usable, not empty/);
  assert.match(p, /on a different engine from the author/);
  assert.match(p, /thrift is for trivial work only/);
  assert.match(p, /to parallel temps/);
});

test('look first, clean handoffs, and closing the loop', (t) => {
  const p = godPrompt(t).make();
  assert.match(p, /16\. LOOK FIRST\./);
  assert.match(p, /Never ask the human for a fact you or an agent can find/);
  assert.match(p, /17\. CLEAN HANDOFFS\./);
  assert.match(p, /forward slashes \(D:\/folder\/file\)/);
  assert.match(p, /Never commit into a working tree a worker is using/);
  assert.match(p, /set the card back to "doing" \(never leave it done\)/);
  assert.match(p, /every update meant for the human/);
});

test('the manager\'s rules are a stable prefix: the same text on every build of the prompt', (t) => {
  const { make } = godPrompt(t);
  const rules = (s) => s.slice(s.indexOf('YOU ARE THE ORCHESTRATOR'), s.indexOf('17. CLEAN HANDOFFS.'));
  assert.equal(rules(make()), rules(make()));
});

test('workers do not carry the manager\'s rules', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-god-rules-w-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  const p = hive.injectedPrompt({ id: 'pam-1', name: 'Pam', provider: 'claude', cwd: home }, path.join(root, 'agents', 'pam-1'), root, false, false);
  assert.ok(!p.includes('FULL SAY'));
  assert.ok(!p.includes('LOOK FIRST'));
});
