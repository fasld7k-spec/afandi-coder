/** Pure helpers and constants of the hive (split out of main/hive.ts). */
import { existsSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { AGENT_IGNORE_LINES, mergeIgnoreLines } from '../../shared/hiveRepo';
import { noteFailure } from '../../core/failureLog';

export const HOP_CAP = 12;
/** F27. A row this fresh is a start under way, not an agent with no session. */
export const NO_SESSION_GRACE_MS = 60_000;

/** tasks.json is read in full at least this often, whatever its identity says: the safety net for a change
 *  its identity missed (a coarse clock, a copy that kept the times). */
export const TASKS_REREAD_MS = 3 * 60_000;

/** Frozen all the way down: the ledger's parse is every reader's until the file changes (HiveManager.tasks). */
export function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) freezeDeep(v);
  }
  return value;
}

/** Filesystem- and sort-safe timestamp, e.g. 2026-05-30T14-03-11-123Z. */
export function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

export function shortRand(): string {
  return randomBytes(3).toString('hex');
}

/** A message id becomes an inbox filename (`<id>.json`), so it may only be a
 *  plain name: letters, digits, dot, dash and underscore, never starting with
 *  a dot (so never `.` or `..`) and never holding a separator (public #566). */
export const SAFE_MESSAGE_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;
export function isSafeMessageId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_MESSAGE_ID.test(id);
}

/** Non-memory files `mempalace mine` must not ingest (Claude Code hooks config,
 *  cursor, raw inbox/outbox JSON). `mempalace mine` honors .gitignore, so we drop
 *  one in each agent dir; written on birth here and refreshed by the mine loop.
 *
 *  `.codex/` is here for a second reason as well, and it is the load-bearing one:
 *  a Codex worker's CODEX_HOME lives INSIDE its agent dir (see installCodexHooks —
 *  Codex can only be given hooks through a config.toml in its own home, so it
 *  cannot share the user's ~/.codex). Codex then fills that folder with full
 *  session transcripts, an 80MB+ logs sqlite and a plugin cache, and the hive's
 *  git repo was faithfully versioning every revision of all of it. Twenty Codex
 *  agents took the hive's .git to 7.5GB, at which point git's own auto-gc tried to
 *  repack it and took 22GB of RAM doing so — the machine swapped, the app stopped
 *  responding. None of it was ever wanted in history: it is Codex's private
 *  scratch state, and it stays on disk (so resume still works) either way. */
/** Proxy-bridge sidecar bind attempts per spawn, and the pause before each retry. */
export const PROXY_BIND_ATTEMPTS = 3;
export const PROXY_BIND_BACKOFF_MS = [250, 750];

/** Idempotently ensure `<agentDir>/.gitignore` excludes the non-memory files.
 *  Append-only: writes only the missing lines, leaving any existing entries.
 *  The list lives in shared/hiveRepo.ts beside the hive root's, because the
 *  untrack pass reads whatever these files say rather than a path list. */
export function ensureMineIgnore(agentDir: string): void {
  const path = join(agentDir, '.gitignore');
  let existing = '';
  try { if (existsSync(path)) existing = readFileSync(path, 'utf8'); } catch { return; }
  const merged = mergeIgnoreLines(existing, AGENT_IGNORE_LINES);
  if (merged === null) return;
  try { writeFileSync(path, merged, 'utf8'); } catch (e) { noteFailure('helpers.ensureMineIgnore', e); /* best-effort */ }
}

/**
 * Repair only literal CR/LF characters that occur inside JSON strings.
 *
 * Agents normally publish outbox messages through JSON.stringify, but a manual
 * shell write can put real line-break bytes in a multi-line body. JSON rejects
 * those bytes inside a string even though the intended value is unambiguous.
 * Keep this lexical and deliberately narrow: JSON.parse remains the acceptance
 * gate, and every other malformed shape is left for quarantine.
 */
export function repairLiteralLineBreaksInJsonStrings(raw: string): { text: string; changed: boolean } {
  let text = '';
  let inString = false;
  let escaped = false;
  let changed = false;

  for (const ch of raw) {
    if (!inString) {
      text += ch;
      if (ch === '"') inString = true;
      continue;
    }

    if (escaped) {
      text += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      text += ch;
      escaped = true;
      continue;
    }

    if (ch === '"') {
      text += ch;
      inString = false;
      continue;
    }

    if (ch === '\n') {
      text += '\\n';
      changed = true;
      continue;
    }

    if (ch === '\r') {
      text += '\\r';
      changed = true;
      continue;
    }

    text += ch;
  }

  return { text, changed };
}

/**
 * Double the lone backslashes inside JSON strings: a backslash that does not
 * start a valid JSON escape (`\" \\ \/ \b \f \n \r \t \uXXXX`). The common
 * cause is a hand-written Windows path, `"D:\sayed afandy"`, which JSON
 * rejects; the intended value is the path with its backslashes kept. Valid
 * escapes are left alone, and JSON.parse stays the acceptance gate.
 */
export function repairLoneBackslashesInJsonStrings(raw: string): { text: string; changed: boolean } {
  let text = '';
  let inString = false;
  let changed = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (!inString) {
      text += ch;
      if (ch === '"') inString = true;
      continue;
    }
    if (ch === '"') { text += ch; inString = false; continue; }
    if (ch !== '\\') { text += ch; continue; }
    const next = raw[i + 1];
    const validEscape = next !== undefined && ('"\\/bfnrt'.includes(next)
      || (next === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))));
    if (validEscape) { text += ch + next; i++; continue; }
    text += '\\\\';
    changed = true;
  }
  return { text, changed };
}

