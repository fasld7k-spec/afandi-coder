/**
 * ARABIC IN THE TERMINAL. xterm.js draws one character per cell, left to
 * right, and never joins letters: Arabic came out as separate letters in
 * reverse order ("ا ب ح ر م" for «مرحبا»). This turns each run of Arabic
 * into what the eye expects before it reaches the terminal:
 *
 *   - every letter becomes its joined form (Arabic Presentation Forms-B:
 *     isolated, final, initial, medial) from the letters on either side;
 *   - the run's letters are laid out right to left (reversed cell order),
 *     while digits and Latin words inside it keep their own order.
 *
 * One character in, one character out, and the run keeps its place: no cell
 * counts change, so a TUI's cursor moves still land where it meant them to.
 * Lam-alef is NOT merged into its ligature for the same reason.
 *
 * Escape sequences (colours, cursor moves, OSC titles) pass through untouched
 * and end a run. `toLogicalArabic` undoes the change, for code that reads the
 * terminal's text back (the screen reader for voice, the input-box check).
 */

// [isolated, final, initial, medial]; a letter with only two forms joins to the
// letter before it and never to the one after.
const FORMS: Record<number, number[]> = {
  0x0621: [0xfe80],
  0x0622: [0xfe81, 0xfe82], 0x0623: [0xfe83, 0xfe84], 0x0624: [0xfe85, 0xfe86],
  0x0625: [0xfe87, 0xfe88], 0x0626: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c],
  0x0627: [0xfe8d, 0xfe8e], 0x0628: [0xfe8f, 0xfe90, 0xfe91, 0xfe92],
  0x0629: [0xfe93, 0xfe94], 0x062a: [0xfe95, 0xfe96, 0xfe97, 0xfe98],
  0x062b: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c], 0x062c: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0],
  0x062d: [0xfea1, 0xfea2, 0xfea3, 0xfea4], 0x062e: [0xfea5, 0xfea6, 0xfea7, 0xfea8],
  0x062f: [0xfea9, 0xfeaa], 0x0630: [0xfeab, 0xfeac], 0x0631: [0xfead, 0xfeae],
  0x0632: [0xfeaf, 0xfeb0], 0x0633: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4],
  0x0634: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], 0x0635: [0xfeb9, 0xfeba, 0xfebb, 0xfebc],
  0x0636: [0xfebd, 0xfebe, 0xfebf, 0xfec0], 0x0637: [0xfec1, 0xfec2, 0xfec3, 0xfec4],
  0x0638: [0xfec5, 0xfec6, 0xfec7, 0xfec8], 0x0639: [0xfec9, 0xfeca, 0xfecb, 0xfecc],
  0x063a: [0xfecd, 0xfece, 0xfecf, 0xfed0],
  0x0641: [0xfed1, 0xfed2, 0xfed3, 0xfed4], 0x0642: [0xfed5, 0xfed6, 0xfed7, 0xfed8],
  0x0643: [0xfed9, 0xfeda, 0xfedb, 0xfedc], 0x0644: [0xfedd, 0xfede, 0xfedf, 0xfee0],
  0x0645: [0xfee1, 0xfee2, 0xfee3, 0xfee4], 0x0646: [0xfee5, 0xfee6, 0xfee7, 0xfee8],
  0x0647: [0xfee9, 0xfeea, 0xfeeb, 0xfeec], 0x0648: [0xfeed, 0xfeee],
  0x0649: [0xfeef, 0xfef0], 0x064a: [0xfef1, 0xfef2, 0xfef3, 0xfef4],
  // Persian / Urdu letters that Arabic text borrows
  0x067e: [0xfb56, 0xfb57, 0xfb58, 0xfb59], 0x0686: [0xfb7a, 0xfb7b, 0xfb7c, 0xfb7d],
  0x0698: [0xfb8a, 0xfb8b], 0x06a9: [0xfb8e, 0xfb8f, 0xfb90, 0xfb91],
  0x06af: [0xfb92, 0xfb93, 0xfb94, 0xfb95], 0x06cc: [0xfbfc, 0xfbfd, 0xfbfe, 0xfbff]
};
const TATWEEL = 0x0640;

