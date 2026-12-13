'use strict';

// Engine problems found when agents failed to answer meeting MT-C5DK (owner, 12 Dec 2026).
//  1. Ahmed (OpenCode) opened OpenCode's question box instead of answering and waited for nobody.
//  2. Hoda 2 (Antigravity, on a second account through a wrapper script) read as held on a prompt while it worked
//     (agy's busy footer "esc to cancel"), was restarted, and the restart ran a different line (bare `agy`, rebuilt
//     from the picks) than its first start (its own agy2.ps1 line): "Antigravity · Gemini is not installed".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { opencodeQuestionOnScreen, promptOnScreen } = loadTs('src/shared/providerAutomation.ts');
const { restartCommandLine } = loadTs('src/shared/agentRestart.ts');
const { PtySubmitter, OPENCODE_QUESTION_NOTE, OPENCODE_DISMISS_MAX } = loadTs('src/main/ptySubmit.ts');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// Ahmed's screen at 03:25 (hive/crashes/2026-12-12T01-25-07-991Z-andy-mxduih82.log, its last rows, trailing blanks
// trimmed): OpenCode 2.5.1's question tool, drawn in its session frame.
const OPENCODE_QUESTION_SCREEN = [
  '                                              ┃  that only acknowledges. Act autonomously. Ask the colleague who knows directly (god gets a copy).',
  '                                              ┃',
  '                                              ┃  + 2 thoughts, 1 read',
  '                                              ┃  → Asked 1 question',
  '                                              ┃',
  '                                              ┃  Questions',
  '                                              ┃',
  '                                              ┃  Based on the research data provided, what is your opinion on the best content format and strategy?',
  '                                              ┃  Please provide your analysis and recommendations.',
  '                                              ┃',
  '                                              ┃  1. Analysis & Recommendations',
  '                                              ┃     Form your own opinion based on the data',
  '                                              ┃  2. Type your own answer',
  '                                              ┃',
  '                                              ┃  ↑↓ select  enter submit  esc dismiss',
  '                                              ┃',
  '    …/Ha…/free/nemotron-3.5-lightning-free'
];
// The same session once the box is gone: its prompt back.
const OPENCODE_PROMPT_SCREEN = [
  '                                              ┃  + 2 thoughts, 1 read',
  '                                              ┃',
  '                                              ┃  > ',
  '                                              ┃  Build · Nemotron 3.5 Lightning Free',
  '    …/Ha…/free/nemotron-3.5-lightning-free'
];
// Hoda 2's Antigravity at work (hive/agents/hoda-2-mxdxkdpp/sleep-screen.ansi): the footer says "esc to cancel" while
// a turn runs, on ONE row with its mode and model, as captured: "esc to cancel" ESC[36X ESC[36C "auto" " · Gemini 4
// Hydrogen · high", that is 36 columns of blank between them. That is no question to the person.
const AGY_FOOTER = 'esc to cancel' + ' '.repeat(36) + 'auto · Gemini 4 Hydrogen · high';
// Its box is ONE row between two rules, as captured: the "> " input with its grey placeholder, the mode line.
const AGY_INPUT = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)';
const AGY_RULE = '────────────────────────────────────────────────────────────────────────────────';
const AGY_WORKING = [
  '  • Wait for the meeting summary or next task.',
  AGY_RULE,
  AGY_INPUT,
  AGY_RULE,
  AGY_FOOTER
];
// Idle, as captured: "? for shortcuts" ESC[34X ESC[34C "auto" " · Gemini 4 Hydrogen · high".
const AGY_IDLE_FOOTER = '? for shortcuts' + ' '.repeat(34) + 'auto · Gemini 4 Hydrogen · high';

test('the matcher sees OpenCode\'s question box on a captured screen', () => {
  assert.equal(opencodeQuestionOnScreen(OPENCODE_QUESTION_SCREEN), true);
  assert.equal(opencodeQuestionOnScreen(OPENCODE_PROMPT_SCREEN), false);
  // The footer alone, without the box's heading, is some other OpenCode list: not this box.
  assert.equal(opencodeQuestionOnScreen(OPENCODE_QUESTION_SCREEN.filter((l) => !/Questions\s*$/.test(l))), false);
  // A transcript that only quotes the footer high above the prompt does not count.
  assert.equal(opencodeQuestionOnScreen([...OPENCODE_QUESTION_SCREEN, ...Array(20).fill('┃  more output'), ...OPENCODE_PROMPT_SCREEN]), false);
  assert.equal(opencodeQuestionOnScreen([]), false);
});

