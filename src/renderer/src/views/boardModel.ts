/**
 * THE BOARD'S MODEL (Mission Control redesign 2026-12, blueprint 3.5).
 *
 * Pure: which cards a filter keeps, how they fall into the four columns and
 * the optional per-project swimlanes, when "Done" folds to a count, and the
 * form a search compares text in (Arabic and Latin, diacritics ignored).
 * No React, no store, no window: test/board-model.test.cjs loads it through
 * load-ts, so app imports here are `import type` or relative / @shared.
 *
 * The project of a card is not worked out here: the view hands in
 * `projectOf` (shared/projects' projectForTask over the projects list), so
 * this file holds no opinion on what makes a card belong to a project.
 */
import type { HiveTask } from '../store/taskLedger';
import { waitsOnHuman } from '@shared/humanAsk';
import { writersBeforePick } from '@shared/solveTwice';
import { normalizeName } from '../shell/orderGrammar';

export type BoardStatus = HiveTask['status'];

/** Start to end in the reading direction: the order work moves in. */
export const BOARD_COLUMNS: readonly BoardStatus[] = ['todo', 'doing', 'blocked', 'done'];

/** Above this many cards the Done column folds to a count (blueprint 3.5). */
export const DONE_FOLD_AT = 20;

/** "Done: last 7 days" (the chip names the days in the person's digits). */
export const DONE_RECENT_DAYS = 7;
export const DONE_RECENT_MS = DONE_RECENT_DAYS * 24 * 60 * 60 * 1000;

/** The filter value and lane key for a card that belongs to no project. */
export const NO_PROJECT = '__none__';
/** The agent filter value for a card nobody holds. */
export const UNASSIGNED = '__none__';

export type PriorityBand = 'all' | 'high' | 'normal' | 'low';
export const PRIORITY_BANDS: readonly PriorityBand[] = ['all', 'high', 'normal', 'low'];

export interface BoardFilter {
  /** '' = every project; NO_PROJECT = only cards without one; else a project id. */
  project: string;
  /** '' = everyone; UNASSIGNED = cards nobody holds; else an agent id. */
  assignee: string;
  priority: PriorityBand;
  /** Only cards with an open question for the person. */
  waitingOnly: boolean;
  query: string;
  /** Done cards only when they were finished in the last 7 days. */
  doneRecent: boolean;
}

export const DEFAULT_FILTER: BoardFilter = {
  project: '',
  assignee: '',
  priority: 'all',
  waitingOnly: false,
  query: '',
  doneRecent: true
};

export interface BoardContext {
  now: number;
  /** The project id a card belongs to, if any. */
  projectOf: (task: HiveTask) => string | undefined;
  /** A display name for an agent id, searched alongside the card's own text. */
  nameOf?: (id: string) => string | undefined;
}

/* ---- search -------------------------------------------------------------- */

const ARABIC_INDIC = /[٠-٩]/g;
const EXTENDED_INDIC = /[۰-۹]/g;

/** The form search text is compared in: normalizeName's folding (case,
 *  Latin and Arabic diacritics, tatweel, أ/إ/آ/ٱ->ا, ة->ه, ى->ي, '_' as a
 *  space) plus Arabic-Indic digits read as 0-9, so «١٢» finds HES-12. */
export function foldSearch(s: string): string {
  return normalizeName(
    s
      .replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(EXTENDED_INDIC, (d) => String(d.charCodeAt(0) - 0x06f0))
  );
}

/** The agents the agent filter finds a card by: its assignee, and both writers of a card solved twice until the pick
 *  (G3, shared/solveTwice.ts writersBeforePick), so filtering by the writer who is not the assignee still shows it.
 *  After the pick only the winner (the assignee) holds it. */
export function cardAgents(task: HiveTask): string[] {
  const out = task.assignee ? [task.assignee] : [];
  for (const id of writersBeforePick(task)) if (!out.includes(id)) out.push(id);
  return out;
}

/** The two writers the board card names on a card solved twice, before the pick only; after it the foot's
 *  assignee is the winner alone. Undefined for any other card. */
export function cardWriters(task: HiveTask): string[] | undefined {
  if (!task.solveTwice) return undefined;
  const two = writersBeforePick(task);
  // Flag set, writers not named yet: the line still says it is solved twice ("—").
  return two.length || !task.coder ? two : undefined;
}

/** True when every word of the query is somewhere in the card. */
export function matchesQuery(task: HiveTask, query: string, nameOf?: (id: string) => string | undefined): boolean {
  const words = foldSearch(query).split(' ').filter(Boolean);
  if (words.length === 0) return true;
  const hay = foldSearch([
    task.id,
    task.alias ?? '',
    task.title,
    task.description ?? '',
    task.assignee ?? '',
    (task.assignee && nameOf?.(task.assignee)) || ''
  ].join(' '));
  return words.every((w) => hay.includes(w));
}

/* ---- the single-card tests ----------------------------------------------- */

export function priorityBand(priority: number): Exclude<PriorityBand, 'all'> {
  if (priority >= 4) return 'high';
  if (priority <= 2) return 'low';
  return 'normal';
}

/** When a done card was finished: the sweep's stamp, then the writer's, then
 *  its last touch, then its birth. NaN when none of them parses. */
export function doneTime(task: HiveTask): number {
  for (const s of [task.doneAt, task.completedAt, task.updatedAt, task.createdAt]) {
    if (!s) continue;
    const ms = Date.parse(s);
    if (!Number.isNaN(ms)) return ms;
  }
  return NaN;
}

/** A done card within the window. An undatable card stays: hiding work for
 *  a bad stamp is worse than one extra card. */
