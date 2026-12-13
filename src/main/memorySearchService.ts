/**
 * The hive's search index, live part (2026-12-09). See memorySearchCore.ts
 * for why it exists and how text is ranked.
 *
 * What is indexed, all under the hive root unless said otherwise:
 *   agents/<id>/memory*.md, handoff.md, codex-memory.md   (palaceScope.ts names)
 *   board.md, tasks.json (one chunk per card)
 *   agents/<id>/inbox/.done/*.json, agents/<id>/outbox/.sent/*.json
 *     (archived messages: subject and body, the newest MAX_MESSAGES)
 *   projects/<id>/brief.md, decisions.md, meetings/*.md, other *.md there
 *   work products: the top level *.md of each project's folder (projects.json cwd)
 * Nothing else. An allow list, so .broker, .env, identity, settings, the
 * agents' CLI folders and logs never enter it; every text also passes
 * redactSecrets, and a file whose name looks like a secret is skipped.
 *
 * Freshness: a recursive fs.watch on the hive root marks files dirty and a
 * short debounce re-reads only those; a stat pass every RESCAN_MS catches
 * what a watcher misses (and the work products outside the hive).
 *
 * Embeddings are optional and local: Ollama's HTTP API, only when a model
 * made for embeddings is already installed (/api/tags). Nothing is ever
 * pulled. Vectors are cached by text hash under <home>/.md-search so a
 * restart does not embed everything again. Without one, keyword only.
 *
 * No electron import: index.ts gives it the hive root, the socket handler is
 * hookServer.setMemoryQuery, and the test drives it on a temp folder.
 */
import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { isMemoryFile } from './palaceScope';
import {
  Bm25Index, chunkDecisions, chunkMarkdown, chunkMessage, chunkTasks, dot, fuseScores, snippetOf, unit,
  type ChunkBase, type ChunkKind, type IndexChunk
} from './memorySearchCore';

/** Newest archived messages kept in the index, over all agents. */
export const MAX_MESSAGES = 4000;
/** The most of one file that is read. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Work products: files per project folder, and bytes each. */
const MAX_WORK_FILES = 25;
const MAX_WORK_BYTES = 512 * 1024;
const RESCAN_MS = 30_000;
const DEBOUNCE_MS = 400;
const TAGS_RECHECK_MS = 10 * 60_000;
const QUERY_EMBED_TIMEOUT_MS = 1500;
const EMBED_BATCH = 16;
const EMBED_CHARS = 2000;

/** Embedding models looked for in /api/tags, best first. Base names. */
export const EMBED_MODELS = [
  'nomic-embed-text', 'mxbai-embed-large', 'bge-m3', 'snowflake-arctic-embed2', 'snowflake-arctic-embed',
  'embeddinggemma', 'granite-embedding', 'all-minilm', 'bge-large', 'paraphrase-multilingual'
];

/** A file name that may hold a secret is never read, wherever it is. */
const SECRET_NAME = /(^\.env|\.env$|secret|credential|password|passwd|token|apikey|api[-_]key|\.pem$|\.key$|id_rsa|\.p12$|\.pfx$)/i;

export interface SourceFile {
  abs: string;
  /** Hive relative, forward slashes; absolute for work products. */
  rel: string;
  kind: ChunkKind | 'tasks' | 'decisions';
  agent?: string;
  size: number;
  mtimeMs: number;
}

async function statFile(abs: string): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const st = await stat(abs);
    return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch { return null; }
}

async function names(dir: string): Promise<string[]> {
  try { return (await readdir(dir)).sort(); } catch { return []; }
}

/** The kind a hive relative path is indexed as, or null when it is not one
 *  of the indexed files. Used for watcher events, so it must be cheap. */
