'use strict';

// One status word per agent (office cleanup, spec goal 11, audit F13): the rail,
// the workspace header, the Fleet table, the chat contact line and the command
// bar's lights all ask src/renderer/src/shell/agentStatusWord.ts, so they can
// no longer disagree about the same agent at the same time (the audit's case: a
// demo agent with no session read "Asleep" in the rail and "Working" in the header).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const sw = loadTs('src/renderer/src/shell/agentStatusWord.ts');
const rm = loadTs('src/renderer/src/shell/railModel.ts');
const cs = loadTs('src/renderer/src/components/chatStatus.ts');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const a = (status, extra = {}) => ({ id: 'x', name: 'x', status, ...extra });

test('the word: an exit first, then a loop, then needs you, then asleep, then the live states, else available', () => {
  assert.equal(sw.agentStatusWord(a('working', { exit: { verdict: 'crashed', at: 1 } })), 'crashed');
  assert.equal(sw.agentStatusWord(a('blocked', { exit: { verdict: 'stopped', at: 1 } })), 'stopped');
  assert.equal(sw.agentStatusWord(a('idle', { exit: { verdict: 'finished', at: 1 } })), 'finished');
  assert.equal(sw.agentStatusWord(a('looping')), 'looping');
  assert.equal(sw.agentStatusWord(a('blocked')), 'needsYou');
  assert.equal(sw.agentStatusWord(a('blocked', { sleeping: true })), 'needsYou', 'a question outranks a nap');
  assert.equal(sw.agentStatusWord(a('idle', { sleeping: true })), 'sleeping');
  assert.equal(sw.agentStatusWord(a('sleeping')), 'sleeping');
  assert.equal(sw.agentStatusWord(a('working', { archived: true })), 'sleeping');
  assert.equal(sw.agentStatusWord(a('thinking')), 'thinking');
  assert.equal(sw.agentStatusWord(a('compacting')), 'compacting');
  assert.equal(sw.agentStatusWord(a('waiting')), 'waitingTeammate');
  assert.equal(sw.agentStatusWord(a('typing')), 'typing');
  assert.equal(sw.agentStatusWord(a('working')), 'working');
  for (const s of ['idle', 'success', 'ghost', undefined, 'nonsense']) assert.equal(sw.agentStatusWord(a(s)), 'available', String(s));
});

test('the audit case: an agent that never started reads asleep, whatever its stored status says', () => {
  const mona = a('working', { neverStarted: true });
  assert.equal(sw.agentStatusWord(mona), 'sleeping');
  assert.equal(rm.bucketOf(mona), 'sleeping');
  assert.equal(cs.agentHeaderStatus(mona), 'asleep');
  assert.deepEqual(rm.fleetCounts([mona]), { working: 0, needsYou: 0, broken: 0, total: 1 });
});

test('every word has one bucket, one i18n key and one badge tone', () => {
  assert.deepEqual([...sw.STATUS_WORDS].sort(), [
    'available', 'compacting', 'crashed', 'finished', 'looping', 'needsYou', 'sleeping', 'stopped', 'thinking',
    'typing', 'waitingTeammate', 'working'
  ]);
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json'));
  for (const w of sw.STATUS_WORDS) {
    const key = sw.statusWordKey(w);
    assert.equal(key, `mission.rail.status.${w}`);
    assert.equal(typeof en.mission.rail.status[w], 'string', `en ${key}`);
    assert.equal(typeof ar.mission.rail.status[w], 'string', `ar ${key}`);
    assert.ok(rm.BUCKET_ORDER.includes(sw.WORD_BUCKET[w]), `bucket of ${w}`);
    assert.equal(typeof sw.statusWordTone(w), 'string');
  }
  assert.equal(sw.WORD_BUCKET.crashed, 'broken');
  assert.equal(sw.WORD_BUCKET.looping, 'broken');
  assert.equal(sw.WORD_BUCKET.needsYou, 'needsYou');
  assert.equal(sw.WORD_BUCKET.waitingTeammate, 'working');
  assert.equal(sw.WORD_BUCKET.stopped, 'sleeping');
  assert.equal(sw.WORD_BUCKET.available, 'available');
  assert.equal(sw.statusWordTone('needsYou'), 'blocked', 'PixelBadge reads "blocked" as needs you');
  assert.equal(sw.statusWordTone('sleeping'), 'sleeping');
  assert.equal(sw.statusWordTone('available'), 'idle');
});

