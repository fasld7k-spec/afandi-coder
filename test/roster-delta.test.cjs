'use strict';

// Smaller per-turn context for the manager (owner, 2026-12-09): the roster in parts, a changed
// roster sent as its changed rows, shared plans written once, the legend moved into the cached
// prompt prefix, and the response style given once per session (src/shared/rosterDelta.ts,
// src/core/hookServer.ts, src/main/hive/agentPrompt.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const D = loadTs('src/shared/rosterDelta.ts');

const parts = (rows, extra = {}) => ({ attention: null, snapshot: '4s ago', count: rows.length, rows, more: '', tail: '', ...extra });
const row = (id, bits) => ({ id, text: `${id} "${id.toUpperCase()}" (${bits})` });

test('shared plans are written once as P1, P2; a plan only one row has stays on the row', () => {
  const r = D.planRefs(['plan left 5h 62%', 'plan left 5h 62%', 'plan left 5h 88%', null, 'plan left 5h 62%']);
  assert.deepEqual(r.marks, ['plan P1', 'plan P1', null, null, 'plan P1']);
  assert.equal(r.line, '[PLANS] P1 = plan left 5h 62%.');
  assert.deepEqual(D.planRefs([null, 'a']), { marks: [null, null], line: '' });
});

test('the full roster starts as before and keeps the absent agents rule', () => {
  const full = D.composeRoster(parts([row('pam', 'agent, active 3s ago')], { attention: '[ATTENTION] pam: stuck.', tail: '[LIMITS] x.' }));
  assert.match(full, /^\[ATTENTION\] pam: stuck\.\n\[LIVE ROSTER from fleet\.json, snapshot 4s ago\] 1 ACTIVE agent\(s\): pam "PAM"/);
  assert.match(full, /archived or killed, so do not message it/);
  assert.match(full, /\[LIMITS\] x\.$/);
});

test('a delta carries only changed, new and gone rows, and nothing when nothing that matters moved', () => {
  const before = D.rosterSeen(parts([row('pam', 'agent, active 3s ago, 40k tok'), row('jim', 'coder, active 9s ago'), row('ann', 'coder')]));
  // Only clocks and counts moved: not news.
  assert.equal(D.rosterDelta(before, parts([row('pam', 'agent, active 50s ago, 90k tok'), row('jim', 'coder, active 2m ago'), row('ann', 'coder')])), null);
  const d = D.rosterDelta(before, parts([row('pam', 'agent, active 3s ago, Sleeping'), row('jim', 'coder, active 9s ago'), row('kev', 'coder')]));
  assert.match(d, /^\[LIVE ROSTER changes, snapshot 4s ago\] 3 ACTIVE agent\(s\)\./);
  assert.match(d, /Changed: pam "PAM" \(agent, active 3s ago, Sleeping\)\./);
  assert.match(d, /New: kev "KEV" \(coder\)\./);
  assert.match(d, /Gone, archived or killed, do not message them: ann\./);
  assert.ok(!d.includes('jim'), 'an unchanged row is not sent');
  assert.match(d, /Every other agent is as last listed\./);
});

test('a changed closing line goes with the delta; a capped list never goes as a delta', () => {
  const before = D.rosterSeen(parts([row('pam', 'agent')], { tail: '[PLANS] P1 = plan left 5h 62%.' }));
  const d = D.rosterDelta(before, parts([row('pam', 'agent')], { tail: '[PLANS] P1 = plan left 5h 12%.' }));
  assert.match(d, /\[PLANS\] P1 = plan left 5h 12%\.$/);
  assert.equal(D.rosterDelta(before, parts([row('pam', 'agent')], { more: ' +3 more', tail: '[PLANS] P1 = plan left 5h 62%.' })), null);
});

