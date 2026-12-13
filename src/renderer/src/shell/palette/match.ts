/**
 * THE PALETTE'S MATCHER (Mission Control, blueprint 3.10).
 *
 * Pure: no React, no store, no window, so test/palette-match.test.cjs loads it
 * through load-ts. Three jobs:
 *
 *   normalize   Arabic-aware folding of what is typed and what is searched:
 *               tashkeel and tatweel dropped, أ إ آ ٱ -> ا, ة -> ه, ى -> ي,
 *               Arabic-Indic and Persian digits -> 0-9, NFKC (presentation
 *               forms, full-width Latin), lower case, runs of space -> one.
 *               `normalizeWithMap` also says where each folded character came
 *               from, so a row can mark the match in the text it shows.
 *   score       a contiguous hit beats a scattered one; inside each, a hit at
 *               the start of a word (or after the Arabic article ال) and near
 *               the start of the text ranks higher. A query of several words
 *               needs every word to match.
 *   parseQuery  the prefixes: '>' commands, '@' agents, '#' projects, 't:'
 *               tasks, ',' (or the Arabic '،') settings.
 */

export type PaletteScope = 'all' | 'commands' | 'agents' | 'projects' | 'tasks' | 'settings';

export interface ParsedQuery {
  scope: PaletteScope;
  /** What is left after the prefix, trimmed. */
  text: string;
}

/** Read the scope prefix off what was typed. */
export function parseQuery(raw: string): ParsedQuery {
  const s = (typeof raw === 'string' ? raw : '').replace(/^\s+/, '');
  const first = s.charAt(0);
  if (first === '>') return { scope: 'commands', text: s.slice(1).trim() };
  if (first === '@') return { scope: 'agents', text: s.slice(1).trim() };
  if (first === '#') return { scope: 'projects', text: s.slice(1).trim() };
  if (first === ',' || first === '\u060C') return { scope: 'settings', text: s.slice(1).trim() };
  if (/^t:/i.test(s)) return { scope: 'tasks', text: s.slice(2).trim() };
  return { scope: 'all', text: s.trim() };
}

/* ---- normalize --------------------------------------------------------------- */

const TATWEEL = 0x0640;

/** Harakat, Quranic marks and the superscript alef: dropped. */
function isTashkeel(cp: number): boolean {
  return (cp >= 0x064b && cp <= 0x065f)
    || cp === 0x0670
    || (cp >= 0x06d6 && cp <= 0x06dc)
    || (cp >= 0x06df && cp <= 0x06e8)
    || (cp >= 0x06ea && cp <= 0x06ed)
    || (cp >= 0x0610 && cp <= 0x061a);
}

/** One folded character (already NFKC and lower case) to what is compared. */
function foldChar(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp === TATWEEL || isTashkeel(cp)) return '';
  switch (cp) {
    case 0x0623: case 0x0625: case 0x0622: case 0x0671: return '\u0627'; // أ إ آ ٱ -> ا
    case 0x0629: return '\u0647'; // ة -> ه
    case 0x0649: return '\u064A'; // ى -> ي
    default: break;
  }
  if (cp >= 0x0660 && cp <= 0x0669) return String(cp - 0x0660); // ٠-٩
  if (cp >= 0x06f0 && cp <= 0x06f9) return String(cp - 0x06f0); // ۰-۹
  if (/\s/.test(ch)) return ' ';
  return ch;
}

export interface Normalized {
  text: string;
  /** For each UTF-16 unit of `text`, the index in the source it came from. */
  map: number[];
  /** For each UTF-16 unit of `text`, where its source character ends. */
  ends: number[];
}

/** Fold `s` and keep, for every folded unit, where it started in `s`. */
export function normalizeWithMap(s: string): Normalized {
  const src = typeof s === 'string' ? s : '';
  let text = '';
  const map: number[] = [];
  const ends: number[] = [];
  let i = 0;
  for (const cp of src) {
    const at = i;
    i += cp.length;
    let piece = '';
    // NFKC first: a presentation form becomes its letters (and marks, dropped below).
    for (const ch of cp.normalize('NFKC').toLowerCase()) piece += foldChar(ch);
    for (const unit of piece) {
      if (unit === ' ' && (text.length === 0 || text.endsWith(' '))) continue;
      text += unit;
      for (let k = 0; k < unit.length; k++) { map.push(at); ends.push(i); }
    }
  }
  while (text.endsWith(' ')) { text = text.slice(0, -1); map.pop(); ends.pop(); }
  return { text, map, ends };
}

export function normalize(s: string): string {
  return normalizeWithMap(s).text;
}

/* ---- score ------------------------------------------------------------------- */

const SEPARATORS = new Set([' ', '-', '_', '/', '\\', '.', ':', ',', '(', ')', '[', ']', '·', '>', '#', '@', '\u060C']);

/** Where a word starts in folded text: its first unit, after a separator, and
 *  right after a leading Arabic article (ال), so «لغه» starts a word in «اللغه». */
function wordStarts(s: string): boolean[] {
  const out = new Array<boolean>(s.length).fill(false);
  for (let i = 0; i < s.length; i++) {
    const prev = i === 0 ? '' : s.charAt(i - 1);
    if (i === 0 || SEPARATORS.has(prev)) { out[i] = true; continue; }
    // ال at the start of a word: the letter after it starts a word too.
    if (i >= 2 && s.charAt(i - 2) === '\u0627' && s.charAt(i - 1) === '\u0644' && (i === 2 || SEPARATORS.has(s.charAt(i - 3)))) out[i] = true;
  }
  return out;
}

interface TermHit { score: number; pos: number[] }

