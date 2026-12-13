/**
 * The opinion meeting's model: one record per meeting, its steps, the vote
 * rules and the count.
 *
 * The app runs the meeting, not the manager: the office secretary may first
 * gather the facts with sources (the research paper; it gives no opinion), every
 * chosen member gives an opinion without seeing anyone else's (and may ask the
 * secretary up to MEETING_FOLLOWUP_CAP questions of its own meanwhile, answered
 * to it alone), the members vote on each other's
 * opinions (any number, never their own, none allowed), the owner may vote too
 * (kept apart from the models' count), god writes one recommendation, and
 * nothing is carried out before the owner approves it.
 *
 *   research → opinions → votes → recommending → awaiting-owner → approved | closed
 *
 * A meeting without research opens in opinions. The research step ends when the
 * paper arrives, its deadline passes or the owner skips it; a first paper that
 * comes after that is kept as late, a second paper after an on-time one is
 * refused. Follow-up questions exist only when the meeting had a secretary (a
 * paper came, or the research step ran out or was skipped). Fewer than two opinions skip the votes; none closes the meeting. Every round
 * has a deadline; when it passes the store calls `advance`. Votes are counted
 * here, from the recorded facts, never by a model.
 *
 * The main process keeps the records (meetingStore, `<userData>/meetings`) and
 * sends the mails (meetingMail.ts); the renderer draws the group. Pure: no
 * electron, no fs. Every change returns a new record; the input is not touched.
 */

import { staffLine } from './fullBuild';
import { parsePlan } from './modelEstimate';

export type MeetingStep = 'research' | 'opinions' | 'votes' | 'recommending' | 'awaiting-owner' | 'approved' | 'closed';

/**
 * What a reply is, as md-send's `--meeting <id> --opinion|--votes|--recommendation|--research|--ask-secretary`
 * writes it: `research` is the secretary's paper, `ask-secretary` a member's follow-up question.
 */
export type MeetingTagKind = 'opinion' | 'votes' | 'recommendation' | 'research' | 'ask-secretary';
export interface MeetingTag { id: string; kind: MeetingTagKind; votes?: number[] }

/** A member as it was when the meeting started (the name and engine shown in the group and the minutes). */
export interface MeetingMember { id: string; name: string; engine: string }
/** `n` is the opinion's number, 1.. in order of first arrival; a re-send keeps it. */
export interface MeetingOpinion { n: number; member: string; text: string; at: number }
export interface MeetingVote { member: string; picks: number[]; note?: string; at: number }
/**
 * `fallback`: taken from god's plain mail (no `--recommendation` flag) in reply to
 * one of his recommendation requests. It is provisional: a tagged recommendation
 * that arrives before the owner acts replaces it.
 */
export interface MeetingRecommendation { text: string; at: number; replaced?: boolean; fallback?: boolean }

/** The secretary's research paper. `late`: it came after the research step closed; `noSources`: no `Sources` part. */
export interface MeetingResearch { text: string; at: number; late?: boolean; noSources?: boolean }
/**
 * Why the meeting has no paper: research was off on the sheet (`off`), no live secretary (`no-secretary`), the
 * research step's deadline passed (`deadline`), the owner skipped it (`owner`).
 */
export type ResearchSkip = 'off' | 'no-secretary' | 'deadline' | 'owner';
/**
 * A member's question to the secretary. `q` is its number in the meeting, 1.. in order of arrival. Answered
 * (`answer`, `answeredAt`) or `failed` (the run failed or was stopped); neither while it is pending. `askId`: the
 * question's message id (the store sets it), which the answer mail replies to.
 */
export interface MeetingFollowUp {
  q: number; member: string; text: string; at: number; answer?: string; answeredAt?: number; failed?: boolean; askId?: string;
}

export type MeetingOutcome =
  | { kind: 'approved'; at: number }                    // the owner approved god's recommendation
  | { kind: 'picked'; at: number; opinion: number }     // the owner approved one opinion directly
  | { kind: 'ended'; at: number }                       // the owner ended it; nothing is carried out
  | { kind: 'no-opinions'; at: number };                // the opinions round closed with none

