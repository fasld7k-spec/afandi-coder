/**
 * The hive's own search index, pure part (2026-12-09).
 *
 * `md-memory search` used to start MemPalace from scratch for every query
 * (a Python process that loads a store and a model, one at a time on the
 * machine, memoryGate.ts) and saw memory files only, up to ten minutes late.
 * The app now keeps this index in its main process and answers from it over
 * the hive socket (memorySearchService.ts, hookServer.ts); MemPalace stays
 * the fallback when the app is not running.
 *
 * This file is the part with no file system and no network: how text is cut
 * into sections, how words are normalised (English and Arabic), the BM25
 * keyword ranking, and the fusion with embedding ranks when the service has
 * vectors. The Knowledge Graph core (kg-core.cjs) was the first candidate for
 * the keyword side, but its tokenizer keeps [a-z0-9] only, so every Arabic
 * word (half of a real hive) is dropped, and its score has no document length
 * or rarity term. Its chunk size and snippet idea are kept here.
 *
 * No electron import, so test/memory-search.test.cjs drives all of it.
 */
import { redactSecrets } from '../shared/redactSecrets';

/** What a chunk came from. Shown in results so an agent can weigh a source. */
export type ChunkKind =
  | 'memory' | 'archive' | 'handoff' | 'board' | 'card' | 'message' | 'brief' | 'decision' | 'meeting' | 'work';

export interface IndexChunk {
  /** `<file>#<n>`, unique in the index. */
  id: string;
  /** Path relative to the hive root, forward slashes. A work product outside
   *  the hive keeps its absolute path. */
  file: string;
  kind: ChunkKind;
  /** The agent folder the file lives in, when it lives in one. */
  agent?: string;
  /** Heading path, card id and title, or message subject. */
  section: string;
  /** YYYY-MM-DD, or a full ISO time when the source has one. */
  date?: string;
  /** Redacted text, capped. */
  text: string;
  /** Extra words that match but are not shown: agent display names, ids. */
  tags?: string;
}

export interface SearchHit {
  chunk: IndexChunk;
  score: number;
}

/** Characters per chunk before a section is cut in parts. kg-core's size. */
export const CHUNK_CHARS = 1200;
/** The most text one chunk keeps (a long message body is cut here). */
export const CHUNK_MAX_CHARS = 1600;

// ─── Words ───────────────────────────────────────────────────────────────────

const EN_STOP = new Set((
  'a an and are as at be but by for from has have how in is it its of on or that the their this to was were what when '
  + 'where which who whom will with you your we our us they them he she his her i me my do does did not can could would '
  + 'should about into over than then there here so if no yes any all been being had also just only some such these those '
  + 'why who\'s it\'s per via'
).split(' '));
/** Arabic function words, written in their normalised form (normalizeText). */
const AR_STOP = new Set((
  'في من علي الي عن مع هذا هذه ذلك تلك التي الذي الذين ان او ما لا لم لن كان كانت هو هي هم ثم قد كل بعد قبل عند '
  + 'و ف ب ل يا اي ايضا حتي اذا لو بين كما غير هل'
).split(' '));

const AR_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;
const ARABIC = /[؀-ۿ]/;

/** Lower case, NFKC, Arabic marks and tatweel removed, the alef, ta marbuta
 *  and ya forms folded, Arabic-Indic digits to ASCII. */
