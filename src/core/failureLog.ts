/**
 * FAILURES WRITTEN DOWN (plan 2026-12-09, part 1.3).
 *
 * Many catches in the hive and core swallow an error on purpose: a lifecycle
 * handler, a hook reply or a spawn must go on. Where that error lost or
 * damaged state (a registry write, a ledger append, a lock that stays), the
 * swallow left no trace at all. `noteFailure(where, err)` writes one short
 * line to `<userData>/logs/main-errors.log` and nothing else: the caller's
 * catch still swallows, exactly as before.
 *
 * - One line: ISO time, where, message, code. No stack; under 300 chars.
 * - At most once a minute per `where`; the lines held back are counted and
 *   named on the next one ("(+N more)").
 * - Past 1 MB the file becomes `main-errors.log.1` (one old copy kept).
 * - Before the host registered its paths (src/core/paths.ts) it does nothing.
 * - It never throws.
 */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { officePaths } from './paths';

export const FAILURE_LOG_FILE = 'main-errors.log';
export const FAILURE_LOG_MAX_BYTES = 1024 * 1024;
export const FAILURE_EVERY_MS = 60_000;
/** A line is shorter than this (the newline not counted). */
export const FAILURE_LINE_MAX = 300;

const WHERE_MAX = 80;

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

function messageOf(err: unknown): string {
  try {
    if (err instanceof Error) return err.message || err.name || 'Error';
    if (typeof err === 'string') return err;
    if (err === undefined) return 'undefined';
    return String(err);
  } catch {
    return 'unprintable error';
  }
}

function codeOf(err: unknown): string | null {
  try {
    if (!err || typeof err !== 'object') return null;
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code) return oneLine(code).slice(0, 40);
    if (typeof code === 'number' && Number.isFinite(code)) return String(code);
    return null;
  } catch {
    return null;
  }
}

/** The line for one failure (no newline). `suppressed` is how many of the
 *  same `where` were held back since the last line. Pure. */
export function failureLine(at: number | Date, where: string, err: unknown, suppressed = 0): string {
  let iso: string;
  try { iso = new Date(at).toISOString(); } catch { iso = 'unknown-time'; }
  const w = oneLine(where).slice(0, WHERE_MAX) || '?';
  const code = codeOf(err);
  const tail = (code ? ` [${code}]` : '') + (suppressed > 0 ? ` (+${suppressed} more)` : '');
  const head = `${iso} ${w}: `;
  const room = FAILURE_LINE_MAX - 1 - head.length - tail.length;
  let msg = oneLine(messageOf(err)) || '(no message)';
  if (msg.length > room) msg = room > 1 ? `${msg.slice(0, room - 1)}…` : '';
  return head + msg + tail;
}

/** Per `where`: when a line was last written, and how many were held back since. */
export interface FailureRate { last: number; suppressed: number }

/** Whether a failure at `now` is written, how many held back lines it names,
 *  and the state to keep. Pure. */
export function rateDecision(state: FailureRate | undefined, now: number, everyMs = FAILURE_EVERY_MS): { write: boolean; suppressed: number; next: FailureRate } {
  if (!state || now - state.last >= everyMs || now < state.last) {
    return { write: true, suppressed: state?.suppressed ?? 0, next: { last: now, suppressed: 0 } };
  }
  return { write: false, suppressed: 0, next: { last: state.last, suppressed: state.suppressed + 1 } };
}

/** Whether a log of `size` bytes (null: no file) is moved aside before the next line. Pure. */
export function shouldRotate(size: number | null, maxBytes = FAILURE_LOG_MAX_BYTES): boolean {
  return typeof size === 'number' && size > maxBytes;
}

/** Append `line` to `<userData>/logs/main-errors.log`, moving a file past the
 *  cap to `.1` first (an older `.1` is replaced). Never throws. */
export function writeFailureLine(userData: string, line: string, maxBytes = FAILURE_LOG_MAX_BYTES): void {
  try {
    const dir = join(userData, 'logs');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, FAILURE_LOG_FILE);
    let size: number | null = null;
    try { size = statSync(file).size; } catch { size = null; }
    if (shouldRotate(size, maxBytes)) {
      try {
        rmSync(`${file}.1`, { force: true });
        renameSync(file, `${file}.1`);
      } catch { /* not moved: the line still goes in below */ }
    }
    appendFileSync(file, `${line}\n`, 'utf8');
  } catch { /* writing a failure down never fails anything */ }
}

const rates = new Map<string, FailureRate>();

/** Forget the per `where` limits (tests). */
export function resetFailureRates(): void {
  rates.clear();
}

/** Write down a failure the caller swallows. See the head. */
export function noteFailure(where: string, err: unknown): void {
  try {
    let userData: string;
    try { userData = officePaths().userData(); } catch { return; }
    if (!userData) return;
    const now = Date.now();
    const d = rateDecision(rates.get(where), now);
    rates.set(where, d.next);
    if (!d.write) return;
    writeFailureLine(userData, failureLine(now, where, err, d.suppressed));
  } catch { /* never throws */ }
}
