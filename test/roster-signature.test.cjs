'use strict';
/** God's roster goes in full only when what matters changed (src/shared/rosterSignature.ts). */

const assert = require('node:assert');
const rs = require('./load-ts.cjs')('src/shared/rosterSignature.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}

const row = (o) => `[LIVE ROSTER — auto-injected from x, snapshot ${o.snap}] 2 ACTIVE agent(s): god "Sayed" (god, active ${o.ago}, ${o.tok}k tok, $${o.usd}, model claude-opus-5-5 L4/4, plan left 5h ${o.left}%, wk 40% (resets in ${o.reset}), you, ctx ${o.ctx}%); omar "Omar" (agent, ${o.omar}).`;
const base = { snap: '3s ago', ago: '12s ago', tok: 120, usd: '4.10', left: 64, reset: '2h 10m', ctx: 12, omar: 'no activity yet, Sleeping' };

test('clocks, counts and small moves do not change it', () => {
  const a = rs.rosterSignature(row(base));
  const b = rs.rosterSignature(row({ ...base, snap: '40s ago', ago: '3m ago', tok: 180, usd: '6.02', left: 61, reset: '1h 2m', ctx: 18 }));
  assert.strictEqual(a, b);
});

test('a plan crossing a ten, a waking agent or a fuller context does', () => {
  const a = rs.rosterSignature(row(base));
  assert.notStrictEqual(a, rs.rosterSignature(row({ ...base, left: 58 })));
  assert.notStrictEqual(a, rs.rosterSignature(row({ ...base, omar: 'active 5s ago' })));
  assert.notStrictEqual(a, rs.rosterSignature(row({ ...base, ctx: 35 })));
});

test('the unchanged note says where the detail is', () => {
  assert.ok(/fleet\.json/.test(rs.ROSTER_UNCHANGED));
  assert.ok(rs.ROSTER_REFRESH_MS >= 10 * 60_000);
});

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
