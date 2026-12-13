/**
 * The opinion meetings, shared by the chat view (the groups), the meeting
 * sheet («فيه اجتماع شغال») and the floor banner: one list read from main
 * (window.cth.meetingList), read again when a meeting changes
 * (meeting:changed) and when asked (refreshMeetings). Read only while someone
 * listens; reads are coalesced, as in chatContacts.ts.
 *
 * useMeetingFloorSync keeps the floor's `meeting` (the team in the boardroom)
 * in step with an open opinion meeting: `until` follows the round deadline
 * while the members write opinions or vote, and the floor empties once the
 * meeting is past the votes.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { MeetingSummary, MemberProblem } from '@shared/meeting';
import { useStore } from '@/store/store';
import { heldAmong, problemsFound, releaseWhy } from './meetingViewModel';

const EMPTY: MeetingSummary[] = [];
/** Changes closer together than this are read once. */
const COALESCE_MS = 150;

let meetings: MeetingSummary[] = EMPTY;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let reading = false;
let readAgain = false;

async function read(): Promise<void> {
  if (reading) { readAgain = true; return; }
  reading = true;
  try {
    const next = await window.cth.meetingList();
    meetings = Array.isArray(next) ? next : EMPTY;
    for (const l of listeners) l();
  } catch { /* keep what is shown */ } finally {
    reading = false;
    if (readAgain) { readAgain = false; refreshMeetings(); }
  }
}

/** Read the meetings again soon (coalesced). */
export function refreshMeetings(): void {
  if (timer || !listeners.size) return;
  timer = setTimeout(() => { timer = null; void read(); }, COALESCE_MS);
}

function start(): void {
  const off = window.cth.onMeetingChanged?.(() => refreshMeetings());
  unsubscribe = () => { off?.(); };
  void read();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(fn);
    if (listeners.size) return;
    unsubscribe?.();
    unsubscribe = null;
    if (timer) { clearTimeout(timer); timer = null; }
  };
}

const snapshot = (): MeetingSummary[] => meetings;

