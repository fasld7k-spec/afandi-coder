'use strict';
/**
 * Usage limits with more than one sign in per engine (config `limitAccounts`).
 * Run with `node test/usage-limits-accounts.test.cjs`. Covers: a bad entry is
 * dropped; an agent's reading goes to the row of the account that lists it and
 * never overwrites the main row; each row is asked with its own environment;
 * an Antigravity account is asked through its own start line; an engine that
 * is not on PATH is found through the fallback (OpenCode's desktop CLI).
 */

const assert = require('node:assert');
const shared = require('./load-ts.cjs')('src/shared/usageLimits.ts');
const { UsageLimits } = require('./load-ts.cjs')('src/main/usageLimits.ts');

let failures = 0;
const pending = [];
function test(name, fn) {
  pending.push(Promise.resolve().then(fn).then(
    () => console.log(`  ✓ ${name}`),
    (err) => { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
  ));
}

const status = (used) => ({ five_hour: { used_percentage: used, resets_at: Math.floor(Date.now() / 1000) + 3600 } });

const ACCOUNTS = shared.limitAccountsOf([
  { id: 'sayed', engine: 'claude', default: true, label: 'Eng. Sayed', env: { CLAUDE_CONFIG_DIR: 'C:\\one' } },
  { id: 'two', engine: 'claude', label: 'Yasser, Adel', agents: ['yasser', 'adel'], env: { CLAUDE_CONFIG_DIR: 'C:\\two' } },
  { id: 'go', engine: 'codex', label: 'Ali', agents: ['ali'], env: { CODEX_HOME: 'C:\\ali\\.codex' } },
  { id: 'h2', engine: 'antigravity', label: 'Hoda 2', agents: ['hoda-2'], command: 'powershell -File C:\\agy2.ps1' },
  { id: 'bad id!', engine: 'claude' },
  { id: 'x', engine: 'nope' }
]);

function make(extra = {}) {
  const calls = [];
  const paths = { claude: 'C:\\claude.exe', codex: 'C:\\codex.exe', agy: 'C:\\agy.exe', powershell: 'C:\\ps.exe' };
  const limits = new UsageLimits({
    commandPath: (c) => paths[c] ?? null,
    env: () => ({ PATH: 'p' }),
    cwd: () => 'C:\\',
    accounts: () => ACCOUNTS,
    askClaudeAccount: async (bin, env) => { calls.push(['claude', bin, env.CLAUDE_CONFIG_DIR]); return null; },
    askOpencodeAccount: async () => null,
    askCodex: async (bin, env) => { calls.push(['codex', bin, env.CODEX_HOME]); return { rateLimits: { primary: { usedPercent: env.CODEX_HOME ? 40 : 10, windowDurationMins: 300 } } }; },
    askAgy: async (bin, env, cwd, lead) => { calls.push(['agy', bin, (lead ?? []).join(' ')]); return null; },
    ...extra
  });
  return { limits, calls };
}

test('a bad account entry is dropped, the good ones kept', () => {
  assert.deepStrictEqual(ACCOUNTS.map((a) => a.id), ['sayed', 'two', 'go', 'h2']);
});

test('each account gets its own row, after its engine\'s main row', async () => {
  const { limits } = make();
  const snap = await limits.read();
  const keys = snap.engines.map((e) => e.key);
  assert.deepStrictEqual(keys.slice(0, 5), ['claude', 'claude#two', 'codex', 'codex#go', 'antigravity']);
  assert.ok(keys.includes('antigravity#h2'));
  assert.strictEqual(snap.engines.find((e) => e.key === 'claude').label, 'Eng. Sayed');
  assert.strictEqual(snap.engines.find((e) => e.key === 'claude#two').label, 'Yasser, Adel');
});

test('a listed agent reads into its account and never overwrites the main row', async () => {
  const { limits } = make();
  limits.noteClaudeStatus('god', status(77));
  limits.noteClaudeStatus('yasser', status(96));
  const snap = await limits.read();
  const pct = (k) => snap.engines.find((e) => e.key === k).windows[0].usedPercent;
  assert.strictEqual(pct('claude'), 77);
  assert.strictEqual(pct('claude#two'), 96);
});

test('each row is asked with its own sign in', async () => {
  const { limits, calls } = make();
  await limits.read({ fresh: true });
  assert.ok(calls.some((c) => c[0] === 'claude' && c[2] === 'C:\\one'));
  assert.ok(calls.some((c) => c[0] === 'claude' && c[2] === 'C:\\two'));
  assert.ok(calls.some((c) => c[0] === 'codex' && c[2] === undefined));
  assert.ok(calls.some((c) => c[0] === 'codex' && c[2] === 'C:\\ali\\.codex'));
  const snap = await limits.read();
  assert.strictEqual(snap.engines.find((e) => e.key === 'codex').windows[0].usedPercent, 10);
  assert.strictEqual(snap.engines.find((e) => e.key === 'codex#go').windows[0].usedPercent, 40);
});

test('an Antigravity account is asked through its own start line', async () => {
  const { limits, calls } = make();
  await limits.read({ fresh: true });
  assert.ok(calls.some((c) => c[0] === 'agy' && c[1] === 'C:\\ps.exe' && c[2] === '-File C:\\agy2.ps1'));
  assert.ok(calls.some((c) => c[0] === 'agy' && c[1] === 'C:\\agy.exe' && c[2] === ''));
});

test('an engine not on PATH is found through the fallback', async () => {
  const { limits } = make({ fallbackCommandPath: (e) => (e === 'opencode' ? 'C:\\oc\\opencode-cli.exe' : null) });
  const snap = await limits.read();
  assert.strictEqual(snap.engines.find((e) => e.key === 'opencode').state, 'not-available');
  assert.strictEqual(snap.engines.find((e) => e.key === 'grok').state, 'not-installed');
});

test('with no accounts there is one row per engine, as before', async () => {
  const limits = new UsageLimits({ commandPath: () => null, env: () => ({}), cwd: () => 'C:\\' });
  const snap = await limits.read();
  assert.deepStrictEqual(snap.engines.map((e) => e.key), ['claude', 'codex', 'antigravity', 'grok', 'opencode']);
});

Promise.all(pending).then(() => {
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
});