function hookServerFor(t, partsNow) {
  let HookServer;
  try { ({ HookServer } = loadTs('src/core/hookServer.ts')); } catch (e) { t.skip(`hookServer does not load here: ${e.message}`); return null; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-roster-delta-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  const hive = {
    root: () => root,
    registry: () => ({ godId: 'god', agents: { god: { id: 'god', name: 'G', isGod: true } } }),
    tasks: () => ({ tasks: [] }),
    appendLog: () => {},
    inboxPath: (id) => path.join(root, 'agents', id, 'inbox'),
    isGod: (id) => id === 'god',
    sockPath: () => null,
    sessionIdentity: () => null,
    recordSession: () => {},
    appendCostLedger: () => {},
    rosterParts: () => partsNow(),
    rosterContext: () => D.composeRoster(partsNow()),
  };
  const config = { notifications: false, responseStyle: undefined };
  const server = new HookServer(hive, () => null, () => config);
  const ctx = (r) => (r && r.hookSpecificOutput ? r.hookSpecificOutput.additionalContext : '');
  const send = (event, extra = {}) => ctx(server.handle({ agent_id: 'god', hook_event_name: event, session_id: 's1', ...extra }));
  return { send, config };
}

test('the manager gets the full roster, then an unchanged note, then only the changed rows', (t) => {
  const rows = ['pam', 'jim', 'ann', 'kev', 'oz'].map((id) => row(id, `coder, model m L3/4, active 3s ago, ${'x'.repeat(40)}`));
  let now = parts(rows);
  const h = hookServerFor(t, () => now);
  if (!h) return;
  const first = h.send('SessionStart', { source: 'startup' });
  assert.match(first, /\[LIVE ROSTER from fleet\.json/);
  assert.match(h.send('UserPromptSubmit', { prompt: 'a' }), /\[LIVE ROSTER unchanged since the last one/);
  now = parts(rows.map((r) => (r.id === 'jim' ? row('jim', `coder, model m L3/4, Sleeping, ${'x'.repeat(40)}`) : r)));
  const delta = h.send('UserPromptSubmit', { prompt: 'b' });
  assert.match(delta, /\[LIVE ROSTER changes, snapshot 4s ago\] 5 ACTIVE agent\(s\)\. Changed: jim /);
  assert.ok(!delta.includes('pam "PAM"'));
  assert.match(h.send('UserPromptSubmit', { prompt: 'c' }), /unchanged since the last one/, 'the delta counts as delivered');
  assert.match(h.send('SessionStart', { source: 'compact' }), /\[LIVE ROSTER from fleet\.json/, 'a compaction brings the full roster');
});

test('the response style goes once per session, again when it changes and after a compaction', (t) => {
  const h = hookServerFor(t, () => parts([row('pam', 'agent')]));
  if (!h) return;
  assert.match(h.send('UserPromptSubmit', { prompt: 'a' }), /<response_style>/);
  assert.ok(!h.send('UserPromptSubmit', { prompt: 'b' }).includes('<response_style>'), 'unchanged: not again');
  h.config.responseStyle = 'Answer in one line.';
  assert.match(h.send('UserPromptSubmit', { prompt: 'c' }), /<response_style>\nAnswer in one line\./);
  assert.match(h.send('SessionStart', { source: 'compact' }), /<response_style>/);
  assert.match(h.send('UserPromptSubmit', { prompt: 'd', session_id: 's2' }), /<response_style>/, 'a new session gets it');
});

test('the roster legend is in the manager\'s cached prefix, word for word on every build', (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-roster-legend-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  const make = () => hive.injectedPrompt({ id: 'god', name: 'M', provider: 'claude', cwd: home, isGod: true }, path.join(root, 'agents', 'god'), root, false, false);
  const p = make();
  assert.equal(p, make());
  for (const mark of ['`ctx NN%`', '`model … Ln/4`', '`plan P1`', '`pref +N/-N`', '`twin:`', '`computer use`', '`browser`', '`ON HOLD — 1:1 with the human` is UNAVAILABLE']) {
    assert.ok(p.includes(mark), mark);
  }
  assert.match(p, /archived or killed, so do not message it/);
  assert.match(p, /Route work to someone on it before starting anyone new/);
  assert.match(p, /\[LIVE ROSTER changes/);
});
