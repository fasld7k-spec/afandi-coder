'use strict';

/**
 * The md-team-lead skill is the manager's method for running a big Super Plus team. It is
 * copied to every agent and read as a plain file on any engine, so these pin what it must
 * say (in the office's own words), its size, and that it carries no outside text.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const FILE = join(__dirname, '..', 'resources', 'skills', 'md-team-lead', 'SKILL.md');
const text = readFileSync(FILE, 'utf8');

function splitFrontmatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(src);
  assert.ok(m, 'SKILL.md opens with a --- frontmatter block');
  return { fm: m[1], body: m[2] };
}

test('frontmatter names the skill and says it is the manager\'s, for Super Plus', () => {
  const { fm } = splitFrontmatter(text);
  assert.match(fm, /^name:\s*md-team-lead\s*$/m);
  const desc = /description:([\s\S]*)/.exec(fm);
  assert.ok(desc, 'has a description');
  assert.match(desc[1], /manager/i);
  assert.match(desc[1], /Super Plus/i);
});

test('the body covers the whole method', () => {
  const { body } = splitFrontmatter(text);
  const must = [
    ['plan first', /plan/i],
    ['independent pieces', /independent/i],
    ['never two writers on the same files', /two writers/i],
    ['own branch or worktree', /worktree|branch/i],
    ['a reviewer on another engine', /another engine|different engine/i],
    ['a second reviewer for risky pieces', /second reviewer/i],
    ['test writing by another agent is its own piece', /test files/i],
    ['a fix loop', /fix/i],
    ['a cap on the fix loop', /cap/i],
    ['a written ruling', /ruling/i],
    ['a final review of the whole branch', /whole branch/i],
    ['the final reviewer is L4', /L4/],
    ['tests on srv or the project\'s machine', /srv|machine/i],
    ['the rest on reading and context', /context/i],
    ['temps within the human\'s caps', /caps/i],
    ['rule 4 still holds', /rule 4/i]
  ];
  for (const [what, re] of must) assert.match(body, re, `missing: ${what}`);
});

// Final review fix wave (2026-12-10), items 8 and 9.
test('members are the lasting agents, told to the human; the final reviewer is not left idle', () => {
  const { body } = splitFrontmatter(text);
  assert.match(body, /every lasting agent you give project work to \(not short-lived temps\)/);
  assert.match(body, /and tell the human \(rule 15\)/);
  assert.match(body, /give it the final-review card only at the end/);
  assert.match(body, /review pieces or read context, so it is not left idle/);
});

test('under 1000 words', () => {
  const words = text.split(/\s+/).filter(Boolean).length;
  assert.ok(words < 1000, `${words} words`);
});

test('no outside text or names', () => {
  assert.doesNotMatch(text, /superpowers/i);
  assert.doesNotMatch(text, /subagent/i);
  assert.doesNotMatch(text, /Jesse/i);
});
