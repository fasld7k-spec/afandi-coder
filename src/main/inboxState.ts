/**
 * `<hive>/inbox-state.json`: what the person did to the Inbox (redesign 2026-12,
 * blueprint 3.3): pinned items, archived ones (kept 30 days, the history),
 * snoozes and the quiet hour. The shape is InboxState of
 * renderer/src/inbox/inboxModel.ts; the renderer reaches it through IPC
 * (ipc/hiveIpc.ts, 'inbox:state:get' / 'inbox:state:set').
 *
 * Also lists meeting minutes (`<hive>/projects/<id>/meetings/*.md` from the last
 * 30 days, 'inbox:minutes') so the Inbox can show them.
 *
 * Takes the hive root, not the HiveManager, so test/inbox-state.test.cjs can use
 * a temp dir. Nothing here throws: a missing or broken file reads as an empty
 * state, bad entries are dropped one by one, and a failed write answers
 * { ok: false }.
 */
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const INBOX_STATE_FILE = 'inbox-state.json';
/** Archived items are the Inbox's history: kept this long, then dropped on write. */
export const INBOX_HISTORY_MS = 30 * 24 * 60 * 60 * 1000;
export const ARCHIVED_CAP = 2000;
export const PINNED_CAP = 500;
export const SNOOZED_CAP = 1000;
/** Minutes newer than this are listed (same window as the history). */
export const MINUTES_WINDOW_MS = INBOX_HISTORY_MS;
export const MINUTES_CAP = 200;
/** Item ids and refs longer than this are not ids. */
const ID_MAX = 512;
/** The longest title an archive snapshot keeps. */
const TITLE_MAX = 300;
const KINDS = new Set(['question', 'approval', 'review', 'message', 'alert', 'minutes']);
/** How much of a minutes file is read to find its first heading. */
const HEAD_BYTES = 8192;

export interface InboxSnooze {
  id: string;
  /** Epoch ms: back in the Inbox at this time. */
  until?: number;
  /** Back when this agent goes idle. */
  untilAgentIdle?: string;
  /** Back when this task is done. */
  untilTaskDone?: string;
}

/** One archived item, with an optional snapshot of what it showed (the
 *  history lists it after its source is gone). */
export interface InboxArchived {
  id: string;
  at: number;
  kind?: 'question' | 'approval' | 'review' | 'message' | 'alert' | 'minutes';
  priority?: 0 | 1 | 2 | 3;
  title?: string;
  titleKey?: string;
  agentId?: string;
  taskId?: string;
  createdAt?: number;
}

export interface InboxState {
  pinned: string[];
  archived: InboxArchived[];
  snoozed: InboxSnooze[];
  /** Epoch ms: the quiet hour ends at this time. */
  quietUntil?: number;
}

export interface InboxMinutes {
  projectId: string;
  /** Absolute path of the .md file. */
  path: string;
  title: string;
  /** Last modified, epoch ms. */
  at: number;
}

export function emptyInboxState(): InboxState {
  return { pinned: [], archived: [], snoozed: [] };
}

export function inboxStateFile(root: string): string {
  return join(root, INBOX_STATE_FILE);
}

function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= ID_MAX;
}

