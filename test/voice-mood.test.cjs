'use strict';

// Voice by state (plan 2026-12-09, phase 6): shared/voiceMood.ts (the mood an
// agent speaks in, the clip it picks) and the mood line tables in
// tools/voices/record-voices.cjs (loaded, never run: it records with paid credits).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('./load-ts.cjs')('src/shared/voiceMood.ts');

const NOW = Date.parse('2026-12-09T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const doing = (min) => ({ status: 'doing', startedAt: ago(min) });

test('blocked, waiting and done come first', () => {
  assert.equal(vm.voiceMood({ status: 'blocked', card: doing(1), now: NOW }), 'blocked');
  assert.equal(vm.voiceMood({ status: 'working', card: { status: 'blocked' }, now: NOW }), 'blocked');
  assert.equal(vm.voiceMood({ status: 'working', hasQuestion: true, card: doing(1), now: NOW }), 'waiting');
  assert.equal(vm.voiceMood({ status: 'waiting', now: NOW }), 'waiting');
  assert.equal(vm.voiceMood({ status: 'success', card: doing(30), now: NOW }), 'done');
});

test('idle, asleep or no card is idle', () => {
  assert.equal(vm.voiceMood({ status: 'idle', card: doing(1), now: NOW }), 'idle');
  assert.equal(vm.voiceMood({ status: 'sleeping', card: doing(1), now: NOW }), 'idle');
  assert.equal(vm.voiceMood({ status: 'working', card: null, now: NOW }), 'idle');
  assert.equal(vm.voiceMood({ now: NOW }), 'idle');
});

test('a young doing card is a start; an older one is working', () => {
  assert.equal(vm.voiceMood({ status: 'working', card: doing(2), now: NOW }), 'start');
  assert.equal(vm.voiceMood({ status: 'working', card: doing(5), now: NOW }), 'working');
  assert.equal(vm.voiceMood({ status: 'working', card: doing(40), now: NOW }), 'working');
  assert.equal(vm.voiceMood({ status: 'working', card: { status: 'todo', startedAt: ago(1) }, now: NOW }), 'working');
  assert.equal(vm.voiceMood({ status: 'working', card: { status: 'doing' }, now: NOW }), 'working');
  assert.equal(vm.voiceMood({ status: 'working', card: { status: 'doing', updatedAt: ago(1) }, now: NOW }), 'start');
});

test('the to-do list says how far along: under 25% start, 75% or more almost', () => {
  const at = (done, total, card = doing(30)) => vm.voiceMood({ status: 'working', card, todo: { done, total }, now: NOW });
  assert.equal(at(0, 8), 'start');
  assert.equal(at(1, 5), 'start');
  assert.equal(at(2, 8), 'working');
  assert.equal(at(5, 8), 'working');
  assert.equal(at(6, 8), 'almost');
  assert.equal(at(8, 8), 'almost');
  // the list outranks a young card
  assert.equal(at(7, 8, doing(1)), 'almost');
  // an empty list says nothing
  assert.equal(at(0, 0), 'working');
  assert.equal(at(0, 0, doing(1)), 'start');
});

test('a clip of the mood, else an older numbered one, else any', () => {
  const names = ['1.mp3', '2.mp3', '1.txt', 'idle-1.mp3', 'idle-2.mp3', 'done-1.mp3'];
  assert.equal(vm.pickVoiceClip(names, 'idle', 0), 'idle-1.mp3');
  assert.equal(vm.pickVoiceClip(names, 'idle', 0.99), 'idle-2.mp3');
  assert.equal(vm.pickVoiceClip(names, 'done', 0.5), 'done-1.mp3');
  // no clip of that mood: the older ones, never another mood's
  assert.equal(vm.pickVoiceClip(names, 'blocked', 0), '1.mp3');
  assert.equal(vm.pickVoiceClip(names, 'blocked', 0.99), '2.mp3');
  // no mood (an older window) or a made-up one: the older ones too
  assert.equal(vm.pickVoiceClip(names, undefined, 0), '1.mp3');
  assert.equal(vm.pickVoiceClip(names, '../x', 0), '1.mp3');
  // only mood clips and none of this mood: any clip
  assert.ok(['idle-1.mp3', 'done-1.mp3'].includes(vm.pickVoiceClip(['idle-1.mp3', 'done-1.mp3'], 'blocked', 0.3)));
  // today's folders keep working
  assert.equal(vm.pickVoiceClip(['1.mp3', '1.txt'], 'working', 0.7), '1.mp3');
  assert.equal(vm.pickVoiceClip(['1.txt'], 'working', 0), null);
  assert.equal(vm.pickVoiceClip([], 'idle', 0), null);
});

test('clip names read their mood', () => {
  assert.equal(vm.clipMood('almost-2.mp3'), 'almost');
  assert.equal(vm.clipMood('3.mp3'), null);
  assert.equal(vm.clipMood('hello-1.mp3'), null);
  assert.equal(vm.isVoiceMood('waiting'), true);
  assert.equal(vm.isVoiceMood('sad'), false);
});

test('record-voices has two lines for every mood, for the boss, men and women', () => {
  const rv = require(path.join(__dirname, '..', 'tools', 'voices', 'record-voices.cjs'));
  for (const table of ['boss', 'men', 'women']) {
    assert.deepEqual(Object.keys(rv.MOOD_LINES[table]).sort(), [...vm.VOICE_MOODS].sort(), table);
    for (const mood of vm.VOICE_MOODS) {
      const lines = rv.MOOD_LINES[table][mood];
      assert.equal(lines.length, 2, `${table} ${mood}`);
      for (const l of lines) assert.ok(/[؀-ۿ]/.test(l) && l.length < 80, `${table} ${mood}: ${l}`);
    }
  }
  const files = rv.moodLinesFor('Omar').map((m) => `${m.mood}-${m.n}.mp3`);
  assert.equal(files.length, 14);
  for (const f of files) assert.ok(vm.clipMood(f), f);
  assert.equal(rv.moodLinesFor('Eng. Sayed')[0].text, rv.MOOD_LINES.boss.idle[0]);
  assert.equal(rv.moodLinesFor('Mariam')[0].text, rv.MOOD_LINES.women.idle[0]);
});
