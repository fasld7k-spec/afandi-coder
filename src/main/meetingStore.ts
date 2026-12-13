/**
 * The opinion meeting's records and their running: `<userData>/meetings/<id>.json`,
 * one file per meeting (shared/meeting.ts says what a record is).
 *
 * - The store, not god, runs each meeting: it sends every step's mail
 *   (shared/meetingMail.ts), takes the members' replies before normal routing
 *   (`accept`, called by router.routeOnce through hive.setMeetingIntercept), so
 *   an opinion or a vote never wakes god, and drives the deadlines with one
 *   timer for the earliest open one.
 * - Mail to members and god goes from 'human' (act 'request', the project as
 *   `work`, the meeting's conversation), so it reaches a busy agent mid-turn;
 *   notes about a reply that was not counted go from 'system'.
 * - When a round closes, its asks still unread are withdrawn (filed under
 *   inbox/.done with a `meeting-ask-withdrawn` log line). God's recommendation
 *   requests are kept apart (`godAskIds`): the previous one is withdrawn before
 *   he is asked again, and all of them once the meeting leaves `recommending`.
 * - God's plain mail is his recommendation only when it is addressed to the
 *   owner and in reply to one of those requests, and then only provisionally
 *   (a tagged one replaces it until the owner acts); his other mail in the
 *   meeting's thread (plans, progress) passes on as usual.
 * - A plain late reply to a meeting that ended in the last MEETING_LIST_DAYS
 *   days (in reply to one of its asks, or in its conversation with no reply-to)
 *   gets the closed note instead of going on to god.
 * - Minutes go to `<hive>/projects/<project>/meetings/<stamp>-<id>.md` when the
 *   meeting is approved or closed; the secretary's paper, when one came, is saved
 *   beside them (main/researchSave.ts, through deps.saveResearch).
 * - With research on and a live secretary the meeting opens in `research`: the
 *   secretary alone is asked (main/meetingSecretary.ts). Its tagged paper, the
 *   owner's skip or the deadline opens `opinions`, whose asks go out on entering it
 *   (stepMail), whichever way the meeting got there.
 * - A member's tagged question to the secretary starts one headless run
 *   (deps.runs, main/secretaryRuns.ts); the answer goes to the asker alone. A
 *   pending question holds the member open (allIn); leaving `opinions` by any
 *   path marks the pending ones failed, then cancels the runs; a restart marks
 *   them failed too and tells their askers (resume). A research request that
 *   cannot be sent opens `opinions` at once ('no-secretary').
 * - The owner may archive an ended meeting's group (`archivedAt`, `archive` / `unarchive`): a flag, never a delete;
 *   an open meeting is refused. A group holds a series of meetings (`seriesId`): «اجتماع جديد هنا» starts one that
 *   follows the newest (`start` with `followsId`: same project and live members, its context line in each first ask),
 *   and archive / unarchive act on the whole series.
 * - Writes are `.tmp` then rename; a broken record is skipped; last-read times
 *   live in `<dir>/read.json`. Nothing here throws; failures go to noteFailure.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HiveManager } from './hive';
import type { HiveMessage } from './hive/types';
import type { SecretaryRuns } from './secretaryRuns';
import { noteFailure } from '../core/failureLog';
import { parseProjects } from '../shared/projects';
import { isTempAgentId } from '../shared/tempAgent';
import { isOfficeStaff, SECRETARY_ID } from '../shared/officeStaff';
import {
  MEETING_LIST_DAYS, MEETING_RESEARCH_MS, MEETING_ROUND_MS, QUESTION_MAX, acceptOpinion, acceptRecommendation,
  acceptResearch, acceptVotes, addNote, advance, allIn, approve, askAgain, cleanLeft, cleanProblems, endMeeting, failPending,
  followContext, isMeetingId, isOpen, meetingEvents, meetingId, newMeeting, parseVotesLine, pickOpinion, requestChanges,
  seriesIdOf, seriesMemberIds, setOwnerVotes, skipResearch, unreadOf, voters,
  type MeetingLeftOut, type MeetingLeftWhy, type MeetingMember, type MeetingRecord, type MeetingStep, type MeetingSummary,
  type MeetingTag, type OwnerResult
} from '../shared/meeting';
import type { AgentProvider } from '../shared/agentProvider';
import {
  changeRequestMail, closedNote, followUpsOffered, goAheadMail, minutesMarkdown, opinionAsk, recommendRequest,
  researchRequest, voteAsk
} from '../shared/meetingMail';
import {
  RESEARCH_MAX_MS, RESEARCH_MIN_MS, cancelFollowUps, liveSecretary, mailFollowUpAnswer, saveMeetingPaper, takeFollowUp,
  type SecretaryHost
} from './meetingSecretary';

/**
 * An employee as the roster (roster.json, main/roster.ts) has it, read for one with no registry row yet: one who has
 * never started here. `archived`: on the roster's archived list, or retired.
 */
export interface RosterMember {
  name?: string; provider?: string; cwd?: string; role?: string;
  archived?: boolean; isGod?: boolean; isAssistant?: boolean; isSecretary?: boolean;
}

export interface MeetingStoreDeps {
  dir: () => string | null;                               // <userData>/meetings
  hive: Pick<HiveManager, 'send' | 'registry' | 'settleInbox' | 'root' | 'appendLog' | 'enrollSleeping'>;
  /**
   * The roster's entry for an id the registry does not have, or null (main/index.ts reads roster.json). Left out:
   * such an id is left out of a meeting as unknown, as before.
   */
  rosterRow?: (id: string) => RosterMember | null;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
  emit: (id: string) => void;                             // 'meeting:changed'
  /** The follow-up runs (main/secretaryRuns.ts). */
  runs: Pick<SecretaryRuns, 'enqueue' | 'cancel'>;
  /** Save a research paper (main/researchSave.ts saveResearchPaper); its path, or null. */
  saveResearch(i: { projectId: string; title: string; text: string; stamp: number }): string | null;
  /** Where a follow-up run without a project folder gets its scratch folder; the OS temp folder when left out. */
  scratchBase?: () => string;
}