test('the question box is a prompt that asks the person: nothing is typed into it', () => {
  assert.equal(promptOnScreen(OPENCODE_QUESTION_SCREEN), true);
  assert.equal(promptOnScreen(OPENCODE_PROMPT_SCREEN), false);
});

test('Antigravity\'s busy footer (one row: hint, blank, mode and model) is not a prompt when it is the only hit', () => {
  assert.equal(promptOnScreen(AGY_WORKING, 'antigravity'), false);
  // The footer alone on its row reads the same.
  assert.equal(promptOnScreen([...AGY_WORKING.slice(0, 4), 'esc to cancel'], 'antigravity'), false);
  // After the gap it must be the mode and model ("·"): anything else there is some other hint, and asks.
  assert.equal(promptOnScreen([...AGY_WORKING.slice(0, 4), 'esc to cancel' + ' '.repeat(36) + 'enter to confirm'], 'antigravity'), true);
  // Other engines keep today's reading of the same words.
  assert.equal(promptOnScreen(AGY_WORKING), true);
  assert.equal(promptOnScreen(AGY_WORKING, 'claude'), true);
});

test('a worded Antigravity approval is asking, wherever it sits and whatever the footer says', () => {
  // No real agy approval has been captured yet: these rows are synthetic, after the strings in agy's binary and the
  // other engines' approvals.
  // A dialog in agy's box, in the input's place between its two rules; or below the last rule, by the footer.
  const inBox = (rows) => [AGY_WORKING[0], AGY_RULE, ...rows, AGY_RULE, AGY_FOOTER];
  const below = (rows) => [...AGY_WORKING.slice(0, 4), ...rows, AGY_FOOTER];
  for (const rows of [
    ['Do you want to run this command?', '  node md-send.cjs'],
    ['Run node md-send.cjs?', '  Allow once', '  Allow always', '  Deny'],
    ['  1. Allow', '  2. Deny'],
    ['Waiting for approval'],
    ['Run this command? [y/n]'],
    ['Proceed (y/n)'],
    ['  Yes, allow this command'],
    // A selected option marked with ">" is the dialog, not the input.
    ['> 1. Allow once', '  2. Deny'],
    // Numbered Yes / No in the box.
    ['Run node md-send.cjs', '  1. Yes', '  2. No']
  ]) {
    assert.equal(promptOnScreen(inBox(rows), 'antigravity'), true, `in the box: ${rows[0]}`);
    assert.equal(promptOnScreen(below(rows), 'antigravity'), true, `below the rule: ${rows[0]}`);
  }
  // Above the box only a dialog's shape counts: an option row with its selector.
  for (const sel of ['❯', '›', '▶', '●', '◉', '○', '→']) {
    assert.equal(promptOnScreen([AGY_WORKING[0], 'Run node md-send.cjs?', `${sel} 1. Allow once`, '  2. Deny', ...AGY_WORKING.slice(1)], 'antigravity'), true, sel);
  }
  // A plain bullet is prose.
  assert.equal(promptOnScreen([AGY_WORKING[0], '• Allow once', ...AGY_WORKING.slice(1)], 'antigravity'), false);
  // The real idle box (its input as the box's first row) is no dialog.
  assert.equal(promptOnScreen([...AGY_WORKING.slice(0, 4), AGY_IDLE_FOOTER], 'antigravity'), false);
  // Any other hint beside the busy footer still asks.
  assert.equal(promptOnScreen(below(['enter to select · esc to cancel']), 'antigravity'), true);
  // Its own "auto-approved" mode line is no approval.
  assert.equal(promptOnScreen(AGY_WORKING, 'antigravity'), false);
});

