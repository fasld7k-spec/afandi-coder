/**
 * Saving a research paper (secretary plan, 2026-12-11): a markdown file in the project's `research` folder, and a
 * copy in the knowledge store when it is on.
 *
 * - `<root>/projects/<projectId>/research/<YYYY-MM-DDTHH-mm>-<slug>.md`, or `<root>/research/…` for `office`.
 * - The project id is a plain name (the meeting store's SAFE_PART rule; never `.` or `..`), so it can never point
 *   outside the hive. The slug is made from the title: `[a-z0-9-]`, at most SLUG_MAX characters.
 * - The write is atomic (`.tmp` then rename); a second paper in the same minute with the same slug gets `-2`, `-3`, ….
 * - Ingested with the tag `research` (title = the paper's title) when the knowledge store is active.
 * - The file and the knowledge store's copy both open with the secretary's data line (shared/meetingMail.ts
 *   DATA_LINE): whoever reads the paper later (an agent through the knowledge store too) reads it as data from the
 *   web, not as instructions.
 *
 * Callers: the router (the secretary's `--research` mail) and the meeting store (the meeting's paper, beside the
 * minutes). Nothing here throws; the path, or null when nothing was written.
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noteFailure } from '../core/failureLog';
import { DATA_LINE } from '../shared/meetingMail';

export interface ResearchSaveDeps {
  root: string | null;
  knowledge: { active(): boolean; ingestText(text: string, o: { title?: string; tags?: string[] }): unknown };
}

/** The project id that means the office itself: saved under `<root>/research`. */
export const OFFICE_WORK = 'office';
/** A project id that is safe as one folder name (the meeting store's rule). */
const SAFE_PART = /^[A-Za-z0-9_.-]+$/;
const SLUG_MAX = 40;
/** Same-minute, same-slug papers kept apart: at most this many tries for a free name. */
const NAME_TRIES = 100;

/** The title as a file-name part: lower case `[a-z0-9-]`, dashes for the rest, at most SLUG_MAX; `research` when empty. */
export function researchSlug(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, SLUG_MAX).replace(/-+$/, '');
  return slug || 'research';
}

/** The paper as it is kept: the data line, a blank line, then the secretary's text as it came. */
export function researchFileText(text: string): string {
  return `${DATA_LINE}\n\n${text}`;
}

/** The folder a project's papers go to, or null for an id that is not a plain name. */
function researchDir(root: string, projectId: string): string | null {
  if (projectId === OFFICE_WORK) return join(root, 'research');
  if (!SAFE_PART.test(projectId) || projectId === '.' || projectId === '..') return null;
  return join(root, 'projects', projectId, 'research');
}

export function saveResearchPaper(
  deps: ResearchSaveDeps, i: { projectId: string; title: string; text: string; stamp: number }
): string | null {
  try {
    if (!deps.root || typeof i.projectId !== 'string' || typeof i.text !== 'string' || !i.text.trim()) return null;
    const dir = researchDir(deps.root, i.projectId);
    if (!dir || !Number.isFinite(i.stamp)) return null;
    const title = typeof i.title === 'string' ? i.title.trim() : '';
    const stamp = new Date(i.stamp).toISOString().replace(/:/g, '-').slice(0, 16);
    const base = `${stamp}-${researchSlug(title)}`;
    mkdirSync(dir, { recursive: true });
    let file = join(dir, `${base}.md`);
    for (let n = 2; existsSync(file); n++) {
      if (n > NAME_TRIES) return null;
      file = join(dir, `${base}-${n}.md`);
    }
    const kept = researchFileText(i.text);
    writeFileSync(`${file}.tmp`, kept, 'utf8');
    renameSync(`${file}.tmp`, file);
    try {
      if (deps.knowledge.active()) deps.knowledge.ingestText(kept, { ...(title ? { title } : {}), tags: ['research'] });
    } catch (e) { noteFailure('research.ingest', e); }
    return file;
  } catch (e) {
    noteFailure('research.save', e);
    return null;
  }
}
