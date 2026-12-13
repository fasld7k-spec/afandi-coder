'use strict';
// The desktop notifier (src/main/notifier.ts) and its sources (src/main/attentionSources.ts),
// with a fake toast, a fake window and a fake clock with fake timers: dedupe, batching, the cap,
// quiet hours, focus, categories, sound, the words, and click routing (renderer notifyRoute.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const N = loadTs('src/main/notifier.ts');
const S = loadTs('src/main/attentionSources.ts');
const R = loadTs('src/renderer/src/notify/notifyRoute.ts');

/** A clock with timers that run when time is moved on. */
function fakeClock(start) {
  let now = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    }
  };
}

/** A notifier with a fake toast and window. Local noon by default (outside 22:00 to 08:00). */
function harness(opts = {}) {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  const clock = fakeClock(opts.start ?? d.getTime());
  const shown = [];
  const cfg = { notifications: true, notify: opts.notify ?? {} };
  let win = opts.window ?? { focused: false };
  let changes = 0;
  const notifier = new N.Notifier({
    show: (t) => shown.push(t),
    config: () => cfg,
    window: () => win,
    strings: () => opts.strings ?? null,
    changed: () => { changes++; },
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer
  });
  return { notifier, clock, shown, cfg, setWindow: (w) => { win = w; }, changes: () => changes };
}

test('a single event shows at once, with its words, target and sound', () => {
  const h = harness();
  h.notifier.post({ kind: 'approval', agentId: 'hoda-1', name: 'Hoda', text: 'Claude needs your permission to use Bash' });
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].title, 'Hoda needs your approval');
  assert.equal(h.shown[0].body, 'Claude needs your permission to use Bash');
  assert.deepEqual(h.shown[0].target, { view: 'approval', agentId: 'hoda-1' });
  assert.equal(h.shown[0].silent, false, 'needs-you plays the default sound');
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-7', agentId: 'ali', name: 'Ali' });
  assert.equal(h.shown[1].title, 'HAG-7 done');
  assert.equal(h.shown[1].silent, true, 'done is silent');
  assert.deepEqual(h.shown[1].target, { view: 'card', taskId: 'HAG-7' });
});

test('the same toast within 2 minutes is one; after that it shows again', () => {
  const h = harness();
  assert.ok(h.notifier.post({ kind: 'stuck', agentId: 'omar', name: 'Omar' }));
  assert.equal(h.notifier.post({ kind: 'stuck', agentId: 'omar', name: 'Omar' }), null);
  h.clock.advance(60_000);
  assert.equal(h.notifier.post({ kind: 'stuck', agentId: 'omar', name: 'Omar' }), null);
  assert.equal(h.notifier.history().length, 1, 'a duplicate is not in the history either');
  h.clock.advance(61_000);
  assert.ok(h.notifier.post({ kind: 'stuck', agentId: 'omar', name: 'Omar' }));
  h.clock.advance(N.BATCH_MS);
  assert.equal(h.shown.length, 2);
  // An explicit key decides: two texts, one key, one toast.
  assert.ok(h.notifier.post({ kind: 'needs-fix', text: 'a', key: 'k' }));
  assert.equal(h.notifier.post({ kind: 'needs-fix', text: 'b', key: 'k' }), null);
});

test('a burst becomes one toast: "3 agents finished: Omar, Ali, Hoda"', () => {
  const h = harness();
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-1', agentId: 'omar', name: 'Omar' });
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-2', agentId: 'ali', name: 'Ali' });
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-3', agentId: 'hoda', name: 'Hoda' });
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-4', agentId: 'ali', name: 'Ali' });
  assert.equal(h.shown.length, 1, 'the first shows at once');
  h.clock.advance(N.BATCH_MS);
  assert.equal(h.shown.length, 2, 'the rest come as one');
  assert.equal(h.shown[1].title, '2 agents finished: Ali, Hoda', 'counted by who');
  assert.equal(h.shown[1].ids.length, 3, 'a click reads all three');
  assert.deepEqual(h.shown[1].target, { view: 'board' }, 'several agents: the board');
  // The window closes with nothing more: the next one shows at once again.
  h.clock.advance(N.BATCH_MS * 2);
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-9', agentId: 'x', name: 'X' });
  assert.equal(h.shown.length, 3);
});

