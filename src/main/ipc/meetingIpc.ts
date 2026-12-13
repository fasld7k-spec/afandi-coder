/**
 * IPC for the opinion meeting (meetingStore.ts): start one, list and read them,
 * and every owner action on an open one. The renderer names a meeting by its
 * id, never a path; every argument is checked here before the store sees it.
 */
import { ipcMain } from 'electron';
import {
  QUESTION_MAX, cleanProblems, currentRecommendation, isMeetingId, recommendationStaff, type MeetingRecord, type MeetingSummary,
  type MemberProblem, type OwnerResult
} from '../../shared/meeting';
import type { PlanSummary } from '../../shared/modelEstimate';
import { planSummary } from '../modelCostStore';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type MeetingIpcDeps = Pick<MainContext, 'meetingStore' | 'memberHealth'>;

const NOTE_MAX = 2000;
/** Ids (project, agent) are short names; anything longer is not one. */
const ID_MAX = 200;
/** More members or picks than any meeting has. */
const LIST_MAX = 100;

const bad: OwnerResult = { ok: false, error: 'bad input' };
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const shortId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= ID_MAX;
const capped = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null);

type StartInput = {
  projectId?: string; question: string; memberIds?: string[]; roundMs?: number; research?: boolean; researchMs?: number;
  followsId?: string; problems?: Record<string, MemberProblem>;
};

/** A list of agent ids as the renderer sends one, or null. */
const idList = (v: unknown): string[] | null => (Array.isArray(v) && v.length <= LIST_MAX && v.every(shortId) ? [...v] : null);

/**
 * The sheet's start input. `research` (the secretary's research step) is false when absent and refused when not a
 * boolean; `researchMs`, when given, must be a finite number (the store holds it to 1..15 minutes), else the default.
 * With `followsId` (a meeting id: «اجتماع جديد هنا» in an ended group) the project and members come from that
 * meeting; the round length and research, when given, are checked as above, else the store copies that meeting's;
 * `memberIds`, when given («ابدأ من غيرهم»), keeps only those of its members.
 * `problems` (what the health check found, meeting:health) keeps only known kinds; the store keeps the members' only.
 */
function startInput(v: unknown): StartInput | null {
  const i = (v ?? {}) as Record<string, unknown>;
  const question = capped(i.question, QUESTION_MAX);
  const problems = cleanProblems(i.problems);
  if (i.followsId !== undefined) {
    if (!isMeetingId(i.followsId) || question === null) return null;
    if (i.roundMs !== undefined && !finite(i.roundMs)) return null;
    if (i.research !== undefined && typeof i.research !== 'boolean') return null;
    if (i.researchMs !== undefined && !finite(i.researchMs)) return null;
    const only = i.memberIds === undefined ? undefined : idList(i.memberIds);
    if (only === null) return null;
    return {
      followsId: i.followsId, question,
      ...(finite(i.roundMs) ? { roundMs: i.roundMs } : {}),
      ...(typeof i.research === 'boolean' ? { research: i.research } : {}),
      ...(finite(i.researchMs) ? { researchMs: i.researchMs } : {}),
      ...(only ? { memberIds: only } : {}),
      ...(problems ? { problems } : {})
    };
  }
  const ids = idList(i.memberIds);
  if (!shortId(i.projectId) || question === null || !finite(i.roundMs)) return null;
  if (!ids) return null;
  if (i.research !== undefined && typeof i.research !== 'boolean') return null;
  if (i.researchMs !== undefined && !finite(i.researchMs)) return null;
  return {
    projectId: i.projectId, question, memberIds: ids, roundMs: i.roundMs, research: i.research === true,
    ...(finite(i.researchMs) ? { researchMs: i.researchMs } : {}),
    ...(problems ? { problems } : {})
  };
}

function picksOf(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length > LIST_MAX || !v.every((n) => Number.isInteger(n))) return null;
  return [...v] as number[];
}

export function registerMeetingIpc(deps: MeetingIpcDeps): void {
  const store = () => deps.meetingStore;
  /** An owner action, run only on a meeting id. */
  const on = (id: unknown, act: (id: string) => OwnerResult): OwnerResult => (isMeetingId(id) ? act(id) : bad);

  ipcMain.handle('meeting:start', (_evt, input: unknown): OwnerResult => {
    const i = startInput(input);
    return i ? store().start(i) : bad;
  });
  // Before a start: which of these members may not answer, and why (main/meetingHealth.ts; at most 15 s, never throws).
  ipcMain.handle('meeting:health', async (_evt, ids: unknown): Promise<Record<string, MemberProblem | null>> => {
    const list = idList(ids);
    if (!list) return {};
    try { return await deps.memberHealth(list); } catch { return {}; }
  });
  ipcMain.handle('meeting:list', (): MeetingSummary[] => store().list());
  ipcMain.handle('meeting:get', (_evt, id: unknown): MeetingRecord | null => (isMeetingId(id) ? store().get(id) : null));
  // G4: the app's estimate of the staff line the current recommendation carries; null when it carries none.
  ipcMain.handle('meeting:estimate', (_evt, id: unknown): PlanSummary | null => {
    const rec = isMeetingId(id) ? store().get(id) : null;
    const staff = rec ? recommendationStaff(currentRecommendation(rec)?.text) : '';
    return staff ? planSummary(staff) : null;
  });
  ipcMain.handle('meeting:ownerVotes', (_evt, id: unknown, picks: unknown): OwnerResult => {
    const p = picksOf(picks);
    return p ? on(id, (m) => store().ownerVotes(m, p)) : bad;
  });
  ipcMain.handle('meeting:note', (_evt, id: unknown, text: unknown): OwnerResult => {
    const t = capped(text, NOTE_MAX);
    return t !== null ? on(id, (m) => store().note(m, t)) : bad;
  });
  ipcMain.handle('meeting:closeRound', (_evt, id: unknown): OwnerResult => on(id, (m) => store().closeRound(m)));
  ipcMain.handle('meeting:approve', (_evt, id: unknown): OwnerResult => on(id, (m) => store().approve(m)));
  ipcMain.handle('meeting:requestChanges', (_evt, id: unknown, note: unknown): OwnerResult => {
    const t = capped(note, NOTE_MAX);
    return t !== null ? on(id, (m) => store().requestChanges(m, t)) : bad;
  });
  ipcMain.handle('meeting:pickOpinion', (_evt, id: unknown, n: unknown): OwnerResult =>
    (typeof n === 'number' && Number.isInteger(n) ? on(id, (m) => store().pickOpinion(m, n)) : bad));
  ipcMain.handle('meeting:askAgain', (_evt, id: unknown): OwnerResult => on(id, (m) => store().askAgain(m)));
  ipcMain.handle('meeting:end', (_evt, id: unknown): OwnerResult => on(id, (m) => store().end(m)));
  ipcMain.handle('meeting:archive', (_evt, id: unknown): OwnerResult => on(id, (m) => store().archive(m)));
  ipcMain.handle('meeting:unarchive', (_evt, id: unknown): OwnerResult => on(id, (m) => store().unarchive(m)));
  ipcMain.handle('meeting:markRead', (_evt, id: unknown, at: unknown): void => {
    if (!isMeetingId(id) || !finite(at)) return;
    store().markRead(id, at);
  });
}