test('a restart runs the line the agent was started with, its model set; another engine gets the picks', () => {
  const wrapper = 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Users\\user\\HarnessAgents\\bin\\agy2.ps1 --model gemini-4-hydrogen-high';
  const picks = 'agy --model gemini-4-hydrogen-high --dangerously-skip-permissions';
  // Hoda 2: the same binary its first start used, never bare `agy` on the other account.
  assert.equal(restartCommandLine(wrapper, 'antigravity', 'antigravity', 'gemini-4-hydrogen-high', picks), wrapper);
  // A model change keeps the wrapper and swaps the model in it.
  assert.equal(
    restartCommandLine(wrapper, 'antigravity', 'antigravity', 'gemini-4-hydrogen-low', picks),
    wrapper.replace('gemini-4-hydrogen-high', 'gemini-4-hydrogen-low')
  );
  // A full path stays a full path.
  const full = 'C:\\Users\\user\\AppData\\Local\\agy\\bin\\agy.exe --model gemini-4-hydrogen-high';
  assert.equal(restartCommandLine(full, 'antigravity', 'antigravity', 'gemini-4-hydrogen-high', picks), full);
  // A switch to another engine, or no saved line, runs what the picks give.
  assert.equal(restartCommandLine(wrapper, 'antigravity', 'claude', 'claude-opus-5-5', 'claude --model claude-opus-5-5'), 'claude --model claude-opus-5-5');
  assert.equal(restartCommandLine(undefined, 'antigravity', 'antigravity', 'gemini-4-hydrogen-high', picks), picks);
  assert.equal(restartCommandLine('   ', 'antigravity', 'antigravity', 'gemini-4-hydrogen-high', picks), picks);
  // A saved line that names another engine is not this agent's start.
  assert.equal(restartCommandLine('codex --model gpt-6', 'antigravity', 'antigravity', 'gemini-4-hydrogen-high', picks), picks);
});

test('the window\'s restart uses restartCommandLine, and the send check passes the engine to promptOnScreen', () => {
  const restart = read('src/renderer/src/components/restartAgent.ts');
  assert.match(restart, /restartCommandLine\(a\.command, previousProvider, provider, model, buildSpawnCommand\(cfg, model, provider\)\)/);
  const sub = read('src/main/ptySubmit.ts');
  assert.match(sub, /promptOnScreen\(lines, req\.provider\)/);
  assert.match(sub, /promptOnScreen\(p\.lines, req\.provider\)/);
  // The 15 s worker beat looks for the box on every live OpenCode agent.
  assert.match(read('src/main/hiveServices.ts'), /ptySubmitter\.dismissOpencodeQuestion\(agentId, ptyId\)/);
});

test('every worker and temp is told never to use an interactive question tool', () => {
  const prompt = read('src/main/hive/agentPrompt.ts');
  assert.match(prompt, /NO_MENU_LINE = 'Never use an interactive question tool or menu[^']*nobody is at your terminal[^']*write the question in your reply or in mail/);
  assert.ok((prompt.match(/\$\{NO_MENU_LINE\}|NO_MENU_LINE\b/g) ?? []).length >= 3, 'defined once, used in the temp and the worker line');
  assert.match(read('src/main/hive/docs.ts'), /Never in your terminal/);
});

/** An OpenCode terminal on a fake clock. Esc closes the box (a `reopen` call puts it back, as a model that asks again
 *  would). Typing the note shows it in the box; Enter takes it. */
function rig({ safe = true, inputHeld = false } = {}) {
  let t = 2_000_000;
  let screen = OPENCODE_QUESTION_SCREEN;
  let ups = 0;
  // When the CLI reported a prompt whose text is our note (its hook's prompt tail), or -1.
  let notePromptAt = -1;
  const writes = [];
  const logs = [];
  const { promptTail } = loadTs('src/shared/providerAutomation.ts');
  const proof = {
    promptSeen: (_id, since, tail) => notePromptAt >= since && tail === promptTail(OPENCODE_QUESTION_NOTE),
    activitySeen: () => false, eventSeen: () => false, askOpen: () => false,
    lastEventAt: (_id, ev) => (ev === 'UserPromptSubmit' ? ups : 0), compactRunningSince: () => 0
  };
  const sub = new PtySubmitter({
    write: (_id, data) => {
      writes.push(data);
      if (data === '\x1b' && screen === OPENCODE_QUESTION_SCREEN) screen = OPENCODE_PROMPT_SCREEN;
      else if (data === '\r') screen = OPENCODE_PROMPT_SCREEN;
      else if (data !== '\x1b') screen = [...OPENCODE_PROMPT_SCREEN.slice(0, 2), `┃  > ${OPENCODE_QUESTION_NOTE}`, ...OPENCODE_PROMPT_SCREEN.slice(3)];
      return { ok: true };
    },
    info: () => ({ pid: 9, cols: 220, rows: 40, hasOutput: true, startedAt: 0 }),
    probe: async () => ({ lines: screen, safe, pooled: true }),
    inputHeld: () => inputHeld,
    proof,
    claudeVersion: async () => null,
    log: (e) => logs.push(e),
    now: () => t,
    sleep: async (ms) => { t += ms; }
  });
  return {
    sub, writes, logs,
    reopen: () => { screen = OPENCODE_QUESTION_SCREEN; },
    newPrompt: () => { t += 120_000; ups = t; },
    noteReportedLate: () => { t += 90_000; ups = t; notePromptAt = t; },
    advance: (ms) => { t += ms; }
  };
}

test('OpenCode\'s question box is dismissed with Esc and the note is typed, logged', async () => {
  const r = rig();
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), true);
  assert.equal(r.writes[0], '\x1b', 'Esc first');
  assert.ok(r.writes.some((w) => w.includes(OPENCODE_QUESTION_NOTE)), 'the note is typed');
  assert.equal(OPENCODE_QUESTION_NOTE, 'Nobody can answer that box. Decide yourself and give your full answer in your reply.');
  const line = r.logs.find((e) => e.kind === 'opencode-question-dismissed');
  assert.ok(line, 'logged');
  assert.equal(line.agentId, 'andy');
  assert.equal(line.count, 1);
});