const READ_FILE = 'read.json';
const DAY_MS = 24 * 60 * 60_000;
/** setTimeout's longest wait. */
const MAX_TIMER_MS = 0x7fffffff;
const ROUND_MIN_MS = 60_000;
const ROUND_MAX_MS = 60 * 60_000;
const STEPS: readonly MeetingStep[] = ['research', 'opinions', 'votes', 'recommending', 'awaiting-owner', 'approved', 'closed'];
const SAFE_PART = /^[A-Za-z0-9_.-]+$/;

type Mail = { subject: string; body: string };
type Why = 'closed' | 'early' | 'own-vote' | 'not-member' | 'empty' | 'cap' | 'not-secretary';
/** The step in which each kind of tagged reply is taken: before it, the reply is early. */
const KIND_STEP: Record<MeetingTag['kind'], MeetingStep> = {
  opinion: 'opinions', votes: 'votes', recommendation: 'recommending', research: 'research', 'ask-secretary': 'opinions'
};

/** A record read from disk, kept only when its shape is a meeting's. */
function asRecord(v: unknown, id: string): MeetingRecord | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const arrays = ['members', 'opinions', 'votes', 'ownerVotes', 'notes', 'recommendations', 'log'];
  if (r.v !== 1 || r.id !== id || !STEPS.includes(r.step as MeetingStep)) return null;
  if (!arrays.every((k) => Array.isArray(r[k])) || !r.asks || typeof r.asks !== 'object') return null;
  if (typeof r.conversation !== 'string' || typeof r.projectId !== 'string' || !Number.isFinite(r.createdAt)) return null;
  // Records written before the id lists existed.
  for (const k of ['askIds', 'godAskIds', 'followUps']) if (!Array.isArray(r[k])) r[k] = [];
  // Records written before the research step.
  if (typeof r.researchMs !== 'number' || !Number.isFinite(r.researchMs) || r.researchMs <= 0) r.researchMs = MEETING_RESEARCH_MS;
  // Records written before the archive flag lack it (not archived); a value that is not a time is dropped.
  if (r.archivedAt !== undefined && !Number.isFinite(r.archivedAt)) delete r.archivedAt;
  // Records written before series lack the series id (their own series); one that is not a meeting id is dropped.
  if (r.seriesId !== undefined && !isMeetingId(r.seriesId)) delete r.seriesId;
  if (r.context !== undefined && typeof r.context !== 'string') delete r.context;
  // Records written before the left-out list lack it; a broken one keeps its good entries, else is dropped.
  if (r.left !== undefined) {
    const left = cleanLeft(r.left);
    if (left) r.left = left; else delete r.left;
  }
  // Records written before the health check lack the problems; a broken one is dropped (cleanProblems: members only).
  if (r.problems !== undefined) {
    const problems = cleanProblems(r.problems, (r.members as Array<{ id?: unknown }>).map((m) => String(m?.id ?? '')));
    if (problems) r.problems = problems; else delete r.problems;
  }
  return v as MeetingRecord;
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text, 'utf8');
  renameSync(`${file}.tmp`, file);
}

const fail = (error: string): OwnerResult => ({ ok: false, error });
/** A model step's result as the owner helper takes it: the record, or the error. */
const settled = (r: { rec: MeetingRecord } | { error: string }): MeetingRecord | string => ('error' in r ? r.error : r.rec);
const isMember = (rec: MeetingRecord, id: string): boolean => rec.members.some((m) => m.id === id);
/**
 * The meeting asked its secretary for research: its reason for no paper is not 'off', or (a record that keeps no
 * reason: written before the research step, or ended while the secretary was searching) it has a paper or logged
 * the request.
 */
const askedResearch = (rec: MeetingRecord): boolean => (rec.researchSkipped !== undefined
  ? rec.researchSkipped !== 'off'
  : !!rec.research || rec.log.some((l) => l.what === 'research requested'));
/**
 * Why a ticked id is not seated, or null to seat it. Members are workers: never the manager, his prep assistant or
 * the secretary (it researches for them), never a temp, never an archived (or retired) agent.
 */
function leftWhy(
  id: string,
  seat: { archived?: boolean; isGod?: boolean; isAssistant?: boolean; isSecretary?: boolean } | null | undefined,
  godId: string | null
): MeetingLeftWhy | null {
  if (!seat) return 'unknown';
  if (id === godId || seat.isGod) return 'manager';
  if (isOfficeStaff(seat)) return 'office-staff';
  if (isTempAgentId(id)) return 'temp';
  if (seat.archived) return 'archived';
  return null;
}
/** The record without its archive flag. */
const unarchived = (rec: MeetingRecord): MeetingRecord => { const back = { ...rec }; delete back.archivedAt; return back; };
/** How an ended meeting ended, as its summary carries it: a picked opinion with its author's name (else id). */
function outcomeOf(rec: MeetingRecord): NonNullable<MeetingSummary['outcome']> {
  const o = rec.outcome as NonNullable<MeetingRecord['outcome']>;
  if (o.kind !== 'picked') return { kind: o.kind };
  const member = rec.opinions.find((x) => x.n === o.opinion)?.member;
  if (member === undefined) return { kind: 'picked' };
  return { kind: 'picked', name: rec.members.find((m) => m.id === member)?.name ?? member };
}

export class MeetingStore {
  private cache: { dir: string; recs: Map<string, MeetingRecord> } | null = null;
  private read: { dir: string; times: Map<string, number> } | null = null;
  private timer: unknown = null;

  /** What the follow-up questions (main/meetingSecretary.ts) use of the store. */
  private readonly secretaryHost: SecretaryHost;

  constructor(private readonly deps: MeetingStoreDeps) {
    this.secretaryHost = {
      deps,
      get: (id) => this.get(id),
      changed: (rec) => this.changed(rec),
      // A settled question may complete the opinions round: then it closes, as for the last opinion.
      settle: (rec) => { if (rec.step === 'opinions' && allIn(rec)) { this.save(rec); this.advanceOne(rec); } else this.changed(rec); },
      refuse: (rec, msg, why) => this.refuse(rec, msg, why),
      log: (event) => this.log(event)
    };
  }

  // — records on disk —

