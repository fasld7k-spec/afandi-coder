'use strict';

// Savings mode: the lines (spec §5.4/§5.5). Fixed text; the right line per level,
// manager mode and role; the off line goes once, only after a savings line.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const L = loadTs('src/shared/savingsLines.ts');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const NAMES = ['WASTE_LINE_GOD', 'SAVINGS_LINE_GOD', 'SUPER_LINE_GOD', 'SAVINGS_LINE_AGENT', 'SAVINGS_OFF_LINE'];

test('five fixed lines: distinct, one line each, no date or time, all marked', () => {
  const lines = NAMES.map((n) => L[n]);
  assert.equal(new Set(lines).size, 5);
  for (const l of lines) {
    assert.equal(typeof l, 'string');
    assert.match(l, /^\[SAVINGS MODE\] /);
    assert.ok(!l.includes('\n'), 'one line');
    assert.ok(!/\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}/.test(l), 'no date or time');
  }
});

test('each line carries the spec\'s points', () => {
  assert.match(L.SAVINGS_LINE_AGENT, /caveman-compression/);
  assert.match(L.SAVINGS_LINE_AGENT, /focused test/);
  assert.match(L.SAVINGS_LINE_AGENT, /line ranges/);
  assert.match(L.WASTE_LINE_GOD, /manager mode decides/);
  assert.match(L.SAVINGS_LINE_GOD, /One review round/);
  assert.match(L.SAVINGS_LINE_GOD, /already knows the code/);
  assert.ok(!L.SAVINGS_LINE_GOD.includes('manager mode decides'));
  assert.ok(L.SUPER_LINE_GOD.startsWith(L.SAVINGS_LINE_GOD), 'Super = Savings + more');
  assert.match(L.SUPER_LINE_GOD, /L1–L2/);
  assert.match(L.SUPER_LINE_GOD, /never for review/);
  assert.match(L.SAVINGS_OFF_LINE, /Savings is off/);
});

test('savingsLineFor: off is null; agents get the agent line; the god\'s depends on the manager mode', () => {
  for (const m of ['normal', 'higher', 'higherPlus', 'superPlus', 'speed']) {
    for (const isGod of [true, false]) assert.equal(L.savingsLineFor({ savingsMode: 'off', managerMode: m }, isGod), null);
    for (const lvl of ['save', 'super']) {
      assert.equal(L.savingsLineFor({ savingsMode: lvl, managerMode: m }, false), L.SAVINGS_LINE_AGENT);
      const god = L.savingsLineFor({ savingsMode: lvl, managerMode: m }, true);
      if (m !== 'normal') assert.equal(god, L.WASTE_LINE_GOD, `${lvl}/${m}`);
    }
  }
  assert.equal(L.savingsLineFor({ savingsMode: 'save', managerMode: 'normal' }, true), L.SAVINGS_LINE_GOD);
  assert.equal(L.savingsLineFor({ savingsMode: 'super', managerMode: 'normal' }, true), L.SUPER_LINE_GOD);
});

test('savingsDelivery: the off line goes once, only to a session that saw a savings line', () => {
  const on = { savingsMode: 'save', managerMode: 'normal' };
  const off = { savingsMode: 'off', managerMode: 'normal' };
  assert.deepEqual(L.savingsDelivery(on, false, false), { line: L.SAVINGS_LINE_AGENT, sawSavings: true });
  assert.deepEqual(L.savingsDelivery(off, false, false), { line: null, sawSavings: false });
  const first = L.savingsDelivery(off, false, true);
  assert.deepEqual(first, { line: L.SAVINGS_OFF_LINE, sawSavings: false });
  assert.deepEqual(L.savingsDelivery(off, false, first.sawSavings), { line: null, sawSavings: false });
});

test('the hook engines and the god get the lines from hookServer, with one seen-map per agent and session', () => {
  const src = read('src/core/hookServer.ts');
  assert.match(src, /import \{ savingsDelivery \} from '\.\.\/shared\/savingsLines'/);
  assert.match(src, /this\.savingsLine\(agentId, [^)]*, false, event\)/, 'agents, inside the style');
  assert.match(src, /this\.savingsLine\(agentId, [^)]*, true, event\)/, 'the god, beside the manager-mode line');
  const style = src.indexOf('this.savingsLine(agentId', src.indexOf('renderResponseStyle(this.getConfig()'));
  assert.ok(style > 0 && style < src.indexOf('this.deliveredStyleByAgent.get(agentId)'), 'before the style dedupe');
});

test('the god\'s savings line goes at a session start, in a new session and on a change, not every turn (review finding 3)', () => {
  const src = read('src/core/hookServer.ts');
  const body = src.slice(src.indexOf('private savingsLine('), src.indexOf('private deliveredIdentityByAgent'));
  assert.match(body, /event: string/);
  assert.match(body, /isGod && event === 'UserPromptSubmit' && last && last\.sessionId === sessionId && last\.text === d\.line/);
  assert.match(src, /savingsSeenByAgent = new Map<string, \{ sessionId: string \| null; saw: boolean; text: string \| null \}>\(\)/);
});

test('the no-hook engines (Cursor, Copilot) get the line through withResponseStyle', () => {
  const src = read('src/renderer/src/hooks/useHive.ts');
  const body = src.slice(src.indexOf('function withResponseStyle'), src.indexOf('function withStandingContext'));
  assert.match(body, /savingsDelivery\(/);
});