/** Recent meetings and any still open (open first, then newest), as last read. */
export function useMeetings(): MeetingSummary[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The rail's badge adds this: every unseen event in every group that is not archived (those are out of sight). */
export function useMeetingUnread(): number {
  const list = useMeetings();
  let n = 0;
  for (const m of list) if (!m.archived) n += m.unread;
  return n;
}

/** Steps in which the members sit in the boardroom. */
const ON_FLOOR: ReadonlySet<string> = new Set(['opinions', 'votes']);

type FloorMeeting = NonNullable<ReturnType<typeof useStore.getState>['meeting']>;

/**
 * Keep the floor's `meeting` on the open opinion meeting. On meeting:changed for
 * the meeting the floor shows (or showed: the floor's own timer may clear it when
 * a deadline passes, a moment before main moves the meeting to its next round),
 * `until` becomes the step deadline while the step is opinions or votes; past
 * the votes the floor is cleared. Another meeting on the floor is never touched.
 * After a reload the floor starts empty: then the open meeting (meetingList) is
 * tracked, and put back on the floor, while its step is opinions or votes.
 * A meeting in its research step is tracked but not seated (the members stay at
 * their desks while the secretary researches); a meeting the floor does not
 * track yet (one opened in research: the sheet seats no one) is picked up on its
 * meeting:changed while the floor is free, and seated when its opinions start.
 * Mounted once, by the stage.
 */
export function useMeetingFloorSync(): void {
  useEffect(() => {
    // The opinion meeting the floor shows or last showed.
    let tracked: FloorMeeting | null = null;
    const remember = (m: FloorMeeting | null) => { if (m?.meetingId) tracked = m; };
    remember(useStore.getState().meeting);
    const offStore = useStore.subscribe((s, prev) => { if (s.meeting !== prev.meeting) remember(s.meeting); });

    let alive = true;
    // After a reload: the floor shows nothing, but a round may still run.
    if (!useStore.getState().meeting) {
      void Promise.resolve(window.cth.meetingList()).catch(() => null).then((list) => {
        if (!alive || tracked || useStore.getState().meeting || !Array.isArray(list)) return;
        const m = list.find((x) => (ON_FLOOR.has(x.step) || x.step === 'research') && x.deadline !== null);
        if (!m || m.deadline === null) return;
        tracked = { projectId: m.projectId, name: m.projectName, members: m.members.map((x) => x.id), until: m.deadline, meetingId: m.id };
        if (ON_FLOOR.has(m.step) && m.deadline > Date.now()) useStore.getState().setMeeting(tracked);
      });
    }
    const offMeeting = window.cth.onMeetingChanged?.((id) => {
      // Another meeting on the floor is never touched; with none, an untracked meeting may be picked up below.
      if (tracked ? tracked.meetingId !== id : useStore.getState().meeting) return;
      void Promise.resolve(window.cth.meetingGet(id)).catch(() => null).then((rec) => {
        if (!alive) return;
        if (!tracked) {
          if (!rec || rec.id !== id || useStore.getState().meeting) return;
          if (!ON_FLOOR.has(rec.step) && rec.step !== 'research') return;
          tracked = { projectId: rec.projectId, name: rec.projectName, members: rec.members.map((x) => x.id), until: rec.deadline ?? Date.now(), meetingId: rec.id };
        }
        if (tracked.meetingId !== id) return;
        const cur = useStore.getState().meeting;
        const ours = !cur || cur.meetingId === id;
        if (rec && ON_FLOOR.has(rec.step) && rec.deadline !== null) {
          if (ours && cur?.until !== rec.deadline) useStore.getState().setMeeting({ ...tracked, until: rec.deadline });
          return;
        }
        // The research step: tracked, nobody walks; the opinions seat them.
        if (rec && rec.step === 'research') {
          if (cur?.meetingId === id) useStore.getState().setMeeting(null);
          return;
        }
        // Past the votes (or gone): the members go back to their desks.
        tracked = null;
        if (cur?.meetingId === id) useStore.getState().setMeeting(null);
      });
    });

    return () => {
      alive = false;
      offStore();
      offMeeting?.();
    };
  }, []);
}

/**
 * Meetings and stopped work («ينبهني ويرفعه عن الأعضاء», owner, 12 Dec 2026): which of `memberIds` a stop holds now
 * (control:heldAgents, read while `on`, again whenever the members change and on `recheck`; a failed read is nobody
 * held). The meeting sheet and «اجتماع جديد هنا» warn of them and release them before the start (releaseHeld).
 */
export function useHeldMembers(memberIds: readonly string[], on: boolean): { held: string[]; recheck: () => void } {
  const [all, setAll] = useState<string[]>([]);
  const [tick, setTick] = useState(0);
  const key = memberIds.join('\n');
  useEffect(() => {
    if (!on) { setAll([]); return; }
    let live = true;
    void Promise.resolve()
      .then(() => window.cth.controlHeldAgents())
      .catch(() => [])
      .then((ids) => { if (live) setAll(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []); });
    return () => { live = false; };
  }, [on, key, tick]);
  const recheck = useCallback(() => setTick((n) => n + 1), []);
  return { held: on ? heldAmong(memberIds, all) : [], recheck };
}

/**
 * Lift the stops for a meeting's held members, just before it starts; the rest of the floor stays stopped. Who is held
 * is read again now (a Stop all pressed while the box was open, or a Start before the first read, is still caught); if
 * that read fails, `cached` (useHeldMembers' list) stands. The manager's mail names the meeting by its question.
 * Null when done (or nobody was held), else main's reason: the meeting does not start then.
 */
export async function releaseHeld(memberIds: readonly string[], cached: readonly string[], question: string): Promise<string | null> {
  let now: readonly string[] = cached;
  try {
    const fresh = await window.cth.controlHeldAgents();
    if (Array.isArray(fresh)) now = fresh.filter((x): x is string => typeof x === 'string');
  } catch { /* the list read when the box opened stands */ }
  const held = heldAmong(memberIds, now);
  if (!held.length) return null;
  const r = await window.cth.controlReleaseAgents(held, releaseWhy(question));
  return r?.ok ? null : (r?.error || 'release failed');
}

/**
 * Before a meeting starts (owner, 2026-12-12): which of `memberIds` may not answer, and why (meeting:health: login
 * expired, model gone, engine not installed; main waits at most 15 s). Only real problems of these members; a failed
 * check is none, so it never stops a start.
 */
export async function checkMembers(memberIds: readonly string[]): Promise<Record<string, MemberProblem>> {
  if (!memberIds.length) return {};
  try {
    return problemsFound(await window.cth.meetingHealth([...memberIds]), memberIds);
  } catch {
    return {};
  }
}