test('the rail bucket, the lights and the chat pill all come from the word', () => {
  const cases = [
    a('blocked'), a('looping'), a('working'), a('thinking'), a('waiting'), a('idle'), a('sleeping'),
    a('working', { neverStarted: true }), a('idle', { exit: { verdict: 'crashed', at: 1 } }),
    a('idle', { exit: { verdict: 'stopped', at: 1 } })
  ];
  for (const x of cases) assert.equal(rm.bucketOf(x), sw.WORD_BUCKET[sw.agentStatusWord(x)], JSON.stringify(x));
  // The pill's colour stays the desk light's (floorGlow floorStatus + deskLed) for
  // needs you, a loop and an ended run; waiting on a teammate is the one exception.
  const glow = loadTs('src/renderer/src/scene/office/floorGlow.ts');
  const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
  const light = (x) => hex(glow.deskLed(glow.floorStatus(x.status), 'reduced')?.color ?? glow.LED_COLORS.idle);
  for (const x of [a('blocked'), a('looping'), a('idle', { exit: { verdict: 'crashed', at: 1 } }), a('working'), a('thinking'), a('idle')]) {
    assert.equal(cs.statusColor(cs.agentHeaderStatus(x)), light(x), JSON.stringify(x));
  }
  assert.equal(cs.agentHeaderStatus(a('blocked')), 'blocked');
  assert.equal(cs.agentHeaderStatus(a('looping')), 'working');
  assert.equal(cs.agentHeaderStatus(a('idle', { exit: { verdict: 'crashed', at: 1 } })), 'asleep');
  assert.equal(cs.agentHeaderStatus(a('thinking')), 'thinking');
  assert.equal(cs.agentHeaderStatus(a('waiting')), 'working', 'waiting on a teammate is still at work');
  assert.equal(cs.agentHeaderStatus(a('compacting')), 'working');
  assert.equal(cs.agentHeaderStatus(a('idle', { exit: { verdict: 'stopped', at: 1 } })), 'asleep');
  assert.equal(cs.agentHeaderStatus(a('idle')), 'idle');
});

test('the rail line says the word when there is no live action', () => {
  const t = (key) => key;
  assert.equal(rm.naturalStatus(a('working', { neverStarted: true, action: 'heading to shelf' }), t, { now: 1 }), 'mission.rail.status.sleeping');
  assert.equal(rm.naturalStatus(a('idle', { exit: { verdict: 'finished', at: 0 } }), t, { now: 1 }), 'mission.rail.status.finished');
});

test('each place that shows the word asks the one function', () => {
  const rail = read('src/renderer/src/shell/railModel.ts');
  assert.match(rail, /from '\.\/agentStatusWord'/);
  assert.match(rail, /statusWordKey\(word\)/, 'the rail line words come from the word');
  // The workspace header and the Fleet table draw the same badge.
  const badge = read('src/renderer/src/components/AgentStatusBadge.tsx');
  assert.match(badge, /agentStatusWord\(agent\)/);
  assert.match(read('src/renderer/src/shell/AgentWorkspace.tsx'), /<AgentStatusBadge agent=\{agent\} \/>/);
  for (const f of ['src/renderer/src/views/fleet/EmployeesTable.tsx', 'src/renderer/src/views/fleet/CrewCards.tsx']) {
    const src = read(f);
    assert.match(src, /<AgentStatusBadge agent=\{a\} \/>/, f);
    assert.doesNotMatch(src, /<PixelBadge status=\{armed \? 'looping' : a\.status\} \/>/, f);
  }
  // The chat contact line, the conversation header and the chat pane's pill.
  assert.match(read('src/renderer/src/views/chat/ChatView.tsx'), /const status = agentHeaderStatus\(a\);/);
  const conv = read('src/renderer/src/views/chat/Conversation.tsx');
  assert.match(conv, /return a \? agentHeaderStatus\(a\) : null;/);
  assert.match(conv, /const status = agentHeaderStatus\(agent\);/);
  assert.doesNotMatch(conv, /\bheaderStatus\(/);
  const pane = read('src/renderer/src/components/ChatStatusHeader.tsx');
  assert.match(pane, /const status = agentHeaderStatus\(agent\);/);
  assert.doesNotMatch(pane, /\bheaderStatus\(/);
  assert.equal(cs.headerStatus, undefined, 'the raw-status pill is gone: every caller reads the word');
  assert.match(read('src/renderer/src/components/chatStatus.ts'), /agentStatusWord\(a\)/);
  // The lights count buckets through railModel's fleetCounts, which reads the word.
  assert.match(read('src/renderer/src/shell/CommandBar.tsx'), /fleetCounts\(s\.agents\)/);
  assert.match(rail, /export function fleetCounts[\s\S]*?bucketOf\(a\)/);
});