export interface MeetingRecord {
  v: 1; id: string; projectId: string; projectName: string; question: string;
  members: MeetingMember[]; roundMs: number; createdAt: number;
  step: MeetingStep; deadline: number | null; conversation: string;
  /** Member id → message id of the current step's ask. The store fills it; a step change empties it. */
  asks: Record<string, string>;
  /** Every ask ever sent to a member (opinions and votes), so a late reply can still be linked after its step. */
  askIds: string[];
  /** Every recommendation request (and change request) sent to god, oldest first; outside `asks`, never emptied. */
  godAskIds: string[];
  opinions: MeetingOpinion[]; votes: MeetingVote[]; ownerVotes: number[];
  notes: Array<{ text: string; at: number }>;
  recommendations: MeetingRecommendation[];
  /** `godAsks`: recommendation requests sent to god in this recommending step (the store counts them). */
  changeRequests: number; godAsks: number; godSilent: boolean;
  outcome?: MeetingOutcome; minutesPath?: string;
  log: Array<{ at: number; what: string }>;
  /** The paper, when one came. `researchSkipped`: why there is none (the store sets `off` / `no-secretary`). */
  research?: MeetingResearch; researchSkipped?: ResearchSkip;
  /** The research step's length. Records written before it existed lack it (and `followUps`): read with defaults. */
  researchMs: number;
  followUps: MeetingFollowUp[];
  /**
   * When the owner archived the ended meeting's group: it leaves the contact list for «المؤرشفة» (never a delete).
   * Absent: not archived, records written before the flag existed included.
   */
  archivedAt?: number;
  /**
   * The series the meeting belongs to: one chat group holds every meeting of it («اجتماع جديد هنا»). The first
   * meeting's id; absent on the first meeting itself and on records written before series existed (its own id).
   */
  seriesId?: string;
  /** A meeting that follows another in its series: followContext of that one, given to each member in the first ask. */
  context?: string;
  /**
   * What the health check found at the start (main/meetingHealth.ts), member id → why that member may not answer:
   * the group shows it beside the name in «ما ردّش» and the waiting row. Absent: none found, or a record from before.
   */
  problems?: Record<string, MemberProblem>;
  /**
   * Who was ticked for the meeting but not seated, and why (owner, 2026-12-12: «Opus API» and «Sonnet API» were
   * ticked and silently never joined). The group shows them in one line at the top. Absent: everyone ticked joined,
   * or a record from before.
   */
  left?: MeetingLeftOut[];
}

/**
 * Why a ticked member was not seated: an id on neither the registry nor the roster, an archived (or retired) agent,
 * the office staff (the prep assistant, the secretary), the manager or a temp.
 */
export type MeetingLeftWhy = 'unknown' | 'archived' | 'office-staff' | 'manager' | 'temp';
export const MEETING_LEFT_WHYS: readonly MeetingLeftWhy[] = ['unknown', 'archived', 'office-staff', 'manager', 'temp'];
export interface MeetingLeftOut { id: string; name: string; why: MeetingLeftWhy }

/** The left-out list as kept on a record: well-formed entries only (at most PROBLEMS_MAX); undefined when none. */
export function cleanLeft(v: unknown): MeetingLeftOut[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: MeetingLeftOut[] = [];
  for (const e of v) {
    if (out.length >= PROBLEMS_MAX) break;
    if (!e || typeof e !== 'object') continue;
    const { id, name, why } = e as Record<string, unknown>;
    if (typeof id !== 'string' || !id || id.length > PROBLEM_ID_MAX) continue;
    if (typeof why !== 'string' || !(MEETING_LEFT_WHYS as readonly string[]).includes(why)) continue;
    out.push({ id, name: typeof name === 'string' && name ? name : id, why: why as MeetingLeftWhy });
  }
  return out.length ? out : undefined;
}

/**
 * Why a member may not answer, found before a meeting starts (owner, 2026-12-12, meeting MT-C5DK): its engine's login
 * expired, its model is gone from its engine (OpenCode), or its engine does not resolve on this computer.
 */
export type MemberProblem = 'signed-out' | 'model-missing' | 'not-installed';
export const MEMBER_PROBLEMS: readonly MemberProblem[] = ['signed-out', 'model-missing', 'not-installed'];

export function isMemberProblem(v: unknown): v is MemberProblem {
  return typeof v === 'string' && (MEMBER_PROBLEMS as readonly string[]).includes(v);
}

/** Ids as main takes them (meetingIpc): short names. */
const PROBLEM_ID_MAX = 200;
/** More entries than any meeting has members. */
const PROBLEMS_MAX = 100;

/**
 * The problems a start was given, cleaned: known kinds only, of `memberIds` only when given (else any id-shaped key),
 * own keys only (never a prototype key). Undefined when nothing is left.
 */
export function cleanProblems(v: unknown, memberIds?: readonly string[]): Record<string, MemberProblem> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const members = memberIds ? new Set(memberIds) : null;
  const out: Record<string, MemberProblem> = {};
  let n = 0;
  for (const [id, kind] of Object.entries(v as Record<string, unknown>)) {
    if (n >= PROBLEMS_MAX) break;
    if (!id || id.length > PROBLEM_ID_MAX || id === '__proto__' || !isMemberProblem(kind)) continue;
    if (members && !members.has(id)) continue;
    out[id] = kind;
    n++;
  }
  return n ? out : undefined;
}

/** Every member a series of meetings had, once each: meeting by meeting from the oldest, each in member order. */
export function seriesMemberIds(recs: ReadonlyArray<{ createdAt: number; members: ReadonlyArray<{ id: string }> }>): string[] {
  const ids = new Set<string>();
  for (const r of [...recs].sort((a, b) => a.createdAt - b.createdAt)) for (const m of r.members) ids.add(m.id);
  return [...ids];
}

/** One meeting as the Chat view's contact list shows it (main/meetingStore.ts `list`). */
export interface MeetingSummary {
  id: string; question: string; projectId: string; projectName: string; step: MeetingStep;
  deadline: number | null; members: MeetingMember[]; answered: number; expected: number;
  latestAt: number; unread: number; godSilent: boolean;
  /** The record has `archivedAt`: the group sits under «المؤرشفة», not among the contacts. */
  archived: boolean;
  /** The record's series (seriesIdOf): one group in the contact list per series. */
  seriesId: string;
  /** When the meeting opened: the newest of a series stands for it. */
  createdAt: number;
  /**
   * How it ended (absent while open): the folded line of an earlier meeting in its group says it. `name`: the author
   * of the opinion the owner picked (absent when that opinion is gone).
   */
  outcome?: { kind: MeetingOutcome['kind']; name?: string };
}