export function kindOfHivePath(rel: string): { kind: SourceFile['kind']; agent?: string } | null {
  const p = rel.split(/[\\/]/);
  const last = p[p.length - 1] ?? '';
  if (SECRET_NAME.test(last)) return null;
  if (p.length === 1) {
    if (last === 'board.md') return { kind: 'board' };
    if (last === 'tasks.json') return { kind: 'tasks' };
    return null;
  }
  if (p[0] === 'agents' && p.length === 3 && isMemoryFile(last)) {
    const kind = last === 'handoff.md' ? 'handoff' : last.startsWith('memory-archive') ? 'archive' : 'memory';
    return { kind, agent: p[1] };
  }
  if (p[0] === 'agents' && p.length === 5 && last.endsWith('.json')
    && ((p[2] === 'inbox' && p[3] === '.done') || (p[2] === 'outbox' && p[3] === '.sent'))) {
    return { kind: 'message', agent: p[1] };
  }
  if (p[0] === 'projects' && p.length === 3 && last.endsWith('.md')) {
    if (last === 'decisions.md') return { kind: 'decisions' };
    return { kind: 'brief' };
  }
  if (p[0] === 'projects' && p.length === 4 && p[2] === 'meetings' && last.endsWith('.md')) return { kind: 'meeting' };
  return null;
}

/** Every file the index should hold right now, with its size and time.
 *  Messages are capped to the newest MAX_MESSAGES by file time. */
export async function listSources(root: string, maxMessages = MAX_MESSAGES): Promise<SourceFile[]> {
  const out: SourceFile[] = [];
  const add = async (abs: string, rel: string, kind: SourceFile['kind'], agent?: string) => {
    const st = await statFile(abs);
    if (st && st.size > 0) out.push({ abs, rel, kind, ...(agent ? { agent } : {}), ...st });
  };
  for (const name of ['board.md', 'tasks.json']) {
    const k = kindOfHivePath(name);
    if (k) await add(join(root, name), name, k.kind);
  }
  const messages: SourceFile[] = [];
  for (const id of await names(join(root, 'agents'))) {
    if (id.startsWith('.') || id.startsWith('_')) continue;
    const dir = join(root, 'agents', id);
    for (const n of await names(dir)) {
      const k = kindOfHivePath(`agents/${id}/${n}`);
      if (k) await add(join(dir, n), `agents/${id}/${n}`, k.kind, id);
    }
    for (const [box, done] of [['inbox', '.done'], ['outbox', '.sent']] as const) {
      const d = join(dir, box, done);
      for (const n of await names(d)) {
        if (!n.endsWith('.json') || SECRET_NAME.test(n)) continue;
        const st = await statFile(join(d, n));
        if (st && st.size > 0) messages.push({ abs: join(d, n), rel: `agents/${id}/${box}/${done}/${n}`, kind: 'message', agent: id, ...st });
      }
    }
  }
  messages.sort((a, b) => b.mtimeMs - a.mtimeMs);
  out.push(...messages.slice(0, maxMessages));
  for (const pid of await names(join(root, 'projects'))) {
    const dir = join(root, 'projects', pid);
    for (const n of await names(dir)) {
      const k = kindOfHivePath(`projects/${pid}/${n}`);
      if (k) await add(join(dir, n), `projects/${pid}/${n}`, k.kind);
    }
    for (const n of await names(join(dir, 'meetings'))) {
      const k = kindOfHivePath(`projects/${pid}/meetings/${n}`);
      if (k) await add(join(dir, 'meetings', n), `projects/${pid}/meetings/${n}`, k.kind);
    }
  }
  // Work products: the top level Markdown of each project's own folder.
  for (const cwd of await projectFolders(root)) {
    let count = 0;
    for (const n of await names(cwd)) {
      if (count >= MAX_WORK_FILES) break;
      if (!/\.md$/i.test(n) || SECRET_NAME.test(n)) continue;
      const abs = join(cwd, n);
      const st = await statFile(abs);
      if (!st || st.size === 0 || st.size > MAX_WORK_BYTES) continue;
      out.push({ abs, rel: abs.split(sep).join('/'), kind: 'work', ...st });
      count++;
    }
  }
  return out;
}