test('the batch title names three and counts the rest', () => {
  const words = N.batchWords('done', [
    { kind: 'card-done', name: 'Omar' }, { kind: 'card-done', name: 'Ali' }, { kind: 'card-done', name: 'Hoda' },
    { kind: 'card-done', name: 'Mona' }, { kind: 'card-done', name: 'Amr' }
  ]);
  assert.equal(words.title, '5 agents finished: Omar, Ali, Hoda +2 more');
  const three = N.batchWords('done', [{ kind: 'card-done', name: 'Omar' }, { kind: 'card-done', name: 'Ali' }, { kind: 'card-done', name: 'Hoda' }]);
  assert.equal(three.title, '3 agents finished: Omar, Ali, Hoda');
});

test('at most 6 toasts a minute; the rest wait and come folded into one', () => {
  const h = harness();
  const kinds = ['approval', 'card-done', 'stuck', 'limit-hit', 'crashed', 'twin-switch'];
  // Spread over categories and agents so batching alone does not fold them.
  for (let i = 0; i < 6; i++) { h.notifier.post({ kind: kinds[i], agentId: `a${i}`, name: `A${i}` }); h.clock.advance(N.BATCH_MS + 1); }
  assert.equal(h.shown.length, 6);
  for (let i = 0; i < 4; i++) h.notifier.post({ kind: 'question', agentId: `q${i}`, name: `Q${i}` });
  h.clock.advance(N.BATCH_MS * 2);
  assert.equal(h.shown.length, 6, 'capped');
  h.clock.advance(60_000);
  assert.equal(h.shown.length, 7, 'one toast when room frees');
  assert.equal(h.shown[6].title, '4 agents need you: Q0, Q1, Q2 +1 more');
});

test('quiet hours hold every toast but needs-you (when allowed); the history keeps all', () => {
  const night = new Date(); night.setHours(23, 30, 0, 0);
  const h = harness({ start: night.getTime(), notify: { quiet: { on: true, start: '22:00', end: '08:00', allowNeedsYou: true } } });
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-1' });
  h.notifier.post({ kind: 'crashed', agentId: 'jim', name: 'Jim' });
  assert.equal(h.shown.length, 0);
  h.notifier.post({ kind: 'decision', agentId: 'hoda', name: 'Hoda', text: 'Pick a colour' });
  assert.equal(h.shown.length, 1);
  assert.equal(h.notifier.history().length, 3);
  h.cfg.notify.quiet.allowNeedsYou = false;
  h.notifier.post({ kind: 'decision', agentId: 'omar', name: 'Omar' });
  assert.equal(h.shown.length, 1, 'needs-you held too once not allowed');
});

test('inQuietHours wraps midnight and treats equal times as off', () => {
  const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };
  const q = { on: true, start: '22:00', end: '08:00', allowNeedsYou: true };
  assert.equal(N.inQuietHours(q, at(23, 0)), true);
  assert.equal(N.inQuietHours(q, at(3, 0)), true);
  assert.equal(N.inQuietHours(q, at(8, 0)), false);
  assert.equal(N.inQuietHours(q, at(12, 0)), false);
  assert.equal(N.inQuietHours({ ...q, start: '13:00', end: '14:00' }, at(13, 30)), true);
  assert.equal(N.inQuietHours({ ...q, start: '09:00', end: '09:00' }, at(9, 0)), false);
  assert.equal(N.inQuietHours({ ...q, on: false }, at(23, 0)), false);
});