test('no box, nothing is pressed', async () => {
  const r = rig();
  r.writes.length = 0;
  await r.sub.dismissOpencodeQuestion('andy', 'pty-andy');
  r.writes.length = 0;
  r.logs.length = 0;
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), false);
  assert.deepEqual(r.writes, []);
  assert.equal(r.logs.filter((e) => e.kind === 'opencode-question-dismissed').length, 0);
});

test('at most twice per turn; our own note does not start a new turn; a new prompt does', async () => {
  const r = rig();
  assert.equal(OPENCODE_DISMISS_MAX, 2);
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), true);
  r.reopen();
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), true);
  r.reopen();
  const before = r.writes.length;
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), false, 'a third time in one turn is left alone');
  assert.equal(r.writes.length, before);
  // A real new prompt, long after the note: a new turn, so the box is dismissed again.
  r.newPrompt();
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), true);
});

test('our own note is known by its text, even when its prompt is reported late', async () => {
  const r = rig();
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), true);
  r.reopen();
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), true);
  // The CLI reports a prompt 90 s on, past the time window, whose text is our note: still the same turn.
  r.noteReportedLate();
  r.reopen();
  assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), false);
});

test('no Esc while a person types there or a question is held for the person', async () => {
  for (const opts of [{ safe: false }, { inputHeld: true }]) {
    const r = rig(opts);
    assert.equal(await r.sub.dismissOpencodeQuestion('andy', 'pty-andy'), false, JSON.stringify(opts));
    assert.deepEqual(r.writes, [], JSON.stringify(opts));
  }
  // The beat skips paused and halted agents.
  assert.match(read('src/main/hiveServices.ts'), /=== 'opencode' && !held\.paused && !held\.halted\) \{\s*void deps\.ptySubmitter\.dismissOpencodeQuestion/);
});

test('the agent\'s own prose above agy\'s box, or text in its input, is never an approval', () => {
  const prose = [
    'Do you want me to add tests?',
    '  The retry policy in the gateway should allow',
    '  • Allow retries on 429 only',
    '  1. Approve the plan first, then build',
    '  The CLI asks [y/n] before it deletes anything.'
  ];
  const idleFooter = AGY_IDLE_FOOTER;
  const idle = [...prose, ...AGY_WORKING.slice(1, 4), idleFooter];
  const busy = [...prose, ...AGY_WORKING.slice(1)];
  assert.equal(promptOnScreen(idle, 'antigravity'), false, 'idle agy: its mail is not held');
  assert.equal(promptOnScreen(busy, 'antigravity'), false, 'busy agy');
  // What is typed in its input box (ours or a person's) is not a dialog either.
  const typed = [AGY_WORKING[0], AGY_RULE, '> Do you want me to proceed? Reply allow', AGY_RULE, idleFooter];
  assert.equal(promptOnScreen(typed, 'antigravity'), false);
});