/** Presentation form back to its letter. */
const BASE = new Map<number, number>();
for (const [base, forms] of Object.entries(FORMS)) for (const f of forms) BASE.set(f, Number(base));

const isMark = (c: number): boolean =>
  (c >= 0x064b && c <= 0x065f) || c === 0x0670 || (c >= 0x06d6 && c <= 0x06ed);
/** A character that makes a run right to left. */
const isRtl = (c: number): boolean =>
  (c >= 0x0600 && c <= 0x06ff && !(c >= 0x0660 && c <= 0x0669) && !(c >= 0x06f0 && c <= 0x06f9))
  || (c >= 0x0750 && c <= 0x077f) || (c >= 0xfb50 && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfefc);
/** Kept in their own left-to-right order inside a run: digits, Latin words. */
const isLtrWord = (c: number): boolean =>
  (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)
  || (c >= 0x0660 && c <= 0x0669) || (c >= 0x06f0 && c <= 0x06f9) || c === 0x5f;
/** May sit between two Arabic words without ending the run. */
const isNeutral = (c: number): boolean => c === 0x20 || /[.,:;!?'"()[\]{}«»\-–—…/%،؛؟]/.test(String.fromCharCode(c));
/** Drawn with the Arabic word it follows, on its left. */
const TRAILING = [')', ']', '}', '»', '!', '?', '.', ',', ':', ';', '؟', '،', '؛', '…'];
const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '«': '»', '»': '«' };
/** Trailing punctuation as the terminal shows it: brackets come out mirrored. */
const isTrailingShown = (ch: string): boolean => TRAILING.includes(MIRROR[ch] ?? ch);

function shape(chars: string[]): string[] {
  const out = chars.slice();
  // The letter that decides joining is the nearest one, skipping marks.
  const letterAt = (i: number, step: number): number => {
    for (let j = i + step; j >= 0 && j < chars.length; j += step) {
      const c = chars[j].codePointAt(0)!;
      if (isMark(c)) continue;
      return c;
    }
    return -1;
  };
  const joinsAfter = (c: number): boolean => c === TATWEEL || (FORMS[c]?.length ?? 0) === 4;
  const joinsBefore = (c: number): boolean => c === TATWEEL || (FORMS[c]?.length ?? 0) >= 2;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i].codePointAt(0)!;
    const forms = FORMS[c];
    if (!forms) continue;
    const prev = letterAt(i, -1);
    const next = letterAt(i, 1);
    const fromPrev = prev >= 0 && joinsAfter(prev) && forms.length >= 2;
    const toNext = next >= 0 && joinsBefore(next) && forms.length === 4;
    const form = fromPrev && toNext ? forms[3] : toNext ? forms[2] : fromPrev ? forms[1] : forms[0];
    out[i] = String.fromCodePoint(form);
  }
  return out;
}

function unshape(chars: string[]): string[] {
  return chars.map((ch) => {
    const b = BASE.get(ch.codePointAt(0)!);
    return b ? String.fromCodePoint(b) : ch;
  });
}

/** A run's display order, as indices into it: groups (a letter with its
 *  marks, a number, a Latin word) swap places; inside a group the order stays. */
function displayOrder(chars: string[]): number[] {
  const groups: number[][] = [];
  for (let i = 0; i < chars.length; ) {
    const c = chars[i].codePointAt(0)!;
    const g = [i++];
    if (isLtrWord(c)) {
      while (i < chars.length) {
        const d = chars[i].codePointAt(0)!;
        // 3.5, 1,000 and file_name stay one word
        const joiner = (d === 0x2e || d === 0x2c) && i + 1 < chars.length && isLtrWord(chars[i + 1].codePointAt(0)!);
        if (!isLtrWord(d) && !joiner) break;
        g.push(i++);
      }
    } else {
      while (i < chars.length && isMark(chars[i].codePointAt(0)!)) g.push(i++);
    }
    groups.push(g);
  }
  return groups.reverse().flat();
}