/** What an owner's action on a meeting returns: the record after it, or why it was refused. */
/** `left`: on a start refused 'need members', who was ticked and why each was left out (meetingStore start). */
export type OwnerResult = { ok: true; meeting: MeetingRecord } | { ok: false; error: string; left?: MeetingLeftOut[] };

/** Time per round when the owner does not choose. */
export const MEETING_ROUND_MS = 5 * 60_000;
/** The round lengths the sheet offers, in minutes. */
export const MEETING_ROUND_CHOICES_MIN: readonly number[] = [2, 5, 10, 15, 20, 30];
/** God's recommendation step lasts the round length, but never less than this. */
export const MEETING_RECOMMEND_MIN_MS = 10 * 60_000;
/** The owner may ask for changes to the recommendation at most this many times. */
export const MEETING_CHANGE_CAP = 3;
/** Recommendation requests sent to god before the choice goes to the owner («م. سيد ما ردّش»). */
export const MEETING_GOD_ASKS = 2;
/** Characters kept of one opinion (and of one vote's reason). */
export const MEETING_OPINION_MAX = 4000;
/** Characters kept of one recommendation. */
export const MEETING_RECOMMENDATION_MAX = 20_000;
/** The research step's length when the owner does not choose. */
export const MEETING_RESEARCH_MS = 5 * 60_000;
/** The research step lengths the sheet offers, in minutes. */
export const MEETING_RESEARCH_CHOICES_MIN: readonly number[] = [2, 5, 10, 15];
/** Characters kept of the research paper. */
export const MEETING_RESEARCH_MAX = 12_000;
/** Questions one member may ask the secretary in one meeting. */
export const MEETING_FOLLOWUP_CAP = 2;
/** Characters kept of one follow-up question (its answer is cut to MEETING_OPINION_MAX). */
export const MEETING_FOLLOWUP_MAX = 2_000;
/** Meetings younger than this many days show as groups in the Chat view. */
export const MEETING_LIST_DAYS = 30;
/** Characters kept of the context line a following meeting gives its members (followContext). */
export const FOLLOW_CONTEXT_MAX = 600;
/** Characters kept of a meeting's question: main cuts it (meetingIpc, meetingStore `start`), the boxes stop there. */
export const QUESTION_MAX = 4000;

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ID_SPACE = 36 ** 4;
const TAG_KINDS: readonly MeetingTagKind[] = ['opinion', 'votes', 'recommendation', 'research', 'ask-secretary'];
/** A `Sources` heading line: `#` to `######`, then "sources" as a word, any case. */
const SOURCES_HEAD = /^#{1,6}\s*sources\b/i;
/** The head of a fallback votes line: `votes:`, `vote:`, `أصوات:`, `صوت:`. */
const VOTES_LINE = /^(?:votes?|أصوات|صوت)\s*[:：]\s*(.*)$/i;
/** What a votes line says for "no votes". */
const NO_VOTES = new Set(['none', 'لا شيء', 'لاشيء']);

/** A short meeting id readable in a subject line: 'MT-' and four characters 0-9A-Z. */
export function meetingId(now: number, rand: () => number): string {
  const x = (Math.floor(rand() * ID_SPACE) + Math.floor(now)) % ID_SPACE;
  let s = '';
  for (let k = x, i = 0; i < 4; i++, k = Math.floor(k / 36)) s = ID_CHARS[k % 36] + s;
  return `MT-${s}`;
}

/** A meeting id, and so safe as a file name. */
export function isMeetingId(v: unknown): v is string {
  return typeof v === 'string' && /^MT-[0-9A-Z]{4,8}$/.test(v);
}

/** Opinion numbers as a clean list: integers only, each once, in order. */
function uniqueSorted(ns: number[]): number[] {
  return [...new Set(ns)].sort((a, b) => a - b);
}

/**
 * The `meeting` field of a message, kept only when it is well formed: a meeting
 * id, a known kind, and for `votes` a list of positive whole numbers (empty is a
 * valid vote), returned de-duplicated and sorted. Votes on other kinds are dropped.
 */
export function cleanMeetingTag(v: unknown): MeetingTag | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { id, kind, votes } = v as Record<string, unknown>;
  if (!isMeetingId(id) || !TAG_KINDS.includes(kind as MeetingTagKind)) return undefined;
  if (kind !== 'votes') return { id, kind: kind as MeetingTagKind };
  if (!Array.isArray(votes) || !votes.every((n) => Number.isInteger(n) && n > 0)) return undefined;
  return { id, kind, votes: uniqueSorted(votes as number[]) };
}

/**
 * A new meeting: with `research`, in its research step (deadline `researchMs` away); else in its opinions round
 * (the store sets `researchSkipped`).
 */
