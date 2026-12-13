/**
 * The task ledger (tasks.json): keys, reads, writes, patches, answers and hygiene.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { existsSync, readFileSync, writeFileSync, statSync, appendFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { askLabels, validRawChosen } from '../../shared/askOptions';
import { askClosed, isDoneCard } from '../../shared/humanAsk';
import { applyTaskPatches, mergeTaskLedger } from '../../shared/taskLedger';
import { assignTicketKeys, resolveTask } from '../../shared/ticketKeys';
import { stampTaskTimes } from '../../shared/taskTimes';
import { fileIdentity } from '../damagedFile';
import { isDeepStrictEqual } from 'node:util';
import type { HumanQA, HumanQARef, HumanQAChange, HiveTask } from './types';
import { TASKS_REREAD_MS, freezeDeep, stamp } from './helpers';
import type { HiveManager } from '../hive';

export function keyAgentTasks(this: HiveManager): number {
  const root = this.root();
  if (!root) return 0;
  const path = join(root, 'tasks.json');
  let mtime = 0;
  try { mtime = statSync(path).mtimeMs; } catch { return 0; }
  if (mtime === this.tasksSeenMtime) return 0;
  let current: unknown;
  try { current = JSON.parse(readFileSync(path, 'utf8')); } catch { return 0; } // mid write or hand broken: next tick
  const cards = current && typeof current === 'object' && Array.isArray((current as { tasks?: unknown }).tasks) ? (current as { tasks: unknown[] }).tasks : null;
  if (!cards) { this.tasksSeenMtime = mtime; return 0; }
  const keyed = assignTicketKeys(cards, this.ticketMeta(current), this.archivedTasks());
  const hasMeta = !!(current as { ticket?: unknown }).ticket;
  const stamped = this.tasksSeen ? stampTaskTimes(this.tasksSeen, keyed.tasks, new Date().toISOString()) : { tasks: keyed.tasks, changed: false };
  this.tasksSeen = stamped.tasks;
  if (!keyed.changed && !stamped.changed && hasMeta) { this.tasksSeenMtime = mtime; return 0; }
  const before = cards.filter((c, i) => c !== keyed.tasks[i]).length;
  this.writeJson(path, { ...(current as Record<string, unknown>), tasks: stamped.tasks, ticket: keyed.meta });
  try { this.tasksSeenMtime = statSync(path).mtimeMs; } catch { /* next tick */ }
  if (before) {
    this.appendLog({ kind: 'tasks-keyed', count: before });
    this.commit(`hive: keyed ${before} task(s)`);
  }
  return before;
}

/** Write the live ledger with its ticket meta, keeping any other top level
 *  field an agent put in the file. Every card that needs a key gets one here,
 *  in the same atomic write as the counter, and every status change is
 *  stamped against the cards on disk (startedAt, doneAt, reopenedAt,
 *  updatedAt; 0.5.3 date filter). */
export function writeLedger(this: HiveManager, path: string, current: unknown, cards: unknown[]): unknown[] {
  const keyed = assignTicketKeys(cards, this.ticketMeta(current), this.archivedTasks());
  const base = current && typeof current === 'object' && !Array.isArray(current) ? current as Record<string, unknown> : {};
  const prev = Array.isArray(base.tasks) ? base.tasks as unknown[] : [];
  const { tasks } = stampTaskTimes(prev, keyed.tasks, new Date().toISOString());
  this.writeJson(path, { ...base, tasks, ticket: keyed.meta });
  if (path === this.livePath()) this.tasksSeen = tasks;
  return tasks;
}