  /** Every record in the folder, read once per folder; null with no folder. */
  private records(): Map<string, MeetingRecord> | null {
    const dir = this.deps.dir();
    if (!dir) return null;
    if (this.cache?.dir === dir) return this.cache.recs;
    const recs = new Map<string, MeetingRecord>();
    let files: string[] = [];
    try { files = readdirSync(dir); } catch (e) { if ((e as { code?: unknown }).code !== 'ENOENT') noteFailure('meeting.list', e); }
    for (const f of files) {
      const id = f.endsWith('.json') ? f.slice(0, -'.json'.length) : '';
      if (!isMeetingId(id)) continue;
      try {
        const rec = asRecord(JSON.parse(readFileSync(join(dir, f), 'utf8')), id);
        if (rec) recs.set(id, rec);
        else noteFailure('meeting.read', new Error(`${f} is not a meeting record`));
      } catch (e) { noteFailure('meeting.read', e); }
    }
    this.cache = { dir, recs };
    return recs;
  }

  private save(rec: MeetingRecord): void {
    const recs = this.records();
    const dir = this.deps.dir();
    if (!recs || !dir) return;
    recs.set(rec.id, rec);
    try { writeAtomic(join(dir, `${rec.id}.json`), JSON.stringify(rec, null, 2)); } catch (e) { noteFailure('meeting.write', e); }
  }

  /** Save, re-arm the timer, tell the renderer. */
  private changed(rec: MeetingRecord): MeetingRecord {
    this.save(rec);
    this.arm();
    try { this.deps.emit(rec.id); } catch { /* the view reads again later */ }
    return rec;
  }

  // — the floor —

  private godId(): string {
    try { return this.deps.hive.registry().godId ?? 'god'; } catch { return 'god'; }
  }

  /** The office secretary's row (its flag), whoever's id it is under. */
  private isSecretary(id: string): boolean {
    try { return this.deps.hive.registry().agents[id]?.isSecretary === true; } catch { return false; }
  }

  private isGod(id: string): boolean {
    try {
      const reg = this.deps.hive.registry();
      return id === reg.godId || reg.agents[id]?.isGod === true;
    } catch { return false; }
  }

  /** The roster's entry for `id` (deps.rosterRow), or null: none given, not on it, or the read failed. */
  private rosterRow(id: string): RosterMember | null {
    try { return this.deps.rosterRow?.(id) ?? null; } catch (e) { noteFailure('meeting.roster', e); return null; }
  }

  /** An agent on the roster that was not archived: mail to it can be read. */
  private reachable(id: string): boolean {
    try { const row = this.deps.hive.registry().agents[id]; return !!row && !row.archived; } catch { return false; }
  }

  /** A step's mail from 'human'; the message id, or null when it could not be sent. */
  private mail(to: string, m: Mail, rec: MeetingRecord): string | null {
    try {
      return this.deps.hive.send({ to, act: 'request', subject: m.subject, body: m.body, work: rec.projectId, conversation: rec.conversation }, 'human').id;
    } catch (e) {
      noteFailure('meeting.mail', e);
      return null;
    }
  }

  /** A short note from 'system' to the sender of a reply. */
  private tell(to: string, m: Mail, inReplyTo: string): void {
    try {
      this.deps.hive.send({ to, act: 'note', requires_reply: false, subject: m.subject, body: m.body, in_reply_to: inReplyTo }, 'system');
    } catch (e) { noteFailure('meeting.note', e); }
  }

  private log(event: Record<string, unknown>): void {
    try { this.deps.hive.appendLog(event); } catch { /* best effort */ }
  }

  /** File one ask if it is still unread. */
  private withdrawOne(rec: MeetingRecord, member: string, askId: string): void {
    try {
      if (this.deps.hive.settleInbox(member, Number.POSITIVE_INFINITY, new Set([askId])).moved > 0) {
        this.log({ kind: 'meeting-ask-withdrawn', meeting: rec.id, member, id: askId });
      }
    } catch (e) { noteFailure('meeting.withdraw', e); }
  }

  /** File the asks of a closing round that are still unread. */
  private withdraw(rec: MeetingRecord): void {
    for (const [member, askId] of Object.entries(rec.asks)) this.withdrawOne(rec, member, askId);
  }

  /** File every recommendation request to god that is still unread. */
  private withdrawGod(rec: MeetingRecord): void {
    if (!rec.godAskIds.length) return;
    const god = this.godId();
    for (const askId of rec.godAskIds) this.withdrawOne(rec, god, askId);
  }

  // — steps and their mail —

  /**
   * Ask god for the recommendation (or, with `changeNote`, for changes to it); one more ask counted.
   * The earlier requests still unread are withdrawn first, so only the newest waits in his inbox.
   */
  private askGod(rec: MeetingRecord, changeNote?: string): MeetingRecord {
    this.withdrawGod(rec);
    const god = this.godId();
    let name = 'Manager';
    try { name = this.deps.hive.registry().agents[god]?.name || name; } catch { /* the default */ }
    const sent = this.mail(god, changeNote !== undefined ? changeRequestMail(rec, changeNote) : recommendRequest(rec, name), rec);
    return { ...rec, godAsks: rec.godAsks + 1, ...(sent ? { godAskIds: [...rec.godAskIds, sent] } : {}) };
  }

  private minutesFile(rec: MeetingRecord): string | null {
    const root = this.deps.hive.root();
    if (!root || !SAFE_PART.test(rec.projectId) || rec.projectId === '..' || rec.projectId === '.') return null;
    const stamp = new Date(rec.createdAt).toISOString().replace(/[:.]/g, '-').slice(0, 16);
    return join(root, 'projects', rec.projectId, 'meetings', `${stamp}-${rec.id}.md`);
  }

  private writeMinutes(rec: MeetingRecord): MeetingRecord {
    const file = this.minutesFile(rec);
    if (!file) return rec;
    try {
      const agents = this.deps.hive.registry().agents;
      writeAtomic(file, minutesMarkdown(rec, (id) => agents[id]?.name ?? id));
      return { ...rec, minutesPath: file };
    } catch (e) {
      noteFailure('meeting.minutes', e);
      this.log({ kind: 'meeting-minutes-failed', meeting: rec.id });
      return rec;
    }
  }