export function normalizeText(s: string): string {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(AR_MARKS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/** Light Arabic stem: the article and one joined particle in front, one
 *  common plural or pronoun ending behind. Enough to match التسويق with
 *  تسويق and المواقع with مواقع; not a morphological analyser. */
function stemArabic(t: string): string {
  if (t.length >= 5 && /^(وال|بال|كال|فال)/.test(t)) t = t.slice(3);
  else if (t.length >= 4 && t.startsWith('لل')) t = t.slice(2);
  else if (t.length >= 4 && t.startsWith('ال')) t = t.slice(2);
  if (t.length >= 5 && /(ات|ون|ين|ها|هم|يه|ان)$/.test(t)) t = t.slice(0, -2);
  return t;
}

/** Light English stem: plurals, -ing, -ed, a final e. "reviewed", "reviews"
 *  and "reviewing" all become "review"; "decide" and "decided" both "decid". */
function stemEnglish(t: string): string {
  if (/^\d+$/.test(t)) return t;
  if (t.length > 4 && t.endsWith('ies')) t = `${t.slice(0, -3)}y`;
  else if (t.length > 4 && /(x|sh|ch|ss)es$/.test(t)) t = t.slice(0, -2);
  else if (t.length > 5 && t.endsWith('ing')) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith('ed')) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us')) t = t.slice(0, -1);
  if (t.length > 4 && t.endsWith('e')) t = t.slice(0, -1);
  return t;
}

/** The search terms of a text, in order, repeats kept. */
export function tokenize(text: string): string[] {
  const words = normalizeText(text).match(/[\p{L}\p{N}]+/gu);
  if (!words) return [];
  const out: string[] = [];
  for (const w of words) {
    if (ARABIC.test(w)) {
      if (AR_STOP.has(w)) continue;
      const s = stemArabic(w);
      if (s.length >= 2) out.push(s);
    } else {
      if (w.length < 2 && !/\d/.test(w)) continue;
      if (EN_STOP.has(w)) continue;
      out.push(stemEnglish(w));
    }
  }
  return out;
}

// ─── Cutting files into chunks ───────────────────────────────────────────────

const DATE_RE = /\b(20\d\d-[01]\d-[0-3]\d)(?:[T ][0-2]\d:[0-5]\d(?::[0-5]\d(?:\.\d+)?)?Z?)?/;

/** The first date in a string, as written (date or ISO time), or undefined. */
export function dateIn(s: string): string | undefined {
  const m = DATE_RE.exec(s);
  return m ? m[0].replace(' ', 'T') : undefined;
}

function cap(s: string, n = CHUNK_MAX_CHARS): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** Cut a long body at paragraph, then line, then hard boundaries. */
function splitBody(body: string, size = CHUNK_CHARS): string[] {
  if (body.length <= size) return [body];
  const parts: string[] = [];
  let cur = '';
  const pieces = body.split(/(\n\s*\n)/);
  const flush = () => { if (cur.trim()) parts.push(cur.trim()); cur = ''; };
  for (const p of pieces) {
    if (cur.length + p.length <= size) { cur += p; continue; }
    flush();
    if (p.length <= size) { cur = p; continue; }
    for (const line of p.split('\n')) {
      if (cur.length + line.length + 1 > size) flush();
      if (line.length > size) {
        for (let i = 0; i < line.length; i += size) parts.push(line.slice(i, i + size));
      } else cur += (cur ? '\n' : '') + line;
    }
  }
  flush();
  return parts;
}

export interface ChunkBase {
  file: string;
  kind: ChunkKind;
  agent?: string;
  /** The file's own date (mtime), YYYY-MM-DD, used when a section names none. */
  fileDate?: string;
  tags?: string;
}

/** A Markdown file, one chunk per section (heading path), long sections in
 *  parts. Text before the first heading is its own section. The date is the
 *  first one in the heading, else in the body, else the file's. */
export function chunkMarkdown(text: string, base: ChunkBase): IndexChunk[] {
  const lines = redactSecrets(String(text ?? '')).split(/\r?\n/);
  const stack: string[] = [];
  const sections: Array<{ heading: string; body: string[] }> = [{ heading: '', body: [] }];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = inFence ? null : /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (m) {
      const level = m[1].length;
      stack.length = Math.min(stack.length, level - 1);
      while (stack.length < level - 1) stack.push('');
      stack.push(m[2]);
      sections.push({ heading: stack.filter(Boolean).join(' > '), body: [] });
    } else {
      sections[sections.length - 1].body.push(line);
    }
  }
  const out: IndexChunk[] = [];
  for (const s of sections) {
    const body = s.body.join('\n').trim();
    if (!body && !s.heading) continue;
    // A heading with no body under it is folded into nothing: its children carry the path.
    if (!body) continue;
    const date = dateIn(s.heading) ?? dateIn(body) ?? base.fileDate;
    const parts = splitBody(body);
    parts.forEach((p, i) => {
      out.push({
        id: `${base.file}#${out.length}`,
        file: base.file,
        kind: base.kind,
        ...(base.agent ? { agent: base.agent } : {}),
        section: (s.heading || '(top)') + (parts.length > 1 ? ` (part ${i + 1})` : ''),
        ...(date ? { date } : {}),
        text: cap(p),
        ...(base.tags ? { tags: base.tags } : {})
      });
    });
  }
  return out;
}

/** decisions.md: one chunk per `- <ISO time> | <who> | <decision>` line. */
export function chunkDecisions(text: string, base: ChunkBase): IndexChunk[] {
  const out: IndexChunk[] = [];
  for (const raw of redactSecrets(String(text ?? '')).split(/\r?\n/)) {
    const m = /^-\s+(\S+)\s*\|\s*([^|]*)\|\s*(.+)$/.exec(raw.trim());
    if (!m) continue;
    const date = dateIn(m[1]) ?? base.fileDate;
    out.push({
      id: `${base.file}#${out.length}`,
      file: base.file,
      kind: 'decision',
      section: `decision by ${m[2].trim() || 'unknown'}`,
      ...(date ? { date } : {}),
      text: cap(m[3].trim()),
      ...(base.tags ? { tags: base.tags } : {})
    });
  }
  return out;
}