/** A lone bracket drawn in a right-to-left run faces the other way. */
function mirrored(chars: string[], i: number): string {
  const ch = chars[i];
  const lone = !(i + 1 < chars.length && isMark(chars[i + 1].codePointAt(0)!));
  return lone ? MIRROR[ch] ?? ch : ch;
}

/** Reverse a run into display order. */
function reverseRun(chars: string[]): string[] {
  return displayOrder(chars).map((i) => mirrored(chars, i));
}

/** Opening brackets, and the closer each one pairs with. */
const OPENER_OF: Record<string, string> = { '(': ')', '[': ']', '{': '}', '«': '»' };

/** Split plain text (no escapes) into runs and fix each one. */
function fixText(text: string, toVisual: boolean): string {
  const chars = Array.from(text);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    const c = chars[i].codePointAt(0)!;
    if (!isRtl(c)) { out += chars[i++]; continue; }
    // A run: Arabic plus what sits between Arabic (spaces, numbers, Latin),
    // ending at the last Arabic letter or mark.
    let end = i + 1;
    let lastRtl = i;
    while (end < chars.length) {
      const d = chars[end].codePointAt(0)!;
      if (isRtl(d) || isMark(d)) lastRtl = end;
      else if (!isNeutral(d) && !isLtrWord(d)) break;
      end++;
    }
    // Punctuation right after the run ("مرحبا!", "(لسه)") belongs to it: in a
    // right-to-left sentence it is drawn on the left. On the way back it is
    // found just before the run, so the two directions stay each other's undo.
    let start = i;
    if (toVisual) {
      const runEnd = lastRtl;
      while (lastRtl + 1 < chars.length && TRAILING.includes(chars[lastRtl + 1])) lastRtl++;
      // "(لسه)": the opener before the run goes with it, so the pair is drawn round it.
      const opener = start > 0 ? chars[start - 1] : '';
      if (OPENER_OF[opener] && chars.slice(runEnd + 1, lastRtl + 1).includes(OPENER_OF[opener]) && out.endsWith(opener)) {
        out = out.slice(0, -opener.length);
        start--;
      }
    } else {
      let lead = 0;
      while (start - lead - 1 >= 0 && isTrailingShown(chars[start - lead - 1]) && out.endsWith(chars[start - lead - 1])) {
        out = out.slice(0, -chars[start - lead - 1].length);
        lead++;
      }
      // The pair's other half, drawn on the run's right: "(ﻪﺴﻟ)" reads back as "(لسه)".
      const next = lastRtl + 1 < chars.length ? chars[lastRtl + 1] : '';
      if (next && chars.slice(start - lead, start).some((x) => OPENER_OF[x] && MIRROR[x] === next)) lastRtl++;
      start -= lead;
    }
    let run = chars.slice(start, lastRtl + 1);
    if (toVisual) run = reverseRun(shape(run));
    else run = unshape(reverseRun(run));
    out += run.join('');
    i = lastRtl + 1;
  }
  return out;
}