test('focused on that thing: no toast; needs-you still shows unless the inbox is open', () => {
  const h = harness({ window: { focused: true, view: 'workspace', agentId: 'ali' } });
  h.notifier.post({ kind: 'stuck', agentId: 'ali', name: 'Ali' });
  assert.equal(h.shown.length, 0, 'already on Ali');
  h.notifier.post({ kind: 'stuck', agentId: 'omar', name: 'Omar' });
  assert.equal(h.shown.length, 1, 'Omar is elsewhere');
  h.notifier.post({ kind: 'approval', agentId: 'ali', name: 'Ali' });
  assert.equal(h.shown.length, 2, 'needs-you shows while focused');
  h.setWindow({ focused: true, view: 'floor', inboxOpen: true });
  h.notifier.post({ kind: 'question', agentId: 'hoda', name: 'Hoda', taskId: 'HAG-3' });
  h.clock.advance(N.BATCH_MS * 3);
  assert.equal(h.shown.length, 2, 'not with the inbox open');
  h.setWindow({ focused: true, view: 'board', taskId: 'HAG-5' });
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-5' });
  h.clock.advance(N.BATCH_MS * 3);
  assert.equal(h.shown.length, 2, 'the card detail is open');
  h.setWindow({ focused: false, view: 'workspace', agentId: 'ali' });
  h.notifier.post({ kind: 'crashed', agentId: 'ali', name: 'Ali' });
  assert.equal(h.shown.length, 3, 'not focused: shown');
  assert.equal(h.notifier.history().length, 6, 'every one is in the history');
});

test('categories: info is off by default, each can be turned off; the master switch stops only toasts', () => {
  const h = harness();
  assert.equal(h.notifier.post({ kind: 'agent-finished', agentId: 'god' }), null);
  h.cfg.notify = { categories: { done: false, info: true } };
  assert.equal(h.notifier.post({ kind: 'card-done', taskId: 'HAG-1' }), null);
  assert.ok(h.notifier.post({ kind: 'agent-idle', agentId: 'jim', name: 'Jim' }));
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].silent, true, 'info is silent');
  h.cfg.notifications = false;
  assert.ok(h.notifier.post({ kind: 'crashed', agentId: 'x' }));
  assert.equal(h.shown.length, 1, 'no toast with notifications off');
  assert.equal(h.notifier.history()[0].kind, 'crashed', 'but it is in the history');
  h.cfg.notifications = true;
  h.cfg.notify = { sound: { problems: false } };
  h.notifier.post({ kind: 'stuck', agentId: 'y' });
  assert.equal(h.shown.at(-1).silent, true, 'problems silenced by the setting');
});

test('a click marks its records read and gives the target; markRead clears the unread', () => {
  const h = harness();
  h.notifier.post({ kind: 'crashed', agentId: 'jim', name: 'Jim' });
  h.notifier.post({ kind: 'stuck', agentId: 'jim', name: 'Jim' });
  h.clock.advance(N.BATCH_MS);
  assert.equal(h.shown.length, 2);
  assert.deepEqual(h.shown[1].target, { view: 'agent', agentId: 'jim' }, 'one agent: its workspace');
  assert.equal(h.notifier.unreadCount(), 2);
  const target = h.notifier.click(h.shown[0]);
  assert.deepEqual(target, { view: 'agent', agentId: 'jim' });
  assert.equal(h.notifier.unreadCount(), 1);
  assert.equal(h.notifier.markRead('all'), 1);
  assert.equal(h.notifier.unreadCount(), 0);
  assert.ok(h.changes() >= 4);
});

test('a held toast whose records were read meanwhile is not shown', () => {
  const h = harness();
  h.notifier.post({ kind: 'card-done', taskId: 'HAG-1' });
  const r = h.notifier.post({ kind: 'card-done', taskId: 'HAG-2' });
  h.notifier.markRead([r.id]);
  h.clock.advance(N.BATCH_MS);
  assert.equal(h.shown.length, 1);
});