export function newMeeting(i: {
  id: string; projectId: string; projectName: string; question: string;
  members: MeetingMember[]; roundMs: number; now: number; conversation: string;
  research?: boolean; researchMs?: number;
  /** What the health check found (cleanProblems: of these members only). */
  problems?: unknown;
  /** Who was ticked but not seated, and why (cleanLeft). */
  left?: unknown;
}): MeetingRecord {
  const researchMs = i.researchMs ?? MEETING_RESEARCH_MS;
  const problems = cleanProblems(i.problems, i.members.map((m) => m.id));
  const left = cleanLeft(i.left);
  return {
    v: 1, id: i.id, projectId: i.projectId, projectName: i.projectName, question: i.question,
    members: i.members.map((m) => ({ ...m })), roundMs: i.roundMs, createdAt: i.now,
    step: i.research ? 'research' : 'opinions', deadline: i.now + (i.research ? researchMs : i.roundMs),
    conversation: i.conversation,
    asks: {}, askIds: [], godAskIds: [], opinions: [], votes: [], ownerVotes: [], notes: [], recommendations: [],
    changeRequests: 0, godAsks: 0, godSilent: false,
    // A meeting that opens in its research step says so: one ended before opinions is told apart from one that
    // opened in opinions (the group's «ما ردّش» reads it). Not a `step ` line: no event, no unread.
    log: i.research ? [{ at: i.now, what: 'opened' }, { at: i.now, what: 'research requested' }] : [{ at: i.now, what: 'opened' }],
    researchMs, followUps: [],
    ...(problems ? { problems } : {}),
    ...(left ? { left } : {})
  };
}

/** The series a meeting belongs to: its `seriesId`, else (the first meeting, or a record from before series) its id. */
export function seriesIdOf(rec: Pick<MeetingRecord, 'id' | 'seriesId'>): string {
  return rec.seriesId ?? rec.id;
}

/**
 * The one line a meeting that follows `prev` in its series gives each member: `Previous meeting: "<question>".
 * Decision: <the approved recommendation; the opinion the owner picked as `<author>'s opinion: <text>`; else the
 * outcome kind>.` Whitespace runs are one space; the whole line is cut to FOLLOW_CONTEXT_MAX characters (an ellipsis
 * marks the cut). Pure.
 */
export function followContext(prev: MeetingRecord): string {
  const outcome = prev.outcome;
  let chosen: string | undefined;
  if (outcome?.kind === 'approved') chosen = currentRecommendation(prev)?.text.trim();
  else if (outcome?.kind === 'picked') {
    const o = prev.opinions.find((x) => x.n === outcome.opinion);
    const author = o ? prev.members.find((m) => m.id === o.member)?.name ?? o.member : '';
    if (o && o.text.trim()) chosen = `${author}'s opinion: ${o.text.trim()}`;
  }
  const decision = (chosen || outcome?.kind || prev.step).replace(/[.\s]+$/, '');
  const line = `Previous meeting: "${prev.question.trim()}". Decision: ${decision}.`.replace(/\s+/g, ' ');
  return line.length <= FOLLOW_CONTEXT_MAX ? line : `${line.slice(0, FOLLOW_CONTEXT_MAX - 1)}…`;
}

/** Still running: not approved and not closed. */
export function isOpen(rec: Pick<MeetingRecord, 'step'>): boolean {
  return rec.step !== 'approved' && rec.step !== 'closed';
}

/** Members who gave an opinion, in member order: they, and only they, vote. */
export function voters(rec: MeetingRecord): string[] {
  const gave = new Set(rec.opinions.map((o) => o.member));
  return rec.members.map((m) => m.id).filter((id) => gave.has(id));
}

/** The follow-up questions, also of a record written before they existed. */
function followUpsOf(rec: MeetingRecord): MeetingFollowUp[] {
  return rec.followUps ?? [];
}

/** Questions to the secretary still waiting for an answer: neither answered nor failed. */
export function pendingFollowUps(rec: MeetingRecord): MeetingFollowUp[] {
  return followUpsOf(rec).filter((f) => f.answer === undefined && !f.failed);
}

/**
 * Everyone the current round waits for has answered (opinions or votes); always false in other steps. In the
 * opinions round a member whose question to the secretary is still pending is not in yet.
 */
export function allIn(rec: MeetingRecord): boolean {
  if (rec.step === 'opinions') {
    const gave = new Set(rec.opinions.map((o) => o.member));
    const waiting = new Set(pendingFollowUps(rec).map((f) => f.member));
    return rec.members.every((m) => gave.has(m.id) && !waiting.has(m.id));
  }
  if (rec.step === 'votes') {
    const voted = new Set(rec.votes.map((v) => v.member));
    return voters(rec).every((id) => voted.has(id));
  }
  return false;
}

function logged(rec: MeetingRecord, now: number, what: string): MeetingRecord['log'] {
  return [...rec.log, { at: now, what }];
}

/**
 * The step's deadline from `now`: the research length for research, a round for opinions and votes, longer for
 * god, none once the owner holds it.
 */
function deadlineOf(rec: MeetingRecord, step: MeetingStep, now: number): number | null {
  if (step === 'research') return now + (rec.researchMs || MEETING_RESEARCH_MS);
  if (step === 'opinions' || step === 'votes') return now + rec.roundMs;
  if (step === 'recommending') return now + Math.max(rec.roundMs, MEETING_RECOMMEND_MIN_MS);
  return null;
}

