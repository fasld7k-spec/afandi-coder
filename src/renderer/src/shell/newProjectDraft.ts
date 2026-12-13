/**
 * A NEW PROJECT FROM THE MEETING SHEET (meeting groups spec, section 1).
 *
 * The sheet's project picker always ends with an option whose value is
 * NEW_PROJECT («+ مشروع جديد»). Choosing it shows the project's name and folder
 * inside the sheet; Start checks the name here before anything is saved, then
 * saves the project and starts the meeting on it.
 *
 * The cap is main's (shared/projects.ts MAX_NAME): main would cut a longer name
 * silently, so the sheet refuses it instead.
 */

/** The picker's value for «+ مشروع جديد». No project id looks like it (ids are slugs: a-z, 0-9, '-'). */
export const NEW_PROJECT = '__new__';

/** A project name's most characters, after trimming. */
export const PROJECT_NAME_MAX = 80;

/** What is wrong with the typed name, trimmed: nothing (null), empty, or too long. */
export function newProjectDraftError(name: string): 'empty' | 'long' | null {
  const n = (name ?? '').trim();
  if (!n) return 'empty';
  if (n.length > PROJECT_NAME_MAX) return 'long';
  return null;
}