/** tasks.json: one chunk per card. `names` maps agent ids to display names. */
export function chunkTasks(json: string, base: ChunkBase, names: Record<string, string> = {}): IndexChunk[] {
  let data: unknown;
  try { data = JSON.parse(json); } catch { return []; }
  const list = Array.isArray(data) ? data : (data && typeof data === 'object' && Array.isArray((data as { tasks?: unknown }).tasks)
    ? (data as { tasks: unknown[] }).tasks : []);
  const out: IndexChunk[] = [];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const c = t as Record<string, unknown>;
    const str = (k: string) => (typeof c[k] === 'string' ? (c[k] as string) : '');
    const id = str('id');
    const title = str('title');
    if (!id && !title) continue;
    const assignee = str('assignee');
    const lines = [
      title,
      str('detail'),
      [str('status') && `status: ${str('status')}`, assignee && `assignee: ${names[assignee] ?? assignee}`, str('project') && `project: ${str('project')}`]
        .filter(Boolean).join(', ')
    ].filter(Boolean);
    const date = dateIn(str('updatedAt')) ?? dateIn(str('createdAt')) ?? base.fileDate;
    out.push({
      id: `${base.file}#${id || out.length}`,
      file: base.file,
      kind: 'card',
      ...(assignee ? { agent: assignee } : {}),
      section: [id, title].filter(Boolean).join(' '),
      ...(date ? { date } : {}),
      text: cap(redactSecrets(lines.join('\n'))),
      tags: [assignee, names[assignee], base.tags].filter(Boolean).join(' ')
    });
  }
  return out;
}

/** One archived message (inbox/.done, outbox/.sent): subject and body, who
 *  wrote to whom, and when. Long bodies are cut in parts like a section. */
export function chunkMessage(json: string, base: ChunkBase, names: Record<string, string> = {}, maxBody = 6000): IndexChunk[] {
  let m: Record<string, unknown>;
  try { m = JSON.parse(json); } catch { return []; }
  if (!m || typeof m !== 'object') return [];
  const str = (k: string) => (typeof m[k] === 'string' ? (m[k] as string) : '');
  const subject = redactSecrets(str('subject')).slice(0, 300);
  const body = redactSecrets(str('body')).slice(0, maxBody);
  if (!subject && !body) return [];
  const from = str('from');
  const to = str('to');
  const who = `${names[from] ?? from} → ${names[to] ?? to}`.trim();
  const date = dateIn(str('created_at')) ?? base.fileDate;
  const parts = splitBody(body || subject);
  return parts.map((p, i) => ({
    id: `${base.file}#${i}`,
    file: base.file,
    kind: 'message' as const,
    ...(base.agent ? { agent: base.agent } : {}),
    section: `${str('act') ? `${str('act')}: ` : ''}${subject || '(no subject)'}${who !== '→' ? ` (${who})` : ''}${parts.length > 1 ? ` (part ${i + 1})` : ''}`,
    ...(date ? { date } : {}),
    text: cap(p),
    tags: [from, to, names[from], names[to], str('work'), base.tags].filter(Boolean).join(' ')
  }));
}

// ─── BM25 ────────────────────────────────────────────────────────────────────

/** `terms` are the distinct terms, kept only to take the doc out of the postings. */
interface Doc { chunk: IndexChunk; terms: string[]; len: number }

const K1 = 1.2;
const B = 0.75;

/** Okapi BM25 over chunks, updated one file at a time. The section heading
 *  and tags count twice: a heading is what a section is about. */
export class Bm25Index {
  private docs = new Map<string, Doc>();
  private byFile = new Map<string, string[]>();
  private postings = new Map<string, Map<string, number>>();
  private totalLen = 0;

  get size(): number { return this.docs.size; }
  get fileCount(): number { return this.byFile.size; }

  chunks(): IterableIterator<IndexChunk> {
    const it = this.docs.values();
    return (function* () { for (const d of it) yield d.chunk; })();
  }

  get(id: string): IndexChunk | undefined { return this.docs.get(id)?.chunk; }

