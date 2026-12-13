/**
 * The office's staff: the manager (god), his prep assistant and the office secretary (secretary plan, 2026-12-11).
 * None of them is a worker: they get no cards, are not handed work, are not meeting members and are not cloned.
 * Code that leaves "not a worker" out of something asks isOfficeStaff instead of listing the flags.
 */

/** The secretary's fixed agent id: one per office. */
export const SECRETARY_ID = 'secretary';

/**
 * The secretary's role line: its description on the roster and its hive `role` (agents read it, so it is English).
 * The hire dialog fills it in and locks it (secretary plan, Task 7).
 */
export const SECRETARY_ROLE = 'office secretary: researches and reports facts with sources; gives no opinion, edits no files';

/** True for the manager, the prep assistant and the secretary; false for every worker, and for no agent at all. */
export function isOfficeStaff(a: { isGod?: boolean; isAssistant?: boolean; isSecretary?: boolean } | undefined | null): boolean {
  return !!a && (a.isGod === true || a.isAssistant === true || a.isSecretary === true);
}

/**
 * A row under the secretary's fixed id that is NOT the secretary (no `isSecretary`): an agent from before the
 * secretary, an import. Hiring the secretary then would merge over that agent's registry row, memory and mail, so
 * the hire is refused until it is removed. Rows of any list (on the floor, restorable, archived); junk is skipped.
 */
export function secretaryIdTaken(rows: Iterable<{ id?: unknown; isSecretary?: unknown } | null | undefined>): boolean {
  for (const r of rows) if (r && typeof r === 'object' && r.id === SECRETARY_ID && r.isSecretary !== true) return true;
  return false;
}
