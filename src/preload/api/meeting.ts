import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { MeetingRecord, MeetingSummary, MemberProblem, OwnerResult } from '../../shared/meeting';
import type { PlanSummary } from '../../shared/modelEstimate';

/** The opinion meeting (main/ipc/meetingIpc.ts, main/meetingStore.ts). Part of `window.cth` (see ../index.ts). */
export const meetingApi = {
  /**
   * Start a meeting on a project: the question, the members (agent ids), the time per round, and whether the
   * secretary researches first (`research`, false when left out) with the research step's length (`researchMs`).
   * Or, with `followsId` («اجتماع جديد هنا»), the next meeting in that ended meeting's group: its project and live
   * members, its round length and research unless given; with `memberIds` only those of them («ابدأ من غيرهم»).
   * `problems`: what meetingHealth found for the members, kept on the record (the group shows it by their names).
   */
  meetingStart: (i: {
    projectId: string; question: string; memberIds: string[]; roundMs: number; research?: boolean; researchMs?: number;
    problems?: Record<string, MemberProblem>;
  } | {
    followsId: string; question: string; roundMs?: number; research?: boolean; researchMs?: number; memberIds?: string[];
    problems?: Record<string, MemberProblem>;
  }): Promise<OwnerResult> =>
    ipcRenderer.invoke('meeting:start', i),
  /** Before a start: each member's problem (login expired, model gone, engine not installed), or null; at most 15 s. */
  meetingHealth: (ids: string[]): Promise<Record<string, MemberProblem | null>> => ipcRenderer.invoke('meeting:health', ids),
  /** Recent meetings and any still open: open first, then newest. */
  meetingList: (): Promise<MeetingSummary[]> => ipcRenderer.invoke('meeting:list'),
  /** One meeting's whole record, or null. */
  meetingGet: (id: string): Promise<MeetingRecord | null> => ipcRenderer.invoke('meeting:get', id),
  /** The app's estimate of the staff line in the current recommendation (G4), or null when it has none. */
  meetingEstimate: (id: string): Promise<PlanSummary | null> => ipcRenderer.invoke('meeting:estimate', id),
  /** The owner's own votes (opinion numbers). */
  meetingOwnerVotes: (id: string, picks: number[]): Promise<OwnerResult> => ipcRenderer.invoke('meeting:ownerVotes', id, picks),
  /** A note from the owner to the meeting. */
  meetingNote: (id: string, text: string): Promise<OwnerResult> => ipcRenderer.invoke('meeting:note', id, text),
  /** Close the opinions or votes round now, without the members still out. */
  meetingCloseRound: (id: string): Promise<OwnerResult> => ipcRenderer.invoke('meeting:closeRound', id),
  /** Approve the manager's recommendation. */
  meetingApprove: (id: string): Promise<OwnerResult> => ipcRenderer.invoke('meeting:approve', id),
  /** Ask the manager to change the recommendation. */
  meetingRequestChanges: (id: string, note: string): Promise<OwnerResult> => ipcRenderer.invoke('meeting:requestChanges', id, note),
  /** Go with one member's opinion (its number) instead. */
  meetingPickOpinion: (id: string, n: number): Promise<OwnerResult> => ipcRenderer.invoke('meeting:pickOpinion', id, n),
  /** Ask the manager again when it has not answered. */
  meetingAskAgain: (id: string): Promise<OwnerResult> => ipcRenderer.invoke('meeting:askAgain', id),
  /** End the meeting with no decision. */
  meetingEnd: (id: string): Promise<OwnerResult> => ipcRenderer.invoke('meeting:end', id),
  /** Archive an ended meeting's group (an open one is refused: 'open'). */
  meetingArchive: (id: string): Promise<OwnerResult> => ipcRenderer.invoke('meeting:archive', id),
  /** Bring an archived meeting's group back among the contacts. */
  meetingUnarchive: (id: string): Promise<OwnerResult> => ipcRenderer.invoke('meeting:unarchive', id),
  /** The owner read a meeting up to `at`. */
  meetingMarkRead: (id: string, at: number): Promise<void> => ipcRenderer.invoke('meeting:markRead', id, at),
  /** A meeting changed. */
  onMeetingChanged: (cb: (id: string) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, id: string) => cb(id);
    ipcRenderer.on('meeting:changed', listener);
    return () => ipcRenderer.removeListener('meeting:changed', listener);
  }
};