test('words: one line, no code, no secrets, short; strings from the chosen language', () => {
  assert.equal(N.cleanLine('Run `rm -rf /` now\nsecond line'), 'Run now');
  assert.equal(N.cleanLine('key sk-abcdefghijklmnop123 here'), 'key [hidden] here');
  assert.equal(N.cleanLine('token=abc123 done'), '[hidden] done');
  assert.equal(N.cleanLine('```js\nconst x = 1;\n```'), '');
  assert.ok(N.cleanLine('x'.repeat(300)).length <= N.LINE_MAX);
  const ar = N.flattenNotifyStrings({ title: { 'card-done': '{{card}} اكتملت' }, agent: 'وكيل' });
  assert.equal(N.wordsFor({ kind: 'card-done', taskId: 'HAG-7' }, ar).title, 'HAG-7 اكتملت');
  assert.equal(N.wordsFor({ kind: 'stuck' }, ar).title, 'وكيل is stuck', 'a missing key falls back to English');
  assert.equal(N.wordsFor({ kind: 'restart-needed', count: 3 }).body, '3 agent terminals did not survive sleep. Open them to resume.');
});

test('emitAttention reaches every listener (desktop and phone), and one that throws stops none', () => {
  const got = [];
  const off1 = N.onAttention(() => { throw new Error('boom'); });
  const off2 = N.onAttention((e) => got.push(e));
  N.emitAttention({ kind: 'build-done', text: 'Shop' });
  N.emitAttention({ kind: 'not-a-kind' });
  off1(); off2();
  assert.equal(got.length, 1);
  assert.equal(got[0].category, 'done');
  assert.equal(typeof got[0].at, 'number');
});

test('sources: the log, the hive pushes and the card ledger', () => {
  const names = { omar: 'Omar', 'hoda-2': 'Hoda 2', hoda: 'Hoda', ali: 'Ali' };
  const nameOf = (id) => names[id];
  assert.deepEqual(
    { ...S.attentionFromLog({ kind: 'recover-switch', from: 'hoda', to: 'hoda-2', card: 'HAG-4', reason: 'limit' }, nameOf), key: undefined },
    { kind: 'twin-switch', agentId: 'hoda-2', name: 'Hoda 2', from: 'Hoda', taskId: 'HAG-4', key: undefined }
  );
  assert.equal(S.attentionFromLog({ kind: 'recover-switch', from: 'a', to: 'b', reason: 'control-request' }, nameOf), null);
  assert.equal(S.attentionFromLog({ kind: 'agent-exit', agentId: 'omar', abnormal: true }, nameOf).kind, 'crashed');
  assert.equal(S.attentionFromLog({ kind: 'fullbuild-done', project: 'p1' }, nameOf, () => 'Shop').text, 'Shop');
  assert.equal(S.attentionFromLog({ kind: 'fullbuild-paused', project: 'p1' }, nameOf).kind, 'build-paused');
  const ci = S.attentionFromLog({ kind: 'pr-ci-failed', number: 12, repo: 'o/r', author: 'ali', failing: ['test', 'lint'] }, nameOf);
  assert.equal(ci.kind, 'ci-failed');
  assert.equal(ci.text, 'test, lint');
  assert.deepEqual(ci.target, { view: 'agent', agentId: 'ali' });
  assert.equal(N.wordsFor(ci).title, 'CI failed on PR #12');
  assert.equal(S.attentionFromLog({ kind: 'pty-submit' }, nameOf), null);

  // Mail to the person is a chat entry now (attentionFromChat notifies); the push is not news of its own.
  assert.equal(S.attentionFromEmit('hive:message', { id: 'm1', from: 'hoda', to: 'human', needsHuman: true, subject: 'Which logo?', choices: 2, work: 'HAG-2' }, nameOf), null);
  assert.equal(S.attentionFromEmit('hive:message', { id: 'm3', from: 'hoda', to: 'human', flagged: true, subject: 'Look' }, nameOf), null);
  assert.equal(S.attentionFromEmit('hive:message', { id: 'm2', from: 'god', to: 'ali', needsHuman: false }, nameOf), null);
  const limit = S.attentionFromEmit('hive:degraded', { agentId: 'hoda', name: 'Hoda', reason: 'limit-hit', message: JSON.stringify({ twin: null, twinLeft: null, resetsAt: 5 }) }, nameOf);
  assert.equal(limit.kind, 'limit-hit');
  assert.equal(limit.noTwin, true);
  const fix = S.attentionFromEmit('hive:degraded', { agentId: 'ali', name: 'Ali', reason: 'proxy-bind', message: 'proxy down' }, nameOf);
  assert.equal(fix.key, 'needs-fix|proxy down', 'the same key breakerToast gives the same notice');

  const w = new S.CardWatch(nameOf);
  assert.deepEqual(w.read([{ id: 'HAG-1', status: 'doing', assignee: 'omar' }, { id: 'HAG-2', status: 'done' }]), [], 'the first read is not news');
  const evs = w.read([
    { id: 'HAG-1', status: 'done', assignee: 'omar', title: 'Login page' },
    { id: 'HAG-2', status: 'done' },
    { id: 'HAG-3', status: 'blocked', assignee: 'ali', humanQA: [{ q: 'Which colour?' }] }
  ]);
  assert.deepEqual(evs.map((e) => [e.kind, e.taskId, e.name]), [['card-done', 'HAG-1', 'Omar'], ['question', 'HAG-3', 'Ali']]);
  assert.deepEqual(w.read([{ id: 'HAG-3', status: 'blocked', assignee: 'ali', humanQA: [{ q: 'Which colour?' }] }]), [], 'the same ask is not news twice');
});