/** Move to `step`: new deadline, the asks of the old step forgotten, a `step <name>` log line. */
function toStep(rec: MeetingRecord, step: MeetingStep, now: number, extra: Partial<MeetingRecord> = {}): MeetingRecord {
  return { ...rec, ...extra, step, deadline: deadlineOf(rec, step, now), asks: {}, log: logged(rec, now, `step ${step}`) };
}

/** The paper has a Sources part: a `Sources` heading (levels 1-6, any case) with at least one non-empty line after it. */
export function hasSources(text: string): boolean {
  const lines = text.split(/\r?\n/);
  const head = lines.findIndex((l) => SOURCES_HEAD.test(l));
  return head >= 0 && lines.slice(head + 1).some((l) => l.trim() !== '');
}

/**
 * The secretary's research paper. In the research step it is stored and the meeting moves to opinions; the first
 * paper in a later open step is stored marked `late` and the step stays. Refused (`closed`) after the end, and
 * when an on-time paper is already stored (it is kept; the members got it).
 * The text is trimmed and cut to MEETING_RESEARCH_MAX; `noSources` when it has no Sources part (kept all the same).
 */
export function acceptResearch(
  rec: MeetingRecord, text: string, now: number
): { rec: MeetingRecord } | { error: 'closed' | 'empty' } {
  if (!isOpen(rec)) return { error: 'closed' };
  if (rec.research && !rec.research.late) return { error: 'closed' };
  const clean = text.trim().slice(0, MEETING_RESEARCH_MAX);
  if (!clean) return { error: 'empty' };
  const late = rec.step !== 'research';
  const research: MeetingResearch = { text: clean, at: now, noSources: !hasSources(clean), ...(late ? { late: true } : {}) };
  const stored = { ...rec, research, log: logged(rec, now, late ? 'research late' : 'research') };
  return { rec: late ? stored : toStep(stored, 'opinions', now) };
}

/** The research step ends without a paper (its deadline passed, or the owner skipped it). Other steps: unchanged. */
export function skipResearch(rec: MeetingRecord, why: 'deadline' | 'owner', now: number): MeetingRecord {
  if (rec.step !== 'research') return rec;
  return toStep({ ...rec, log: logged(rec, now, `research skipped ${why}`) }, 'opinions', now, { researchSkipped: why });
}

/**
 * A member's question to the secretary, while the opinions round is open and the meeting has a secretary: a paper
 * came, or the research step ran out (`researchSkipped` 'deadline') or the owner skipped it ('owner'). Anything
 * else ('off', 'no-secretary', or a record from before research existed) is refused as `closed`. At most
 * MEETING_FOLLOWUP_CAP per member; the text is trimmed and cut to MEETING_FOLLOWUP_MAX; `q` is the next number in
 * the meeting.
 */
export function acceptFollowUp(
  rec: MeetingRecord, member: string, text: string, now: number
): { rec: MeetingRecord; fu: MeetingFollowUp } | { error: 'not-member' | 'closed' | 'cap' | 'empty' } {
  if (!rec.members.some((m) => m.id === member)) return { error: 'not-member' };
  const hadSecretary = !!rec.research || rec.researchSkipped === 'deadline' || rec.researchSkipped === 'owner';
  if (rec.step !== 'opinions' || !hadSecretary) return { error: 'closed' };
  // A member who already gave an opinion has nothing to ask for: a question then could only hold the round open.
  if (rec.opinions.some((o) => o.member === member)) return { error: 'closed' };
  const all = followUpsOf(rec);
  if (all.filter((f) => f.member === member).length >= MEETING_FOLLOWUP_CAP) return { error: 'cap' };
  const clean = text.trim().slice(0, MEETING_FOLLOWUP_MAX);
  if (!clean) return { error: 'empty' };
  const fu: MeetingFollowUp = { q: all.length + 1, member, text: clean, at: now };
  return { rec: { ...rec, followUps: [...all, fu], log: logged(rec, now, `followup ${fu.q} ${member}`) }, fu };
}

/**
 * The answer to question `q` (trimmed, cut to MEETING_OPINION_MAX); `null` (or an empty answer) marks it failed.
 * A question already answered or failed, or no such question: unchanged.
 */
export function answerFollowUp(rec: MeetingRecord, q: number, answer: string | null, now: number): MeetingRecord {
  const all = followUpsOf(rec);
  const fu = all.find((f) => f.q === q);
  if (!fu || fu.answer !== undefined || fu.failed) return rec;
  const clean = answer === null ? '' : answer.trim().slice(0, MEETING_OPINION_MAX);
  const done: MeetingFollowUp = clean ? { ...fu, answer: clean, answeredAt: now } : { ...fu, failed: true };
  return { ...rec, followUps: all.map((f) => (f.q === q ? done : f)), log: logged(rec, now, `followup ${q} ${clean ? 'answered' : 'failed'}`) };
}

