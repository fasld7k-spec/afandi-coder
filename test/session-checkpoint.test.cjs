'use strict';

// Session checkpoints (plan 2026-12-09): the clock that asks an agent to update its handoff.md
// before a compaction and after ~30 minutes of active turns (src/shared/sessionCheckpoint.ts), the
// request text and the handoff fields (src/shared/handoff.ts), and both riding the hook's
// additionalContext with the project brief (src/core/hookServer.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { CheckpointClock, CHECKPOINT_ACTIVE_MS } = loadTs('src/shared/sessionCheckpoint.ts');
const handoff = loadTs('src/shared/handoff.ts');

const MIN = 60_000;

test('30 minutes of active turns ask once; idle gaps do not count', () => {
  const c = new CheckpointClock();
  let now = 0;
  assert.equal(c.note('pam', 'UserPromptSubmit', now), null);
  // 29 minutes of tool calls a minute apart, then a 2 hour idle gap: still not due.
  for (let i = 0; i < 29; i++) { now += MIN; assert.equal(c.note('pam', 'PostToolUse', now), null); }
  now += 120 * MIN;
  assert.equal(c.note('pam', 'UserPromptSubmit', now), null);
  now += MIN;
  assert.equal(c.note('pam', 'PostToolUse', now), 'time');
  now += MIN;
  assert.equal(c.note('pam', 'PostToolUse', now), null);
  // Only boundaries that can carry context ask; a Stop never does.
  const d = new CheckpointClock({ activeMs: 2 * MIN });
  d.note('jim', 'UserPromptSubmit', 0);
  d.note('jim', 'PreToolUse', MIN);
  assert.equal(d.note('jim', 'Stop', 3 * MIN), null);
  assert.equal(d.note('jim', 'PostToolUse', 4 * MIN), 'time');
  assert.equal(CHECKPOINT_ACTIVE_MS, 30 * MIN);
});

test('before a compaction: a full context or a waiting compact asks once per cycle', () => {
  const c = new CheckpointClock();
  const full = { ctx: { tokens: 150_000, limit: 200_000 } };
  assert.equal(c.note('pam', 'PostToolUse', 0, { ctx: { tokens: 100_000, limit: 200_000 } }), null);
  assert.equal(c.note('pam', 'PostToolUse', MIN, full), 'compact');
  assert.equal(c.note('pam', 'PostToolUse', 10 * MIN, full), null, 'once per cycle');
  c.note('pam', 'PostCompact', 11 * MIN);
  assert.equal(c.note('pam', 'PostToolUse', 12 * MIN, full), 'compact', 'a new cycle after the compaction');
  const d = new CheckpointClock();
  assert.equal(d.note('jim', 'UserPromptSubmit', 0, { compactPending: true }), 'compact');
  // Never two asks within five minutes.
  d.note('jim', 'SessionStart', MIN);
  assert.equal(d.note('jim', 'PostToolUse', 2 * MIN, { compactPending: true }), null);
  assert.equal(d.note('jim', 'PostToolUse', 6 * MIN, { compactPending: true }), 'compact');
});

test('the handoff fields and the request text', () => {
  assert.equal(handoff.HANDOFF_FIELD_NAMES, 'State, Next, Files touched, Timeline, Open');
  const t = handoff.checkpointRequestText('compact', 'H:/hive/agents/pam/handoff.md');
  assert.match(t, /^<checkpoint>\n/);
  assert.match(t, /will be compacted soon/);
  assert.match(t, /H:\/hive\/agents\/pam\/handoff\.md \(State, Next, Files touched, Timeline, Open;/);
  assert.match(t, /nothing in the project's working tree/);
  assert.match(t, /\n<\/checkpoint>$/);
  assert.match(handoff.checkpointRequestText('time', 'x'), /about 30 minutes/);
});

test('the hook reply carries the brief once per change and the checkpoint ask', (t) => {
  let HookServer;
  try { ({ HookServer } = loadTs('src/core/hookServer.ts')); } catch (e) { t.skip(`hookServer does not load here: ${e.message}`); return; }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-ckpt-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(path.join(root, 'projects', 'shop'), { recursive: true });
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ projects: [{ id: 'shop', name: 'Tea Shop', goal: 'Sell tea', members: ['pam'] }] }));
  const log = [];
  const hive = {
    root: () => root,
    registry: () => ({ godId: 'god', agents: { god: { id: 'god', name: 'G', isGod: true }, pam: { id: 'pam', name: 'Pam' } } }),
    tasks: () => ({ tasks: [] }),
    appendLog: (e) => log.push(e),
    inboxPath: (id) => path.join(root, 'agents', id, 'inbox'),
    isGod: (id) => id === 'god',
    sockPath: () => null,
    sessionIdentity: () => null,
    recordSession: () => {},
    rosterContext: () => null,
    appendCostLedger: () => {},
  };
  const server = new HookServer(hive, () => null, () => ({ notifications: false }));
  let pending = false;
  server.setCompactPendingCheck(() => pending);
  const ctxOf = (r) => r && r.hookSpecificOutput ? r.hookSpecificOutput.additionalContext : '';
  const send = (event, extra = {}) => server.handle({ agent_id: 'pam', hook_event_name: event, session_id: 's1', ...extra });
  const first = ctxOf(send('UserPromptSubmit', { prompt: 'go' }));
  assert.match(first, /<project-brief project="shop">/);
  assert.match(first, /- Goal: Sell tea/);
  assert.ok(!ctxOf(send('UserPromptSubmit', { prompt: 'go' })).includes('<project-brief'), 'unchanged: not again');
  fs.appendFileSync(path.join(root, 'projects', 'shop', 'brief.md'), '- Live URL: https://tea.example\n');
  assert.match(ctxOf(send('UserPromptSubmit', { prompt: 'go' })), /Live URL: https:\/\/tea\.example/);
  assert.match(ctxOf(send('SessionStart', { source: 'compact' })), /<project-brief/, 'again after a compaction');
  // The manager gets no brief block.
  assert.ok(!String(ctxOf(server.handle({ agent_id: 'god', hook_event_name: 'UserPromptSubmit', session_id: 'g', prompt: 'x' }))).includes('<project-brief'));
  pending = true;
  const ask = ctxOf(send('PostToolUse', { tool_name: 'Read' }));
  assert.match(ask, /<checkpoint>/);
  assert.match(ask, /agents\/pam\/handoff\.md/);
  assert.ok(log.some((e) => e.kind === 'checkpoint-asked' && e.reason === 'compact'));
});
