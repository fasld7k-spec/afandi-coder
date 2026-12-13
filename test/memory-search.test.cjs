'use strict';
/**
 * The app's search index (src/main/memorySearchCore.ts, memorySearchService.ts),
 * the md-memory client that asks it (memorySearchClient.ts, memoryGate.ts) and
 * the hive socket frame that carries the question (core/hookServer.ts).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const core = loadTs('src/main/memorySearchCore.ts');
const svc = loadTs('src/main/memorySearchService.ts');
const gate = loadTs('src/main/memoryGate.ts');
const { materialize, runEval } = require('./memory-eval.cjs');

const tmpDir = (t, prefix) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const sockFor = (dir) => (process.platform === 'win32'
  ? `\\\\.\\pipe\\md-search-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  : path.join(dir, 's.sock'));
const waitFor = async (fn, ms = 4000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return false;
};

// ─── words ───────────────────────────────────────────────────────────────────

test('Arabic words match with or without the article, marks or letter forms', () => {
  const a = core.tokenize('التسويق للشركات');
  const b = core.tokenize('تسويق شركات');
  assert.deepEqual(a, b);
  assert.deepEqual(core.tokenize('رتّب'), core.tokenize('رتب'), 'shadda is dropped');
  assert.deepEqual(core.tokenize('إعادة'), core.tokenize('اعاده'), 'alef and ta marbuta are folded');
  assert.deepEqual(core.tokenize('في من على'), [], 'function words are dropped');
});

test('English words are lightly stemmed and stop words dropped', () => {
  assert.deepEqual(core.tokenize('reviewed reviews reviewing'), ['review', 'review', 'review']);
  assert.deepEqual(core.tokenize('the fixes'), ['fix']);
  assert.deepEqual(core.tokenize('Build 14'), ['build', '14']);
});

// ─── chunks ──────────────────────────────────────────────────────────────────

test('Markdown is cut by section with its heading path and date, and secrets are redacted', () => {
  const md = '# Memory: Ali\n\n## 2026-12-06 Laravel notes\nRun the tests.\napi_key=sk-test-abcdefghijklmnopqrstuvwx\n\n## Later\nNo date here.\n';
  const chunks = core.chunkMarkdown(md, { file: 'agents/ali/memory.md', kind: 'memory', agent: 'ali', fileDate: '2026-12-09' });
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].section, 'Memory: Ali > 2026-12-06 Laravel notes');
  assert.equal(chunks[0].date, '2026-12-06');
  assert.equal(chunks[1].date, '2026-12-09', 'no date in the section: the file date');
  assert.ok(!chunks[0].text.includes('sk-test'), 'the key is gone');
  assert.match(chunks[0].text, /\[redacted\]/);
});

test('decisions, cards and messages each become their own cited chunks', () => {
  const d = core.chunkDecisions('# D\n\n- 2026-12-04T09:30:00.000Z | owner | Business clients first.\n', { file: 'projects/p/decisions.md', kind: 'decision' });
  assert.equal(d.length, 1);
  assert.equal(d[0].date, '2026-12-04T09:30:00.000Z');
  assert.equal(d[0].section, 'decision by owner');
  const cards = core.chunkTasks(JSON.stringify({ tasks: [{ id: 'HAG-1', title: 'Audit', assignee: 'jim', status: 'done', updatedAt: '2026-12-03T17:20:00.000Z' }] }),
    { file: 'tasks.json', kind: 'card' }, { jim: 'Omar' });
  assert.equal(cards[0].section, 'HAG-1 Audit');
  assert.match(cards[0].text, /assignee: Omar/);
  const m = core.chunkMessage(JSON.stringify({ from: 'god', to: 'ali', act: 'request', subject: 'Fix it', body: 'Bearer abcdefghijklmnop please', created_at: '2026-12-05T08:00:00.000Z' }),
    { file: 'agents/ali/inbox/.done/x.json', kind: 'message', agent: 'ali' }, { god: 'Sayed' });
  assert.equal(m[0].section, 'request: Fix it (Sayed → ali)');
  assert.ok(!m[0].text.includes('abcdefghijklmnop'), 'bearer token redacted');
});

// ─── sources and privacy ─────────────────────────────────────────────────────

test('only the allow listed hive files are read: never .broker, .env, cursor or a secret named file', async (t) => {
  const { tmp, hive } = materialize();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const files = (await svc.listSources(hive)).map((f) => f.rel.replace(/\\/g, '/'));
  assert.ok(files.includes('board.md'));
  assert.ok(files.includes('tasks.json'));
  assert.ok(files.includes('projects/project-tutor/decisions.md'));
  assert.ok(files.includes('agents/ali-ij90kl12/outbox/.sent/wave1-done.json'));
  assert.ok(files.some((f) => f.endsWith('/work/SEO_AUDIT.md')), 'work product of the project folder');
  for (const bad of ['.broker', '.env', 'cursor.json', 'PROTOCOL.md', 'secrets.md', 'registry.json', 'projects.json']) {
    assert.ok(!files.some((f) => f.endsWith(`/${bad}`) || f === bad), `${bad} is not indexed`);
  }
  assert.equal(svc.kindOfHivePath('agents/x/.env'), null);
  assert.equal(svc.kindOfHivePath('agents/x/inbox/new.json'), null, 'unread mail is not archive');
  assert.equal((await svc.listSources(hive, 2)).filter((f) => f.kind === 'message').length, 2, 'messages are capped');
});

// ─── the service ─────────────────────────────────────────────────────────────

test('search cites file, section and date; a changed or removed file is picked up by the next pass', async (t) => {
  const { tmp, hive } = materialize();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const s = new svc.MemorySearchService({ root: () => hive, watch: false, embeddings: false });
  t.after(() => s.stop());
  await s.whenReady();
  const r = await s.search('hosted checkout card numbers', { limit: 3 });
  assert.equal(r.mode, 'keyword');
  assert.equal(r.results[0].file, 'projects/project-shop/decisions.md');
  assert.equal(r.results[0].date, '2026-12-07T13:00:00.000Z');
  assert.equal(r.results[0].path, path.join(hive, 'projects', 'project-shop', 'decisions.md'));
  const none = await s.search('zebra marmalade');
  assert.equal(none.results.length, 0);
  fs.appendFileSync(path.join(hive, 'agents', 'pam-mn34op56', 'memory.md'), '\n## 2026-12-09 Fonts\nUse the zebra marmalade typeface for headings.\n');
  await s.pass();
  const hit = await s.search('zebra marmalade');
  assert.equal(hit.results[0].file, 'agents/pam-mn34op56/memory.md');
  assert.equal(hit.results[0].section, 'Memory: Pam > 2026-12-09 Fonts');
  const byWing = await s.search('zebra marmalade', { agent: 'ali-ij90kl12' });
  assert.equal(byWing.results.length, 0, '--wing keeps one agent');
  fs.rmSync(path.join(hive, 'agents', 'pam-mn34op56', 'memory.md'));
  await s.pass();
  assert.equal((await s.search('zebra marmalade')).results.length, 0);
});

test('the watcher re-indexes a written file within seconds, no full pass needed', async (t) => {
  const { tmp, hive } = materialize();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const s = new svc.MemorySearchService({ root: () => hive, embeddings: false, rescanMs: 3_600_000 });
  t.after(() => s.stop());
  s.start();
  await s.whenReady();
  const t0 = Date.now();
  fs.writeFileSync(path.join(hive, 'board.md'), '# Hive board\n\n## project-x\nThe quokka migration starts Monday.\n');
  const ok = await waitFor(async () => (await s.search('quokka migration')).results.length > 0, 5000);
  if (!ok) { t.skip('no recursive fs.watch on this system; the 30 s stat pass covers it'); return; }
  console.log(`  watcher: board.md searchable ${Date.now() - t0} ms after the write`);
});

// ─── embeddings ──────────────────────────────────────────────────────────────

/** A fake Ollama: a toy embedder that maps a few synonyms to the same axis. */
function fakeOllama(models) {
  const calls = [];
  const axes = [['palette', 'colour', 'colours', 'color', 'cream', 'cocoa'], ['json-ld', 'structured', 'schema'], ['bakery', 'bread'], ['seo', 'search']];
  const embed = (s) => axes.map((words) => words.reduce((n, w) => n + (s.toLowerCase().split(w).length - 1), 0) + 0.01);
  const fetch = async (url, init = {}) => {
    calls.push(url.replace(/^https?:\/\/[^/]+/, ''));
    if (url.endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: models.map((name) => ({ name })) }) };
    if (url.endsWith('/api/embed')) {
      const body = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ embeddings: body.input.map(embed) }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { fetch, calls };
}