/** Every pending question marked failed (the opinions round closed, or the app restarted). None pending: unchanged. */
export function failPending(rec: MeetingRecord, now: number): MeetingRecord {
  const pending = new Set(pendingFollowUps(rec).map((f) => f.q));
  if (pending.size === 0) return rec;
  return {
    ...rec,
    followUps: followUpsOf(rec).map((f) => (pending.has(f.q) ? { ...f, failed: true } : f)),
    log: logged(rec, now, `followups failed ${[...pending].join(',')}`)
  };
}

/**
 * A member's opinion, while the opinions round is open. The text is trimmed and
 * cut to MEETING_OPINION_MAX; a second send replaces the first and keeps its number.
 */
export function acceptOpinion(
  rec: MeetingRecord, member: string, text: string, now: number
): { rec: MeetingRecord } | { error: 'not-member' | 'closed' | 'empty' } {
  if (!rec.members.some((m) => m.id === member)) return { error: 'not-member' };
  if (rec.step !== 'opinions') return { error: 'closed' };
  const clean = text.trim().slice(0, MEETING_OPINION_MAX);
  if (!clean) return { error: 'empty' };
  const had = rec.opinions.some((o) => o.member === member);
  const opinions = had
    ? rec.opinions.map((o) => (o.member === member ? { ...o, text: clean, at: now } : o))
    : [...rec.opinions, { n: rec.opinions.reduce((max, o) => Math.max(max, o.n), 0) + 1, member, text: clean, at: now }];
  return { rec: { ...rec, opinions, log: logged(rec, now, `${had ? 'opinion replaced' : 'opinion'} ${member}`) } };
}

/** Picks kept from `picks` (existing opinions other than `own`, each once, sorted) and the ones dropped. */
function cleanPicks(rec: MeetingRecord, picks: number[], own?: number): { kept: number[]; dropped: number[] } {
  const exists = new Set(rec.opinions.map((o) => o.n));
  const kept: number[] = [];
  const dropped: number[] = [];
  for (const n of picks) (Number.isInteger(n) && exists.has(n) && n !== own ? kept : dropped).push(n);
  return { kept: uniqueSorted(kept), dropped: uniqueSorted(dropped) };
}

/**
 * A voter's votes, while the votes round is open. Only members who gave an
 * opinion vote. The voter's own opinion and numbers that do not exist are
 * dropped (and returned in `dropped`); `[]` is a valid vote; a second vote
 * replaces the first. The optional reason is trimmed.
 */
export function acceptVotes(
  rec: MeetingRecord, member: string, picks: number[], note: string | undefined, now: number
): { rec: MeetingRecord; dropped: number[] } | { error: 'not-voter' | 'closed' } {
  if (rec.step !== 'votes') return { error: 'closed' };
  const own = rec.opinions.find((o) => o.member === member);
  if (!own) return { error: 'not-voter' };
  const { kept, dropped } = cleanPicks(rec, picks, own.n);
  const reason = note?.trim().slice(0, MEETING_OPINION_MAX);
  const vote: MeetingVote = { member, picks: kept, at: now, ...(reason ? { note: reason } : {}) };
  const had = rec.votes.some((v) => v.member === member);
  const votes = had ? rec.votes.map((v) => (v.member === member ? vote : v)) : [...rec.votes, vote];
  return { rec: { ...rec, votes, log: logged(rec, now, `${had ? 'votes replaced' : 'votes'} ${member}`) }, dropped };
}

/** The recommendation on screen: the newest one not struck as replaced. */
export function currentRecommendation(rec: Pick<MeetingRecord, 'recommendations'>): MeetingRecommendation | undefined {
  return [...rec.recommendations].reverse().find((r) => !r.replaced);
}