export function ledgerNow(this: HiveManager): { stamp: string; value: unknown } {
  const root = this.root();
  if (!root) return { stamp: 'empty', value: { tasks: [] } };
  const p = join(root, 'tasks.json');
  // Taken before the read: a write between the two leaves the parse newer than the identity, so it is read again
  // next time. Taken after, it could pair a new identity with the old text and never read the new one.
  const id = fileIdentity(p);
  const now = Date.now();
  const good = this.lastGoodTasks?.path === p ? this.lastGoodTasks : null;
  const sameFile = good !== null && id !== null && good.id === id;
  if (sameFile && now - good.readAt < TASKS_REREAD_MS) return { stamp: good.stamp, value: good.value };
  const r = good ? this.damage.read(p, 'tasks') : this.damage.readPatiently(p, 'tasks');
  if (r.ok) {
    // The safety net's read of an unchanged board keeps its parse and its stamp, so no reader takes it again.
    if (sameFile && isDeepStrictEqual(r.value, good.value)) { good.readAt = now; return { stamp: good.stamp, value: good.value }; }
    const stamp = id === null || sameFile ? `${id ?? 'unstamped'}#${++this.tasksRestamped}` : id;
    this.lastGoodTasks = { path: p, value: freezeDeep(r.value), id, stamp, readAt: now };
    return { stamp, value: r.value };
  }
  if (r.why === 'unreadable' && good) return { stamp: good.stamp, value: good.value };
  return { stamp: 'empty', value: { tasks: [] } };
}

/** The sweep's one write to the two ledgers. `live` is the raw list the
 *  caller just read (so the plan and the write see the same cards); `apply`
 *  is the pure shared/taskHygiene.applySweepPlan bound to that plan. Raw
 *  cards go back to disk as they came, so a field the god hand-wrote and the
 *  app never modelled survives the move. One commit for both files. */
export function applyTaskHygiene(this: HiveManager,
  live: unknown[],
  apply: (archive: unknown[]) => { live: unknown[]; archive: unknown[]; archived: number; stamped: number }
): { archived: number; stamped: number } {
  const root = this.root();
  if (!root) return { archived: 0, stamped: 0 };
  this.ensureHive();
  const archivePath = join(root, 'tasks-archive.json');
  const current = this.readJson<{ tasks?: unknown }>(archivePath, { tasks: [] });
  const archive = Array.isArray(current?.tasks) ? current.tasks : [];
  const next = apply(archive);
  if (!next.archived && !next.stamped) return { archived: 0, stamped: 0 };
  // Read the live ledger before touching the archive: an unreadable one
  // throws here, and nothing has been written yet.
  const livePath = join(root, 'tasks.json');
  const liveNow = this.readLedgerForWrite(livePath);
  if (next.archived) this.writeJson(archivePath, { tasks: next.archive });
  this.writeLedger(livePath, liveNow, next.live);
  this.appendLog({ kind: 'tasks-hygiene', archived: next.archived, stamped: next.stamped, live: live.length - next.archived });
  this.commit(`hive: archived ${next.archived} task(s), stamped ${next.stamped}`);
  return { archived: next.archived, stamped: next.stamped };
}

/** Append one dated block to `<root>/board-archive.md` and return its path.
 *  Append only: this file is the record of every board the god was asked to
 *  condense, and nothing ever rewrites it. */
export function appendBoardArchive(this: HiveManager, entry: string): string {
  const root = this.root()!;
  const p = join(root, 'board-archive.md');
  if (!existsSync(p)) {
    writeFileSync(p, '# Board archive\n\n_Every full copy of board.md taken before it was condensed. Append only; the god condenses board.md, never this file._\n', 'utf8');
  }
  appendFileSync(p, entry, 'utf8');
  return p;
}

/** Persist the task ledger to hive/tasks.json and commit it. Mirrors the
 *  board/message persist pattern: write JSON, log the change, single-commit.
 *
 *  MERGES by card id instead of clobbering. Callers hold PARTIAL models of a
 *  card — the renderer's kanban parser knows nine fields, the god writes as
 *  many as the work needs (`result`; `repo`; `scope`; `origin`; `commit`; …). A wholesale write meant
 *  one small edit through the UI deleted every unmodelled field on EVERY card
 *  on the board. Now an unmentioned field keeps its on-disk value.
 *
 *  Deleting a card still works: the incoming list IS the membership, so a card
 *  dropped from it (TasksKanban dismiss, the voice delete_task action) is
 *  gone. Merging protects fields, never card membership.
 *
 *  THROWS instead of writing when tasks.json exists but cannot be parsed
 *  (public #562): a merge can only protect cards it can see. */