  /** The mail of the step `rec` has just entered; the record with the new asks (and minutes path). */
  private stepMail(rec: MeetingRecord, changeNote?: string): MeetingRecord {
    switch (rec.step) {
      case 'opinions': {
        // After the paper, the owner's skip, the research deadline, or at once: the same asks.
        const asks: Record<string, string> = {};
        for (const m of rec.members) {
          if (!this.reachable(m.id)) { this.log({ kind: 'meeting-ask-skipped', meeting: rec.id, member: m.id }); continue; }
          const sent = this.mail(m.id, opinionAsk(rec, m), rec);
          if (sent) asks[m.id] = sent;
        }
        return { ...rec, asks, askIds: [...rec.askIds, ...Object.values(asks)] };
      }
      case 'votes': {
        const asks: Record<string, string> = {};
        for (const id of voters(rec)) {
          const member = rec.members.find((m) => m.id === id) as MeetingMember;
          // An archived or removed member counts as not answered; its mail would only rot.
          if (!this.reachable(id)) { this.log({ kind: 'meeting-ask-skipped', meeting: rec.id, member: id }); continue; }
          const sent = this.mail(id, voteAsk(rec, member), rec);
          if (sent) asks[id] = sent;
        }
        return { ...rec, asks, askIds: [...rec.askIds, ...Object.values(asks)] };
      }
      case 'recommending':
        return this.askGod(rec, changeNote);
      case 'approved': {
        this.savePaper(rec);
        const done = this.writeMinutes(rec);
        const picked = rec.outcome?.kind === 'picked' ? rec.outcome.opinion : null;
        const course = picked !== null
          ? rec.opinions.find((o) => o.n === picked)?.text ?? ''
          : ([...rec.recommendations].reverse().find((r) => !r.replaced) ?? rec.recommendations[rec.recommendations.length - 1])?.text ?? '';
        this.mail(this.godId(), goAheadMail(done, course, done.minutesPath ?? this.minutesFile(rec) ?? ''), rec);
        return done;
      }
      case 'closed':
        this.savePaper(rec);
        return this.writeMinutes(rec);
      default:
        return rec;
    }
  }

  private savePaper(rec: MeetingRecord): void {
    const file = saveMeetingPaper(this.deps, rec);
    if (file) this.log({ kind: 'meeting-research-saved', meeting: rec.id, path: file });
  }

  /**
   * Store `after`, a change of `before`; on a step change withdraw the closing round's asks (the research request
   * too) and send the new step's mail. Leaving `opinions`: the pending questions to the secretary are marked failed
   * and stored first, then their runs are cancelled (whose done(null) so find nothing pending).
   */
  private move(before: MeetingRecord, after: MeetingRecord, changeNote?: string): MeetingRecord {
    if (after.step === before.step) return this.changed(after);
    // Read before the step: `after.asks` is already empty (every step change clears it).
    if (before.step === 'research' || before.step === 'opinions' || before.step === 'votes' || after.step === 'closed') this.withdraw(before);
    // Leaving `recommending` by any way (an answer, his silence, the end): none of god's requests is wanted any more.
    if (after.step !== 'recommending') this.withdrawGod(before);
    const leftOpinions = before.step === 'opinions';
    const next = leftOpinions ? failPending(after, this.deps.now()) : after;
    this.save(next);
    if (leftOpinions) cancelFollowUps(this.deps, before.id);
    return this.changed(this.stepMail(next, changeNote));
  }

  /** Close the record's current round now (deadline, everyone in, or the owner). */
  private advanceOne(rec: MeetingRecord): MeetingRecord {
    const next = advance(rec, this.deps.now());
    if (next === rec) return rec;
    // God has not answered yet: ask once more, same step.
    if (next.step === 'recommending' && rec.step === 'recommending') return this.changed(this.askGod(next));
    return this.move(rec, next);
  }

  // — the timer —

  private arm(): void {
    if (this.timer !== null) {
      try { this.deps.clearTimer(this.timer); } catch { /* gone */ }
      this.timer = null;
    }
    const recs = this.records();
    if (!recs) return;
    let next = Number.POSITIVE_INFINITY;
    for (const r of recs.values()) if (isOpen(r) && r.deadline !== null) next = Math.min(next, r.deadline);
    if (!Number.isFinite(next)) return;
    const ms = Math.min(MAX_TIMER_MS, Math.max(0, next - this.deps.now()));
    try {
      const h: unknown = this.deps.setTimer(() => { if (this.timer === h) this.timer = null; this.tick(); }, ms);
      this.timer = h;
    } catch (e) { noteFailure('meeting.timer', e); }
  }

  /** Advance every open record whose deadline has passed, then re-arm. */
  private tick(): void {
    try {
      const now = this.deps.now();
      for (const r of [...(this.records()?.values() ?? [])]) {
        if (isOpen(r) && r.deadline !== null && r.deadline <= now) this.advanceOne(r);
      }
    } catch (e) { noteFailure('meeting.tick', e); }
    this.arm();
  }

  /**
   * Read the records again, move on the overdue ones, arm the timer (app start). A question to the secretary still
   * pending lost its run with the old process: it is marked failed first, its asker is told the secretary could not
   * answer, and an opinions round that now has everyone in closes.
   */
  resume(): void {
    this.cache = null;
    try {
      const now = this.deps.now();
      for (const r of [...(this.records()?.values() ?? [])]) {
        if (!isOpen(r)) continue;
        const pending = new Set(r.followUps.filter((f) => f.answer === undefined && !f.failed).map((f) => f.q));
        const next = failPending(r, now);
        if (next === r) continue;
        this.save(next);
        for (const fu of next.followUps) if (pending.has(fu.q)) mailFollowUpAnswer(this.deps, next, fu);
        this.log({ kind: 'meeting-followups-orphaned', meeting: r.id, qs: [...pending] });
        if (next.step === 'opinions' && allIn(next)) this.advanceOne(next);
      }
    } catch (e) { noteFailure('meeting.resume', e); }
    this.tick();
  }

  // — replies from the agents —

