'use strict';

// The manager's fast dispatcher (owner, 2026-12-09): a Claude Code subagent on a fast model,
// defined with --agents at god's spawn, and rule 20 saying when to use it (src/shared/godHelper.ts).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const G = loadTs('src/shared/godHelper.ts');

test('the setting: on with Haiku by default, Sonnet when asked, off when off; Claude Code gods only', () => {
  assert.equal(G.godHelperModelOf(undefined), 'haiku');
  assert.equal(G.godHelperModelOf('nonsense'), 'haiku');
  assert.equal(G.godHelperModelOf('sonnet'), 'sonnet');
  assert.equal(G.godHelperModelOf('off'), null);
  assert.equal(G.godHelperFor(undefined, undefined), 'haiku');
  assert.equal(G.godHelperFor('claude', 'sonnet'), 'sonnet');
  assert.equal(G.godHelperFor('codex', undefined), null);
});

test('the --agents value: one read-mostly subagent on the fast model, stable text', () => {
  const root = path.join('H:', 'hive');
  const json = G.godHelperAgentsJson('haiku', root);
  assert.equal(json, G.godHelperAgentsJson('haiku', root), 'the same on every spawn');
  const def = JSON.parse(json);
  assert.deepEqual(Object.keys(def), ['dispatcher']);
  const d = def.dispatcher;
  assert.equal(d.model, 'haiku');
  assert.ok(d.description.length > 20);
  assert.ok(!d.tools.includes('Write') && !d.tools.includes('Edit'), 'it writes only through md-send');
  assert.ok(d.prompt.includes(path.join(root, 'fleet.json')));
  assert.match(d.prompt, /ESCALATE: <reason>/);
  assert.match(d.prompt, /ON HOLD, archived, absent from fleet\.json, breaker armed, or NEAR LIMIT/);
  assert.match(d.prompt, /OBJECTIVE, OUTPUT, TOOLS, BOUNDARIES/);
  assert.match(d.prompt, /money, deleting data, a production deploy or a change of scope/);
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(json), 'no clock in the definition');
});

function godPrompt(t, provider) {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-god-helper-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const root = path.join(home, 'hive');
  return (isGod = true) => hive.injectedPrompt({ id: isGod ? 'god' : 'pam', name: 'M', provider, cwd: home, isGod }, path.join(root, 'agents', isGod ? 'god' : 'pam'), root, false, false);
}

test('rule 20 tells a Claude Code manager when to use the dispatcher and what it keeps', (t) => {
  const make = godPrompt(t, 'claude');
  const p = make();
  assert.match(p, /20\. FAST DISPATCHER\. You have a subagent "dispatcher" on a fast model/);
  assert.match(p, /Keep for yourself: plans, splitting work/);
  assert.match(p, /When it replies "ESCALATE", do that piece yourself/);
  assert.equal(p, make(), 'the prefix is byte identical from build to build');
  assert.ok(!make(false).includes('FAST DISPATCHER'), 'a worker has no such rule');
});

test('a manager on another engine gets no dispatcher rule', (t) => {
  assert.ok(!godPrompt(t, 'codex')().includes('FAST DISPATCHER'));
});

test('the spawn passes the definition to Claude Code for god only, from the same setting', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive/agentSpawn.ts'), 'utf8');
  assert.match(src, /if \(meta\.isGod\) \{[\s\S]{0,400}godHelperFor\(meta\.provider, readConfig\(\)\.godHelperModel\)[\s\S]{0,200}args\.push\('--agents', godHelperAgentsJson\(helper, root\)\)/);
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive/agentPrompt.ts'), 'utf8');
  assert.match(prompt, /godHelperFor\(meta\.provider, readConfig\(\)\.godHelperModel\)/);
});