export function writeTasks(this: HiveManager, tasks: HiveTask[]): void {
  const root = this.root();
  if (!root) return;
  this.ensureHive();
  const path = join(root, 'tasks.json');
  const current = this.readLedgerForWrite(path) as { tasks?: unknown };
  // A writer holding a copy from before the harness keyed a card (the UI
  // between polls) still names it by its old id: map that
  // to the key first, or the merge would treat it as a new card and drop the
  // fields only the disk has.
  const onDisk = Array.isArray(current?.tasks) ? current.tasks as HiveTask[] : [];
  const incoming = (Array.isArray(tasks) ? tasks : []).map((c) => {
    const hit = c && typeof c.id === 'string' ? resolveTask(onDisk, c.id) : undefined;
    return hit && hit.id !== c.id ? { ...c, id: hit.id } : c;
  });
  const merged = this.writeLedger(path, current, mergeTaskLedger(current?.tasks, incoming));
  this.appendLog({ kind: 'tasks', count: merged.length });
  this.commit(`hive: tasks (${merged.length})`);
}

/** The ledger as a writer must see it. A missing file is an empty board. A
 *  file that exists but will not parse is an agent's hand edit caught half
 *  way, or hand corruption: reading it as empty would let the merge replace
 *  every card it could not see with the caller's partial list, so one
 *  addTask wiped the board. Refuse instead; the bytes stay for recovery and
 *  the last good copy is in the prior hive commit (public #562). */
export function readLedgerForWrite(this: HiveManager, path: string): unknown {
  const r = this.damage.read(path, 'tasks');
  if (r.ok) return r.value;
  if (r.why === 'missing') return { tasks: [] };
  const issue = this.damage.list().find((i) => i.file === basename(path));
  // A passing read error (EMFILE, EBUSY) is not damage: say so, and to retry.
  if (r.why === 'unreadable') {
    this.appendLog({ kind: 'tasks-write-refused', reason: 'read error', error: issue?.error ?? 'unreadable', copy: null });
    throw new Error(`hive: tasks.json could not be read just now (${issue?.error ?? 'read error'}); nothing was written. Try again in a moment`);
  }
  this.appendLog({ kind: 'tasks-write-refused', reason: 'unreadable ledger', error: issue?.error ?? 'damaged', copy: issue?.copy ?? null });
  throw new Error(`hive: tasks.json is unreadable (torn write or corruption); refusing to overwrite it.${issue?.copy ? ` A copy was saved as ${issue.copy}.` : ''} Fix it by hand or restore it from the hive git history, then retry`);
}

/** Append one card against the latest on-disk ledger. Renderer callers must
 *  use this instead of re-writing a collection they read before another
 *  source (god, voice) added work. Idempotent by task id;
 *  throws without writing if the ledger is unreadable (see writeTasks). */
export function addTask(this: HiveManager, task: HiveTask): boolean {
  const ledger = this.tasks() as { tasks?: HiveTask[] };
  const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
  if (task.id && resolveTask(tasks, task.id)) return false;
  this.writeTasks([...tasks, task]);
  return true;
}

/** Patch one card against the latest on-disk ledger, preserving unrelated
 *  cards and fields. */
export function patchTask(this: HiveManager, id: string, patch: Partial<Omit<HiveTask, 'id'>>): boolean {
  const ledger = this.tasks() as { tasks?: HiveTask[] };
  const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
  // By key, or by the id the writer gave it before it was keyed.
  const hit = resolveTask(tasks, id);
  const index = hit ? tasks.indexOf(hit) : -1;
  if (index < 0) return false;
  const next = tasks.slice();
  next[index] = { ...tasks[index], ...patch, id: tasks[index].id };
  this.writeTasks(next);
  return true;
}

/** Patch many cards in ONE read, ONE write and ONE commit (0.5.3, founder on
 *  rc.4: Dismiss all "is doing it one by one and then stopping midway").
 *  patchTask per card meant a full rewrite and a git commit per question,
 *  in series, so a long list crawled and one failed commit ended the run.
 *  A card that is gone is skipped, never an error for the rest. Returns the
 *  ids that were patched. */
export function patchTasks(this: HiveManager, patches: ReadonlyArray<{ id: string; patch: Partial<Omit<HiveTask, 'id'>> }>): string[] {
  const ledger = this.tasks() as { tasks?: HiveTask[] };
  const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
  // A patch may name a card by its pre-key id (alias); apply it to the key.
  const keyOf = new Map<string, string>();
  const keyed = patches.map(({ id, patch }) => {
    const key = resolveTask(tasks, id)?.id ?? id;
    if (!keyOf.has(key)) keyOf.set(key, id);
    return { id: key, patch };
  });
  const { next, applied } = applyTaskPatches(tasks, keyed);
  if (applied.length) this.writeTasks(next);
  return applied.map((key) => keyOf.get(key) ?? key);
}