/** The folders projects.json names (`cwd`), absolute and outside the hive. */
async function projectFolders(root: string): Promise<string[]> {
  let raw: string;
  try { raw = await readFile(join(root, 'projects.json'), 'utf8'); } catch { return []; }
  try {
    const data = JSON.parse(raw) as { projects?: Array<{ cwd?: unknown; archived?: unknown }> };
    const dirs = (data.projects ?? [])
      .filter((p) => p && typeof p.cwd === 'string' && isAbsolute(p.cwd) && !p.archived)
      .map((p) => p.cwd as string);
    return [...new Set(dirs)].slice(0, 20);
  } catch { return []; }
}

/** Agent id → display name, from registry.json. Names make "what did Omar
 *  find" match Omar's files although they carry only his id. */
export async function agentNames(root: string): Promise<Record<string, string>> {
  try {
    const data = JSON.parse(await readFile(join(root, 'registry.json'), 'utf8')) as { agents?: Record<string, { name?: unknown }> };
    const out: Record<string, string> = {};
    for (const [id, a] of Object.entries(data.agents ?? {})) if (a && typeof a.name === 'string') out[id] = a.name;
    return out;
  } catch { return {}; }
}

/** Read one source file and cut it into chunks. */
export async function chunksOf(f: SourceFile, names: Record<string, string>): Promise<IndexChunk[]> {
  let text: string;
  try {
    const buf = await readFile(f.abs);
    text = buf.subarray(0, MAX_FILE_BYTES).toString('utf8');
  } catch { return []; }
  const fileDate = new Date(f.mtimeMs).toISOString().slice(0, 10);
  const tags = f.agent ? [f.agent, names[f.agent]].filter(Boolean).join(' ') : undefined;
  const base: ChunkBase = {
    file: f.rel,
    kind: f.kind === 'tasks' ? 'card' : f.kind === 'decisions' ? 'decision' : f.kind,
    ...(f.agent ? { agent: f.agent } : {}),
    fileDate,
    ...(tags ? { tags } : {})
  };
  if (f.kind === 'tasks') return chunkTasks(text, base, names);
  if (f.kind === 'message') return chunkMessage(text, base, names);
  if (f.kind === 'decisions') {
    const lines = chunkDecisions(text, base);
    return lines.length ? lines : chunkMarkdown(text, { ...base, kind: 'brief' });
  }
  return chunkMarkdown(text, base);
}

// ─── Embeddings (Ollama, optional) ───────────────────────────────────────────