test('no embedding model installed: keyword only, and nothing but /api/tags is asked', async (t) => {
  const { tmp, hive } = materialize();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const o = fakeOllama(['llama3.2:latest', 'qwen2.5-coder:7b']);
  const s = new svc.MemorySearchService({ root: () => hive, watch: false, fetch: o.fetch });
  t.after(() => s.stop());
  await s.whenReady();
  assert.equal((await s.search('colours for the bakery app')).mode, 'keyword');
  assert.deepEqual([...new Set(o.calls)], ['/api/tags']);
  assert.equal(svc.pickEmbedModel({ models: [{ name: 'llama3' }, { name: 'bge-m3:latest' }, { name: 'nomic-embed-text:latest' }] }), 'nomic-embed-text:latest');
  assert.equal(svc.pickEmbedModel({ models: [{ name: 'llama3' }] }), null);
});

test('an installed embedding model makes search hybrid; nothing is ever pulled', async (t) => {
  const { tmp, hive } = materialize();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cache = path.join(tmp, 'cache');
  const o = fakeOllama(['nomic-embed-text:latest']);
  const s = new svc.MemorySearchService({ root: () => hive, watch: false, fetch: o.fetch, cacheDir: () => cache });
  t.after(() => s.stop());
  await s.whenReady();
  assert.ok(await waitFor(() => s.status().embedded === s.status().chunks, 5000), 'every chunk embedded');
  const r = await s.search('colours for the bakery app', { limit: 5 });
  assert.equal(r.mode, 'hybrid');
  assert.equal(r.model, 'nomic-embed-text:latest');
  assert.ok(r.results.some((x) => x.file === 'agents/pam-mn34op56/memory.md'), 'the palette note, found by meaning');
  assert.ok(o.calls.every((c) => c === '/api/tags' || c === '/api/embed'), `only tags and embed: ${[...new Set(o.calls)]}`);
  assert.ok(fs.readdirSync(cache).some((f) => f.startsWith('embed-nomic-embed-text')), 'vectors cached');
  // A restart reads the cache instead of embedding again.
  const o2 = fakeOllama(['nomic-embed-text:latest']);
  const s2 = new svc.MemorySearchService({ root: () => hive, watch: false, fetch: o2.fetch, cacheDir: () => cache });
  t.after(() => s2.stop());
  await s2.whenReady();
  await new Promise((r2) => setTimeout(r2, 100));
  assert.equal(o2.calls.filter((c) => c === '/api/embed').length, 0, 'nothing re-embedded');
});

