'use strict';

// Chat channel (spec sections 1 and 3a): an agent answers the person on its
// screen, which the person reads in the chat; a decision for the person ends
// with a fenced choices block. Only an engine whose screen the app cannot read
// (no transcript) also mails the answer to "human".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { PROTOCOL_MD } = loadTs('src/main/hive/docs.ts');

const CHOICES = 'When a message to the person ends with a decision for them, put the options LAST as a fenced block: three backticks and "choices" on the first line, then one option per line as "label | detail" (detail optional), "*" before the one you recommend, at most 8, then three backticks. The chat shows them as buttons; the person\'s pick comes back to you as their message.';
const FALLBACK = 'Your engine\'s screen cannot be read by the app, so also send each one with md-send --to human --act inform.';

function prompt(t, meta) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-answer-screen-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  return hive.injectedPrompt({ provider: 'claude', cwd: home, ...meta }, path.join(root, 'agents', meta.id), root, false, false);
}

const god = (t, provider) => prompt(t, { id: 'god', name: 'M', isGod: true, provider });
function rule(p, from, to) {
  const a = p.indexOf(from);
  const b = p.indexOf(to);
  assert.ok(a >= 0, `marker not found: ${from}`);
  assert.ok(b >= 0, `marker not found: ${to}`);
  return p.slice(a, b);
}

test('the manager answers on his screen: the human reads it in the chat, no mail', (t) => {
  const p = god(t, 'claude');
  const r11 = rule(p, '11. PLAN FIRST', '12. REVIEW BEFORE DONE');
  assert.match(r11, /Every answer and every update meant for the human \(plan, progress, blocker, report\) goes on your screen: the human reads your screen in the chat\./);
  assert.doesNotMatch(p, /as mail with "to": "human"/);
  assert.doesNotMatch(p, /Inbox and Messages tab/);
  assert.ok(!p.includes(FALLBACK), 'a transcript engine is not told to mail');
});

test('a manager with no provider reads as claude: no mail either', (t) => {
  const p = god(t, undefined);
  assert.match(p, /the human reads your screen in the chat/);
  assert.ok(!p.includes(FALLBACK));
});

test('an engine with no readable transcript also mails each answer to human', (t) => {
  for (const provider of ['gemini', 'grok', 'opencode']) {
    const p = god(t, provider);
    const r11 = rule(p, '11. PLAN FIRST', '12. REVIEW BEFORE DONE');
    assert.ok(r11.includes(`the human reads your screen in the chat. ${FALLBACK}`), provider);
    assert.match(p, /md-send --to human --act inform/);
  }
});

test('codex and antigravity have a transcript: no mail', (t) => {
  for (const provider of ['codex', 'antigravity']) assert.ok(!god(t, provider).includes(FALLBACK), provider);
});

test('rule 8 carries the choices block instead of options on mail to human', (t) => {
  const p = god(t, 'claude');
  const r8 = rule(p, '8. ASKING THE HUMAN', '9. STEWARD');
  assert.ok(r8.includes(CHOICES), 'rule 8 has the choices text');
  assert.match(r8, /Write labels as plain text, no markdown\./);
  assert.doesNotMatch(p, /Mail to "human" may carry the same "options"/);
  // The ASK ME mechanics stay; the answer arrives in the session, not the inbox.
  assert.match(r8, /"approval": true/);
  assert.match(r8, /"options": \[\{"label":"\.\.\.","detail":"\.\.\."\}\]/);
  assert.doesNotMatch(r8, /reaches your inbox/);
  assert.match(r8, /arrives in your session/);
  assert.equal(p.split(CHOICES).length - 1, 1, 'the manager is told once');
  // "Rewrite an agent's report into that shape" still follows the ASK ME entry, not the choices block.
  assert.ok(r8.indexOf('Approve and continue / No buttons. Rewrite an agent\'s report into that shape; never paste it.') >= 0);
  assert.ok(r8.indexOf(CHOICES) > r8.indexOf('never paste it.'));
});

test('a worker answers on its screen and knows the choices block', (t) => {
  const w = prompt(t, { id: 'pam-1', name: 'Pam' });
  assert.ok(w.includes(CHOICES));
  assert.match(w, /Write labels as plain text, no markdown\./);
  assert.match(w, /The person's own words reach you in your session \(the chat\)\. Answer on your screen; they read it there\./);
  assert.doesNotMatch(w, /screen cannot be read by the app/, 'a Claude worker is not told to mail');
  assert.doesNotMatch(w, /md-send --to human --act inform/);
  const gw = prompt(t, { id: 'gem-1', name: 'Gem', provider: 'gemini' });
  assert.match(gw, /screen cannot be read by the app/);
  assert.ok(gw.includes('Your engine\'s screen cannot be read by the app, so also send each answer with md-send --to human --act inform.'));
});

test('PROTOCOL.md: answering the person on screen, the choices block, mail only for unreadable engines', () => {
  assert.ok(PROTOCOL_MD.includes(CHOICES));
  assert.match(PROTOCOL_MD, /Write labels as plain text, no markdown\./);
  const flat = PROTOCOL_MD.replace(/\s+/g, ' '); // the doc wraps its lines
  assert.ok(flat.includes('The person\'s own words reach you in your session (the chat). Answer on your screen; they read it there. Mail `"from": "human"` is the app\'s (an opinion meeting, Full Build) and says what it wants.'));
  assert.match(PROTOCOL_MD, /md-send --to human --act inform/);
  assert.doesNotMatch(PROTOCOL_MD, /That mail is the answer they read in their Inbox/);
  assert.doesNotMatch(PROTOCOL_MD, /Mail to `"human"` may carry quick choices/);
  assert.doesNotMatch(PROTOCOL_MD, /plus an inbox message to/);
  assert.match(PROTOCOL_MD, /HUMAN ANSWER on task/);
});

test('the choices text matches what the chat parses', () => {
  const { splitChoices } = loadTs('src/shared/chatChoices.ts');
  const reply = 'Ship it?\n\n```choices\n*Approve | deploys nothing\nHold\n```\n';
  const { choices } = splitChoices(reply);
  assert.deepEqual(choices, [{ label: 'Approve', detail: 'deploys nothing', recommended: true }, { label: 'Hold' }]);
});