type FetchLike = (url: string, init?: { method?: string; body?: string; headers?: Record<string, string>; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

async function fetchJson(f: FetchLike, url: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await f(url, body === undefined ? { signal: ctl.signal } : {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, signal: ctl.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

/** The installed embedding model to use, from an /api/tags reply, or null.
 *  Only a model already in the list: this never asks for one to be pulled. */
export function pickEmbedModel(tags: unknown): string | null {
  const models = (tags as { models?: Array<{ name?: unknown; model?: unknown }> })?.models;
  if (!Array.isArray(models)) return null;
  const installed = models.map((m) => String(m?.name ?? m?.model ?? '')).filter(Boolean);
  for (const want of EMBED_MODELS) {
    const hit = installed.find((n) => n.split(':')[0].split('/').pop() === want);
    if (hit) return hit;
  }
  return null;
}

/** Instruction prefixes some models were trained with. */
function prefixFor(model: string, role: 'query' | 'doc'): string {
  const base = model.split(':')[0];
  if (base.endsWith('nomic-embed-text')) return role === 'query' ? 'search_query: ' : 'search_document: ';
  if (base.endsWith('mxbai-embed-large') && role === 'query') return 'Represent this sentence for searching relevant passages: ';
  return '';
}

function hashText(model: string, text: string): string {
  return createHash('sha1').update(model).update('\0').update(text).digest('hex').slice(0, 24);
}

// ─── The service ─────────────────────────────────────────────────────────────

export interface MemorySearchDeps {
  /** The hive root, or null when there is no hive. Asked on every pass, so a
   *  changed home is picked up by itself. */
  root: () => string | null;
  /** Where the vector cache lives (outside the hive's git), or null for none. */
  cacheDir?: () => string | null;
  /** Ollama base URL. */
  ollamaUrl?: string;
  /** False turns embeddings off whatever is installed. */
  embeddings?: boolean;
  fetch?: FetchLike;
  /** Watch the hive (true by default; a test may poll instead). */
  watch?: boolean;
  rescanMs?: number;
  maxMessages?: number;
  log?: (event: Record<string, unknown>) => void;
  /** Told once each time the hive root changes to a new, non null one. */
  onRoot?: (root: string) => void;
}

export interface SearchOptions {
  limit?: number;
  /** Only chunks from this agent's folder (mempalace's --wing). */
  agent?: string;
  kinds?: ChunkKind[];
  /** Keyword only, even with vectors (the eval's baseline). */
  keywordOnly?: boolean;
  /** Characters of text per result: a snippet (default) or more for `ask`. */
  textChars?: number;
}

export interface SearchResult {
  file: string;
  path: string;
  section: string;
  date?: string;
  kind: ChunkKind;
  agent?: string;
  score: number;
  text: string;
}

export interface SearchResponse {
  ok: true;
  mode: 'hybrid' | 'keyword';
  model?: string;
  ms: number;
  indexed: { files: number; chunks: number; embedded: number; ready: boolean };
  results: SearchResult[];
}

export class MemorySearchService {
  private index = new Bm25Index();
  private stamps = new Map<string, string>();
  private sources = new Map<string, SourceFile>();
  private names: Record<string, string> = {};
  private rootNow: string | null = null;
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private dirty = new Set<string>();
  private scanning: Promise<void> | null = null;
  private ready = false;
  private started = false;
  /** Set by stop(): background work (embedding) ends. */
  private stopped = false;
  // Embeddings
  private model: string | null = null;
  private tagsCheckedAt = 0;
  private vectors = new Map<string, Float32Array>();
  private chunkHash = new Map<string, string>();
  private embedQueue: string[] = [];
  private embedding = false;
  private embedFailures = 0;

  constructor(private deps: MemorySearchDeps) {}

  /** Index now and keep up. Safe to call twice. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    void this.pass();
    this.timer = setInterval(() => { void this.pass(); }, this.deps.rescanMs ?? RESCAN_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.started = false;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    this.timer = null;
    this.debounce = null;
    try { this.watcher?.close(); } catch { /* gone */ }
    this.watcher = null;
  }

  /** Resolve when the current pass (and a first full index) is done. */
  async whenReady(): Promise<void> {
    if (!this.ready) await this.pass();
    while (this.scanning) await this.scanning;
  }

  status(): { root: string | null; files: number; chunks: number; embedded: number; model: string | null; ready: boolean } {
    return { root: this.rootNow, files: this.index.fileCount, chunks: this.index.size, embedded: this.embeddedCount(), model: this.model, ready: this.ready };
  }

  /** One pass: follow a changed root, rescan by stat, start the watcher. */
  pass(): Promise<void> {
    if (this.scanning) return this.scanning;
    this.scanning = (async () => {
      try {
        const root = this.deps.root();
        if (root !== this.rootNow) {
          this.reset(root);
          if (root) try { this.deps.onRoot?.(root); } catch { /* the caller's own */ }
        }
        if (!root) return;
        if (this.deps.watch !== false && !this.watcher && this.started) this.startWatch(root);
        this.names = await agentNames(root);
        const files = await listSources(root, this.deps.maxMessages ?? MAX_MESSAGES);
        const seen = new Set<string>();
        for (const f of files) {
          seen.add(f.rel);
          await this.update(f);
        }
        for (const rel of [...this.sources.keys()]) if (!seen.has(rel)) this.drop(rel);
        this.ready = true;
        await this.checkModel();
        this.kickEmbed();
      } catch (e) {
        this.deps.log?.({ kind: 'memory-search', state: 'scan-failed', error: String((e as Error)?.message ?? e).slice(0, 200) });
      } finally {
        this.scanning = null;
      }
    })();
    return this.scanning;
  }

  private reset(root: string | null): void {
    try { this.watcher?.close(); } catch { /* gone */ }
    this.watcher = null;
    this.index = new Bm25Index();
    this.stamps.clear();
    this.sources.clear();
    this.chunkHash.clear();
    this.embedQueue = [];
    this.ready = false;
    this.rootNow = root;
  }

  private startWatch(root: string): void {
    try {
      this.watcher = watch(root, { recursive: true }, (_ev, name) => {
        if (!name) return;
        const rel = String(name).split(/[\\/]/).join('/');
        if (!kindOfHivePath(rel) && rel !== 'registry.json' && rel !== 'projects.json') return;
        this.dirty.add(rel);
        if (this.debounce) clearTimeout(this.debounce);
        this.debounce = setTimeout(() => { void this.flushDirty(); }, DEBOUNCE_MS);
      });
      this.watcher.on('error', () => { try { this.watcher?.close(); } catch { /* gone */ } this.watcher = null; });
    } catch {
      this.watcher = null; // no recursive watch here: the stat pass still runs
    }
  }

  private async flushDirty(): Promise<void> {
    const root = this.rootNow;
    if (!root) return;
    if (this.scanning) await this.scanning;
    const list = [...this.dirty];
    this.dirty.clear();
    for (const rel of list) {
      if (rel === 'registry.json' || rel === 'projects.json') { void this.pass(); continue; }
      const k = kindOfHivePath(rel);
      if (!k) continue;
      const abs = join(root, ...rel.split('/'));
      const st = await statFile(abs);
      if (!st || st.size === 0) { this.drop(rel); continue; }
      await this.update({ abs, rel, kind: k.kind, ...(k.agent ? { agent: k.agent } : {}), ...st });
    }
    this.kickEmbed();
  }

  private async update(f: SourceFile): Promise<void> {
    const stamp = `${f.size}:${f.mtimeMs}`;
    if (this.stamps.get(f.rel) === stamp) return;
    const chunks = await chunksOf(f, this.names);
    this.index.setFile(f.rel, chunks);
    this.stamps.set(f.rel, stamp);
    this.sources.set(f.rel, f);
    if (this.model) for (const c of chunks) this.embedQueue.push(c.id);
  }

  private drop(rel: string): void {
    this.index.removeFile(rel);
    this.stamps.delete(rel);
    this.sources.delete(rel);
  }

  private embeddedCount(): number {
    if (!this.model) return 0;
    let n = 0;
    for (const c of this.index.chunks()) if (this.vectors.has(this.hashOf(c))) n++;
    return n;
  }

  private hashOf(c: IndexChunk): string {
    let h = this.chunkHash.get(c.id);
    if (!h) { h = hashText(this.model ?? '', `${c.section}\n${c.text}`); this.chunkHash.set(c.id, h); }
    return h;
  }

  // — embeddings —

  private get base(): string { return (this.deps.ollamaUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/, ''); }
  private get fetchFn(): FetchLike | null {
    return this.deps.fetch ?? ((globalThis as { fetch?: FetchLike }).fetch ?? null);
  }

  /** Ask Ollama which models are installed, at most every 10 minutes. */
  private async checkModel(): Promise<void> {
    if (this.deps.embeddings === false) return;
    const f = this.fetchFn;
    if (!f || Date.now() - this.tagsCheckedAt < TAGS_RECHECK_MS) return;
    this.tagsCheckedAt = Date.now();
    let picked: string | null = null;
    try { picked = pickEmbedModel(await fetchJson(f, `${this.base}/api/tags`, undefined, 1000)); } catch { picked = null; }
    if (picked === this.model) return;
    this.model = picked;
    this.vectors.clear();
    this.chunkHash.clear();
    this.embedFailures = 0;
    this.deps.log?.({ kind: 'memory-search', state: picked ? 'embeddings-on' : 'embeddings-off', model: picked });
    if (!picked) return;
    await this.loadCache();
    this.embedQueue = [...this.index.chunks()].map((c) => c.id);
  }

  private cacheFile(): string | null {
    const dir = this.deps.cacheDir?.();
    return dir && this.model ? join(dir, `embed-${this.model.replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`) : null;
  }

  private async loadCache(): Promise<void> {
    const file = this.cacheFile();
    if (!file) return;
    let raw = '';
    try { raw = await readFile(file, 'utf8'); } catch { return; }
    for (const line of raw.split('\n')) {
      if (!line) continue;
      try {
        const { h, v } = JSON.parse(line) as { h: string; v: string };
        const buf = Buffer.from(v, 'base64');
        this.vectors.set(h, new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
      } catch { /* a torn line */ }
    }
  }

  private kickEmbed(): void {
    if (!this.model || this.embedding || !this.embedQueue.length || this.stopped) return;
    this.embedding = true;
    void this.embedLoop().finally(() => { this.embedding = false; });
  }

  private async embedLoop(): Promise<void> {
    const f = this.fetchFn;
    const model = this.model;
    if (!f || !model) return;
    const file = this.cacheFile();
    if (file) await mkdir(join(file, '..'), { recursive: true }).catch(() => undefined);
    while (this.embedQueue.length && this.model === model && !this.stopped) {
      const batch: IndexChunk[] = [];
      while (batch.length < EMBED_BATCH && this.embedQueue.length) {
        const c = this.index.get(this.embedQueue.shift()!);
        if (c && !this.vectors.has(this.hashOf(c))) batch.push(c);
      }
      if (!batch.length) continue;
      const input = batch.map((c) => `${prefixFor(model, 'doc')}${c.section}\n${c.text}`.slice(0, EMBED_CHARS));
      let vecs: number[][] | null = null;
      try {
        const res = await fetchJson(f, `${this.base}/api/embed`, { model, input, truncate: true }, 60_000) as { embeddings?: number[][] };
        vecs = Array.isArray(res?.embeddings) && res.embeddings.length === batch.length ? res.embeddings : null;
      } catch { vecs = null; }
      if (!vecs) {
        // Ollama went away or the model failed: keyword only until the next tags check.
        if (++this.embedFailures >= 3) { this.deps.log?.({ kind: 'memory-search', state: 'embed-failed', model }); this.model = null; this.tagsCheckedAt = Date.now(); }
        this.embedQueue.unshift(...batch.map((c) => c.id));
        return;
      }
      this.embedFailures = 0;
      const lines: string[] = [];
      batch.forEach((c, i) => {
        const v = unit(vecs![i]);
        const h = this.hashOf(c);
        this.vectors.set(h, v);
        lines.push(JSON.stringify({ h, v: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') }));
      });
      if (file) await appendFile(file, `${lines.join('\n')}\n`, 'utf8').catch(() => undefined);
    }
  }

  private async embedQuery(q: string): Promise<Float32Array | null> {
    const f = this.fetchFn;
    const model = this.model;
    if (!f || !model) return null;
    try {
      const res = await fetchJson(f, `${this.base}/api/embed`, { model, input: [`${prefixFor(model, 'query')}${q}`], truncate: true }, QUERY_EMBED_TIMEOUT_MS) as { embeddings?: number[][] };
      const v = res?.embeddings?.[0];
      return Array.isArray(v) && v.length ? unit(v) : null;
    } catch { return null; }
  }

  // — search —

  async search(query: string, opts: SearchOptions = {}): Promise<SearchResponse> {
    const t0 = performance.now();
    if (!this.ready) await this.whenReady();
    const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 5)));
    const filter = (c: IndexChunk) => (!opts.agent || c.agent === opts.agent) && (!opts.kinds || opts.kinds.includes(c.kind));
    const pool = Math.max(50, limit * 4);
    const kw = this.index.search(query, pool, filter);
    let mode: SearchResponse['mode'] = 'keyword';
    let ranked: IndexChunk[] = kw.map((h) => h.chunk);
    let scores = new Map(kw.map((h) => [h.chunk.id, h.score]));
    const qv = !opts.keywordOnly && this.model && this.vectors.size ? await this.embedQuery(query) : null;
    if (qv) {
      const sem: Array<{ c: IndexChunk; s: number }> = [];
      for (const c of this.index.chunks()) {
        if (!filter(c)) continue;
        const v = this.vectors.get(this.hashOf(c));
        if (v) sem.push({ c, s: dot(qv, v) });
      }
      sem.sort((a, b) => b.s - a.s);
      const top = sem.slice(0, pool);
      const fused = fuseScores([kw.map((h) => ({ id: h.chunk.id, score: h.score })), top.map((x) => ({ id: x.c.id, score: x.s }))], [0.5, 0.5]);
      ranked = fused.map((x) => this.index.get(x.id)!).filter(Boolean);
      scores = new Map(fused.map((x) => [x.id, x.score]));
      // The passage meaning ranks first always gets a place, even when no keyword
      // matched it: a paraphrase is what the vectors are for, and both lists
      // agreeing on a middling passage must not push it out.
      const best = top[0]?.c;
      if (best && limit >= 2 && !ranked.slice(0, limit).some((c) => c.id === best.id)) {
        ranked = [...ranked.slice(0, limit - 1), best, ...ranked.slice(limit - 1).filter((c) => c.id !== best.id)];
      }
      mode = 'hybrid';
    }
    // One mail sits in the sender's .sent and the reader's .done: show it once.
    // And at most two passages of one file, so a long file does not fill the list.
    const seen = new Set<string>();
    const perFile = new Map<string, number>();
    ranked = ranked.filter((c) => {
      const key = `${c.section.replace(/\s*\([^()]*→[^()]*\)/, '')}\n${c.text.slice(0, 300)}`;
      if (seen.has(key) || (perFile.get(c.file) ?? 0) >= 2) return false;
      seen.add(key);
      perFile.set(c.file, (perFile.get(c.file) ?? 0) + 1);
      return true;
    });
    const root = this.rootNow ?? '';
    const results: SearchResult[] = ranked.slice(0, limit).map((c) => ({
      file: c.file,
      path: isAbsolute(c.file) || /^[A-Za-z]:\//.test(c.file) ? c.file : join(root, ...c.file.split('/')),
      section: c.section,
      ...(c.date ? { date: c.date } : {}),
      kind: c.kind,
      ...(c.agent ? { agent: c.agent } : {}),
      score: Math.round((scores.get(c.id) ?? 0) * 1000) / 1000,
      text: opts.textChars && opts.textChars > 0
        ? (c.text.length > opts.textChars ? `${c.text.slice(0, opts.textChars)}…` : c.text)
        : snippetOf(c.text, query)
    }));
    return {
      ok: true,
      mode,
      ...(mode === 'hybrid' && this.model ? { model: this.model } : {}),
      ms: Math.round(performance.now() - t0),
      indexed: { files: this.index.fileCount, chunks: this.index.size, embedded: this.vectors.size ? this.embeddedCount() : 0, ready: this.ready },
      results
    };
  }

  /** The hive socket's `md_memory` frame (hookServer.setMemoryQuery):
   *  { op: 'search' | 'ask', q, n?, agent?, keyword? } → SearchResponse. */
  async handleQuery(raw: unknown): Promise<SearchResponse | { ok: false; error: string }> {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const q = typeof r.q === 'string' ? r.q.slice(0, 2000).trim() : '';
    if (!q) return { ok: false, error: 'empty query' };
    const ask = r.op === 'ask';
    const n = typeof r.n === 'number' && Number.isFinite(r.n) ? r.n : ask ? 3 : 5;
    const agent = typeof r.agent === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(r.agent) ? r.agent : undefined;
    return this.search(q, { limit: n, ...(agent ? { agent } : {}), keywordOnly: r.keyword === true, ...(ask ? { textChars: 900 } : {}) });
  }
}