test('the phone hears the same events: needs-you, Full Build done, out of plan with no twin', () => {
  assert.deepEqual(S.phoneAlertOf({ kind: 'approval', agentId: 'h', name: 'Hoda' }), { kind: 'blocked', facts: { agent: 'Hoda' } });
  assert.deepEqual(S.phoneAlertOf({ kind: 'choice', agentId: 'h', name: 'Hoda', taskId: 'HAG-2' }), { kind: 'needsHuman', facts: { agent: 'Hoda', card: 'HAG-2' } });
  assert.deepEqual(S.phoneAlertOf({ kind: 'build-done', text: 'Shop' }), { kind: 'fullBuildDone', facts: { project: 'Shop' } });
  assert.deepEqual(S.phoneAlertOf({ kind: 'limit-hit', name: 'Hoda', noTwin: true }), { kind: 'plansOut', facts: { agent: 'Hoda' } });
  assert.equal(S.phoneAlertOf({ kind: 'limit-hit', name: 'Hoda' }), null);
  assert.equal(S.phoneAlertOf({ kind: 'card-done', taskId: 'HAG-1' }), null);
});

test('click routing: a target goes to the workspace, the card, the inbox or a view', () => {
  const calls = [];
  const a = { navigate: (to) => calls.push(['nav', to]), openTaskDetail: (id) => calls.push(['card', id]) };
  assert.equal(R.routeNotifyTarget({ view: 'agent', agentId: 'ali' }, a), 'workspace:ali');
  assert.equal(R.routeNotifyTarget({ view: 'approval', agentId: 'ali' }, a), 'workspace:ali');
  assert.equal(R.routeNotifyTarget({ view: 'card', taskId: 'HAG-7' }, a), 'card:HAG-7');
  assert.equal(R.routeNotifyTarget({ view: 'inbox' }, a), 'inbox');
  assert.equal(R.routeNotifyTarget({ view: 'fleet' }, a), 'fleet');
  assert.equal(R.routeNotifyTarget({ view: 'agent' }, a), 'inbox', 'no agent: the inbox');
  assert.equal(R.routeNotifyTarget(null, a), 'inbox');
  assert.deepEqual(calls, [
    ['nav', { view: 'workspace', agentId: 'ali' }],
    ['nav', { view: 'workspace', agentId: 'ali', sub: 'terminal' }],
    ['card', 'HAG-7'],
    ['nav', { view: 'inbox' }],
    ['nav', { view: 'fleet' }],
    ['nav', { view: 'inbox' }],
    ['nav', { view: 'inbox' }]
  ]);
  assert.deepEqual(
    R.navReport({ view: 'workspace', agentId: 'ali', overlays: [{ kind: 'task', props: { taskId: 'HAG-2' } }] }, false),
    { view: 'workspace', agentId: 'ali', taskId: 'HAG-2', inboxOpen: false }
  );
  // 'inbox' is no stage view any more: only the region (or the floor's drawer) being open counts.
  assert.equal(R.navReport({ view: 'floor' }, true).inboxOpen, true);
  assert.equal(R.navReport({ view: 'inbox' }, false).inboxOpen, false);
});