// CSI, OSC (ended by BEL or ST), DCS/SOS/PM/APC strings, and two-byte escapes.
const ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|[@-Z\\-_]|[0-9=<>a-~]|[ -/][@-~]?)/g;
const HAS_ARABIC = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-ﻼ]/;
const SGR = /^\x1b\[([0-9;:]*)m$/;
const CUF = /^\x1b\[(\d*)C$/;
/** An escape cut off at the end of a chunk: a lone ESC, a CSI with no final byte yet, or an
 *  OSC/DCS/SOS/PM/APC string with no terminator yet (an ESC at its end may be starting ST). */
const OPEN_ESCAPE = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[PX^_][^\x1b]*\x1b?)?$/;
/** A whole escape a run never crosses and a held line may start after: one that moves the
 *  cursor or wipes (any CSI but colour and cursor-forward; ESC 7 8 c D E H M). Strings (OSC,
 *  DCS…) are never a place to cut. */
const CUT_ESCAPE = /^\x1b(?:\[[0-?]*[ -/]*[@-BD-Z\\^_`a-ln-~]|[78cDEHM])$/;
/** An opening bracket at the very end (colours after it allowed): it pairs with Arabic that may
 *  come in the next chunk, so it waits for it. */
const OPENER_TAIL = /[([{«](?:\x1b\[[0-9;:]*m)*$/;
/** A cursor-forward this short is a word gap and becomes spaces inside a run. */
const CUF_AS_SPACES = 8;
/** Never hold more than this; a longer unfinished line is drawn as it is. */
const HOLD_MAX = 4096;

type Tok = { k: 'ch'; s: string } | { k: 'cuf'; n: number; s: string } | { k: 'sgr'; s: string } | { k: 'esc'; s: string };

/**
 * The colours and attributes in force, resolved (not a history of sequences), so they can be
 * put back with one short sequence however long the program has been running.
 */
class SgrState {
  fg = '';
  bg = '';
  ul = '';
  /** '' | '4' | '21' (double) | a colon form such as '4:3' (curly). */
  und = '';
  flags = new Set<string>();

  clone(): SgrState {
    const c = new SgrState();
    c.fg = this.fg; c.bg = this.bg; c.ul = this.ul; c.und = this.und; c.flags = new Set(this.flags);
    return c;
  }

  reset(): void { this.fg = ''; this.bg = ''; this.ul = ''; this.und = ''; this.flags.clear(); }

  /** Apply one SGR sequence (ESC [ params m). */
  apply(params: string): void {
    const ps = params.split(';');
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      if (p.includes(':')) {
        // Colon form keeps its sub-parameters in one field: 38:2::r:g:b, 4:3 (curly underline).
        const head = p.split(':')[0];
        if (head === '38') this.fg = p; else if (head === '48') this.bg = p; else if (head === '58') this.ul = p;
        else if (head === '4') this.und = p === '4:0' ? '' : p;
        continue;
      }
      const n = p === '' ? 0 : Number(p);
      if (n === 38 || n === 48 || n === 58) {
        // 38;5;n or 38;2;r;g;b
        const mode = ps[i + 1];
        const take = mode === '5' ? 2 : mode === '2' ? 4 : 0;
        const val = ps.slice(i, i + 1 + take).join(';');
        i += take;
        if (n === 38) this.fg = val; else if (n === 48) this.bg = val; else this.ul = val;
        continue;
      }
      if (n === 0) this.reset();
      else if (n === 4 || n === 21) this.und = String(n);
      else if ((n >= 1 && n <= 9) || n === 51 || n === 52 || n === 53) this.flags.add(String(n));
      else if (n === 22) { this.flags.delete('1'); this.flags.delete('2'); }
      else if (n === 23) this.flags.delete('3');
      else if (n === 24) this.und = '';
      else if (n === 25) { this.flags.delete('5'); this.flags.delete('6'); }
      else if (n === 27) this.flags.delete('7');
      else if (n === 28) this.flags.delete('8');
      else if (n === 29) this.flags.delete('9');
      else if (n === 54) { this.flags.delete('51'); this.flags.delete('52'); }
      else if (n === 55) this.flags.delete('53');
      else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) this.fg = String(n);
      else if (n === 39) this.fg = '';
      else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) this.bg = String(n);
      else if (n === 49) this.bg = '';
      else if (n === 59) this.ul = '';
    }
  }

  /** The state for cells a cursor move skipped: nothing that would paint them. */
  blankGap(): SgrState {
    const c = this.clone();
    c.bg = ''; c.und = ''; c.ul = '';
    for (const f of ['7', '9', '53']) c.flags.delete(f);
    return c;
  }

  /** One sequence that sets exactly this state from any state. */
  emit(): string {
    const parts = ['0', ...this.flags];
    if (this.und) parts.push(this.und);
    if (this.fg) parts.push(this.fg);
    if (this.bg) parts.push(this.bg);
    if (this.ul) parts.push(this.ul);
    // Colon forms must stand alone in their own sequence.
    const plain = parts.filter((x) => !x.includes(':'));
    const colon = parts.filter((x) => x.includes(':'));
    return `\x1b[${plain.join(';')}m` + colon.map((x) => `\x1b[${x}m`).join('');
  }
}

/**
 * Pty output to what the terminal should draw, for one terminal's stream.
 *
 * A TUI rarely writes a sentence as plain text. Claude Code moves the cursor one
 * cell (ESC[1C) where a space goes and switches colour for a bold word, so a run
 * of Arabic carries on across cursor-forward and colour escapes: the moves become
 * spaces (the same cells) and each letter keeps its own colour after the run is
 * reversed. The colours in force are tracked across writes so they can be put
 * back after the run.
 *
 * A line still arriving (Arabic after the last line end or cursor move) is held
 * for the next chunk, up to HOLD_MAX; the caller draws it after a short wait from
 * when holding began (terminalPool.ts writeArabic). An escape cut off at the end
 * of a chunk is always held, so a colour split across two reads is still seen.
 */
export class ArabicStream {
  private sgr = new SgrState();
  /**
   * The program already lays Arabic out right to left (Claude Code does: it
   * writes «جاهز. الأرضية…» as «…ةيضرألا .زهاج»), so only the letters are joined;
   * reversing again would put the words back in reading order, backwards. The
   * caller sets it per terminal before each write.
   */
  preordered = false;
  /**
   * Arabic mode (the browser lays each row out and joins the letters) with a
   * program that reverses Arabic itself: put its runs back in reading order,
   * letters unjoined, so the browser does the rest once. Wins over `preordered`.
   */
  toReading = false;
  /** The held line: text after the last safe cut, with Arabic in it. */
  private pending = '';
  /** An escape cut off at the end of the last chunk; never written until it is whole. */
  private openEsc = '';

  /** Split off an unfinished escape at the end of `data` and keep it for the next chunk. */
  private takeOpen(data: string): string {
    const open = OPEN_ESCAPE.exec(data);
    if (open && data.length - open.index <= HOLD_MAX) {
      this.openEsc = data.slice(open.index);
      return data.slice(0, open.index);
    }
    this.openEsc = '';
    return data;
  }

  /** Where text after it may be held: just past the last line end or cutting escape,
   *  found between escapes only, so a line end inside an OSC string never counts. */
  private lastCut(data: string): number {
    let cut = 0;
    let last = 0;
    const lineEnd = (from: number, to: number) => {
      const seg = data.slice(from, to);
      const at = Math.max(seg.lastIndexOf('\n'), seg.lastIndexOf('\r'));
      if (at >= 0) cut = from + at + 1;
    };
    ESCAPE.lastIndex = 0;
    for (let m = ESCAPE.exec(data); m; m = ESCAPE.exec(data)) {
      lineEnd(last, m.index);
      last = m.index + m[0].length;
      if (CUT_ESCAPE.test(m[0])) cut = last;
    }
    lineEnd(last, data.length);
    return cut;
  }

  /** Convert what can be drawn now; keep an unfinished Arabic line back. */
  push(chunk: string): string {
    let data = this.takeOpen(this.pending + this.openEsc + chunk);
    this.pending = '';
    if (HAS_ARABIC.test(data)) {
      const cut = this.lastCut(data);
      const tail = data.slice(cut);
      if (tail && tail.length <= HOLD_MAX && HAS_ARABIC.test(tail)) {
        this.pending = tail;
        data = data.slice(0, cut);
      }
    }
    if (!this.pending) {
      const opener = OPENER_TAIL.exec(data);
      if (opener) { this.pending = data.slice(opener.index); data = data.slice(0, opener.index); }
    }
    if (!HAS_ARABIC.test(data)) { this.track(data); return data; }
    return this.convert(data);
  }

  /** Is a line held back? (An unfinished escape alone is not: it waits for its rest.) */
  get holding(): boolean { return this.pending.length > 0; }

  /** Convert and return the held line; an unfinished escape stays for the next chunk. */
  flush(): string {
    const data = this.pending;
    this.pending = '';
    return data ? this.convert(data) : '';
  }

  /** Bytes the caller writes as they came (Arabic mode): keep following their colours. */
  passThrough(chunk: string): string {
    const data = this.takeOpen(this.pending + this.openEsc + chunk);
    this.pending = '';
    this.track(data);
    return data;
  }

  /** The process that began an escape is gone (the app writes its own line next): drop it. */
  dropOpenEscape(): void { this.openEsc = ''; }

  /** The terminal was reset: forget held text and colours. */
  reset(): void { this.pending = ''; this.openEsc = ''; this.sgr.reset(); }

  private applyEscape(seq: string): void {
    if (seq === '\x1bc') { this.sgr.reset(); return; }
    const m = SGR.exec(seq);
    if (m) this.sgr.apply(m[1]);
  }

  /** Follow the colours in text that needs no change. */
  private track(data: string): void {
    if (!data.includes('\x1b')) return;
    ESCAPE.lastIndex = 0;
    for (let m = ESCAPE.exec(data); m; m = ESCAPE.exec(data)) this.applyEscape(m[0]);
  }

  private convert(data: string): string {
    if (!data) return '';
    if (!HAS_ARABIC.test(data)) { this.track(data); return data; }
    // Tokens: a character, a cursor-forward (n cells), a colour, any other escape.
    const toks: Tok[] = [];
    const text = (t: string) => { for (const ch of Array.from(t)) toks.push({ k: 'ch', s: ch }); };
    let last = 0;
    ESCAPE.lastIndex = 0;
    for (let m = ESCAPE.exec(data); m; m = ESCAPE.exec(data)) {
      text(data.slice(last, m.index));
      const e = m[0];
      const cuf = CUF.exec(e);
      const n = cuf ? Math.max(1, Number(cuf[1] || '1')) : 0;
      // A word gap (Claude Code writes ESC[1C for a space) is spaces; a long jump ends the run.
      if (cuf && n <= CUF_AS_SPACES) toks.push({ k: 'cuf', n, s: e });
      else if (SGR.test(e)) toks.push({ k: 'sgr', s: e });
      else toks.push({ k: 'esc', s: e });
      last = m.index + e.length;
    }
    text(data.slice(last));

    let out = '';
    let i = 0;
    while (i < toks.length) {
      const t = toks[i];
      if (t.k !== 'ch' || !isRtl(t.s.codePointAt(0)!)) {
        if (t.k === 'sgr' || t.k === 'esc') this.applyEscape(t.s);
        out += t.s;
        i++;
        continue;
      }
      if (this.preordered && !this.toReading) {
        // The program laid the line out right to left already: join the letters
        // only. The letter before one in reading order is the one on its right.
        let end = i;
        while (end < toks.length && toks[end].k === 'ch' && (isRtl(toks[end].s.codePointAt(0)!) || isMark(toks[end].s.codePointAt(0)!))) end++;
        const word = toks.slice(i, end).map((x) => x.s).reverse();
        out += shape(word).reverse().join('');
        i = end;
        continue;
      }
      // A run: Arabic plus what sits between Arabic (spaces, cursor-forward,
      // colours, numbers, Latin), ending at the last Arabic letter or mark.
      let end = i + 1;
      let lastRtl = i;
      while (end < toks.length) {
        const d = toks[end];
        if (d.k === 'esc') break;
        if (d.k === 'ch') {
          const c = d.s.codePointAt(0)!;
          if (isRtl(c) || isMark(c)) lastRtl = end;
          else if (!isNeutral(c) && !isLtrWord(c)) break;
        }
        end++;
      }
      // Punctuation right after the run ("مرحبا!", "(لسه)") is drawn on its left.
      const runEnd = lastRtl;
      let start = i;
      if (this.toReading) {
        // Undoing a program's own right-to-left layout: its sentence-end
        // punctuation sits just before the run ("…ةمهملا." reads "المهمة."), and a
        // bracket pair round the run is the other way out.
        while (start > 0) {
          const b = toks[start - 1];
          if (b.k !== 'ch' || !isTrailingShown(b.s) || !out.endsWith(b.s)) break;
          out = out.slice(0, -b.s.length);
          start--;
        }
        const next = lastRtl + 1 < toks.length ? toks[lastRtl + 1] : null;
        if (next?.k === 'ch' && toks.slice(start, i).some((x) => x.k === 'ch' && OPENER_OF[x.s] && MIRROR[x.s] === next.s)) lastRtl++;
      } else {
        while (lastRtl + 1 < toks.length) {
          const n = toks[lastRtl + 1];
          if (n.k !== 'ch' || !TRAILING.includes(n.s)) break;
          lastRtl++;
        }
        // "(لسه)": the opener just before the run goes with it, so the pair is drawn round it.
        const before = i > 0 ? toks[i - 1] : null;
        if (before?.k === 'ch' && OPENER_OF[before.s] && out.endsWith(before.s)
          && toks.slice(runEnd + 1, lastRtl + 1).some((x) => x.k === 'ch' && x.s === OPENER_OF[before.s])) {
          out = out.slice(0, -before.s.length);
          start = i - 1;
        }
      }
      // The run's cells, each with the colour state it was written in.
      const chars: string[] = [];
      const level: number[] = [];
      const states: SgrState[] = [this.sgr.clone()];
      for (let j = start; j <= lastRtl; j++) {
        const d = toks[j];
        if (d.k === 'sgr') {
          const next = states[states.length - 1].clone();
          next.apply(SGR.exec(d.s)![1]);
          states.push(next);
        } else if (d.k === 'cuf') {
          // A cursor move paints nothing: its spaces carry no underline, background,
          // reverse or strike line, and the letters after it get their style back.
          const cur = states[states.length - 1];
          states.push(cur.blankGap());
          for (let n = 0; n < d.n; n++) { chars.push(' '); level.push(states.length - 1); }
          states.push(cur);
        } else if (d.k === 'ch') {
          chars.push(d.s); level.push(states.length - 1);
        }
      }
      // Back to reading order the letters stay plain: the browser joins them.
      const shaped = this.toReading ? chars : shape(chars);
      // Style codes only where the look really changes (a gap in a plain sentence needs none).
      const looks = states.map((st) => st.emit());
      const styled = looks.some((x) => x !== looks[0]);
      let cur = looks[0];
      for (const idx of displayOrder(chars)) {
        const look = looks[level[idx]];
        if (styled && look !== cur) { out += look; cur = look; }
        out += mirrored(shaped, idx);
      }
      const endState = states[states.length - 1];
      if (styled && cur !== looks[looks.length - 1]) out += looks[looks.length - 1];
      this.sgr = endState;
      i = lastRtl + 1;
    }
    return out;
  }
}

/** Read-back: a line (or text) with no held state, either direction. */
function convertPlain(data: string, toVisual: boolean): string {
  if (!HAS_ARABIC.test(data)) return data;
  let out = '';
  let last = 0;
  ESCAPE.lastIndex = 0;
  for (let m = ESCAPE.exec(data); m; m = ESCAPE.exec(data)) {
    out += fixText(data.slice(last, m.index), toVisual) + m[0];
    last = m.index + m[0].length;
  }
  return out + fixText(data.slice(last), toVisual);
}

/** Pty output → what the terminal should draw (one piece, nothing held). */
export function toVisualArabic(data: string): string {
  const st = new ArabicStream();
  return st.push(data) + st.flush();
}

/** Joined letter forms: what toVisualArabic draws, and what typed text never holds. */
const PRESENTATION = /[ﭐ-﷿ﹰ-ﻼ]/;

/** A line read back from the terminal → the text as written. A line with no joined
 *  forms was written as it came (Arabic mode draws it so) and is returned as is. */
export function toLogicalArabic(line: string): string {
  return PRESENTATION.test(line) ? convertPlain(line, false) : line;
}