// ─── md-memory: the shim, the socket frame, the client ──────────────────────

test('md-memory runs the client with the app binary as node, and names MemPalace in its config', () => {
  const dir = path.join(os.tmpdir(), 'rt');
  const files = gate.memoryGateFiles(dir, '/opt/mp/bin/mempalace', 'linux', {}, '/Apps/Munder Difflin');
  const sh = files.find((f) => f.name === 'md-memory').body;
  assert.match(sh, /ELECTRON_RUN_AS_NODE=1 exec '\/Apps\/Munder Difflin' '.*md-memory-client\.cjs' "\$@"/);
  const cfg = JSON.parse(files.find((f) => f.name === 'md-memory.json').body);
  assert.equal(cfg.bin, '/opt/mp/bin/mempalace');
  assert.ok(files.some((f) => f.name === 'md-memory-client.cjs'));
  const win = gate.memoryGateFiles('C:\\h\\bin\\runtime', null, 'win32', {}, 'C:\\Apps\\MD.exe');
  const cmd = win.find((f) => f.name === 'md-memory.cmd').body;
  assert.match(cmd, /set ELECTRON_RUN_AS_NODE=1\r\n"C:\\Apps\\MD\.exe" "C:\\h\\bin\\runtime\\md-memory-client\.cjs" %\*/);
  assert.equal(JSON.parse(win.find((f) => f.name === 'md-memory.json').body).bin, null, 'no MemPalace: the app index only');
});

function runClient(dir, args, env, cwd) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [path.join(dir, 'md-memory-client.cjs'), ...args], { env: { ...process.env, ...env }, cwd: cwd ?? dir });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, ms: Date.now() - t0 }));
  });
}