  /** Take a reply to a meeting before normal routing. True: consumed (filed, never delivered). */
  accept(msg: HiveMessage): boolean {
    try {
      return msg.meeting ? this.acceptTagged(msg, msg.meeting) : this.acceptPlain(msg);
    } catch (e) {
      noteFailure('meeting.accept', e);
      return !!msg.meeting;
    }
  }

  private acceptTagged(msg: HiveMessage, tag: MeetingTag): boolean {
    const rec = this.records()?.get(tag.id);
    if (!rec) {
      this.tell(msg.from, {
        subject: `Meeting ${tag.id}: not counted`,
        body: `There is no meeting ${tag.id}, so your reply was not counted. Nothing is needed from you for it.`
      }, msg.id);
      this.log({ kind: 'meeting-reply-refused', meeting: tag.id, from: msg.from, id: msg.id, why: 'no-meeting' });
      return true;
    }
    if (!isOpen(rec)) return this.refuse(rec, msg, 'closed');
    if (tag.kind === 'research') return this.takeResearch(rec, msg);
    // A reply for a round that has not opened yet (a vote while opinions are written).
    const early = STEPS.indexOf(rec.step) < STEPS.indexOf(KIND_STEP[tag.kind]);
    if (tag.kind === 'ask-secretary') {
      if (!isMember(rec, msg.from)) return this.refuse(rec, msg, 'not-member');
      return early ? this.refuse(rec, msg, 'early') : takeFollowUp(this.secretaryHost, rec, msg);
    }
    if (tag.kind === 'recommendation') {
      if (!this.isGod(msg.from)) return this.refuse(rec, msg, 'not-member');
      return early ? this.refuse(rec, msg, 'early') : this.takeRecommendation(rec, msg, false);
    }
    if (!isMember(rec, msg.from)) return this.refuse(rec, msg, 'not-member');
    if (early) return this.refuse(rec, msg, 'early');
    if (tag.kind === 'opinion') return this.takeOpinion(rec, msg);
    return this.takeVotes(rec, msg, tag.votes ?? [], 'not-member');
  }

  /** God's mail to the owner (or himself) in reply to one of his recommendation requests. */
  private godAnswers(rec: MeetingRecord, msg: HiveMessage): boolean {
    const toOwner = msg.to === 'human' || msg.to === 'god' || this.isGod(msg.to);
    return toOwner && !!msg.in_reply_to && rec.godAskIds.includes(msg.in_reply_to);
  }

  /**
   * A reply without the flags. For the open meeting: a member's reply to the
   * current ask or in the meeting's conversation; god's only as godAnswers says
   * (his plans and progress in the thread are not a recommendation). Else a late
   * reply to a meeting that ended lately. Anything else is not the meeting's.
   */
  private acceptPlain(msg: HiveMessage): boolean {
    const rec = this.open();
    const taken = rec ? this.plainForOpen(rec, msg) : null;
    return taken ?? this.plainForEnded(msg);
  }

  /** A plain reply for the open meeting; null when it is not linked to it. */
  private plainForOpen(rec: MeetingRecord, msg: HiveMessage): boolean | null {
    if (this.isGod(msg.from)) {
      if (!this.godAnswers(rec, msg)) return null;
      const wanted = rec.step === 'recommending' || (rec.step === 'awaiting-owner' && rec.godSilent);
      return wanted ? this.takeRecommendation(rec, msg, true) : false;
    }
    const linked = (!!msg.in_reply_to && Object.values(rec.asks).includes(msg.in_reply_to)) || msg.conversation === rec.conversation;
    if (!linked) return null;
    if (!isMember(rec, msg.from)) return false;
    if (rec.step === 'opinions') return this.takeOpinion(rec, msg);
    if (rec.step !== 'votes') return this.refuse(rec, msg, 'closed');
    if (!rec.opinions.some((o) => o.member === msg.from)) return this.refuse(rec, msg, 'closed');
    const picks = parseVotesLine(msg.body);
    return picks === null ? this.refuse(rec, msg, 'empty') : this.takeVotes(rec, msg, picks, 'closed');
  }

  /**
   * A plain late reply to a meeting that ended in the last MEETING_LIST_DAYS days:
   * a member's in reply to one of its asks, or in its conversation with no reply-to
   * (a reply to other mail in that thread, such as god's orders after the approval,
   * passes on); god's in reply to one of his recommendation requests (never his
   * reports on the approved work). Answered with the closed note; false when none matches.
   */
  private plainForEnded(msg: HiveMessage): boolean {
    const since = this.deps.now() - MEETING_LIST_DAYS * DAY_MS;
    const ended = [...(this.records()?.values() ?? [])]
      .filter((r) => !isOpen(r) && (r.outcome?.at ?? r.createdAt) >= since)
      .sort((a, b) => b.createdAt - a.createdAt);
    const replyTo = msg.in_reply_to;
    const god = this.isGod(msg.from);
    for (const rec of ended) {
      const linked = god
        ? !!replyTo && rec.godAskIds.includes(replyTo)
        : isMember(rec, msg.from) && ((!!replyTo && rec.askIds.includes(replyTo)) || (!replyTo && msg.conversation === rec.conversation));
      if (linked) return this.refuse(rec, msg, 'closed');
    }
    return false;
  }

  private refuse(rec: MeetingRecord, msg: HiveMessage, why: Why): boolean {
    this.tell(msg.from, closedNote(rec, why), msg.id);
    this.log({ kind: 'meeting-reply-refused', meeting: rec.id, from: msg.from, id: msg.id, why });
    return true;
  }

  /** A counted reply: store it; when everyone is in, close the round. */
  private counted(rec: MeetingRecord, msg: HiveMessage, what: string): boolean {
    this.log({ kind: 'meeting-reply', meeting: rec.id, from: msg.from, id: msg.id, what });
    if (allIn(rec)) { this.save(rec); this.advanceOne(rec); } else this.changed(rec);
    return true;
  }

  private takeOpinion(rec: MeetingRecord, msg: HiveMessage): boolean {
    const r = acceptOpinion(rec, msg.from, msg.body, this.deps.now());
    return 'error' in r ? this.refuse(rec, msg, r.error) : this.counted(r.rec, msg, 'opinion');
  }