test('the chat notifies: any message with choices, the manager\'s message meant for the owner; the rest is quiet', () => {
  const names = { god: 'Sayed', hoda: 'Hoda' };
  const nameOf = (id) => names[id];
  const tools = { edits: 0, commands: 0, reads: 0, other: 0 };
  const block = 'Which logo?\n\n```choices\n*Blue | the calm one\nRed\n```';
  // A worker's finish that ends with choices.
  const c = S.attentionFromChat('hoda', { kind: 'finish', id: 'e1', at: 1, words: 'Which logo?', tools, text: block }, 'god', nameOf);
  assert.deepEqual(c, { kind: 'choice', agentId: 'hoda', name: 'Hoda', text: 'Which logo?', key: 'chat|e1', target: { view: 'chat', agentId: 'hoda' }, inInbox: true });
  // A worker's reply and mail with choices (mail options, or a block left in the text).
  assert.equal(S.attentionFromChat('hoda', { kind: 'reply', id: 'e2', at: 1, text: block, sendId: 's1' }, 'god', nameOf).kind, 'choice');
  assert.equal(S.attentionFromChat('hoda', { kind: 'mail', id: 'e3', at: 1, text: 'Pick one', subject: 'Logo', mailId: 'm1', options: [{ label: 'Blue' }] }, 'god', nameOf).kind, 'choice');
  // A worker's plain finish, reply or mail: quiet (its manager raises what the owner must answer).
  assert.equal(S.attentionFromChat('hoda', { kind: 'finish', id: 'e4', at: 1, words: 'Done · HAG-3 · 3/3', tools, text: '**Done** · HAG-3 · 3/3\nAll green.' }, 'god', nameOf), null);
  assert.equal(S.attentionFromChat('hoda', { kind: 'mail', id: 'e5', at: 1, text: 'FYI', subject: 'x', mailId: 'm2' }, 'god', nameOf), null);
  assert.equal(S.attentionFromChat('hoda', { kind: 'reply', id: 'e6', at: 1, text: 'On it.', sendId: 's2' }, 'god', nameOf), null);
  // The manager's finish with the REPLY FORMAT status line: meant for the owner.
  const d = S.attentionFromChat('god', { kind: 'finish', id: 'e7', at: 1, words: 'Done · HAG-3 · 3/3', tools, text: '**Done** · HAG-3 · 3/3\n\nThe login page is merged.' }, 'god', nameOf);
  assert.deepEqual(d, { kind: 'decision', agentId: 'god', name: 'Sayed', text: 'Done · HAG-3 · 3/3', key: 'chat|e7', target: { view: 'chat', agentId: 'god' }, inInbox: true });
  // His reply to a steered send, with the status line: his answer to the owner (its finish then has no text).
  const r = S.attentionFromChat('god', { kind: 'reply', id: 'e14', at: 1, text: '**Doing** · HAG-4 · 1/3\n\nStarted.', sendId: 's4' }, 'god', nameOf);
  assert.deepEqual(r, { kind: 'decision', agentId: 'god', name: 'Sayed', text: 'Doing · HAG-4 · 1/3', key: 'chat|e14', target: { view: 'chat', agentId: 'god' }, inInbox: true });
  assert.equal(S.attentionFromChat('god', { kind: 'finish', id: 'e15', at: 1, words: 'Doing · HAG-4 · 1/3', tools }, 'god', nameOf), null, 'a finish whose reply the steered reply carries: told there');
  // The manager's internal turn (a worker's mail, the roster): no status line, no toast.
  assert.equal(S.attentionFromChat('god', { kind: 'finish', id: 'e8', at: 1, words: 'Routed it to Hoda.', tools, text: 'Routed it to Hoda.' }, 'god', nameOf), null);
  assert.equal(S.attentionFromChat('god', { kind: 'finish', id: 'e9', at: 1, words: '', tools }, 'god', nameOf), null);
  // The manager's mail: meant for the owner.
  const m = S.attentionFromChat('god', { kind: 'mail', id: 'e10', at: 1, text: 'Plans are out tonight.', subject: 'Plans', mailId: 'm3' }, 'god', nameOf);
  assert.equal(m.kind, 'decision');
  assert.equal(m.text, 'Plans are out tonight.');
  assert.deepEqual(m.target, { view: 'chat', agentId: 'god' });
  assert.equal(m.key, 'chat|e10');
  assert.equal(m.inInbox, true, 'the chat lists it: no Inbox alert of its own');
  // A manager's reply with no status line or choices, and the lines that are not messages: quiet.
  assert.equal(S.attentionFromChat('god', { kind: 'reply', id: 'e11', at: 1, text: 'Looking now.', sendId: 's3' }, 'god', nameOf), null);
  assert.equal(S.attentionFromChat('god', { kind: 'owner', id: 'e12', at: 1, text: block }, 'god', nameOf), null);
  assert.equal(S.attentionFromChat('god', { kind: 'system', id: 'e13', at: 1, what: 'compacted' }, 'god', nameOf), null);
  // The phone hears them as before.
  assert.equal(S.phoneAlertOf(d).kind, 'needsHuman');
});

