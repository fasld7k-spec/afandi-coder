/**
 * The chat view's log on disk: `<userData>/chat/<agentId>.jsonl`, one
 * ChatEntry (shared/chatLog.ts) per line, append only.
 *
 * - Past CHAT_LOG_CAP lines the live file becomes `<agentId>.jsonl.1` (an
 *   older `.1` is replaced) and starts over. Pages read the old copy then the
 *   live file, at most CHAT_LOG_CAP entries, so history does not drop at the turn.
 * - A broken line (a crash mid-write, a hand edit) is skipped.
 * - The line count and the newest CACHE_SIZE entries of a seat are kept in
 *   memory after its first read: `latest` and the newest page touch no disk.
 * - Last-read times live in `<dir>/read.json` ({ agentId: at }).
 * - Agent ids are file names: only `[A-Za-z0-9_.-]`, never `.` or `..`;
 *   anything else is refused (no file outside the folder).
 * - No folder (the host has none yet): every call is a no-op or empty.
 * - Nothing here throws; failures go to noteFailure.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noteFailure } from '../core/failureLog';
import { CHAT_LOG_CAP, type ChatEntry } from '../shared/chatLog';

/** How many of a seat's newest entries are held in memory; also the default page. */
const CACHE_SIZE = 200;
const READ_FILE = 'read.json';
const SAFE_ID = /^[A-Za-z0-9_.-]+$/;

/** A seat id that can be a file name here: `[A-Za-z0-9_.-]`, never `.` or `..`. */
export const safeAgentId = (id: unknown): id is string =>
  typeof id === 'string' && SAFE_ID.test(id) && id !== '.' && id !== '..';

/** What is known of a seat's log after its first read. */
interface Seat {
  /** Lines in the live file. */
  lines: number;
  /** The newest entries, oldest first, at most CACHE_SIZE. */
  cache: ChatEntry[];
  /** The `at` of the newest entry on disk older than cache[0]; null when there is none. */
  olderAt: number | null;
  /** The live file's last line has no newline (a write cut short). */
  cutShort: boolean;
}

export interface ChatPage { entries: ChatEntry[]; atStart: boolean }

/** A file's text; '' when there is none, null when it could not be read. */
function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as { code?: unknown }).code === 'ENOENT') return '';
    noteFailure('chat.read', e);
    return null;
  }
}

function parseEntry(line: string): ChatEntry | null {
  try {
    const v = JSON.parse(line) as Record<string, unknown> | null;
    if (v && typeof v === 'object' && !Array.isArray(v)
      && typeof v.kind === 'string' && typeof v.id === 'string' && Number.isFinite(v.at)) {
      return v as unknown as ChatEntry;
    }
  } catch { /* a broken line is skipped */ }
  return null;
}

function entriesOf(text: string): ChatEntry[] {
  const out: ChatEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const e = parseEntry(line);
    if (e) out.push(e);
  }
  return out;
}

const pageLimit = (n: unknown): number =>
  typeof n === 'number' && Number.isInteger(n) && n > 0 ? Math.min(n, CHAT_LOG_CAP) : CACHE_SIZE;

/**
 * Where the page of the newest `limit` entries of `list` starts. A run of equal
 * `at` is never split (the next page asks for `at < before`, which would skip
 * the rest of the run): the start moves back to the run's first entry, so a
 * page may hold a few more than `limit`.
 */
function pageStart(list: readonly ChatEntry[], limit: number): number {
  let start = Math.max(0, list.length - limit);
  while (start > 0 && list[start - 1].at === list[start].at) start--;
  return start;
}

function pageOf(list: readonly ChatEntry[], limit: number): ChatPage {
  const start = pageStart(list, limit);
  return { entries: list.slice(start), atStart: start === 0 };
}

export class ChatLogStore {
  /** By live file path, so a new folder starts fresh. */
  private readonly seats = new Map<string, Seat>();
  private read: { dir: string; times: Map<string, number> } | null = null;

  /** `dir`: `<userData>/chat`, or null while there is none. */
  constructor(private readonly dir: () => string | null) {}

  private where(agentId: string): { dir: string; file: string } | null {
    if (!safeAgentId(agentId)) return null;
    const dir = this.dir();
    return dir ? { dir, file: join(dir, `${agentId}.jsonl`) } : null;
  }

  /** The seat's entries on disk, oldest first: the old copy then the live file, at most CHAT_LOG_CAP. */
  private onDisk(file: string, live?: string): ChatEntry[] {
    const old = readText(`${file}.1`) ?? '';
    return [...entriesOf(old), ...entriesOf(live ?? readText(file) ?? '')].slice(-CHAT_LOG_CAP);
  }

  private seat(file: string): Seat {
    const known = this.seats.get(file);
    if (known) return known;
    const live = readText(file);
    const all = this.onDisk(file, live ?? '');
    const seat: Seat = {
      lines: (live ?? '').split('\n').filter((l) => l.trim()).length,
      cache: all.slice(-CACHE_SIZE),
      olderAt: all.length > CACHE_SIZE ? all[all.length - CACHE_SIZE - 1].at : null,
      cutShort: !!live && !live.endsWith('\n')
    };
    // A file that could not be read is read again next time.
    if (live !== null) this.seats.set(file, seat);
    return seat;
  }