  private takeVotes(rec: MeetingRecord, msg: HiveMessage, picks: number[], notVoter: Why): boolean {
    const r = acceptVotes(rec, msg.from, picks, msg.body, this.deps.now());
    if ('error' in r) return this.refuse(rec, msg, r.error === 'closed' ? 'closed' : notVoter);
    const own = rec.opinions.find((o) => o.member === msg.from)?.n;
    if (own !== undefined && r.dropped.includes(own)) this.tell(msg.from, closedNote(rec, 'own-vote'), msg.id);
    return this.counted(r.rec, msg, 'votes');
  }

  /**
   * The secretary's paper. Only from the secretary; never for a meeting held without one (research off or no
   * secretary: stored late it would also open follow-ups). In the research step it opens the opinions round; a first
   * paper after that is stored late (members are not mailed); a second after an on-time one is refused.
   */
  private takeResearch(rec: MeetingRecord, msg: HiveMessage): boolean {
    if (!this.isSecretary(msg.from)) return this.refuse(rec, msg, 'not-secretary');
    if (rec.researchSkipped === 'off' || rec.researchSkipped === 'no-secretary') return this.refuse(rec, msg, 'closed');
    const r = acceptResearch(rec, msg.body, this.deps.now());
    if ('error' in r) return this.refuse(rec, msg, r.error);
    this.log({ kind: 'meeting-reply', meeting: rec.id, from: msg.from, id: msg.id, what: r.rec.research?.late ? 'research-late' : 'research' });
    this.move(rec, r.rec);
    return true;
  }

  /** God's recommendation; `fallback`: from his plain mail, provisional until a tagged one replaces it. */
  private takeRecommendation(rec: MeetingRecord, msg: HiveMessage, fallback: boolean): boolean {
    const r = acceptRecommendation(rec, msg.body, this.deps.now(), fallback);
    if ('error' in r) return this.refuse(rec, msg, r.error);
    this.log({ kind: 'meeting-reply', meeting: rec.id, from: msg.from, id: msg.id, what: fallback ? 'recommendation-fallback' : 'recommendation' });
    this.move(rec, r.rec);
    return true;
  }

  // — the owner —