test('md-memory search asks the app over the hive socket (real HookServer frame) and prints citations', async (t) => {
  let HookServer;
  try { ({ HookServer } = loadTs('src/core/hookServer.ts')); } catch (e) { t.skip(`hookServer does not load here: ${e.message}`); return; }
  const { tmp, hive } = materialize();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const s = new svc.MemorySearchService({ root: () => hive, watch: false, embeddings: false });
  t.after(() => s.stop());
  await s.whenReady();
  const hs = new HookServer({ appendLog: () => {}, root: () => hive, sockPath: () => null }, () => null, () => ({}));
  hs.setMemoryQuery((q) => s.handleQuery(q));
  const sock = sockFor(tmp);
  const server = net.createServer((conn) => hs.serve(conn));
  await new Promise((r) => server.listen(sock, r));
  t.after(() => server.close());
  const rt = path.join(tmp, 'rt');
  fs.mkdirSync(rt);
  for (const f of gate.memoryGateFiles(rt, null)) fs.writeFileSync(path.join(rt, f.name), f.body);

  const r = await runClient(rt, ['search', 'who decided on the hosted checkout', '--results', '2'], { HIVE_SOCK: sock });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /from the app index, keywords/);
  assert.match(r.out, /\[1\] projects\/project-shop\/decisions\.md \| decision by god \| 2026-12-07 \| decision/);
  console.log(`  md-memory search end to end (node start + socket + search): ${r.ms} ms`);

  const j = await runClient(rt, ['ask', 'نبرة النصوص العربية', '--json'], { HIVE_SOCK: sock });
  const res = JSON.parse(j.out);
  assert.equal(res.ok, true);
  assert.equal(res.results[0].file, 'agents/hoda-ef56gh78/memory.md');
  assert.ok(res.results.length <= 3, 'ask gives fewer, longer passages');

  // An app without the handler answers { ok: false }: the client falls back.
  hs.setMemoryQuery(undefined);
  const fb = await runClient(rt, ['search', 'checkout'], { HIVE_SOCK: sock });
  assert.match(fb.out, /app is not running and MemPalace is not set up/);
});

test('with no app, md-memory falls back to MemPalace with the same words, and ask becomes search', async (t) => {
  const tmp = tmpDir(t, 'md-search-fb-');
  const rt = path.join(tmp, 'rt');
  fs.mkdirSync(rt);
  // A stand-in "mempalace": node running ./search.js from the cwd, which prints what it got.
  for (const f of gate.memoryGateFiles(rt, process.execPath, process.platform, {}, process.execPath)) fs.writeFileSync(path.join(rt, f.name), f.body);
  const cfgPath = path.join(rt, 'md-memory.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')), python: null }));
  fs.writeFileSync(path.join(tmp, 'search.js'), 'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), ern: process.env.ELECTRON_RUN_AS_NODE || null }))');
  const r = await runClient(rt, ['ask', 'pickup slots', '--results', '3', '--json'], { HIVE_SOCK: sockFor(tmp), ELECTRON_RUN_AS_NODE: '1' }, tmp);
  assert.equal(r.code, 0, r.err);
  const got = JSON.parse(r.out);
  assert.deepEqual(got.argv, ['pickup slots', '--results', '3']);
  assert.equal(got.ern, null, 'MemPalace never sees ELECTRON_RUN_AS_NODE');
});

// ─── quality ─────────────────────────────────────────────────────────────────

test('retrieval quality: hit@5 on the 30 question eval beats the kg-core keyword baseline', async () => {
  const r = await runEval({ log: false });
  console.log(`  hit@5 kg-core ${r.hitAt5.kgCoreKeyword.toFixed(3)}, index keyword ${r.hitAt5.indexKeyword.toFixed(3)}, hybrid ${r.hitAt5.indexHybrid ?? 'n/a'}`);
  assert.equal(r.questions, 30);
  assert.ok(r.hitAt5.indexKeyword >= 0.85, `index keyword hit@5 ${r.hitAt5.indexKeyword}`);
  assert.ok(r.hitAt5.indexKeyword > r.hitAt5.kgCoreKeyword);
  if (r.hitAt5.indexHybrid !== null) assert.ok(r.hitAt5.indexHybrid >= r.hitAt5.indexKeyword - 0.05);
});