function isTime(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** An archived record, snapshot fields kept when they are well formed. */
function readArchived(v: Record<string, unknown> & { id: string; at: number }): InboxArchived {
  const out: InboxArchived = { id: v.id, at: v.at };
  if (typeof v.kind === 'string' && KINDS.has(v.kind)) out.kind = v.kind as InboxArchived['kind'];
  if (v.priority === 0 || v.priority === 1 || v.priority === 2 || v.priority === 3) out.priority = v.priority;
  if (typeof v.title === 'string' && v.title) out.title = v.title.length > TITLE_MAX ? `${v.title.slice(0, TITLE_MAX - 1)}…` : v.title;
  if (isId(v.titleKey)) out.titleKey = v.titleKey;
  if (isId(v.agentId)) out.agentId = v.agentId;
  if (isId(v.taskId)) out.taskId = v.taskId;
  if (isTime(v.createdAt)) out.createdAt = v.createdAt;
  return out;
}

function readSnooze(v: unknown): InboxSnooze | null {
  if (!isRecord(v) || !isId(v.id)) return null;
  const out: InboxSnooze = { id: v.id };
  if (isTime(v.until)) out.until = v.until;
  if (isId(v.untilAgentIdle)) out.untilAgentIdle = v.untilAgentIdle;
  if (isId(v.untilTaskDone)) out.untilTaskDone = v.untilTaskDone;
  // A snooze with nothing to wake it would hide the item for good: not a snooze.
  if (out.until === undefined && out.untilAgentIdle === undefined && out.untilTaskDone === undefined) return null;
  return out;
}

/**
 * Parse a stored (or sent) state. Every list is checked entry by entry; a bad
 * entry is dropped, a bad list reads as empty. Duplicate ids keep one entry:
 * the first pin, the latest archive, the last snooze.
 */
export function parseInboxState(raw: unknown): InboxState {
  const out = emptyInboxState();
  if (!isRecord(raw)) return out;

  if (Array.isArray(raw.pinned)) {
    const seen = new Set<string>();
    for (const v of raw.pinned) {
      if (isId(v) && !seen.has(v)) { seen.add(v); out.pinned.push(v); }
    }
  }

  if (Array.isArray(raw.archived)) {
    const byId = new Map<string, InboxArchived>();
    for (const v of raw.archived) {
      if (!isRecord(v) || !isId(v.id) || !isTime(v.at)) continue;
      const prev = byId.get(v.id);
      if (prev === undefined || v.at > prev.at) byId.set(v.id, readArchived(v as Record<string, unknown> & { id: string; at: number }));
    }
    out.archived = [...byId.values()].sort((a, b) => a.at - b.at);
  }

  if (Array.isArray(raw.snoozed)) {
    const byId = new Map<string, InboxSnooze>();
    for (const v of raw.snoozed) {
      const s = readSnooze(v);
      if (s) { byId.delete(s.id); byId.set(s.id, s); }
    }
    out.snoozed = [...byId.values()];
  }

  if (isTime(raw.quietUntil)) out.quietUntil = raw.quietUntil;
  return out;
}

/**
 * Drop what has run out: archived items older than 30 days, snoozes whose time
 * has come (a snooze ends at the first of its conditions; only the time one can
 * be judged here), and a quiet hour that is over. Then cap every list, keeping
 * the newest archives and the last pins and snoozes.
 */
export function pruneInboxState(s: InboxState, now: number = Date.now()): InboxState {
  const cutoff = now - INBOX_HISTORY_MS;
  let archived = s.archived.filter((a) => a.at >= cutoff);
  if (archived.length > ARCHIVED_CAP) archived = archived.slice(archived.length - ARCHIVED_CAP);
  let snoozed = s.snoozed.filter((z) => z.until === undefined || z.until > now);
  if (snoozed.length > SNOOZED_CAP) snoozed = snoozed.slice(snoozed.length - SNOOZED_CAP);
  const pinned = s.pinned.length > PINNED_CAP ? s.pinned.slice(s.pinned.length - PINNED_CAP) : s.pinned.slice();
  const out: InboxState = { pinned, archived, snoozed };
  if (s.quietUntil !== undefined && s.quietUntil > now) out.quietUntil = s.quietUntil;
  return out;
}

/** The stored state, pruned. Empty with no hive, no file, or a broken one. */
export function readInboxState(root: string | null | undefined, now: number = Date.now()): InboxState {
  if (!root) return emptyInboxState();
  try {
    return pruneInboxState(parseInboxState(JSON.parse(readFileSync(inboxStateFile(root), 'utf8'))), now);
  } catch {
    return emptyInboxState();
  }
}

/** Replace the stored state with what the renderer sent (checked, pruned, capped). Temp file then rename. Never throws. */
export function writeInboxState(
  root: string | null | undefined,
  input: unknown,
  now: number = Date.now()
): { ok: true; state: InboxState } | { ok: false; error: string } {
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  if (!isRecord(input)) return { ok: false, error: 'invalid inbox state' };
  const state = pruneInboxState(parseInboxState(input), now);
  const file = inboxStateFile(root);
  // A name of its own, so two writers never share one temp file.
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, file);
    return { ok: true, state };
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* never written */ }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The first markdown heading in the text (`# Title` … `###### Title`), or null. */
export function firstHeading(text: string): string | null {
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const m = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m && m[1].trim()) return m[1].trim();
  }
  return null;
}

function headOf(file: string): string {
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* already closed */ } }
  }
}

function safeDir(name: string): boolean {
  return name.length > 0 && !name.startsWith('.');
}

/**
 * Meeting minutes from the last 30 days: every `<root>/projects/<id>/meetings/*.md`
 * modified since then, newest first (at most MINUTES_CAP). The title is the
 * file's first heading, or its name without `.md`. [] with no hive. Never throws.
 */
export function listMinutes(root: string | null | undefined, now: number = Date.now()): InboxMinutes[] {
  if (!root) return [];
  const cutoff = now - MINUTES_WINDOW_MS;
  const out: InboxMinutes[] = [];
  let projects: string[];
  try {
    projects = readdirSync(join(root, 'projects'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && safeDir(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
  for (const projectId of projects) {
    const dir = join(root, 'projects', projectId, 'meetings');
    let names: string[];
    try {
      names = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && safeDir(d.name) && d.name.toLowerCase().endsWith('.md'))
        .map((d) => d.name);
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(dir, name);
      let at: number;
      try { at = statSync(path).mtimeMs; } catch { continue; }
      if (!Number.isFinite(at) || at < cutoff) continue;
      const title = firstHeading(headOf(path)) ?? basename(name, name.slice(-3));
      out.push({ projectId, path, title, at });
    }
  }
  out.sort((a, b) => b.at - a.at);
  return out.length > MINUTES_CAP ? out.slice(0, MINUTES_CAP) : out;
}
