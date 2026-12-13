/**
 * The office secretary's part of an opinion meeting (secretary plan, 2026-12-11), as functions the meeting store
 * (main/meetingStore.ts) calls with its own deps; the public API stays on MeetingStore.
 *
 * - Research happens only with a live secretary: the roster's `secretary` row, flagged `isSecretary`, neither
 *   archived nor stopped. It gets one research request (from 'human', like every step's mail).
 * - Each member's follow-up question gets its own headless run (main/secretaryRuns.ts) whose prompt holds that one
 *   question (shared/meetingMail.ts followUpPrompt), in the project's folder (or, without one, an empty scratch
 *   folder of its own: never the hive, which holds every agent's mail, though a project kept in the hive's own
 *   `projects` folder is a project folder), killed at the opinions deadline. Its answer,
 *   or that there is none, goes back to the asker alone as an `inform` from 'system' in reply to the question.
 * - The meeting's paper is saved beside the minutes (main/researchSave.ts) when the meeting is approved or closed.
 *
 * Nothing here throws: failures go to noteFailure.
 */
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { HiveManager } from './hive';
import type { HiveMessage } from './hive/types';
import type { SecretaryRuns } from './secretaryRuns';
import { noteFailure } from '../core/failureLog';
import { parseProjects } from '../shared/projects';
import { inHiveProjects } from '../core/hiveProjects';
import { isLive } from '../shared/agentLive';
import { SECRETARY_ID } from '../shared/officeStaff';
import { acceptFollowUp, answerFollowUp, type MeetingFollowUp, type MeetingRecord } from '../shared/meeting';
import { followUpAnswerMail, followUpPrompt, type ClosedWhy } from '../shared/meetingMail';

/** What the secretary's part reads of the store's deps. */
export interface MeetingSecretaryDeps {
  hive: Pick<HiveManager, 'send' | 'registry' | 'root'>;
  runs: Pick<SecretaryRuns, 'enqueue' | 'cancel'>;
  saveResearch(i: { projectId: string; title: string; text: string; stamp: number }): string | null;
  now: () => number;
  /** Where a run's scratch folder is made: the OS temp folder when left out (tests give their own). */
  scratchBase?: () => string;
  /** The app's meetings folder (<userData>/meetings, the store's own `dir`): every meeting's opinions and votes. A
   *  project folder inside it, or holding it, is never a run's folder. */
  dir?: () => string | null;
}

/** What the follow-up flow uses of the meeting store (MeetingStore's own private helpers). */
export interface SecretaryHost {
  deps: MeetingSecretaryDeps;
  get(id: string): MeetingRecord | null;
  /** Save, re-arm the timer, tell the renderer; the record. */
  changed(rec: MeetingRecord): MeetingRecord;
  /** Store a record whose opinions round may now be complete (it closes when everyone is in). */
  settle(rec: MeetingRecord): void;
  /** The not-counted note to the sender; true (consumed). */
  refuse(rec: MeetingRecord, msg: HiveMessage, why: ClosedWhy): boolean;
  log(event: Record<string, unknown>): void;
}

/** The research step's length bounds (the sheet offers 2 to 15 minutes). */
export const RESEARCH_MIN_MS = 60_000;
export const RESEARCH_MAX_MS = 15 * 60_000;

/** The live secretary (id and name), or null: none on the roster, not flagged, archived or stopped. */
export function liveSecretary(hive: Pick<HiveManager, 'registry'>): { id: string; name: string } | null {
  try {
    const row = hive.registry().agents[SECRETARY_ID];
    return row && row.isSecretary === true && isLive(row) ? { id: SECRETARY_ID, name: row.name || 'Secretary' } : null;
  } catch { return null; }
}

/**
 * The live secretary's roster card, for its follow-up runs' program and model: only a card on the floor (roster
 * `agents`, never `restorable` or `archived`), and only while the registry row is a live secretary (flagged
 * `isSecretary`, neither archived nor stopped). null otherwise.
 */
export function secretaryCard(
  hive: Pick<HiveManager, 'registry'>, roster: { agents?: unknown } | null | undefined
): { command?: unknown; model?: unknown } | null {
  if (!liveSecretary(hive)) return null;
  const agents = roster?.agents;
  const list: unknown[] = Array.isArray(agents) ? agents : [];
  const card = list.find((r) => !!r && typeof r === 'object' && (r as { id?: unknown }).id === SECRETARY_ID) as
    { command?: unknown; model?: unknown; archived?: unknown } | undefined;
  return card && card.archived !== true ? card : null;
}

