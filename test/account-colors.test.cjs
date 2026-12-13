'use strict';

// Owner ask, 9 Dec 2026: employees that share one provider account (one quota) wear one colour,
// derived at render time from config `limitAccounts` (shared/accountColors.ts), never from roster accents.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const ac = loadTs('src/shared/accountColors.ts');
const { limitAccountsOf } = loadTs('src/shared/usageLimits.ts');
const { limitAccountKey } = loadTs('src/shared/limitsText.ts');

const RAW = [
  { id: 'sayed', engine: 'claude', default: true, label: 'Eng. Sayed', env: { CLAUDE_CONFIG_DIR: 'C:\\x' } },
  { id: 'claude2', engine: 'claude', label: 'Claude 2', agents: ['yasser', 'hany'] },
  { id: 'omar', engine: 'codex', default: true },
  { id: 'go', engine: 'codex', agents: ['ali-1'] },
  { id: 'hoda', engine: 'antigravity', default: true, label: 'Hoda' },
  { id: 'hoda2', engine: 'antigravity', label: 'Hoda 2', agents: ['hoda-2'] }
];
const accounts = limitAccountsOf(RAW);
const sw = ac.accountSwatches(accounts);
const by = (key) => sw.find((s) => s.key === key);
const of = (agent) => ac.agentAccountSwatch(agent, accounts, sw);

test('each account gets the palette by its order; engine main rows nobody configured come after', () => {
  assert.deepEqual(sw.map((s) => [s.key, s.hex]), [
    ['claude', '#4F9FAF'], ['claude#claude2', '#D96A62'], ['codex', '#5CA97A'],
    ['codex#go', '#9482D3'], ['antigravity', '#DCAB3C'], ['antigravity#hoda2', '#D99168'],
    ['grok', '#6D87D6'], ['opencode', '#A4502F']
  ]);
  assert.equal(by('claude').label, 'Eng. Sayed');
  assert.equal(by('codex').label, 'omar');
  assert.equal(by('grok').label, 'Grok Build');
  assert.equal(by('grok').configured, false);
  assert.equal(by('claude#claude2').token, '--cth-coral');
  // Every colour differs.
  assert.equal(new Set(sw.map((s) => s.hex)).size, sw.length);
});

test('agents on one account share its colour; the rest of the engine is on the default account', () => {
  const yasser = of({ id: 'yasser', provider: 'claude' });
  const hany = of({ id: 'hany', provider: 'claude' });
  const god = of({ id: 'god', provider: 'claude' });
  const other = of({ id: 'mona', provider: 'claude' });
  assert.equal(yasser.key, 'claude#claude2');
  assert.equal(hany.hex, yasser.hex);
  assert.equal(god.key, 'claude');
  assert.equal(other.hex, god.hex);
  assert.notEqual(god.hex, yasser.hex);
  // An agent alone on its account still gets the colour.
  assert.equal(of({ id: 'ali-1', provider: 'codex' }).key, 'codex#go');
  assert.equal(of({ id: 'omar', provider: 'codex' }).key, 'codex');
});

test('same key as the limits resolver, for every agent', () => {
  for (const [id, provider] of [['yasser', 'claude'], ['god', 'claude'], ['ali-1', 'codex'], ['hoda-2', 'antigravity'], ['x', 'grok']]) {
    assert.equal(of({ id, provider }).key, limitAccountKey(id, provider, accounts));
  }
});

test('engine from provider or command: agy and gemini are Antigravity, a claude-account launcher is Claude', () => {
  assert.equal(of({ id: 'hoda-2', provider: 'agy' }).key, 'antigravity#hoda2');
  assert.equal(of({ id: 'hoda', provider: 'gemini' }).key, 'antigravity');
  assert.equal(of({ id: 'hoda-2', command: 'agy --model x' }).key, 'antigravity#hoda2');
  const cmd = 'node C:\\Users\\me\\HarnessAgents\\bin\\claude-account.cjs 2 --model claude-opus-5-5';
  assert.equal(ac.accountEngineOf(undefined, cmd), 'claude');
  assert.equal(of({ id: 'hany', command: cmd }).key, 'claude#claude2');
  assert.equal(of({ id: 'zz', command: 'claude --model x' }).key, 'claude');
  // No limits here: no colour.
  assert.equal(of({ id: 'k', provider: 'kimi' }), null);
  assert.equal(of({ id: 'c', command: 'my-tool --x' }), null);
});

test('config color: hex or palette name wins; the others skip it', () => {
  const list = limitAccountsOf([
    { id: 'sayed', engine: 'claude', default: true, color: 'coral' },
    { id: 'claude2', engine: 'claude', agents: ['y'], color: '#abc' },
    { id: 'omar', engine: 'codex', default: true, color: 'not a colour' }
  ]);
  assert.equal(list[0].color, 'coral');
  const s = ac.accountSwatches(list);
  assert.equal(s[0].hex, '#D96A62');
  assert.equal(s[0].token, '--cth-coral');
  assert.equal(s[1].hex, '#AABBCC');
  assert.equal(s[1].token, null);
  // A bad colour falls back to the palette, and coral (taken) is skipped.
  assert.equal(s[2].hex, '#4F9FAF');
  assert.equal(s[3].hex, '#5CA97A');
  assert.equal(new Set(s.map((x) => x.hex)).size, s.length);
});

test('no accounts in config: one colour per engine main sign in', () => {
  const s = ac.accountSwatches([]);
  assert.deepEqual(s.map((x) => x.key), ['claude', 'codex', 'antigravity', 'grok', 'opencode']);
  assert.equal(ac.agentAccountSwatch({ id: 'a', provider: 'codex' }, []).key, 'codex');
});

test('parseAccountColor and the CSS/Pixi forms', () => {
  assert.deepEqual(ac.parseAccountColor('Sky'), { hex: '#4F9FAF', token: '--cth-sky' });
  assert.deepEqual(ac.parseAccountColor('#4f9faf'), { hex: '#4F9FAF', token: '--cth-sky' });
  assert.equal(ac.parseAccountColor('red'), null);
  assert.equal(ac.parseAccountColor(7), null);
  assert.equal(ac.accountCss({ hex: '#4F9FAF', token: '--cth-sky' }), 'var(--cth-sky, #4F9FAF)');
  assert.equal(ac.accountCss({ hex: '#AABBCC', token: null }), '#AABBCC');
  assert.equal(ac.accountHexNumber({ hex: '#4F9FAF' }), 0x4f9faf);
});

test('palette colours are the tokens.css values', () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src/renderer/src/design/tokens.css'), 'utf8');
  for (const p of ac.ACCOUNT_PALETTE) {
    // The first definition is the light theme's (the dark block comes later).
    const m = new RegExp(`${p.token}:\\s*(#[0-9A-Fa-f]{6})`).exec(css);
    assert.ok(m, `${p.token} is in tokens.css`);
    assert.equal(m[1].toUpperCase(), p.hex, p.token);
  }
});