export function doneRecently(task: HiveTask, now: number): boolean {
  const at = doneTime(task);
  return Number.isNaN(at) || now - at <= DONE_RECENT_MS;
}

/** Every filter but `waitingOnly`, so the "waiting on me (n)" chip can count
 *  what turning it on would leave. */
function passesBase(task: HiveTask, f: BoardFilter, ctx: BoardContext): boolean {
  if (f.project) {
    const p = ctx.projectOf(task);
    if (f.project === NO_PROJECT ? p !== undefined : p !== f.project) return false;
  }
  if (f.assignee) {
    if (f.assignee === UNASSIGNED ? cardAgents(task).length > 0 : !cardAgents(task).includes(f.assignee)) return false;
  }
  if (f.priority !== 'all' && priorityBand(task.priority) !== f.priority) return false;
  if (f.doneRecent && task.status === 'done' && !doneRecently(task, ctx.now)) return false;
  return matchesQuery(task, f.query, ctx.nameOf);
}

export function passesFilter(task: HiveTask, f: BoardFilter, ctx: BoardContext): boolean {
  if (f.waitingOnly && !waitsOnHuman(task)) return false;
  return passesBase(task, f, ctx);
}

export function filterTasks(tasks: readonly HiveTask[], f: BoardFilter, ctx: BoardContext): HiveTask[] {
  return tasks.filter((t) => passesFilter(t, f, ctx));
}

/** How many cards the other filters leave that wait on the person. */
export function countWaiting(tasks: readonly HiveTask[], f: BoardFilter, ctx: BoardContext): number {
  let n = 0;
  for (const t of tasks) if (waitsOnHuman(t) && passesBase(t, f, ctx)) n++;
  return n;
}

/** True when any filter narrows the board (for the "clear filters" control). */
export function filterActive(f: BoardFilter): boolean {
  return !!f.project || !!f.assignee || f.priority !== 'all' || f.waitingOnly || f.query.trim() !== '';
}

/* ---- columns and lanes ----------------------------------------------------- */

export type BoardColumns = Record<BoardStatus, HiveTask[]>;

/** Cards by status. Open columns: the ones asking for the person first, then
 *  higher priority, then ledger order. Done: the most recently finished first. */
export function groupByStatus(tasks: readonly HiveTask[]): BoardColumns {
  const out: BoardColumns = { todo: [], doing: [], blocked: [], done: [] };
  const order = new Map<HiveTask, number>();
  tasks.forEach((t, i) => { order.set(t, i); out[t.status].push(t); });
  const pos = (t: HiveTask) => order.get(t) ?? 0;
  for (const s of ['todo', 'doing', 'blocked'] as const) {
    out[s].sort((a, b) => {
      const wa = waitsOnHuman(a) ? 1 : 0;
      const wb = waitsOnHuman(b) ? 1 : 0;
      if (wa !== wb) return wb - wa;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return pos(a) - pos(b);
    });
  }
  out.done.sort((a, b) => {
    const ta = doneTime(a);
    const tb = doneTime(b);
    const na = Number.isNaN(ta);
    const nb = Number.isNaN(tb);
    if (na !== nb) return na ? 1 : -1;
    if (!na && ta !== tb) return tb - ta;
    return pos(a) - pos(b);
  });
  return out;
}

export interface BoardLane {
  /** A project id, or NO_PROJECT. */
  key: string;
  columns: BoardColumns;
  total: number;
}

/** One lane per project that has cards, in the projects' own order, then the
 *  cards without a project (or whose project is no longer listed) last.
 *  Empty lanes are left out. */
export function groupLanes(
  tasks: readonly HiveTask[],
  projectIds: readonly string[],
  projectOf: (task: HiveTask) => string | undefined
): BoardLane[] {
  const known = new Set(projectIds);
  const buckets = new Map<string, HiveTask[]>();
  for (const t of tasks) {
    const p = projectOf(t);
    const key = p !== undefined && known.has(p) ? p : NO_PROJECT;
    const list = buckets.get(key);
    if (list) list.push(t); else buckets.set(key, [t]);
  }
  const lanes: BoardLane[] = [];
  for (const key of [...projectIds, NO_PROJECT]) {
    const list = buckets.get(key);
    if (!list || list.length === 0) continue;
    buckets.delete(key); // a repeated id in the list makes one lane
    lanes.push({ key, columns: groupByStatus(list), total: list.length });
  }
  return lanes;
}

/** The Done column shows only its count above DONE_FOLD_AT cards, until opened. */
export function doneFolded(count: number, expanded: boolean): boolean {
  return count > DONE_FOLD_AT && !expanded;
}

/* ---- moving a card ---------------------------------------------------------- */

/** A drop that changes something: a known card dropped on another column. */
export function canMove(tasks: readonly HiveTask[], id: string, to: BoardStatus): boolean {
  if (!(BOARD_COLUMNS as readonly string[]).includes(to)) return false;
  const card = tasks.find((t) => t.id === id);
  return !!card && card.status !== to;
}

/** The optimistic board after a move: the one card with its new status. */
export function applyMove(tasks: readonly HiveTask[], id: string, to: BoardStatus): HiveTask[] {
  return tasks.map((t) => (t.id === id ? { ...t, status: to } : t));
}

/* ---- the "L" shortcut ------------------------------------------------------- */

/** Whether a key press toggles the lanes: a bare l/L (any layout's key in the
 *  L position too, by `code`), not while typing. */
export function isLanesKey(e: { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }, typing: boolean): boolean {
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return false;
  return e.key === 'l' || e.key === 'L' || e.code === 'KeyL';
}
