'use strict';
/**
 * Retrieval check for the app's search index (src/main/memorySearchService.ts),
 * rag-eval style but local: no cloud, no model download.
 *
 *   node test/memory-eval.cjs          prints the table
 *   (test/memory-search.test.cjs runs it too and checks the floor)
 *
 * Over the synthetic hive in test/fixtures/memory-eval/hive.json and the 30
 * question -> expected source pairs in questions.json it reports hit@5 for:
 *   kg-core keyword   the Knowledge Graph core's scoring (kg-core.cjs) on the same chunks
 *   index keyword     the new index, BM25 only
 *   index hybrid      BM25 + Ollama embeddings, only when an embedding model is
 *                     already installed (MD_EVAL_OLLAMA=0 skips it)
 * and how many expected sources MemPalace's scope (memory files only) holds at all.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const svc = loadTs('src/main/memorySearchService.ts');
const kg = require('../src/main/kg-core.cjs');

const FIX = path.join(__dirname, 'fixtures', 'memory-eval');

/** Write hive.json to a temp folder: hive files under <tmp>/hive, `work/` under <tmp>/work. */
function materialize() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-search-eval-'));
  const hive = path.join(tmp, 'hive');
  const work = path.join(tmp, 'work');
  const { files } = JSON.parse(fs.readFileSync(path.join(FIX, 'hive.json'), 'utf8'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = rel.startsWith('work/') ? path.join(work, rel.slice(5)) : path.join(hive, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body.split('{{WORK}}').join(work.split(path.sep).join('/')), 'utf8');
  }
  return { tmp, hive, work };
}

function isHit(results, expect) {
  return results.slice(0, 5).some((r) => expect.some((e) => (e.startsWith('work/')
    ? r.file.replace(/\\/g, '/').endsWith(`/${e}`)
    : r.file === e)));
}

async function ollamaModel() {
  if (process.env.MD_EVAL_OLLAMA === '0') return null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1000);
    const res = await fetch('http://127.0.0.1:11434/api/tags', { signal: ctl.signal });
    clearTimeout(t);
    return svc.pickEmbedModel(await res.json());
  } catch { return null; }
}

async function runEval({ log = true } = {}) {
  const { tmp, hive } = materialize();
  const { questions } = JSON.parse(fs.readFileSync(path.join(FIX, 'questions.json'), 'utf8'));
  const model = await ollamaModel();
  const service = new svc.MemorySearchService({ root: () => hive, watch: false, embeddings: !!model, cacheDir: () => null });
  try {
    await service.whenReady();
    if (model) {
      const until = Date.now() + 180_000;
      while (Date.now() < until && service.status().embedded < service.status().chunks) await new Promise((r) => setTimeout(r, 250));
    }
    // kg-core baseline: its tokenizer and score on the very same chunks.
    const names = await svc.agentNames(hive);
    const chunks = [];
    for (const f of await svc.listSources(hive)) chunks.push(...await svc.chunksOf(f, names));
    const kgSearch = (q) => {
      const terms = kg.tokenize(q);
      return chunks
        .map((c) => ({ c, s: kg.scoreChunk({ text: c.text, title: c.section }, terms, q) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 5)
        .map((x) => ({ file: x.c.file }));
    };
    const memoryScope = (e) => /^agents\/[^/]+\/(memory[^/]*|handoff|codex-memory)\.md$/.test(e);

    const rows = [];
    const t = { kg: 0, kw: 0, hy: 0, scope: 0 };
    const lat = [];
    for (const { q, expect } of questions) {
      const k1 = isHit(kgSearch(q), expect);
      const t0 = performance.now();
      const kwRes = await service.search(q, { limit: 5, keywordOnly: true });
      lat.push(performance.now() - t0);
      const k2 = isHit(kwRes.results, expect);
      let k3 = null;
      if (model) {
        const hy = await service.search(q, { limit: 5 });
        k3 = isHit(hy.results, expect);
      }
      const inScope = expect.some(memoryScope);
      t.kg += k1; t.kw += k2; t.hy += k3 ? 1 : 0; t.scope += inScope;
      rows.push({ q, kg: k1, kw: k2, hy: k3, inScope, top: kwRes.results[0] ? `${kwRes.results[0].file} | ${kwRes.results[0].section}` : '-' });
    }
    const n = questions.length;
    lat.sort((a, b) => a - b);
    const report = {
      questions: n,
      chunks: service.status().chunks,
      files: service.status().files,
      hitAt5: {
        kgCoreKeyword: t.kg / n,
        indexKeyword: t.kw / n,
        indexHybrid: model ? t.hy / n : null
      },
      embeddingModel: model,
      memPalaceScopeCoverage: t.scope / n,
      searchMs: { p50: lat[Math.floor(n / 2)], max: lat[n - 1] },
      rows
    };
    if (log) {
      const pct = (x) => (x === null ? 'n/a (no Ollama embedding model installed)' : `${Math.round(x * 1000) / 10}%`);
      console.log(`memory search eval: ${n} questions, ${report.files} files, ${report.chunks} chunks`);
      console.log(`  hit@5 kg-core keyword : ${pct(report.hitAt5.kgCoreKeyword)}`);
      console.log(`  hit@5 index keyword   : ${pct(report.hitAt5.indexKeyword)}`);
      console.log(`  hit@5 index hybrid    : ${pct(report.hitAt5.indexHybrid)}${model ? ` (${model})` : ''}`);
      console.log(`  expected source inside MemPalace's scope (memory files only): ${pct(report.memPalaceScopeCoverage)}`);
      console.log(`  in-process search time: p50 ${report.searchMs.p50.toFixed(2)} ms, max ${report.searchMs.max.toFixed(2)} ms`);
      for (const r of rows) {
        const mark = (b) => (b === null ? '-' : b ? 'Y' : '.');
        console.log(`  [kg ${mark(r.kg)} kw ${mark(r.kw)} hy ${mark(r.hy)}] ${r.q}  ->  ${r.top}`);
      }
    }
    return report;
  } finally {
    service.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { runEval, materialize };

if (require.main === module) {
  runEval().catch((e) => { console.error(e); process.exit(1); });
}