/**
 * True when the lone backslash repair would guess. A hand-written Windows path
 * can hold a backslash that happens to form a valid letter escape:
 * `"D:\site\new"` repairs `\s` but `\n` silently becomes a line break and the
 * wrong path is delivered. So a file is ambiguous when a string holding a lone
 * backslash also holds a letter escape (`\b \f \n \r \t \uXXXX`), or a letter
 * escape follows a drive letter (`C:\temp`). Such a file is quarantined and its
 * sender told, never repaired. Lexical, like the repairs; literal line-break
 * bytes are not escapes, so it reads the agent's raw draft.
 */
export function ambiguousBackslashesInJsonStrings(raw: string): boolean {
  let inString = false;
  let lone = false;
  let letterEscape = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"') { inString = true; lone = false; letterEscape = false; }
      continue;
    }
    if (ch === '"') {
      if (lone && letterEscape) return true;
      inString = false;
      continue;
    }
    if (ch !== '\\') continue;
    const next = raw[i + 1];
    const isLetterEscape = next !== undefined && ('bfnrt'.includes(next)
      || (next === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))));
    if (isLetterEscape) {
      if (i >= 2 && raw[i - 1] === ':' && /[A-Za-z]/.test(raw[i - 2])) return true;
      letterEscape = true;
      i++;
      continue;
    }
    if (next !== undefined && '"\\/'.includes(next)) { i++; continue; }
    lone = true;
  }
  return inString && lone && letterEscape;
}

/** The person's Grok config, read and never written. Missing is normal. */
export function readGrokConfigToml(): string | null {
  try { return readFileSync(join(process.env.GROK_HOME || join(homedir(), '.grok'), 'config.toml'), 'utf8'); } catch { return null; }
}

/** The name of the per user shim bundle: a short hash over every file in it
 *  (name and text), so two app versions whose shim or launcher text differ get
 *  two bundles side by side and an older floor is never handed a newer shim.
 *  Pure, so a test can predict the directory from the texts on disk. */
/** Plan F, gate of #190 W4: a path the Windows hook wrapper can carry. A .cmd
 *  file is read in the console's code page, not UTF-8, so a letter outside plain
 *  ASCII can come out as another path and the hook fails with nothing said.
 *  Such a path gets no wrapper: the quoted line and the notice instead. `%` is
 *  allowed, because hookWrapperBody doubles it. */
export function hookWrapperSafe(p: string): boolean {
  return /^[\x20-\x7e]+$/.test(p);
}

/** The wrapper's one line: both paths quoted, `%` doubled (cmd would otherwise
 *  expand `D:\100% done` as a variable), the hook's own arguments passed on. */
export function hookWrapperBody(launcher: string, script: string): string {
  const q = (p: string) => `"${p.replace(/%/g, '%%')}"`;
  return `@${q(launcher)} ${q(script)} %*\r\n`;
}

/** The two paths a wrapper runs, or null for a file of any other shape. */
export function hookWrapperTargets(body: string): [string, string] | null {
  const m = body.match(/^@"([^"]*)" "([^"]*)" %\*\r?\n?$/);
  return m ? [m[1].replace(/%%/g, '%'), m[2].replace(/%%/g, '%')] : null;
}

export function shimBundleHash(files: Record<string, string>): string {
  const h = createHash('sha256');
  for (const name of Object.keys(files).sort()) h.update(name).update('\0').update(files[name]).update('\0');
  return h.digest('hex').slice(0, 16);
}

/** Keep the crash directory bounded (public #458). One file per abnormal exit
 *  is fine until the failure being diagnosed is a crash loop: a provider that
 *  dies at startup and is relaunched writes a file per attempt. Filenames start
 *  with an ISO stamp, so a plain sort is chronological. Best effort: a
 *  diagnostic that breaks teardown is worse than a few extra files. */
export const MAX_CRASH_LOGS = 50;

export function pruneCrashLogs(dir: string): void {
  try {
    const logs = readdirSync(dir).filter((f) => f.endsWith('.log')).sort();
    for (const stale of logs.slice(0, Math.max(0, logs.length - MAX_CRASH_LOGS))) {
      try { unlinkSync(join(dir, stale)); } catch { /* already gone, or not ours */ }
    }
  } catch { /* an unreadable directory is not worth failing an exit path over */ }
}

export interface VoiceMessagesOptions { agentId?: string; id?: string; limit?: number; includeArchived?: boolean }

/** How long a background mailbox scan works before it gives the app a turn.
 *  By time, not by file count: 200 files took about 53 ms on a busy Mac. */
export const MAIL_SLICE_MS = 8;

/** Run steps to their end in one go: the synchronous doors. */
export function runToEnd<T>(steps: Generator<void, T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Run the same steps in slices of MAIL_SLICE_MS, with the app given a turn
 *  between them. `stats` takes the slice count and the longest slice. */
export async function runInSlices<T>(steps: Generator<void, T>, stats?: { slices: number; longestMs: number }): Promise<T> {
  let slices = 1;
  let longest = 0;
  let started = performance.now();
  const close = (): void => {
    longest = Math.max(longest, performance.now() - started);
    if (stats) { stats.slices = slices; stats.longestMs = longest; }
  };
  for (;;) {
    const r = steps.next();
    if (r.done) { close(); return r.value; }
    if (performance.now() - started < MAIL_SLICE_MS) continue;
    close();
    await new Promise<void>((resolve) => setImmediate(resolve));
    slices++;
    started = performance.now();
  }
}


/** God's roster asks the host for new usage limits at most this often (the snapshot is in memory; no engine is asked). */
export const LIMITS_ROSTER_MAX_AGE_MS = 20_000;

/** An ISO time for a value that reads as one, else null. Only strings: a
 *  number or an object in created_at is not a time an agent meant. */
export function isoTimeOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