  /**
   * Open a meeting. With `research` and a live secretary it opens in `research` and only the secretary is asked;
   * else in `opinions` (`researchSkipped` 'off' or 'no-secretary') and the members are asked at once.
   * `researchMs` is held to 1..15 minutes; not a number: MEETING_RESEARCH_MS.
   *
   * With `followsId` («اجتماع جديد هنا») the meeting continues that ended one's series: its project, its members who
   * are still live agents (`projectId` and `memberIds` are not read), its round length, research setting and research
   * length unless given; each member's first ask carries followContext of it. `followsId` may name any meeting of a
   * series: the newest one is followed. Refused: no such meeting, a meeting open (that newest one or another:
   * 'busy'), no live member left ('need members'). The series leaves the archive. Its members are every member the
   * series had (seriesMemberIds), so one left out once («ابدأ من غيرهم») comes back; with `memberIds`, only those of
   * them (never a guest).
   *
   * `problems`: what the health check found before the start (main/meetingHealth.ts), kept for the members only.
   *
   * A ticked employee on the roster who has never started here (no registry row yet) is seated from the roster entry
   * and given a sleeping employee's registry row, so the asks reach and wake them (owner, 2026-12-12: «Opus API» and
   * «Sonnet API» never joined). Every ticked id not seated is kept in `left` with why (leftWhy): the group shows it.
   */
  start(i: {
    projectId?: string; question: string; memberIds?: string[]; roundMs?: number; research?: boolean; researchMs?: number;
    followsId?: string; problems?: unknown;
  }): OwnerResult {
    try {
      const named = i.followsId !== undefined ? this.get(i.followsId) : null;
      if (i.followsId !== undefined && !named) return fail('no such meeting');
      // The series goes on from its newest meeting, whichever of its meetings was named.
      const prev = named ? this.seriesRecords(named).reduce((a, b) => (b.createdAt >= a.createdAt ? b : a)) : null; // a tie: the one saved later
      // That newest one still open is a meeting running, as another one would be.
      if (this.open()) return fail('busy');
      const recs = this.records();
      const root = this.deps.hive.root();
      if (!recs || !root) return fail('no meetings folder');
      const projectId = prev ? prev.projectId : i.projectId;
      let project: { id: string; name: string } | undefined;
      try { project = parseProjects(JSON.parse(readFileSync(join(root, 'projects.json'), 'utf8'))).find((p) => p.id === projectId); } catch { project = undefined; }
      // A project deleted since: the series still goes on under the name it had.
      if (!project && prev) project = { id: prev.projectId, name: prev.projectName };
      if (!project) return fail('no such project');
      const question = typeof i.question === 'string' ? i.question.trim().slice(0, QUESTION_MAX) : '';
      if (!question) return fail('need question');
      const reg = this.deps.hive.registry();
      const members: MeetingMember[] = [];
      // Who was ticked but not seated, and why: the group shows them (never left out silently).
      const left: MeetingLeftOut[] = [];
      // Seated from their roster entry: employees who have never started here, so have no registry row yet.
      const fromRoster: Array<{ member: MeetingMember; card: RosterMember }> = [];
      const only = prev && Array.isArray(i.memberIds) ? new Set(i.memberIds) : null;
      const seriesRecs = prev ? this.seriesRecords(prev) : [];
      const memberIds = prev ? seriesMemberIds(seriesRecs).filter((id) => !only || only.has(id)) : i.memberIds;
      // The name an earlier meeting of the series knew, for a member who is gone since.
      const known = new Map(seriesRecs.flatMap((r) => r.members.map((m) => [m.id, m.name] as const)));
      for (const id of new Set(Array.isArray(memberIds) ? memberIds : [])) {
        if (typeof id !== 'string' || !id) continue;
        const row = reg.agents[id];
        const card = row ? null : this.rosterRow(id);
        const seat = row ?? card;
        const why = leftWhy(id, seat, reg.godId);
        if (why) { left.push({ id, name: seat?.name || known.get(id) || id, why }); continue; }
        // A roster card's provider is the engine its start runs (roster.ts meetingRosterRow); one naming none runs claude.
        const member: MeetingMember = { id, name: seat?.name || id, engine: seat?.provider ?? 'claude' };
        members.push(member);
        if (card) fromRoster.push({ member, card });
      }
      // Everyone ticked left out: the refusal carries who and why, so the sheet can say it (never lost).
      if (!members.length) return left.length ? { ok: false, error: 'need members', left } : fail('need members');
      const roundIn = typeof i.roundMs === 'number' ? i.roundMs : prev?.roundMs ?? NaN;
      const roundMs = Number.isFinite(roundIn) && roundIn >= ROUND_MIN_MS && roundIn <= ROUND_MAX_MS ? Math.round(roundIn) : MEETING_ROUND_MS;
      const now = this.deps.now();
      let id = meetingId(now, Math.random);
      while (recs.has(id)) id = meetingId(now, Math.random);
      // Seated from the roster: a sleeping employee's registry row now, so the meeting's mail is filed in their inbox
      // and wakes them through the normal demand start, as it wakes any sleeping employee (hive enrollSleeping).
      for (const { member, card } of fromRoster) {
        let enrolled = false;
        try {
          // The card's own engine, never a default: a row's provider wins at its start over the card's command.
          enrolled = this.deps.hive.enrollSleeping({
            id: member.id, name: member.name, cwd: card.cwd ?? '',
            ...(card.provider ? { provider: card.provider as AgentProvider } : {}),
            ...(card.role ? { role: card.role } : {})
          });
        } catch (e) { noteFailure('meeting.enroll', e); }
        this.log({ kind: 'meeting-member-enrolled', meeting: id, member: member.id, enrolled });
      }
      // The previous meeting asked for research unless it was off on the sheet ('no-secretary': asked, none there).
      // A record from before the research step has no reason kept: it asked only if it has a paper or logged the ask.
      const research = typeof i.research === 'boolean' ? i.research : prev ? askedResearch(prev) : false;
      const secretary = research ? liveSecretary(this.deps.hive) : null;
      const researchIn = typeof i.researchMs === 'number' ? i.researchMs : prev?.researchMs;
      const researchMs = typeof researchIn === 'number' && Number.isFinite(researchIn)
        ? Math.round(Math.min(RESEARCH_MAX_MS, Math.max(RESEARCH_MIN_MS, researchIn))) : MEETING_RESEARCH_MS;
      const opened = {
        id, projectId: project.id, projectName: project.name, question, members, roundMs, now, conversation: `meeting-${id}`, researchMs,
        problems: i.problems, left
      };
      // In a series: the first meeting's id and the previous one's context line, before any mail goes out.
      const series = (r: MeetingRecord): MeetingRecord => (prev ? { ...r, seriesId: seriesIdOf(prev), context: followContext(prev) } : r);
      let rec = series(newMeeting({ ...opened, research: !!secretary }));
      if (!secretary) rec = { ...rec, researchSkipped: research ? 'no-secretary' : 'off' };
      this.save(rec);
      // Started from the group: the series is back among the contacts.
      if (prev) for (const r of this.seriesRecords(prev)) if (r.archivedAt !== undefined) this.changed(unarchived(r));
      const sent = secretary ? this.mail(secretary.id, researchRequest(rec, secretary.name), rec) : null;
      if (sent) {
        rec = { ...rec, asks: { [SECRETARY_ID]: sent }, askIds: [sent] };
      } else {
        if (secretary) {
          // The request could not be sent: no paper can come, so the meeting does not wait for one.
          this.log({ kind: 'meeting-research-unsent', meeting: id });
          rec = { ...series(newMeeting({ ...opened, research: false })), researchSkipped: 'no-secretary' };
          this.save(rec);
        }
        rec = this.stepMail(rec);
      }
      rec = this.changed(rec);
      this.log({
        kind: 'meeting-start', meeting: id, project: project.id, members: members.map((m) => m.id), research: rec.step === 'research',
        ...(rec.problems ? { problems: rec.problems } : {}),
        ...(left.length ? { left: left.map((l) => ({ id: l.id, why: l.why })) } : {}),
        ...(prev ? { follows: prev.id, series: seriesIdOf(prev) } : {})
      });
      return { ok: true, meeting: rec };
    } catch (e) {
      noteFailure('meeting.start', e);
      return fail('failed');
    }
  }

  get(id: string): MeetingRecord | null {
    try { return isMeetingId(id) ? this.records()?.get(id) ?? null : null; } catch { return null; }
  }

  /** The open meeting, if any (the newest, should there ever be two). */
  open(): MeetingRecord | null {
    let best: MeetingRecord | null = null;
    for (const r of this.records()?.values() ?? []) if (isOpen(r) && (!best || r.createdAt > best.createdAt)) best = r;
    return best;
  }

  /**
   * The open meeting `agentId` may ask the secretary in, or null: it is a member, the meeting is in its opinions round,
   * and the opinion ask offers follow-ups (meetingMail followUpsOffered, Rulings 1 and 3). For the router's note to a
   * member whose plain mail to the secretary went to god (hive.setMeetingAskOf).
   */
  askSecretaryIn(agentId: string): string | null {
    try {
      const rec = this.open();
      if (!rec || rec.step !== 'opinions' || !followUpsOffered(rec)) return null;
      return rec.members.some((m) => m.id === agentId) ? rec.id : null;
    } catch { return null; }
  }

