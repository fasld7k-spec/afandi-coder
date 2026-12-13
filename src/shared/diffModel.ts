/**
 * Unified diff, read and undone in plain code (the Changes pane, the Rewind list).
 *
 * The app shows git's own `diff-tree -p` output; no diff library is in package.json, so this
 * reads it into files and hunks, and undoes ONE hunk in a file's current text (Revert on a hunk).
 * Pure: no node, no DOM, so the renderer and main both use it.
 */

export type DiffLineKind = 'ctx' | 'add' | 'del';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** git's "\ No newline at end of file" followed this line. */
  noEol?: true;
}

export interface DiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** The text after the second @@, often the function the hunk is in. */
  section: string;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  /** Set when the file was renamed or the old side has another name. */
  oldPath?: string;
  status: 'added' | 'deleted' | 'modified';
  binary: boolean;
  hunks: DiffHunk[];
}

const HUNK_HEAD = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** A path as git prints it in a `---`/`+++` line: `a/x`, `b/x`, `/dev/null`, or a quoted C string. */
function headerPath(raw: string): string | null {
  let s = raw.replace(/\t.*$/, '');
  if (s === '/dev/null') return null;
  if (s.startsWith('"') && s.endsWith('"')) s = unquoteC(s.slice(1, -1));
  return s.replace(/^[ab]\//, '');
}

/** git's C quoting (core.quotePath): \t \n \" \\ and octal bytes, decoded as UTF-8. */
export function unquoteC(s: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') {
      const code = s.charCodeAt(i);
      if (code < 0x80) bytes.push(code);
      else for (const b of new TextEncoder().encode(c)) bytes.push(b);
      continue;
    }
    const n = s[++i];
    if (n >= '0' && n <= '7') { bytes.push(parseInt(s.slice(i, i + 3), 8)); i += 2; continue; }
    const map: Record<string, number> = { t: 9, n: 10, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
    bytes.push(map[n] ?? n.charCodeAt(0));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Read git's unified diff (several files) into files and hunks. Unknown lines are skipped. */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (?:"?a\/)(.*?)"? (?:"?b\/)(.*?)"?$/.exec(line);
      const p = m ? (line.includes('"') ? unquoteC(m[2]) : m[2]) : '';
      file = { path: p, status: 'modified', binary: false, hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const mark = line[0];
      if (mark === ' ' || mark === '+' || mark === '-' || line === '') {
        const kind: DiffLineKind = mark === '+' ? 'add' : mark === '-' ? 'del' : 'ctx';
        hunk.lines.push({ kind, text: line.slice(1) });
        if (kind !== 'add') oldLeft--;
        if (kind !== 'del') newLeft--;
        continue;
      }
    }
    if (line.startsWith('\\')) {
      const last = hunk?.lines[hunk.lines.length - 1];
      if (last) last.noEol = true;
      continue;
    }
    const h = HUNK_HEAD.exec(line);
    if (h) {
      hunk = {
        oldStart: Number(h[1]), oldCount: h[2] === undefined ? 1 : Number(h[2]),
        newStart: Number(h[3]), newCount: h[4] === undefined ? 1 : Number(h[4]),
        section: h[5] ?? '', lines: []
      };
      oldLeft = hunk.oldCount;
      newLeft = hunk.newCount;
      file.hunks.push(hunk);
      continue;
    }
    if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true;
    else if (line.startsWith('--- ')) {
      const p = headerPath(line.slice(4));
      if (p === null) file.status = 'added';
      else if (p !== file.path) file.oldPath = p;
    } else if (line.startsWith('+++ ')) {
      const p = headerPath(line.slice(4));
      if (p === null) file.status = 'deleted';
      else file.path = p;
    }
  }
  return files;
}

/** A stable key for a hunk's content (FNV-1a, 52 bits, hex): what "Accept" remembers. */
export function hunkKey(path: string, hunk: DiffHunk): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const feed = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
    }
  };
  feed(path);
  feed('\0');
  for (const l of hunk.lines) feed(`${l.kind}:${l.text}${l.noEol ? '\\' : ''}\n`);
  return h1.toString(16).padStart(8, '0') + (h2 & 0xfffff).toString(16).padStart(5, '0');
}

interface TextLine { text: string; noEol: boolean }

function splitText(content: string): TextLine[] {
  if (content === '') return [];
  const parts = content.split('\n');
  const endsWithNewline = parts[parts.length - 1] === '';
  if (endsWithNewline) parts.pop();
  return parts.map((text, i) => ({ text, noEol: !endsWithNewline && i === parts.length - 1 }));
}

function joinText(lines: TextLine[]): string {
  return lines.map((l) => l.text + (l.noEol ? '' : '\n')).join('');
}

/**
 * The file's text with ONE hunk undone: the hunk's new side, found in `content` (where the hunk
 * says first, else the nearest place it matches exactly), replaced by its old side. Null when the
 * new side is not in the file any more (the file changed after the diff was read).
 */
export function revertHunk(content: string, hunk: DiffHunk): string | null {
  const lines = splitText(content);
  const side = (keep: DiffLineKind): TextLine[] => hunk.lines
    .filter((l) => l.kind === 'ctx' || l.kind === keep)
    .map((l) => ({ text: l.text, noEol: !!l.noEol }));
  const newSide = side('add');
  const oldSide = side('del');
  const matchesAt = (at: number): boolean => {
    if (at < 0 || at + newSide.length > lines.length) return false;
    for (let i = 0; i < newSide.length; i++) {
      const a = lines[at + i];
      const b = newSide[i];
      if (a.text !== b.text) return false;
      // The end of the file must agree too: a hunk that ends at a last line without a newline.
      if (b.noEol !== a.noEol && (b.noEol || at + i === lines.length - 1)) return false;
    }
    return true;
  };
  // A side with no lines (a hunk that only adds or only removes, with no context) sits AFTER line `start`.
  const first = newSide.length === 0 ? hunk.newStart : hunk.newStart - 1;
  let at = -1;
  if (matchesAt(first)) at = first;
  else if (newSide.length > 0) {
    for (let d = 1; d <= lines.length && at < 0; d++) {
      if (matchesAt(first - d)) at = first - d;
      else if (matchesAt(first + d)) at = first + d;
    }
  }
  if (at < 0 || at > lines.length) return null;
  const out = [...lines.slice(0, at), ...oldSide, ...lines.slice(at + newSide.length)];
  // Only the very last line may lack a newline; one before it that says so came from a side that ended there.
  for (let i = 0; i < out.length - 1; i++) if (out[i].noEol) out[i] = { ...out[i], noEol: false };
  return joinText(out);
}

/** Added and removed line counts of a file. */
export function fileStats(file: DiffFile): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const h of file.hunks) for (const l of h.lines) {
    if (l.kind === 'add') added++;
    else if (l.kind === 'del') removed++;
  }
  return { added, removed };
}