/** `dir` is `root` or inside it (case ignored on Windows). */
function within(root: string, dir: string): boolean {
  const fold = (p: string): string => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const rel = relative(fold(root), fold(dir));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** A path's real path (links and junctions followed), or the path itself when it cannot be read. */
function realOr(p: string): string {
  try { return realpathSync(p); } catch { return resolve(p); }
}

/**
 * The project's folder from projects.json, where a follow-up run works: null when the project has none or it is not
 * a folder on disk, when it is the hive or inside it (the hive holds every agent's mail, other members' opinions
 * too), and when the hive is inside it (a home folder or a drive root: the run could search its way into the mail).
 * A project kept in the hive's own project folders (`<hive>/projects/…`, core/hiveProjects.ts) holds code and no
 * mail: allowed. The app's meetings folder (`meetingsDir`, every meeting's record with its opinions) is refused the
 * same way both ways: a folder inside it or one that holds it. Real paths are compared, so a link or junction into
 * the rest of the hive or the meetings is still refused.
 */
export function projectFolder(hive: Pick<HiveManager, 'root'>, projectId: string, meetingsDir?: string | null): string | null {
  const root = hive.root();
  if (!root) return null;
  try {
    const project = parseProjects(JSON.parse(readFileSync(join(root, 'projects.json'), 'utf8'))).find((p) => p.id === projectId);
    const cwd = project?.cwd ? resolve(project.cwd) : '';
    if (!cwd || !statSync(cwd).isDirectory()) return null;
    const real = realOr(cwd);
    if (meetingsDir) {
      const meetings = realOr(meetingsDir);
      if (within(real, meetings) || within(meetings, real)) return null;
    }
    const hiveReal = realOr(root);
    // Above the hive: the hive's mail is under this folder.
    if (within(real, hiveReal)) return null;
    if (inHiveProjects(root, real)) return cwd;
    if (!within(hiveReal, real)) return cwd;
  } catch { /* no usable folder */ }
  return null;
}

/** The name every follow-up run's scratch folder starts with, in the OS temp folder. */
export const RUN_SCRATCH_PREFIX = 'md-secretary-run-';
/** A leftover scratch folder older than this is removed at app start. */
const SCRATCH_STALE_MS = 60 * 60_000;

/** Remove a run's scratch folder; a killed run may still hold it a moment (EBUSY on Windows): retried, never blocking. */
function removeScratch(dir: string): void {
  rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch((e: unknown) => noteFailure('meeting.scratch', e));
}

/**
 * At app start: remove leftover run scratch folders (RUN_SCRATCH_PREFIX) in `dir` older than an hour, ones a crash or a
 * remove that never succeeded left behind. Returns how many were removed. Never throws.
 */
export function sweepRunScratch(dir: string = tmpdir(), now: number = Date.now()): number {
  let removed = 0;
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    if (!name.startsWith(RUN_SCRATCH_PREFIX)) continue;
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (!st.isDirectory() || now - st.mtimeMs < SCRATCH_STALE_MS) continue;
      rmSync(full, { recursive: true, force: true });
      removed++;
    } catch { /* in use or gone: the next start */ }
  }
  return removed;
}

/**
 * Start the run for one follow-up question: its prompt is that question alone, it works in the project's folder (or,
 * without a usable one, in an empty scratch folder of its own under the OS temp folder, removed when the run ends;
 * never the hive) and ends at the opinions deadline. `done(answer | null)` is called once (null: failed, killed, timed
 * out, or the run could not even be queued).
 */
export function startFollowUp(
  deps: MeetingSecretaryDeps, rec: MeetingRecord, fu: MeetingFollowUp, done: (answer: string | null) => void
): void {
  // Without a project folder the run gets an empty folder of its own (Ruling 10), removed when it ends.
  let scratch: string | null = null;
  let settled = false;
  const finish = (answer: string | null): void => {
    if (settled) return;
    settled = true;
    if (scratch) removeScratch(scratch);
    done(answer);
  };
  try {
    const now = deps.now();
    const cwd = projectFolder(deps.hive, rec.projectId, deps.dir?.() ?? null) ?? (scratch = mkdtempSync(join(deps.scratchBase?.() ?? tmpdir(), RUN_SCRATCH_PREFIX)));
    deps.runs.enqueue({ meetingId: rec.id, q: fu.q, prompt: followUpPrompt(rec, fu), cwd, until: rec.deadline ?? now, now, onDone: finish });
  } catch (e) {
    noteFailure('meeting.followUp', e);
    finish(null);
  }
}