/**
 * Answer or dismiss ONE Ask Me entry on the latest on-disk card, in
 * one read, one write and one commit for all of `items` (Dismiss all). Each
 * item names its card, the entry (`q`, and `askedAt` when the window had one,
 * else `nth`) and the change. The entry is the open one the window showed:
 * with askedAt, the newest open one with that q and askedAt; with nth, the
 * nth entry with that q, still open; with neither, the newest open one with
 * that q. Open is shared/humanAsk's rule (askClosed). Only its fields change,
 * and every other entry and card stays exactly as on disk. No such entry, a
 * done card, or an answer to options since rewritten (`labels` differ):
 * 'gone'. `chosen` must be RAW positions of options that entry shows, one
 * unless it is multi (askOptions.validRawChosen): else 'invalid'. Nothing
 * refused is written.
 */
export function answerQuestions(this: HiveManager, items: ReadonlyArray<{ taskId: string; ref: HumanQARef; change: HumanQAChange }>): Array<{ taskId: string; ok: boolean; error?: 'gone' | 'invalid' }> {
  const ledger = this.tasks() as { tasks?: HiveTask[] };
  const next = Array.isArray(ledger?.tasks) ? ledger.tasks.slice() : [];
  const out = items.map(({ taskId, ref, change }) => {
    const hit = resolveTask(next, taskId);
    const index = hit ? next.indexOf(hit) : -1;
    if (index < 0 || !hit || isDoneCard(hit)) return { taskId, ok: false, error: 'gone' as const };
    const qa = Array.isArray(hit.humanQA) ? hit.humanQA : [];
    const sameQ = (e: unknown): e is HumanQA => !!e && typeof e === 'object' && (e as { q?: unknown }).q === ref.q;
    let at = -1;
    if (ref.askedAt === undefined && ref.nth !== undefined) {
      // No askedAt to tell repeats of a question apart: the window counted
      // the entries with this q before the one it showed.
      let seen = 0;
      for (let i = 0; i < qa.length && at < 0; i++) if (sameQ(qa[i]) && seen++ === ref.nth) at = i;
      if (at >= 0 && askClosed(qa[at])) at = -1;
    } else {
      for (let i = qa.length - 1; i >= 0; i--) {
        const e = qa[i];
        if (!sameQ(e) || askClosed(e)) continue;
        if (ref.askedAt !== undefined && e.askedAt !== ref.askedAt) continue;
        at = i;
        break;
      }
    }
    if (at < 0) return { taskId, ok: false, error: 'gone' as const };
    const entry = qa[at];
    let changed: HumanQA;
    if ('dismissedAt' in change) {
      changed = { ...entry, dismissedAt: change.dismissedAt };
    } else {
      // An answer is to the options the card showed: rewritten in place since,
      // `chosen` would name other labels than `a` does.
      if (ref.labels !== undefined && JSON.stringify(askLabels(entry.options)) !== JSON.stringify(ref.labels)) return { taskId, ok: false, error: 'gone' as const };
      if (change.chosen !== undefined && !validRawChosen(entry.options, change.chosen, entry.multi)) return { taskId, ok: false, error: 'invalid' as const };
      const chosen = change.chosen?.length ? [...change.chosen].sort((x, y) => x - y) : undefined;
      changed = { ...entry, a: change.a, answeredAt: change.answeredAt, ...(chosen ? { chosen } : {}) };
    }
    const nextQa = qa.slice();
    nextQa[at] = changed;
    next[index] = { ...hit, humanQA: nextQa };
    return { taskId, ok: true };
  });
  if (out.some((r) => r.ok)) this.writeTasks(next);
  return out;
}

/** Delete only the named card from the latest on-disk ledger. */
export function deleteTask(this: HiveManager, id: string): boolean {
  const ledger = this.tasks() as { tasks?: HiveTask[] };
  const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
  const hit = resolveTask(tasks, id);
  const next = tasks.filter((task) => task !== hit);
  if (!hit || next.length === tasks.length) return false;
  this.writeTasks(next);
  return true;
}
