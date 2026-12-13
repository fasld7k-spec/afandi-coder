'use strict';

// Codex draws a paste late (Windows, ConPTY): the first press used to see the
// placeholder 240 ms after typing, was skipped, and the next press came 4 s
// later (log.jsonl 7-8 Dec: all 15 Codex sends held once, 4.6 s each). The
// press now waits for the paste to be drawn, and still never presses on a
// person's text.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { codexScreenVerdict, codexPasteDrawMs, CODEX_PROMPT_EMPTY } = loadTs('src/shared/codexScreen.ts');
const { PtySubmitter } = loadTs('src/main/ptySubmit.ts');

// Real rows: an agent's Codex 0.174.0 at idle, from its saved screen
// (hive/agents/<id>/sleep-screen.ansi, 9 Dec), and the wrap Codex drew for a
// pasted message (captured from Codex 0.174.0 at 120 columns).
const FOOTER = [
  '',
  '  GPT-6.2-Sol high · ~\\HarnessAgents\\playground · Follow the hive protocol',
  '  ← for agents · ? for shortcuts'
];
const ABOVE = ['• Worked for 2s • 12:57 AM', '', ''];
const EMPTY = [...ABOVE, '› Ask Codex to do anything', ...FOOTER];
const MSG = 'Wake up. You have new mail in your inbox: please read it and answer the founder about the quarterly plan. '.repeat(6) +
  'END-TAIL-XYZ-0042 ids: [abc123].';
const DRAWN_ROWS = [
  '› Wake up. You have new mail in your inbox: please read it and answer the founder about the quarterly plan. Wake up.',
  '  You have new mail in your inbox: please read it and answer the founder about the quarterly plan. Wake up. You have',
  '  new mail in your inbox: please read it and answer the founder about the quarterly plan. Wake up. You have new mail in',
  '  your inbox: please read it and answer the founder about the quarterly plan. Wake up. You have new mail in your inbox:',
  '  please read it and answer the founder about the quarterly plan. Wake up. You have new mail in your inbox: please read',
  '  it and answer the founder about the quarterly plan. END-TAIL-XYZ-0042 ids: [abc123].'
];
const DRAWN = [...ABOVE, ...DRAWN_ROWS, ...FOOTER];
const DRAFT = [...ABOVE, '› fix the login page please', ...FOOTER];
const DRAFT_AFTER = [...ABOVE, ...DRAWN_ROWS.slice(0, -1), DRAWN_ROWS[DRAWN_ROWS.length - 1] + ' and also this', ...FOOTER];

test('press verdict: an undrawn paste reads as an empty prompt, not as other text', () => {
  assert.deepEqual(codexScreenVerdict(EMPTY, 'type'), { ok: true, reason: 'empty prompt' });
  assert.deepEqual(codexScreenVerdict(EMPTY, 'press', MSG), { ok: false, reason: CODEX_PROMPT_EMPTY });
  assert.deepEqual(codexScreenVerdict(DRAWN, 'press', MSG), { ok: true, reason: 'prompt' });
  assert.equal(codexScreenVerdict(DRAFT, 'press', MSG).reason, 'the codex prompt holds other text');
  assert.equal(codexScreenVerdict(DRAFT_AFTER, 'press', MSG).ok, false);
});

test('codexPasteDrawMs grows with the text and is capped', () => {
  assert.ok(codexPasteDrawMs(60) >= 154 * 2);
  assert.ok(codexPasteDrawMs(700) >= 784 * 2);
  assert.ok(codexPasteDrawMs(2100) >= 2391 * 2);
  assert.equal(codexPasteDrawMs(100_000), 8_000);
});

/** A Codex terminal on a fake clock: the paste shows `drawMs` after it is written; Enter on our drawn text empties
 *  the prompt 200 ms later. `screenAfterPaste` can replace what is drawn (a person's draft). */