  /**
   * Meetings of the last MEETING_LIST_DAYS days (and any still open), each with every meeting of its series (so the
   * group still counts from its first meeting): open first, then newest.
   */
  list(): MeetingSummary[] {
    try {
      const since = this.deps.now() - MEETING_LIST_DAYS * DAY_MS;
      const recs = [...(this.records()?.values() ?? [])];
      const live = new Set(recs.filter((r) => isOpen(r) || r.createdAt >= since).map(seriesIdOf));
      const out: MeetingSummary[] = [];
      for (const r of recs) {
        if (!live.has(seriesIdOf(r))) continue;
        const votes = r.step === 'votes';
        const research = r.step === 'research';
        out.push({
          id: r.id, question: r.question, projectId: r.projectId, projectName: r.projectName, step: r.step,
          deadline: r.deadline, members: r.members,
          answered: research ? (r.research ? 1 : 0) : votes ? r.votes.length : r.opinions.length,
          expected: research ? 1 : votes ? voters(r).length : r.members.length,
          latestAt: meetingEvents(r).reduce((max, e) => Math.max(max, e.at), r.createdAt),
          unread: unreadOf(r, this.lastRead(r.id)), godSilent: r.godSilent, archived: r.archivedAt !== undefined,
          seriesId: seriesIdOf(r), createdAt: r.createdAt, ...(r.outcome ? { outcome: outcomeOf(r) } : {})
        });
      }
      const running = (m: MeetingSummary): number => (m.step === 'approved' || m.step === 'closed' ? 0 : 1);
      return out.sort((a, b) => running(b) - running(a) || b.latestAt - a.latestAt);
    } catch (e) {
      noteFailure('meeting.list', e);
      return [];
    }
  }

  /** Run an owner's action on an open record: `act` gives the record after it, or an error. */
  private owner(id: string, act: (rec: MeetingRecord, now: number) => MeetingRecord | string, changeNote?: string): OwnerResult {
    try {
      const rec = this.get(id);
      if (!rec) return fail('no such meeting');
      const next = act(rec, this.deps.now());
      if (typeof next === 'string') return fail(next);
      return { ok: true, meeting: this.move(rec, next, changeNote) };
    } catch (e) {
      noteFailure('meeting.owner', e);
      return fail('failed');
    }
  }

  ownerVotes(id: string, picks: number[]): OwnerResult {
    return this.owner(id, (rec, now) => {
      const next = setOwnerVotes(rec, Array.isArray(picks) ? picks.filter((n) => Number.isInteger(n)) : [], now);
      return next === rec ? 'not-now' : next;
    });
  }

  note(id: string, text: string): OwnerResult {
    return this.owner(id, (rec, now) => {
      if (!isOpen(rec)) return 'not-open';
      const next = addNote(rec, typeof text === 'string' ? text : '', now);
      return next === rec ? 'empty' : next;
    });
  }

  /** «كمّل من غير الباقيين»: close the opinions or votes round now; in research, «كمّل من غير البحث» (go on without the paper). */
  closeRound(id: string): OwnerResult {
    return this.owner(id, (rec, now) => {
      if (rec.step === 'research') return skipResearch(rec, 'owner', now);
      return rec.step === 'opinions' || rec.step === 'votes' ? advance(rec, now) : 'no-round';
    });
  }

  approve(id: string): OwnerResult {
    return this.owner(id, (rec, now) => settled(approve(rec, now)));
  }

  requestChanges(id: string, note: string): OwnerResult {
    const text = typeof note === 'string' ? note : '';
    return this.owner(id, (rec, now) => settled(requestChanges(rec, text, now)), text);
  }

  pickOpinion(id: string, n: number): OwnerResult {
    return this.owner(id, (rec, now) => settled(pickOpinion(rec, n, now)));
  }

  askAgain(id: string): OwnerResult {
    return this.owner(id, (rec, now) => settled(askAgain(rec, now)));
  }

  end(id: string): OwnerResult {
    return this.owner(id, (rec, now) => { const next = endMeeting(rec, now); return next === rec ? 'not-open' : next; });
  }

  /**
   * «أرشف»: the ended meeting's group leaves the contact list (a flag on the record, never a delete), with every
   * meeting of its series. A series with a meeting still open is refused ('open') and nothing changes; a meeting
   * already archived keeps its first time and is not written again.
   */
  archive(id: string): OwnerResult {
    return this.setArchived(id, true);
  }

  /** «رجّعه»: the group (every meeting of its series) is back among the contacts. */
  unarchive(id: string): OwnerResult {
    return this.setArchived(id, false);
  }

  /** Every meeting of `rec`'s series, `rec` included. */
  private seriesRecords(rec: MeetingRecord): MeetingRecord[] {
    const key = seriesIdOf(rec);
    return [...(this.records()?.values() ?? [])].filter((r) => seriesIdOf(r) === key);
  }

  /** Set or clear the archive flag on `id`'s whole series; only the meetings it changes are saved and told. */
  private setArchived(id: string, on: boolean): OwnerResult {
    try {
      const rec = this.get(id);
      if (!rec) return fail('no such meeting');
      const all = this.seriesRecords(rec);
      if (on && all.some((r) => isOpen(r))) return fail('open');
      const now = this.deps.now();
      let after = rec;
      for (const r of all) {
        if ((r.archivedAt !== undefined) === on) continue;
        const next = this.changed(on ? { ...r, archivedAt: now } : unarchived(r));
        if (r.id === rec.id) after = next;
      }
      return { ok: true, meeting: after };
    } catch (e) {
      noteFailure('meeting.archive', e);
      return fail('failed');
    }
  }

  // — last read —

  private readTimes(): { dir: string; times: Map<string, number> } | null {
    const dir = this.deps.dir();
    if (!dir) return null;
    if (this.read?.dir === dir) return this.read;
    const times = new Map<string, number>();
    try {
      const v = JSON.parse(readFileSync(join(dir, READ_FILE), 'utf8')) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [id, t] of Object.entries(v)) if (isMeetingId(id) && Number.isFinite(t)) times.set(id, t as number);
      }
    } catch (e) { if ((e as { code?: unknown }).code !== 'ENOENT' && !(e instanceof SyntaxError)) noteFailure('meeting.readTimes', e); }
    this.read = { dir, times };
    return this.read;
  }

  private lastRead(id: string): number {
    return this.readTimes()?.times.get(id) ?? 0;
  }

  /** The owner read a meeting's group up to `at`; an older time never moves it back. */
  markRead(id: string, at: number): void {
    try {
      if (!isMeetingId(id) || !Number.isFinite(at)) return;
      const read = this.readTimes();
      if (!read || at <= (read.times.get(id) ?? 0)) return;
      read.times.set(id, at);
      writeAtomic(join(read.dir, READ_FILE), JSON.stringify(Object.fromEntries(read.times)));
    } catch (e) { noteFailure('meeting.markRead', e); }
  }
}
