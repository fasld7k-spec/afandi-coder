/**
 * The `md-memory` command an agent runs (2026-12-09). Written as
 * `<runtime bin>/md-memory-client.cjs` by memoryGate.ts and started by the
 * `md-memory` shim with the app's own binary as node (ELECTRON_RUN_AS_NODE).
 *
 *   md-memory search "<words>" [--results N] [--wing <agent id>] [--json] [--palace]
 *   md-memory ask "<question>"  [--results N] [--json]
 *   md-memory <anything else>   passed to MemPalace as before (wake-up, status, ...)
 *
 * `search` and `ask` ask the running app first, over the hive socket
 * (HIVE_SOCK, the same one the hooks use), which answers from the index it
 * keeps in memory (memorySearchService.ts) in milliseconds. When the app is
 * not there, or `--palace` is given, they fall back to MemPalace under the
 * one-at-a-time gate, exactly as `md-memory` ran before. `ask` is `search`
 * with fewer, longer passages; MemPalace has no ask, so its fallback is a
 * search.
 *
 * Plain CommonJS on node's own modules: it runs in the agent's shell, never
 * in the app. Kept as a string so the app can write it beside the other
 * shims and a test can write it to a temp folder and run it with node.
 */
export const MEMORY_CLIENT_SCRIPT = String.raw`'use strict';
// md-memory, written by Afandi Coder. The app rewrites this file.
// Asks the running app's search index first (hive socket), then MemPalace.
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const APP_TIMEOUT_MS = Number(process.env.MD_MEMORY_APP_TIMEOUT_MS) || 5000;
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'md-memory.json'), 'utf8')) || {}; } catch (e) { cfg = {}; }

function sockPath() {
  if (process.env.HIVE_SOCK) return process.env.HIVE_SOCK;
  // This file lives in <hive>/bin/runtime; the app names its socket from <hive>.
  const root = path.resolve(__dirname, '..', '..');
  if (process.platform === 'win32') {
    return '\\\\.\\pipe\\munder-difflin-' + crypto.createHash('sha1').update(root).digest('hex').slice(0, 12);
  }
  const own = path.join(root, 'hooks.sock');
  return fs.existsSync(own) ? own : null;
}

function parse(rest) {
  const o = { words: [], n: undefined, wing: undefined, json: false, palace: false, passthrough: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    let m;
    if (a === '--results' || a === '-n' || a === '--limit') { o.n = Number(rest[++i]); o.passthrough.push('--results', String(o.n)); continue; }
    if ((m = /^--(?:results|limit)=(\d+)$/.exec(a))) { o.n = Number(m[1]); o.passthrough.push('--results', m[1]); continue; }
    if (a === '--wing') { o.wing = rest[++i]; o.passthrough.push('--wing', String(o.wing)); continue; }
    if ((m = /^--wing=(.+)$/.exec(a))) { o.wing = m[1]; o.passthrough.push('--wing', m[1]); continue; }
    if (a === '--json') { o.json = true; continue; }
    if (a === '--palace') { o.palace = true; continue; }
    if (a.startsWith('--')) { o.passthrough.push(a); if (rest[i + 1] !== undefined && !rest[i + 1].startsWith('--') && a === '--room') o.passthrough.push(rest[++i]); continue; }
    o.words.push(a);
  }
  if (!Number.isFinite(o.n) || o.n <= 0) o.n = undefined;
  return o;
}

function askApp(frame) {
  return new Promise((resolve) => {
    const p = sockPath();
    if (!p) return resolve(null);
    let buf = '';
    let done = false;
    let c = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { c && c.destroy(); } catch (e) { /* gone */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), APP_TIMEOUT_MS);
    try {
      c = net.createConnection(p, () => c.write(JSON.stringify(frame) + '\n'));
    } catch (e) { return finish(null); }
    c.setEncoding('utf8');
    c.on('data', (d) => { buf += d; });
    c.on('end', () => { try { finish(JSON.parse(buf)); } catch (e) { finish(null); } });
    c.on('error', () => finish(null));
  });
}

function day(d) { return d ? String(d).slice(0, 10) : 'no date'; }

function print(res, op, q) {
  const r = res.results || [];
  const how = res.mode === 'hybrid' ? 'keywords + meaning (' + res.model + ')' : 'keywords';
  const ix = res.indexed || {};
  const out = [];
  out.push('md-memory ' + op + ': ' + r.length + ' result' + (r.length === 1 ? '' : 's') + ' for "' + q + '" from the app index, ' + how + ', ' + res.ms + ' ms (' + (ix.chunks || 0) + ' sections in ' + (ix.files || 0) + ' files).');
  if (!r.length) {
    out.push('No match. Try other words, or md-memory search --palace "' + q + '" to ask MemPalace.');
  }
  r.forEach((x, i) => {
    out.push('');
    out.push('[' + (i + 1) + '] ' + x.file + ' | ' + x.section + ' | ' + day(x.date) + ' | ' + x.kind + (x.agent ? ' ' + x.agent : ''));
    for (const line of String(x.text || '').split('\n')) out.push('    ' + line);
  });
  if (r.length) {
    out.push('');
    out.push(op === 'ask'
      ? 'Answer from these passages and cite each fact as file | section | date. Open the file (full path: ' + r[0].path + ') when a passage is cut.'
      : 'Cite as file | section | date. Full paths: --json.');
  }
  process.stdout.write(out.join('\n') + '\n');
}

function palace(argv) {
  if (!cfg.bin) {
    process.stdout.write('md-memory: the app is not running and MemPalace is not set up here. Read the memory.md and handoff.md files under agents/ directly.\n');
    return 0;
  }
  const cmd = Array.isArray(cfg.python) && cfg.python.length
    ? cfg.python.concat(['-I', '-S', cfg.gate, cfg.lock, cfg.bin], argv)
    : [cfg.bin].concat(argv);
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', env });
  if (r.error) { process.stderr.write('md-memory could not start MemPalace: ' + r.error.message + '\n'); return 127; }
  return r.status == null ? 1 : r.status;
}

async function main() {
  const args = process.argv.slice(2);
  const op = args[0];
  if (op === 'search' || op === 'ask') {
    const o = parse(args.slice(1));
    const q = o.words.join(' ').trim();
    if (!q) {
      process.stderr.write('usage: md-memory ' + op + ' "<words>" [--results N] [--wing <agent id>] [--json] [--palace]\n');
      return 2;
    }
    if (!o.palace) {
      const res = await askApp({ md_memory: { op, q, n: o.n, agent: o.wing } });
      const m = res && res.md_memory;
      if (m && m.ok) {
        if (o.json) process.stdout.write(JSON.stringify(m, null, 2) + '\n');
        else print(m, op, q);
        return 0;
      }
    }
    return palace(['search', q].concat(o.passthrough));
  }
  if (!op || op === '--help' || op === '-h' || op === 'help') {
    process.stdout.write('md-memory search "<words>"  search what the team wrote: memory, handoffs, board, cards, briefs, decisions, archived mail\n'
      + 'md-memory ask "<question>"  the same, fewer and longer passages to answer from\n'
      + '  --results N  --wing <agent id>  --json  --palace (ask MemPalace instead of the app)\n'
      + 'Anything else goes to MemPalace (wake-up, status, ...).\n');
    return 0;
  }
  return palace(args);
}

main().then((code) => process.exit(code), (e) => { process.stderr.write('md-memory: ' + (e && e.message || e) + '\n'); process.exit(1); });
`;