test('a chat notice: no toast while that conversation is open in the focused window; a click opens it', () => {
  const h = harness({ window: { focused: true, view: 'chat', agentId: 'god' } });
  const ev = (agentId, id) => ({ kind: 'decision', agentId, name: agentId, text: 'Done', key: `chat|${id}`, target: { view: 'chat', agentId } });
  assert.ok(h.notifier.post(ev('god', 'a')), 'still in the history');
  assert.equal(h.shown.length, 0, 'the conversation is on screen');
  h.notifier.post(ev('hoda', 'b'));
  assert.equal(h.shown.length, 1, 'another conversation');
  h.setWindow({ focused: false, view: 'chat', agentId: 'god' });
  h.notifier.post(ev('god', 'c'));
  h.clock.advance(N.BATCH_MS * 3);
  assert.equal(h.shown.length, 2, 'not focused: shown');
  const calls = [];
  const a = { navigate: (to) => calls.push(to), openTaskDetail: () => {} };
  assert.equal(R.routeNotifyTarget({ view: 'chat', agentId: 'god' }, a), 'chat:god');
  assert.equal(R.routeNotifyTarget({ view: 'chat' }, a), 'chat');
  assert.deepEqual(calls, [{ view: 'chat', agentId: 'god' }, { view: 'chat' }]);
  assert.deepEqual(R.navReport({ view: 'chat', agentId: 'god' }, false), { view: 'chat', agentId: 'god', inboxOpen: false });

  // A batch of chat messages from several agents opens the chat; a mixed batch keeps the Inbox.
  const b = harness();
  b.notifier.post(ev('god', 'd'));
  b.notifier.post(ev('hoda', 'e'));
  b.notifier.post(ev('ali', 'f'));
  b.clock.advance(N.BATCH_MS);
  assert.equal(b.shown.length, 2, 'the first at once, the rest as one');
  assert.deepEqual(b.shown[1].target, { view: 'chat' });
  b.clock.advance(60_000);
  b.notifier.post(ev('god', 'g'));
  b.notifier.post(ev('hoda', 'h'));
  b.notifier.post({ kind: 'approval', agentId: 'ali', name: 'Ali' });
  b.clock.advance(N.BATCH_MS);
  assert.equal(b.shown.length, 4);
  assert.deepEqual(b.shown[3].target, { view: 'inbox' });
});
