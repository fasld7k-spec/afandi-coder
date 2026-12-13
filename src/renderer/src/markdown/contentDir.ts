/**
 * Reading direction from the text itself, for the chat pane (MarkdownPreview
 * `dir="content"`). Pure: no DOM, no React, so the tests load it directly.
 *
 * WHY NOT `dir="auto"`. `auto` takes the FIRST strong letter, so an Arabic
 * sentence that opens with a product name ("Claude Code يعمل الآن…") was laid
 * out left to right, and an English reply in an Arabic UI inherited RTL. Here a
 * block's direction is the script that DOMINATES it: Arabic letters against
 * Latin letters, counted after dropping what is not prose (code, links, URLs,
 * paths and file names, digits).
 *
 *  - Each prose block (p, li, h1-h6, dt, dd, figcaption, summary) gets an
 *    explicit `dir` from its OWN text (a nested list or table is left to itself).
 *  - A list (ul/ol), a blockquote and a table get the majority of everything in
 *    them: on a table that also orders the columns; its cells follow the table.
 *  - A block that is unclear (few letters, or a close mix) takes the whole
 *    message's direction, and only when that is unclear too falls back to `auto`.
 *  - Code (`pre`, `code`, `kbd`, `samp`) is never stamped: the renderer pins it LTR.
 */
import type { Element, ElementContent, Root } from 'hast';

export type TextDir = 'rtl' | 'ltr';
export interface ScriptCounts { arabic: number; latin: number }

const ARABIC_LETTER = /(?=\p{L})\p{Script=Arabic}/gu;
const LATIN_LETTER = /(?=\p{L})\p{Script=Latin}/gu;
/** URLs, e-mail addresses, anything with a slash (paths), and file names. */
const NOT_PROSE = [
  /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi,
  /\S+@\S+\.\S+/g,
  /\S*[/\\]\S*/g,
  /[\w-]+(?:\.[\w-]+)*\.[A-Za-z][A-Za-z0-9]{0,5}\b/g
];

/** A block is RTL from this (weighted) share of Arabic letters, LTR at or below LTR_AT; between is unclear. */
export const RTL_AT = 0.4;
export const LTR_AT = 0.2;
/** The whole message leans RTL from this share (it is the tie-break, so it always decides). */
export const MESSAGE_RTL_AT = 0.3;
/** Fewer letters than this decide nothing. */
export const MIN_LETTERS = 2;
/**
 * An Arabic letter counts this much against a Latin one. Arabic writes no short
 * vowels, so the same words take fewer letters: "شغّل npm install ثم build" is an
 * Arabic sentence with 5 Arabic and 15 Latin letters.
 */
export const ARABIC_WEIGHT = 1.3;

/** The weighted share of Arabic letters, or null when there are too few letters to say. */
export function arabicShare(c: ScriptCounts): number | null {
  if (c.arabic + c.latin < MIN_LETTERS) return null;
  const a = c.arabic * ARABIC_WEIGHT;
  return a / (a + c.latin);
}

const ZERO: ScriptCounts = { arabic: 0, latin: 0 };
const add = (a: ScriptCounts, b: ScriptCounts): ScriptCounts => ({ arabic: a.arabic + b.arabic, latin: a.latin + b.latin });

/** Arabic and Latin letters in plain text, URLs, paths, file names and digits left out. */
export function countScripts(text: string): ScriptCounts {
  if (!text) return ZERO;
  let s = text;
  for (const re of NOT_PROSE) s = s.replace(re, ' ');
  return { arabic: s.match(ARABIC_LETTER)?.length ?? 0, latin: s.match(LATIN_LETTER)?.length ?? 0 };
}

/** A block's direction from its counts: a clear majority, or null when unclear. */
export function blockDir(c: ScriptCounts): TextDir | null {
  const r = arabicShare(c);
  if (r === null) return null;
  if (r >= RTL_AT) return 'rtl';
  if (r <= LTR_AT) return 'ltr';
  return null;
}

/** The whole message's direction: always decided when there are letters. */
export function overallDir(c: ScriptCounts): TextDir | null {
  const r = arabicShare(c);
  if (r === null) return null;
  return r >= MESSAGE_RTL_AT ? 'rtl' : 'ltr';
}

/** Markdown with the parts that are not prose taken out: fenced and inline code, link and image targets, raw tags. */
export function proseOf(markdown: string): string {
  return markdown
    // A fence runs to its closing fence, or to the end of an unclosed message.
    .replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\1\2[^\n]*|(?![\s\S]))/gm, ' ')
    .replace(/`+[^`\n]*`+/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    // A link's words are not the sentence's (rehypeContentDir skips `a` the same way).
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<[^>\n]+>/g, ' ');
}

/** A message's direction from its markdown source, for the bubble around it; null when it has no letters. */
export function messageDir(markdown: string): TextDir | null {
  return overallDir(countScripts(proseOf(markdown)));
}

/** Never counted, never stamped: code keeps its own order, a link's words are not the sentence's. */
const SKIP = new Set(['pre', 'code', 'kbd', 'samp', 'a', 'script', 'style']);
/** Prose blocks: direction from their own text. */
const PROSE = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dt', 'dd', 'figcaption', 'summary']);
/** Containers: direction from everything in them; their text is not their parent's "own" text. */
const CONTAINER = new Set(['ul', 'ol', 'blockquote', 'table', 'details']);

function walk(node: Root | Element, fallback: TextDir | 'auto', stamp: boolean): ScriptCounts {
  let full = ZERO;
  let own = ZERO;
  for (const child of node.children as (ElementContent | Root['children'][number])[]) {
    if (child.type === 'text') {
      const c = countScripts(child.value);
      full = add(full, c);
      own = add(own, c);
    } else if (child.type === 'element') {
      if (SKIP.has(child.tagName)) continue;
      const c = walk(child, fallback, stamp);
      full = add(full, c);
      if (!CONTAINER.has(child.tagName)) own = add(own, c);
    }
  }
  if (stamp && node.type === 'element') {
    const tag = node.tagName;
    const counts = PROSE.has(tag) ? own : CONTAINER.has(tag) ? full : null;
    if (counts) node.properties = { ...node.properties, dir: blockDir(counts) ?? fallback };
  }
  return full;
}

/** Stamp `dir` on a hast tree as described above. Returns the message's direction. */
export function stampContentDir(tree: Root): TextDir | null {
  const msg = overallDir(walk(tree, 'auto', false));
  walk(tree, msg ?? 'auto', true);
  return msg;
}

/** The rehype plugin. */
export function rehypeContentDir() {
  return (tree: Root): void => { stampContentDir(tree); };
}