/** A contiguous hit always ranks above a scattered one. */
const SUBSTRING_BASE = 200;
/** How many first-letter places a scattered match tries before settling. */
const MAX_STARTS = 40;

function matchTerm(term: string, s: string, starts: boolean[]): TermHit | null {
  if (!term) return { score: 0, pos: [] };
  if (term.length > s.length) return null;
  let best: TermHit | null = null;
  // Contiguous.
  for (let idx = s.indexOf(term); idx !== -1; idx = s.indexOf(term, idx + 1)) {
    const score = SUBSTRING_BASE + term.length * 4 + (starts[idx] ? 40 : 0) + (idx === 0 ? 20 : 0)
      + (idx === 0 && term.length === s.length ? 30 : 0) - Math.min(idx, 60) * 0.25;
    if (!best || score > best.score) {
      const pos: number[] = [];
      for (let k = 0; k < term.length; k++) pos.push(idx + k);
      best = { score, pos };
    }
  }
  if (best) return best;
  // Scattered: every letter in order, preferring a run, then a word start.
  // Each first-letter place is walked twice: taking the nearest letter each
  // time (always finds a match when there is one), and reaching ahead for a
  // word start (reads better, may run out of text).
  let scattered: TermHit | null = null;
  let tried = 0;
  for (let i = s.indexOf(term.charAt(0)); i !== -1 && tried < MAX_STARTS; i = s.indexOf(term.charAt(0), i + 1)) {
    tried++;
    for (const reach of [false, true]) {
      const hit = walk(term, s, starts, i, reach);
      if (hit && (!scattered || hit.score > scattered.score)) scattered = hit;
    }
  }
  return scattered;
}

function walk(term: string, s: string, starts: boolean[], i: number, reach: boolean): TermHit | null {
  const pos = [i];
  let score = starts[i] ? 20 : 0;
  let prev = i;
  for (let k = 1; k < term.length; k++) {
    const c = term.charAt(k);
    const near = s.indexOf(c, prev + 1);
    if (near === -1) return null;
    let j = near;
    if (reach && near !== prev + 1 && !starts[near]) {
      for (let q = s.indexOf(c, near + 1); q !== -1; q = s.indexOf(c, q + 1)) {
        if (starts[q]) { j = q; break; }
      }
    }
    if (j === prev + 1) score += 15;
    else score += (starts[j] ? 12 : 0) - Math.min(j - prev - 1, 10);
    pos.push(j);
    prev = j;
  }
  // Too scattered to mean anything.
  if (prev - i + 1 > term.length * 6 + 6) return null;
  score += term.length * 2 - Math.min(i, 60) * 0.1;
  return { score: Math.min(score, SUBSTRING_BASE - 1), pos };
}

export interface MatchResult {
  score: number;
  /** [start, end) ranges in the ORIGINAL target string, merged, for marking. */
  ranges: Array<[number, number]>;
}

/** Score `target` against `query` (both raw; both are folded here). Null: no
 *  match. An empty query matches everything with score 0. */
export function matchText(query: string, target: string): MatchResult | null {
  const q = normalize(query);
  if (!q) return { score: 0, ranges: [] };
  const t = normalizeWithMap(target);
  if (!t.text) return null;
  const starts = wordStarts(t.text);
  let score = 0;
  let pos: number[] = [];
  for (const term of q.split(' ')) {
    const h = matchTerm(term, t.text, starts);
    if (!h) return null;
    score += h.score;
    pos.push(...h.pos);
  }
  // A phrase that appears as typed beats the same words found apart.
  if (q.includes(' ')) {
    const whole = matchTerm(q, t.text, starts);
    if (whole && whole.score >= SUBSTRING_BASE) { score += 100; pos = whole.pos; }
  }
  return { score, ranges: toRanges(pos, t) };
}

/** Folded positions back to merged ranges of the original string. */
function toRanges(pos: number[], t: Normalized): Array<[number, number]> {
  const sorted = [...new Set(pos)].sort((x, y) => x - y);
  const out: Array<[number, number]> = [];
  let prevP = -2;
  for (const p of sorted) {
    const start = t.map[p];
    const end = t.ends[p];
    if (start === undefined || end === undefined) continue;
    const last = out[out.length - 1];
    // Next to the last one in the folded text: one range, so a dropped mark
    // between two marked letters is marked with them.
    if (last && (p === prevP + 1 || start <= last[1])) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
    prevP = p;
  }
  return out;
}

/** Score an item by its label (full weight) and its other words (a share of
 *  it). Ranges are only for the label. */
export function matchItem(query: string, label: string, extra: readonly string[] = []): MatchResult | null {
  const main = matchText(query, label);
  let best: MatchResult | null = main;
  for (const word of extra) {
    if (!word) continue;
    const m = matchText(query, word);
    if (!m) continue;
    const score = m.score * 0.7;
    if (!best || score > best.score) best = { score, ranges: main ? main.ranges : [] };
  }
  return best;
}

/** Rank `items`, best first; ties keep their order. Items that do not match are left out. */
export function rankItems<T>(
  items: readonly T[],
  query: string,
  fields: (item: T) => { label: string; extra?: readonly string[] },
  limit = Infinity
): Array<{ item: T; score: number; ranges: Array<[number, number]> }> {
  const out: Array<{ item: T; score: number; ranges: Array<[number, number]>; at: number }> = [];
  items.forEach((item, at) => {
    const f = fields(item);
    const m = matchItem(query, f.label, f.extra ?? []);
    if (m) out.push({ item, score: m.score, ranges: m.ranges, at });
  });
  out.sort((a, b) => b.score - a.score || a.at - b.at);
  return out.slice(0, limit).map(({ item, score, ranges }) => ({ item, score, ranges }));
}