function rig({ drawMs, screenAfterPaste }) {
  let t = 1_000_000;
  let screen = EMPTY;
  let drawAt = Infinity;
  let drawTo = null;
  const writes = [];
  const logs = [];
  const tick = () => { if (t >= drawAt) { screen = drawTo; drawAt = Infinity; } };
  const proof = {
    promptSeen: () => false, activitySeen: () => false, eventSeen: () => false, askOpen: () => false,
    lastEventAt: () => 0, compactRunningSince: () => 0
  };
  const sub = new PtySubmitter({
    write: (_id, data) => {
      writes.push({ at: t, data });
      if (data.startsWith('\x1b[200~')) { drawAt = t + drawMs; drawTo = screenAfterPaste ?? DRAWN; }
      else if (data === '\r') { tick(); if (screen === DRAWN) { drawAt = t + 200; drawTo = EMPTY; } }
      return { ok: true };
    },
    info: () => ({ pid: 7, cols: 120, rows: 40, hasOutput: true, startedAt: 0 }),
    probe: async () => { tick(); return { lines: screen, safe: true, pooled: true }; },
    proof,
    claudeVersion: async () => null,
    log: (e) => logs.push(e),
    now: () => t,
    sleep: async (ms) => { t += ms; tick(); }
  });
  return { sub, writes, logs, now: () => t };
}

test('a late Codex draw is pressed once it shows, not 4 s later', async () => {
  const r = rig({ drawMs: 780 });
  const res = await r.sub.submit({ ptyId: 'p1', agentId: 'a1', provider: 'codex', text: MSG, source: 'nudge' });
  assert.equal(res.outcome, 'submitted');
  assert.equal(res.proof, 'screen');
  assert.equal(res.presses, 1);
  const paste = r.writes.find((w) => w.data.startsWith('\x1b[200~'));
  const enter = r.writes.find((w) => w.data === '\r');
  assert.ok(enter.at - paste.at >= 780 + 150, `Enter after the draw and the settle (${enter.at - paste.at} ms)`);
  assert.ok(enter.at - paste.at < 1_200, `Enter soon after the draw (${enter.at - paste.at} ms)`);
  assert.ok(res.ms < 1_600, `submitted in ${res.ms} ms, was 4.6 s`);
  assert.equal(r.logs.filter((e) => e.kind === 'codex-screen-held').length, 0, 'a draw in progress is not logged as a hold');
});

test('a fast Codex draw is pressed at the first look, as before', async () => {
  const r = rig({ drawMs: 150 });
  const res = await r.sub.submit({ ptyId: 'p1', agentId: 'a1', provider: 'codex', text: MSG, source: 'nudge' });
  assert.equal(res.outcome, 'submitted');
  const paste = r.writes.find((w) => w.data.startsWith('\x1b[200~'));
  const enter = r.writes.find((w) => w.data === '\r');
  assert.equal(enter.at - paste.at, 240);
});

test('a person\'s text after ours never gets Enter, however long the wait', async () => {
  const r = rig({ drawMs: 300, screenAfterPaste: DRAFT_AFTER });
  const res = await r.sub.submit({ ptyId: 'p1', agentId: 'a1', provider: 'codex', text: MSG, source: 'nudge' });
  assert.equal(r.writes.filter((w) => w.data === '\r').length, 0);
  assert.notEqual(res.outcome, 'submitted');
  const held = r.logs.filter((e) => e.kind === 'codex-screen-held');
  assert.equal(held.length, 1);
  assert.equal(held[0].reason, 'the codex prompt holds other text');
});

test('a paste Codex never draws waits its limit once, then holds as before', async () => {
  const r = rig({ drawMs: Infinity });
  const res = await r.sub.submit({ ptyId: 'p1', agentId: 'a1', provider: 'codex', text: MSG, source: 'nudge' });
  assert.equal(r.writes.filter((w) => w.data === '\r').length, 0);
  assert.notEqual(res.outcome, 'submitted');
  const held = r.logs.filter((e) => e.kind === 'codex-screen-held');
  assert.equal(held.length, 1);
  assert.equal(held[0].reason, CODEX_PROMPT_EMPTY);
  assert.ok(res.ms < 30_000, `bounded (${res.ms} ms)`);
});
