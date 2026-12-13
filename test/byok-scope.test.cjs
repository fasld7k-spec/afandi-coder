'use strict';
/**
 * Which saved provider keys a non-Claude engine gets at start
 * (src/shared/byokScope.ts). Owner, 11 Dec 2026: an Anthropic API key saved for
 * Claude agents must not reach OpenCode agents on `opencode/…` free models.
 */
const test = require('node:test');
const assert = require('node:assert');
const { byokBackendsFor } = require('./load-ts.cjs')('src/shared/byokScope.ts');

const ALL = ['anthropic', 'openai', 'google', 'openrouter', 'groq'];

test('a known provider prefix gets that key only', () => {
  assert.deepStrictEqual(byokBackendsFor('anthropic/claude-sonnet-5-5', ALL), ['anthropic']);
  assert.deepStrictEqual(byokBackendsFor('openai/gpt-6.2', ALL), ['openai']);
  assert.deepStrictEqual(byokBackendsFor('gemini/gemini-4-pro', ALL), ['google']);
  assert.deepStrictEqual(byokBackendsFor('Google/gemini-4-pro', ALL), ['google']);
  assert.deepStrictEqual(byokBackendsFor('openrouter/anthropic/claude-opus-5-5', ALL), ['openrouter']);
});

test('a prefix the app keeps no key for gets none', () => {
  for (const slug of ['opencode/big-pickle', 'opencode/deepseek-v4.1-flash-free', 'nvidia-build/kimi-k3.1-pro', 'local/llama3']) {
    assert.deepStrictEqual(byokBackendsFor(slug, ALL), [], slug);
  }
});

test('no prefix still gets every saved key (the engine picks)', () => {
  assert.deepStrictEqual(byokBackendsFor('', ALL), ALL);
  assert.deepStrictEqual(byokBackendsFor('qwen3-coder-plus', ALL), ALL);
  assert.deepStrictEqual(byokBackendsFor('/odd', ALL), ALL);
});

test('a backend that is not known to main is never named', () => {
  assert.deepStrictEqual(byokBackendsFor('groq/llama', ['anthropic']), []);
});