  /** Add one entry to the end of a seat's log. Never throws. */
  append(agentId: string, entry: ChatEntry): void {
    try {
      const at = this.where(agentId);
      if (!at) return;
      const seat = this.seat(at.file);
      const line = JSON.stringify(entry);
      mkdirSync(at.dir, { recursive: true });
      if (seat.lines >= CHAT_LOG_CAP) {
        try {
          // The rename replaces an older `.1` (Windows and POSIX alike): no moment with no old copy on disk.
          renameSync(at.file, `${at.file}.1`);
          seat.lines = 0;
          seat.cutShort = false;
        } catch (e) { noteFailure('chat.rotate', e); /* not moved: the entry still goes in below */ }
      }
      appendFileSync(at.file, `${seat.cutShort ? '\n' : ''}${line}\n`, 'utf8');
      seat.cutShort = false;
      seat.lines++;
      // The cached copy is what a reader of the file gets back.
      seat.cache.push(JSON.parse(line) as ChatEntry);
      if (seat.cache.length > CACHE_SIZE) {
        seat.olderAt = seat.cache.shift()!.at;
      }
    } catch (e) {
      noteFailure('chat.append', e);
    }
  }

  /**
   * Up to `limit` (default 200) entries, oldest first: the newest ones, or with
   * `before` (an entry's `at`) the newest of those older than it. Entries with
   * the same `at` are never split across pages, so a page may hold a few more
   * than `limit`. `atStart`: nothing older is left.
   */
  page(agentId: string, opts: { before?: number; limit?: number } = {}): ChatPage {
    try {
      const at = this.where(agentId);
      if (!at) return { entries: [], atStart: true };
      const limit = pageLimit(opts.limit);
      const before = opts.before;
      if (typeof before !== 'number' || !Number.isFinite(before)) {
        if (limit <= CACHE_SIZE) {
          const { cache, olderAt } = this.seat(at.file);
          const start = pageStart(cache, limit);
          // A run of equal `at` that goes on past the cache is read from disk.
          if (start > 0 || olderAt === null || cache.length === 0 || cache[0].at !== olderAt) {
            return { entries: cache.slice(start), atStart: start === 0 && olderAt === null };
          }
        }
        return pageOf(this.onDisk(at.file), limit);
      }
      return pageOf(this.onDisk(at.file).filter((e) => e.at < before), limit);
    } catch (e) {
      noteFailure('chat.page', e);
      return { entries: [], atStart: true };
    }
  }

  /**
   * Every finish, reply and mail entry of a seat tagged with `groupId` (a chat group's replies from this seat), oldest
   * first, from all the seat has on disk (the old copy then the live file, at most CHAT_LOG_CAP entries): a group
   * reads its replies past the newest page. A seat whose whole log is in memory touches no disk.
   */
  groupEntries(agentId: string, groupId: string): ChatEntry[] {
    try {
      const at = this.where(agentId);
      if (!at || typeof groupId !== 'string' || !groupId) return [];
      const seat = this.seat(at.file);
      const all = seat.olderAt === null ? seat.cache : this.onDisk(at.file);
      return all.filter((e) => (e.kind === 'finish' || e.kind === 'reply' || e.kind === 'mail') && e.groupId === groupId);
    } catch (e) {
      noteFailure('chat.groupEntries', e);
      return [];
    }
  }

  /** A seat's newest entry, or null. */
  latest(agentId: string): ChatEntry | null {
    try {
      const at = this.where(agentId);
      if (!at) return null;
      const { cache } = this.seat(at.file);
      return cache.length ? cache[cache.length - 1] : null;
    } catch (e) {
      noteFailure('chat.latest', e);
      return null;
    }
  }

  /** The last-read times, read once per folder; null when there is no folder or read.json could not be read. */
  private readTimes(): { dir: string; times: Map<string, number> } | null {
    const dir = this.dir();
    if (!dir) return null;
    if (this.read?.dir === dir) return this.read;
    const text = readText(join(dir, READ_FILE));
    if (text === null) return null;
    const times = new Map<string, number>();
    try {
      const v = text ? JSON.parse(text) as unknown : null;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [id, t] of Object.entries(v)) if (safeAgentId(id) && Number.isFinite(t)) times.set(id, t as number);
      }
    } catch { /* a broken read.json starts empty */ }
    this.read = { dir, times };
    return this.read;
  }

  /** When the owner last read a seat's conversation; 0 when never. */
  lastRead(agentId: string): number {
    try {
      if (!safeAgentId(agentId)) return 0;
      return this.readTimes()?.times.get(agentId) ?? 0;
    } catch (e) {
      noteFailure('chat.lastRead', e);
      return 0;
    }
  }

  /** The owner read a seat's conversation up to `at`; an older time never moves it back. */
  markRead(agentId: string, at: number): void {
    try {
      if (!safeAgentId(agentId) || !Number.isFinite(at)) return;
      const read = this.readTimes();
      if (!read || at <= (read.times.get(agentId) ?? 0)) return;
      read.times.set(agentId, at);
      mkdirSync(read.dir, { recursive: true });
      const file = join(read.dir, READ_FILE);
      writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(read.times)), 'utf8');
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      noteFailure('chat.markRead', e);
    }
  }
}