/** Kill every run of the meeting (its opinions round closed); their done(null) find nothing pending by then. */
export function cancelFollowUps(deps: MeetingSecretaryDeps, meetingId: string): void {
  try { deps.runs.cancel(meetingId); } catch (e) { noteFailure('meeting.followUpCancel', e); }
}

/**
 * A settled question's answer (or that there is none) to the member who asked it, and nobody else; in reply to the
 * question's message (`fu.askId`) when it is known.
 */
export function mailFollowUpAnswer(deps: MeetingSecretaryDeps, rec: MeetingRecord, fu: MeetingFollowUp): void {
  if (fu.answer === undefined && !fu.failed) return;
  const m = followUpAnswerMail(rec, fu);
  try {
    // An inform (not a note), so a busy member reads it at its next tool call; in the meeting's conversation, so a
    // plain reply to it still counts as the member's opinion.
    deps.hive.send({
      to: fu.member, act: 'inform', requires_reply: false, subject: m.subject, body: m.body,
      ...(fu.askId ? { in_reply_to: fu.askId } : {}), work: rec.projectId, conversation: rec.conversation
    }, 'system');
  } catch (e) { noteFailure('meeting.followUpMail', e); }
}

/** The question's first non-empty line, one-spaced, at most 80 characters: the saved paper's title. */
function titleLine(question: string): string {
  const line = (question.split(/\r?\n/).find((l) => l.trim()) ?? '').replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** Save the meeting's paper (when one came) beside the minutes; the path, or null. */
export function saveMeetingPaper(deps: MeetingSecretaryDeps, rec: MeetingRecord): string | null {
  if (!rec.research) return null;
  try {
    return deps.saveResearch({ projectId: rec.projectId, title: `Research: ${titleLine(rec.question)}`, text: rec.research.text, stamp: deps.now() });
  } catch (e) {
    noteFailure('meeting.research', e);
    return null;
  }
}

/**
 * A member's tagged question to the secretary (the store checked it is a member and the opinions round is open):
 * recorded, then its own run. Refused with the store's note for a meeting without a secretary, the third question
 * (`cap`) or an empty one. True: consumed.
 */
export function takeFollowUp(host: SecretaryHost, rec: MeetingRecord, msg: HiveMessage): boolean {
  const r = acceptFollowUp(rec, msg.from, msg.body, host.deps.now());
  if ('error' in r) return host.refuse(rec, msg, r.error);
  // The question's message id, so its answer (also one sent after a restart) replies to it.
  const fu: MeetingFollowUp = { ...r.fu, askId: msg.id };
  // Stored before the run is queued: a run that cannot start answers at once, and must find the question.
  const stored = host.changed({ ...r.rec, followUps: r.rec.followUps.map((f) => (f.q === fu.q ? fu : f)) });
  host.log({ kind: 'meeting-followup', meeting: rec.id, from: msg.from, id: msg.id, q: fu.q });
  // The secretary was archived, stopped or let go since the meeting began: no run on its behalf. The question fails
  // at once, and the asker is told so now rather than at the deadline.
  if (!liveSecretary(host.deps.hive)) { followUpDone(host, rec.id, fu.q, null); return true; }
  startFollowUp(host.deps, stored, fu, (answer) => followUpDone(host, rec.id, fu.q, answer));
  return true;
}

/**
 * A follow-up run ended (`answer` null: it failed, was killed or ran out). Only a question still pending is settled
 * and its asker mailed (one the round's close already marked failed is left alone); then the store settles the record.
 */
function followUpDone(host: SecretaryHost, id: string, q: number, answer: string | null): void {
  try {
    const rec = host.get(id);
    if (!rec) return;
    const next = answerFollowUp(rec, q, answer, host.deps.now());
    if (next === rec) return;
    const fu = next.followUps.find((f) => f.q === q);
    if (fu) mailFollowUpAnswer(host.deps, next, fu);
    host.log({ kind: 'meeting-followup-done', meeting: id, q, answered: fu?.answer !== undefined });
    host.settle(next);
  } catch (e) { noteFailure('meeting.followUpDone', e); }
}