/** "staff:" at the start of a line, markdown marks around it allowed ("- **Staff:** `pam:3/omar`"). */
const STAFF_LINE = /^[\s>*_#-]*staff[\s*_]*:[\s*_]*(.*)$/i;

/**
 * The staff line a recommendation carries (meetingMail godRules asks for one): its last line that starts with
 * "staff:", the writers, cards and reviewers as md-estimate takes them, cleaned as Full Build's (staffLine).
 * '' when there is none, or when the line holds no <writer>:<cards> term at all (prose such as "Staff: Pam and
 * Omar" is no staff line). The app shows the owner its own estimate of it under the recommendation. Pure.
 */
export function recommendationStaff(text: unknown): string {
  if (typeof text !== 'string') return '';
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = STAFF_LINE.exec(lines[i]);
    if (!m) continue;
    const staff = staffLine(m[1].replace(/[`*]/g, ' '));
    if (staff && parsePlan(staff).targets.length > 0) return staff;
  }
  return '';
}

/**
 * God's recommendation. Taken while god is asked for one, and also late, while
 * the owner holds the choice because god was silent. A tagged one (`fallback`
 * false) is also taken while the owner holds a provisional one (taken from god's
 * plain mail) and has not acted yet: a tagged reply always wins over a fallback.
 * It moves the meeting to the owner and strikes the earlier recommendations as
 * replaced. The text is trimmed and cut to MEETING_RECOMMENDATION_MAX.
 */
export function acceptRecommendation(
  rec: MeetingRecord, text: string, now: number, fallback = false
): { rec: MeetingRecord } | { error: 'closed' | 'empty' } {
  const held = rec.step === 'awaiting-owner' && !rec.outcome;
  const provisional = held && currentRecommendation(rec)?.fallback === true;
  const wanted = rec.step === 'recommending' || (held && rec.godSilent) || (!fallback && provisional);
  if (!wanted) return { error: 'closed' };
  const clean = text.trim().slice(0, MEETING_RECOMMENDATION_MAX);
  if (!clean) return { error: 'empty' };
  const entry: MeetingRecommendation = { text: clean, at: now, ...(fallback ? { fallback: true } : {}) };
  const recommendations = [...rec.recommendations.map((r) => ({ ...r, replaced: true })), entry];
  const withRec = { ...rec, recommendations, godSilent: false, log: logged(rec, now, fallback ? 'recommendation fallback' : 'recommendation') };
  // Already with the owner (god was silent, or a provisional one is replaced): no step change.
  return { rec: rec.step === 'awaiting-owner' ? withRec : toStep(withRec, 'awaiting-owner', now) };
}

/**
 * Close the current round and move on (its deadline passed, everyone answered,
 * or the owner pressed «كمّل من غير الباقيين»).
 * - research → opinions without a paper (`researchSkipped: 'deadline'`).
 * - opinions: none → closed (no-opinions); one → recommending (nothing to vote on); more → votes.
 * - votes → recommending.
 * - recommending: while god has been asked fewer than MEETING_GOD_ASKS times it stays, with a new
 *   deadline (the store asks again and bumps `godAsks`); after that the owner holds the choice
 *   (awaiting-owner, `godSilent`).
 * - awaiting-owner, approved, closed: unchanged (no round runs).
 */
export function advance(rec: MeetingRecord, now: number): MeetingRecord {
  switch (rec.step) {
    case 'research':
      return skipResearch(rec, 'deadline', now);
    case 'opinions':
      if (rec.opinions.length === 0) return toStep(rec, 'closed', now, { outcome: { kind: 'no-opinions', at: now } });
      return toStep(rec, rec.opinions.length === 1 ? 'recommending' : 'votes', now);
    case 'votes':
      return toStep(rec, 'recommending', now);
    case 'recommending':
      if (rec.godAsks < MEETING_GOD_ASKS) {
        return { ...rec, deadline: deadlineOf(rec, 'recommending', now), log: logged(rec, now, 'recommendation overdue') };
      }
      return toStep(rec, 'awaiting-owner', now, { godSilent: true });
    default:
      return rec;
  }
}

/** The owner may vote now: from when opinions show (the opinions round) until he decides. */
export function ownerMayVote(rec: Pick<MeetingRecord, 'step'>): boolean {
  return rec.step === 'opinions' || rec.step === 'votes' || rec.step === 'recommending' || rec.step === 'awaiting-owner';
}

/**
 * The owner's own votes, from the opinions round until the owner decides. He may
 * pick any opinion, his votes are kept apart from the models' count, and a new
 * set replaces the old. Unknown numbers are dropped; in other steps nothing changes.
 */
export function setOwnerVotes(rec: MeetingRecord, picks: number[], now: number): MeetingRecord {
  if (!ownerMayVote(rec)) return rec;
  return { ...rec, ownerVotes: cleanPicks(rec, picks).kept, log: logged(rec, now, 'owner votes') };
}

/** One of the owner's notes: shown in the group and passed to god, never to members. Empty or after the end: unchanged. */
export function addNote(rec: MeetingRecord, text: string, now: number): MeetingRecord {
  const clean = text.trim();
  if (!clean || !isOpen(rec)) return rec;
  return { ...rec, notes: [...rec.notes, { text: clean, at: now }], log: logged(rec, now, 'note') };
}

/**
 * The owner sends the recommendation back with a note (it also joins his
 * notes), at most MEETING_CHANGE_CAP times. God is asked afresh.
 */
export function requestChanges(
  rec: MeetingRecord, note: string, now: number
): { rec: MeetingRecord } | { error: 'cap' | 'not-awaiting' } {
  if (rec.step !== 'awaiting-owner') return { error: 'not-awaiting' };
  if (rec.changeRequests >= MEETING_CHANGE_CAP) return { error: 'cap' };
  const clean = note.trim();
  const notes = clean ? [...rec.notes, { text: clean, at: now }] : rec.notes;
  const asked = { ...rec, log: logged(rec, now, 'changes requested') };
  return { rec: toStep(asked, 'recommending', now, { notes, changeRequests: rec.changeRequests + 1, godAsks: 0, godSilent: false }) };
}

/** The owner approves god's latest recommendation. Refused with none to approve. */
export function approve(rec: MeetingRecord, now: number): { rec: MeetingRecord } | { error: 'not-awaiting' } {
  if (rec.step !== 'awaiting-owner' || rec.recommendations.length === 0) return { error: 'not-awaiting' };
  return { rec: toStep(rec, 'approved', now, { outcome: { kind: 'approved', at: now } }) };
}

/** The owner approves one opinion directly as the course to take. */
export function pickOpinion(
  rec: MeetingRecord, n: number, now: number
): { rec: MeetingRecord } | { error: 'not-awaiting' | 'no-such-opinion' } {
  if (rec.step !== 'awaiting-owner') return { error: 'not-awaiting' };
  if (!rec.opinions.some((o) => o.n === n)) return { error: 'no-such-opinion' };
  return { rec: toStep(rec, 'approved', now, { outcome: { kind: 'picked', at: now, opinion: n } }) };
}

/** After god was silent, the owner asks him again: a fresh recommending step. */
export function askAgain(rec: MeetingRecord, now: number): { rec: MeetingRecord } | { error: 'not-silent' } {
  if (rec.step !== 'awaiting-owner' || !rec.godSilent) return { error: 'not-silent' };
  return { rec: toStep(rec, 'recommending', now, { godAsks: 0, godSilent: false }) };
}

/** The owner ends the meeting at any step; nothing is carried out. Already over: unchanged. */
export function endMeeting(rec: MeetingRecord, now: number): MeetingRecord {
  if (!isOpen(rec)) return rec;
  return toStep(rec, 'closed', now, { outcome: { kind: 'ended', at: now } });
}

/**
 * The count per opinion, in number order: the members who voted for it (member
 * order) and how many, and whether the owner picked it. The owner is never in
 * `voters` or `count`.
 */
export function tally(rec: MeetingRecord): Array<{ n: number; member: string; voters: string[]; count: number; owner: boolean }> {
  const order = rec.members.map((m) => m.id);
  return [...rec.opinions].sort((a, b) => a.n - b.n).map((o) => {
    const by = order.filter((id) => rec.votes.some((v) => v.member === id && v.picks.includes(o.n)));
    return { n: o.n, member: o.member, voters: by, count: by.length, owner: rec.ownerVotes.includes(o.n) };
  });
}

/** The opinions as a voter sees them: numbered, without authors, the voter's own marked. */
export function voteList(rec: MeetingRecord, forMember: string): Array<{ n: number; text: string; yours: boolean }> {
  return [...rec.opinions].sort((a, b) => a.n - b.n).map((o) => ({ n: o.n, text: o.text, yours: o.member === forMember }));
}

/** Arabic-Indic (٠-٩) and Persian (۰-۹) digits as ASCII. */
function asciiDigits(s: string): string {
  return s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));
}

/**
 * The votes in a plain reply from an agent that forgot `--votes`: the first line
 * starting `votes:` / `vote:` / `أصوات:` / `صوت:` (any case). Numbers separated by
 * commas, Arabic commas, spaces, `&`, `and` or `و`, each may carry a `#` before and
 * punctuation after (`2.`, `3)`). A dash token (`—`, `–`, `-`) ends the votes (what
 * follows is a reason: `vote: 2 — 3 is too risky` → [2]); other punctuation-only
 * tokens (`:`) are skipped; the first other word stops the reading, so a reason on
 * the same line never adds votes. `none` / `لا شيء` → []. No such line, or one with no number
 * → null.
 */
export function parseVotesLine(text: string): number[] | null {
  for (const raw of text.split(/\r?\n/)) {
    const m = VOTES_LINE.exec(raw.trim());
    if (!m) continue;
    const rest = asciiDigits(m[1]).trim();
    if (NO_VOTES.has(rest.replace(/[.!؛;]+$/, '').trim().toLowerCase())) return [];
    const picks: number[] = [];
    for (const token of rest.split(/[,،&\s]+|\band\b|و/i)) {
      const n = /^#?(\d+)[.)!؛;:]*$/.exec(token);
      if (n) picks.push(Number(n[1]));
      else if (/^[—–-]+$/.test(token) || /\p{L}/u.test(token)) break;
    }
    return picks.length ? picks : null;
  }
  return null;
}

/** What one line of meetingEvents is. */
export type MeetingEventKind = 'research' | 'opinion' | 'votes' | 'recommendation' | 'followup' | 'step';

/**
 * What happened in the meeting, oldest first: the paper, each opinion and vote as
 * it last arrived, each recommendation, each answer to a question to the secretary
 * (only once the opinions round is over: they stay hidden while opinions are
 * written), and each step change (the opening is not one).
 */
export function meetingEvents(rec: MeetingRecord): Array<{ at: number; kind: MeetingEventKind; member?: string }> {
  const shown = rec.step !== 'research' && rec.step !== 'opinions';
  const answered = shown ? followUpsOf(rec).filter((f) => f.answer !== undefined && f.answeredAt !== undefined) : [];
  const events: Array<{ at: number; kind: MeetingEventKind; member?: string }> = [
    ...rec.opinions.map((o) => ({ at: o.at, kind: 'opinion' as const, member: o.member })),
    ...rec.votes.map((v) => ({ at: v.at, kind: 'votes' as const, member: v.member })),
    ...rec.recommendations.map((r) => ({ at: r.at, kind: 'recommendation' as const })),
    ...(rec.research ? [{ at: rec.research.at, kind: 'research' as const }] : []),
    ...answered.map((f) => ({ at: f.answeredAt as number, kind: 'followup' as const, member: f.member })),
    ...rec.log.filter((l) => l.what.startsWith('step ')).map((l) => ({ at: l.at, kind: 'step' as const }))
  ];
  return events.sort((a, b) => a.at - b.at);
}

/** How many events the owner has not seen: those after `lastRead`. */
export function unreadOf(rec: MeetingRecord, lastRead: number): number {
  return meetingEvents(rec).filter((e) => e.at > lastRead).length;
}