  /** Replace everything indexed for `file` with `chunks`. */
  setFile(file: string, chunks: IndexChunk[]): void {
    this.removeFile(file);
    const ids: string[] = [];
    for (const c of chunks) {
      if (this.docs.has(c.id)) continue;
      const head = `${c.section} ${c.tags ?? ''}`;
      const terms = [...tokenize(c.text), ...tokenize(head), ...tokenize(head)];
      const tf = new Map<string, number>();
      for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + 1);
      this.docs.set(c.id, { chunk: c, terms: [...tf.keys()], len: terms.length });
      this.totalLen += terms.length;
      for (const [t, n] of tf) {
        let p = this.postings.get(t);
        if (!p) { p = new Map(); this.postings.set(t, p); }
        p.set(c.id, n);
      }
      ids.push(c.id);
    }
    if (ids.length) this.byFile.set(file, ids);
  }

  removeFile(file: string): void {
    const ids = this.byFile.get(file);
    if (!ids) return;
    for (const id of ids) {
      const d = this.docs.get(id);
      if (!d) continue;
      for (const t of d.terms) {
        const p = this.postings.get(t);
        if (!p) continue;
        p.delete(id);
        if (p.size === 0) this.postings.delete(t);
      }
      this.totalLen -= d.len;
      this.docs.delete(id);
    }
    this.byFile.delete(file);
  }

  files(): string[] { return [...this.byFile.keys()]; }

  /** Ranked chunks for a query. `filter` drops chunks before ranking. */
  search(query: string, limit = 10, filter?: (c: IndexChunk) => boolean): SearchHit[] {
    const terms = [...new Set(tokenize(query))];
    if (!terms.length || !this.docs.size) return [];
    const n = this.docs.size;
    const avg = this.totalLen / n || 1;
    const scores = new Map<string, number>();
    const matched = new Map<string, number>();
    for (const t of terms) {
      const p = this.postings.get(t);
      if (!p) continue;
      const idf = Math.log(1 + (n - p.size + 0.5) / (p.size + 0.5));
      for (const [id, f] of p) {
        const d = this.docs.get(id)!;
        const s = idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.len) / avg)));
        scores.set(id, (scores.get(id) ?? 0) + s);
        matched.set(id, (matched.get(id) ?? 0) + 1);
      }
    }
    let hits: SearchHit[] = [];
    for (const [id, s] of scores) {
      const d = this.docs.get(id)!;
      if (filter && !filter(d.chunk)) continue;
      hits.push({ chunk: d.chunk, score: s * (0.6 + (0.4 * (matched.get(id) ?? 0)) / terms.length) });
    }
    hits.sort((a, b) => b.score - a.score);
    // The query as written, inside the text: a strong sign. Checked on the
    // head of the list only, since it normalises the whole text.
    const qNorm = normalizeText(query).trim();
    if (qNorm.length >= 6 && terms.length >= 2) {
      hits = hits.slice(0, Math.max(limit * 4, 100));
      for (const h of hits) if (normalizeText(h.chunk.text).includes(qNorm)) h.score *= 1.3;
    }
    hits.sort((a, b) => b.score - a.score || (b.chunk.date ?? '').localeCompare(a.chunk.date ?? ''));
    return hits.slice(0, limit);
  }
}

// ─── Vectors and fusion ──────────────────────────────────────────────────────

/** Unit length copy, so a dot product is the cosine. */
export function unit(v: ArrayLike<number>): Float32Array {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const k = s > 0 ? 1 / Math.sqrt(s) : 0;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] * k;
  return out;
}

export function dot(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

/** Fuse ranked lists by score: each list min-max scaled to 0..1, then a
 *  weighted sum. Chosen over reciprocal rank fusion, which buries a passage
 *  only one list found (the paraphrase BM25 cannot see, which is the reason
 *  to have vectors at all) under any passage both lists rank in the middle. */
export function fuseScores(lists: Array<Array<{ id: string; score: number }>>, weights: number[] = []): Array<{ id: string; score: number }> {
  const acc = new Map<string, number>();
  lists.forEach((list, i) => {
    if (!list.length) return;
    const w = weights[i] ?? 1;
    let lo = Infinity;
    let hi = -Infinity;
    for (const x of list) { lo = Math.min(lo, x.score); hi = Math.max(hi, x.score); }
    for (const x of list) {
      const v = hi > lo ? (x.score - lo) / (hi - lo) : 1;
      acc.set(x.id, (acc.get(x.id) ?? 0) + w * v);
    }
  });
  return [...acc].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}

// ─── Results ─────────────────────────────────────────────────────────────────

/** A window of the text around the first query word it contains. */
export function snippetOf(text: string, query: string, radius = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const lower = normalizeText(flat);
  let at = -1;
  const words = normalizeText(query).match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const w of words.sort((a, b) => b.length - a.length)) {
    if (w.length < 3) continue;
    // Search a stem-sized prefix so "reviewed" finds "review".
    const probe = w.length > 5 ? w.slice(0, w.length - 2) : w;
    at = lower.indexOf(probe);
    if (at >= 0) break;
  }
  // normalizeText drops marks, so positions can drift a little on Arabic; good enough for a window.
  if (at < 0 || flat.length <= radius * 2) return flat.length > radius * 2 ? `${flat.slice(0, radius * 2)}…` : flat;
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + radius);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}
