/**
 * The opinion meeting's group as the Chat view draws it (Task 7): the status
 * word under the group's name, one group per series of meetings (seriesHeads,
 * seriesOf), the poll row under each opinion, who the open round still waits for, who never answered a closed round («ما ردّش»), the
 * owner's vote toggle, the order of the groups in the contact list (and among
 * the agents) and the faces on the group's avatar.
 * No React, no store, no window; test/meeting-view-model.test.cjs pins them.
 * The count itself is shared/meeting.ts `tally`, never redone here.
 */
import type { MeetingLeftWhy, MeetingRecord, MeetingSummary, MemberProblem, ResearchSkip } from '@shared/meeting';
import { isMemberProblem, isOpen, seriesIdOf, tally, voters } from '@shared/meeting';
import { normalizeSavingsMode } from '@shared/savingsMode';

/**
 * The status word's key; the view (Task 7) renders it with these words (ar):
 *   research      «السكرتير بيدوّر…»
 *   opinions      «بيكتبوا آراءهم {{answered}}/{{expected}}»
 *   votes         «بيصوّتوا {{answered}}/{{expected}}»
 *   recommending  «{{godName}} بيكتب التوصية»
 *   awaiting      «مستني موافقتك»
 *   godSilent     «{{godName}} ما ردّش»
 *   approved      «اتوافق»
 *   ended         «انتهى»
 */
export type GroupStatusKey = 'research' | 'opinions' | 'votes' | 'recommending' | 'awaiting' | 'godSilent' | 'approved' | 'ended';

/** The group's status word: the step, with the round's count while members write or vote; god's silence wins over «مستني موافقتك». */
export function groupStatus(
  s: Pick<MeetingSummary, 'step' | 'godSilent' | 'answered' | 'expected'>
): { key: GroupStatusKey; answered?: number; expected?: number } {
  switch (s.step) {
    // The secretary gathers the facts: no round runs yet, so no count.
    case 'research': return { key: 'research' };
    case 'opinions':
    case 'votes':
      return { key: s.step, answered: s.answered, expected: s.expected };
    case 'recommending': return { key: 'recommending' };
    case 'awaiting-owner': return { key: s.godSilent ? 'godSilent' : 'awaiting' };
    case 'approved': return { key: 'approved' };
    default: return { key: 'ended' };
  }
}

/**
 * One opinion with its poll bar: the tally's count and voters (member order,
 * never the owner), `owner` as the tally gives it, and `mine` the same fact
 * for the «صوتك» mark and the «صوّت» / «شلت صوتي» toggle.
 */
export interface PollRow { n: number; member: string; text: string; at: number; count: number; voters: string[]; owner: boolean; mine: boolean /* owner's pick */ }

/** The opinions in number order, each with its tally and whether the owner voted for it. */
export function pollRows(rec: MeetingRecord): PollRow[] {
  const byN = new Map(rec.opinions.map((o) => [o.n, o]));
  return tally(rec).map((t) => {
    const o = byN.get(t.n);
    return { n: t.n, member: t.member, text: o?.text ?? '', at: o?.at ?? 0, count: t.count, voters: t.voters, owner: t.owner, mine: t.owner };
  });
}

/**
 * Who the open round still waits for, in member order: members with no opinion
 * while opinions are written, voters with no vote while votes are cast; nobody
 * in any other step.
 */
export function pendingMembers(rec: MeetingRecord): string[] {
  if (rec.step === 'opinions') {
    const gave = new Set(rec.opinions.map((o) => o.member));
    return rec.members.map((m) => m.id).filter((id) => !gave.has(id));
  }
  if (rec.step === 'votes') {
    const voted = new Set(rec.votes.map((v) => v.member));
    return voters(rec).filter((id) => !voted.has(id));
  }
  return [];
}

/**
 * The waiting row's words for a step: «لسه ما ردّوش» while opinions are written, «لسه ما صوّتوش» while votes are
 * cast, «لسه» otherwise (owner, 12 Dec 2026: a bare «لسه» in the votes round read as if those people gave no opinion).
 */
export function pendingLabelKey(step: string): string {
  if (step === 'opinions') return 'chat.group.pendingOpinion';
  if (step === 'votes') return 'chat.group.pendingVote';
  return 'chat.group.pending';
}

/** How long the meeting's question runs in the manager's «released for» mail (control:releaseAgents `why`). */
export const RELEASE_WHY_CHARS = 80;

/** The meeting's question as the release names it: one line, at most RELEASE_WHY_CHARS characters (… when cut). */
export function releaseWhy(question: string): string {
  const one = String(question ?? '').replace(/\s+/g, ' ').trim();
  const chars = [...one];
  return chars.length <= RELEASE_WHY_CHARS ? one : `${chars.slice(0, RELEASE_WHY_CHARS - 1).join('').trimEnd()}…`;
}

/** Whether a meeting of the list is still open (one meeting at a time: a start is refused 'busy' then). */
export function openMeetingOf<M extends { step: string }>(list: readonly M[]): M | undefined {
  return list.find((m) => m.step !== 'approved' && m.step !== 'closed');
}

/** The members a stop holds now (`held`: control:heldAgents), in member order, once each. */
export function heldAmong(memberIds: readonly string[], held: readonly string[]): string[] {
  const h = new Set(held);
  return [...new Set(memberIds)].filter((id) => h.has(id));
}

// — member health (owner, 2026-12-12): who may not answer, and why —

/** The reason the sheet's warning gives for a problem: «اللوجين منتهي — سجّل دخول تاني», … */
const PROBLEM_REASON: Readonly<Record<MemberProblem, string>> = {
  'signed-out': 'mission.meeting.problem.signedOut',
  'model-missing': 'mission.meeting.problem.modelMissing',
  'not-installed': 'mission.meeting.problem.notInstalled'
};
/** The short word the group's chips put after the name: «لوجين منتهي», «موديل مش موجود», «مش متسطّب». */
const PROBLEM_SHORT: Readonly<Record<MemberProblem, string>> = {
  'signed-out': 'chat.group.problem.signedOut',
  'model-missing': 'chat.group.problem.modelMissing',
  'not-installed': 'chat.group.problem.notInstalled'
};

export function problemReasonKey(p: MemberProblem): string {
  return PROBLEM_REASON[p];
}

export function problemShortKey(p: MemberProblem): string {
  return PROBLEM_SHORT[p];
}

/** What meeting:health found, kept for the members ticked and real problems only, in member order. */
export function problemsFound(
  found: Readonly<Record<string, unknown>> | null | undefined, memberIds: readonly string[]
): Record<string, MemberProblem> {
  const out: Record<string, MemberProblem> = {};
  if (!found || typeof found !== 'object') return out;
  for (const id of memberIds) {
    const p = Object.prototype.hasOwnProperty.call(found, id) ? found[id] : undefined;
    if (isMemberProblem(p)) out[id] = p;
  }
  return out;
}

/** «ابدأ من غيرهم»: the members ticked, without those with a problem. */
export function withoutProblems(memberIds: readonly string[], problems: Readonly<Record<string, MemberProblem>>): string[] {
  return memberIds.filter((id) => !Object.prototype.hasOwnProperty.call(problems, id));
}

/**
 * A member's chip in the group («ما ردّش», the waiting row): the name, and with a problem recorded at the start its
 * short reason after it («ياسر · لوجين منتهي»). An id no member has is itself.
 */
export function memberChipText(
  rec: Pick<MeetingRecord, 'members' | 'problems'>, id: string, t: (key: string) => string
): string {
  const name = rec.members.find((m) => m.id === id)?.name ?? id;
  const p = rec.problems && Object.prototype.hasOwnProperty.call(rec.problems, id) ? rec.problems[id] : undefined;
  return isMemberProblem(p) ? `${name} · ${t(problemShortKey(p))}` : name;
}

/** Why a ticked member did not join, as the group's line says it after the name: «(مؤرشف)», … */
const LEFT_REASON: Readonly<Record<MeetingLeftWhy, string>> = {
  unknown: 'chat.group.left.unknown',
  archived: 'chat.group.left.archived',
  'office-staff': 'chat.group.left.officeStaff',
  manager: 'chat.group.left.manager',
  temp: 'chat.group.left.temp'
};

export function leftReasonKey(why: MeetingLeftWhy): string {
  return LEFT_REASON[why] ?? LEFT_REASON.unknown;
}

/**
 * The group's line for the members ticked but not seated (meetingStore start, `left`): «ما انضمّوش: ‹Opus API›
 * (مؤرشف)، …». Null when everyone ticked joined. Names are isolated (`iso`), joined with `sep`.
 */
export function leftLine(
  rec: Pick<MeetingRecord, 'left'>, t: (key: string, opts?: Record<string, unknown>) => string, iso: (s: string) => string, sep: string
): string | null {
  if (!rec.left?.length) return null;
  const names = rec.left.map((l) => `${iso(l.name)} (${t(leftReasonKey(l.why))})`).join(sep);
  return t('chat.group.left.line', { names });
}

/** A closed round's members who never answered, and when the round closed (its next step's log time). */
export interface SilentRound { round: 'opinions' | 'votes'; at: number; ids: string[] }

/**
 * Who never answered each round that has closed, in member order: members with
 * no opinion once the opinions round is over, voters with no vote once the votes
 * round is over. A round with everyone in is left out; an open round is
 * pendingMembers', not this.
 */
export function silentRounds(rec: MeetingRecord): SilentRound[] {
  const steps = rec.log.filter((l) => l.what.startsWith('step '));
  const out: SilentRound[] = [];
  // The opinions round closes with the step change after `step opinions` (the first one when there was no research step).
  const opinionsClosed = opinionsClosedAt(rec);
  if (opinionsClosed !== undefined) {
    const gave = new Set(rec.opinions.map((o) => o.member));
    const ids = rec.members.map((m) => m.id).filter((id) => !gave.has(id));
    if (ids.length) out.push({ round: 'opinions', at: opinionsClosed, ids });
  }
  // The votes round closes with the step change after `step votes`.
  const votesAt = steps.findIndex((l) => l.what === 'step votes');
  const votesClosed = votesAt >= 0 ? steps[votesAt + 1] : undefined;
  if (votesClosed) {
    const voted = new Set(rec.votes.map((v) => v.member));
    const ids = voters(rec).filter((id) => !voted.has(id));
    if (ids.length) out.push({ round: 'votes', at: votesClosed.at, ids });
  }
  return out;
}

/** The owner's votes after pressing «صوّت» / «شلت صوتي» on opinion `n`: added or removed, each once, sorted. */
export function ownerToggle(current: number[], n: number): number[] {
  const set = new Set(current);
  if (set.has(n)) set.delete(n);
  else set.add(n);
  return [...set].sort((a, b) => a - b);
}

/** The groups as the contact list shows them: the open meeting first, then the newest activity first. */
export function orderGroups(list: MeetingSummary[]): MeetingSummary[] {
  return [...list].sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.latestAt - a.latestAt);
}

/** One line of the contact list below the manager: an agent or a meeting group. */
export type ContactSlot<R> = { kind: 'agent'; row: R } | { kind: 'group'; group: MeetingSummary };

/**
 * The contact list below the manager: open meetings first (newest activity
 * first), then the other agents and the ended meetings together, newest first
 * (an agent's `lastAt`, a group's `latestAt`). `rows` keep their own order among
 * themselves (orderContacts); at the same time an agent comes before a group.
 * Archived groups are left out (they sit under «المؤرشفة», archivedGroups).
 */
export function contactSlots<R extends { lastAt: number }>(rows: readonly R[], groups: readonly MeetingSummary[]): Array<ContactSlot<R>> {
  const shown = groups.filter((g) => !g.archived);
  const open = shown.filter((g) => isOpen(g)).sort((a, b) => b.latestAt - a.latestAt);
  const ended = shown.filter((g) => !isOpen(g)).sort((a, b) => b.latestAt - a.latestAt);
  const out: Array<ContactSlot<R>> = open.map((group) => ({ kind: 'group', group }));
  let i = 0;
  let j = 0;
  while (i < rows.length || j < ended.length) {
    if (j >= ended.length || (i < rows.length && rows[i].lastAt >= ended[j].latestAt)) out.push({ kind: 'agent', row: rows[i++] });
    else out.push({ kind: 'group', group: ended[j++] });
  }
  return out;
}

/** The archived groups, for the «المؤرشفة (N)» section at the bottom of the contact list: newest activity first. */
export function archivedGroups(groups: readonly MeetingSummary[]): MeetingSummary[] {
  return groups.filter((g) => g.archived).sort((a, b) => b.latestAt - a.latestAt);
}

/**
 * One row per series of meetings (a group holds a series: «اجتماع جديد هنا»): its newest meeting (by when it opened)
 * stands for it, with the unread events of the whole series summed and its latest activity. Series in the order
 * they first appear in `groups`; a summary without a series id is its own series. The input is not touched.
 */
export function seriesHeads(groups: readonly MeetingSummary[]): MeetingSummary[] {
  const bySeries = new Map<string, MeetingSummary[]>();
  for (const g of groups) {
    const key = seriesIdOf(g);
    const list = bySeries.get(key);
    if (list) list.push(g);
    else bySeries.set(key, [g]);
  }
  return [...bySeries.values()].map((list) => {
    const head = list.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
    if (list.length === 1) return head;
    return {
      ...head,
      unread: list.reduce((n, g) => n + g.unread, 0),
      latestAt: list.reduce((max, g) => Math.max(max, g.latestAt), head.latestAt)
    };
  });
}

/** Every meeting of the series meeting `id` is in, oldest first; none when `id` is not listed. */
export function seriesOf(groups: readonly MeetingSummary[], id: string): MeetingSummary[] {
  const me = groups.find((g) => g.id === id);
  if (!me) return [];
  const key = seriesIdOf(me);
  return groups.filter((g) => seriesIdOf(g) === key).sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * How an earlier meeting of a group ended, for its folded line «اجتماع N: <السؤال> — <النتيجة>»: the opinion the
 * owner picked by its author («اتاخد رأي <name>»), else the outcome's own words (chat.group.outcome.*). Null when
 * there is no outcome, or a picked one names nobody: the view then shows the status word.
 */
export function pastOutcome(s: Pick<MeetingSummary, 'outcome'>): { key: string; name?: string } | null {
  const o = s.outcome;
  if (!o) return null;
  switch (o.kind) {
    case 'picked': return o.name !== undefined ? { key: 'chat.group.outcome.pickedBy', name: o.name } : null;
    case 'approved': return { key: 'chat.group.outcome.approved' };
    case 'ended': return { key: 'chat.group.outcome.ended' };
    case 'no-opinions': return { key: 'chat.group.outcome.noOpinions' };
    default: return null;
  }
}

/** The faces on the group's avatar: the first three members' ids. */
export function groupAvatarIds(rec: Pick<MeetingSummary, 'members'>): string[] {
  return rec.members.slice(0, 3).map((m) => m.id);
}

/* ---- the secretary (secretary plan, Task 7) ----------------------------- */

/**
 * The research line of the group: the paper with its marks («وصل متأخر», «من غير مصادر»), why there is none
 * (a system line), the secretary still searching, or nothing for a meeting from before the research step existed.
 */
export type ResearchLine =
  | { kind: 'paper'; late: boolean; noSources: boolean }
  | { kind: 'skipped'; why: ResearchSkip }
  | { kind: 'waiting' }
  | null;

export function researchLine(rec: Pick<MeetingRecord, 'step' | 'research' | 'researchSkipped'>): ResearchLine {
  if (rec.research) return { kind: 'paper', late: !!rec.research.late, noSources: !!rec.research.noSources };
  if (rec.researchSkipped) return { kind: 'skipped', why: rec.researchSkipped };
  if (rec.step === 'research') return { kind: 'waiting' };
  return null;
}

/** One question to the secretary as the group's «أسئلة للسكرتير» block lists it. */
export interface FollowUpItem { q: number; member: string; text: string; answer?: string; failed?: boolean }

/**
 * The members' questions to the secretary and their answers, for the collapsed block «أسئلة للسكرتير (N)».
 * Blind while the research step or the opinions round is open: no item, not even the count, until opinions close.
 * Nothing to show when nobody asked.
 */
export function followUpView(rec: Pick<MeetingRecord, 'step' | 'followUps'>): { show: boolean; items: FollowUpItem[] } {
  if (rec.step === 'research' || rec.step === 'opinions') return { show: false, items: [] };
  const items = (rec.followUps ?? []).map((f) => ({
    q: f.q, member: f.member, text: f.text,
    ...(f.answer !== undefined ? { answer: f.answer } : {}),
    ...(f.failed ? { failed: true } : {})
  }));
  return { show: items.length > 0, items };
}

/**
 * When the opinions round closed (its next step change), or undefined while it has not or never ran. Without a
 * `step opinions` line the meeting opened in opinions and the first step change closed them, unless it opened in
 * its research step (a `research…` line) and ended there: then no opinions round ever ran.
 */
export function opinionsClosedAt(rec: Pick<MeetingRecord, 'log'>): number | undefined {
  const steps = rec.log.filter((l) => l.what.startsWith('step '));
  const at = steps.findIndex((l) => l.what === 'step opinions');
  if (at >= 0) return steps[at + 1]?.at;
  if (rec.log.some((l) => l.what.startsWith('research'))) return undefined;
  return steps[0]?.at;
}

/**
 * An office secretary that is not archived is on the team (`agents`): research can be asked for. Given the floor's
 * `restorable` cards too, one waiting there to be restored counts as well: the Team view's hire card then offers no
 * second secretary under the fixed id. The meeting sheet passes `agents` alone (research needs one on the team).
 */
export function hasLiveSecretary(
  agents: ReadonlyArray<{ isSecretary?: boolean; archived?: boolean }>,
  restorable: ReadonlyArray<{ isSecretary?: boolean; archived?: boolean }> = []
): boolean {
  return [...agents, ...restorable].some((a) => a.isSecretary === true && !a.archived);
}

/**
 * The meeting sheet's «بحث السكرتير» switch: on by default, off by default while savings mode is on, the owner's
 * own choice once he made one; never on, and disabled, while there is no live secretary.
 */
export function researchSwitch(i: { hasSecretary: boolean; savingsMode?: unknown; chosen?: boolean }): { on: boolean; disabled: boolean } {
  if (!i.hasSecretary) return { on: false, disabled: true };
  return { on: i.chosen ?? normalizeSavingsMode(i.savingsMode) === 'off', disabled: false };
}

/**
 * The research part of «اجتماع جديد هنا»'s start: nothing (main copies the previous meeting's setting) while savings
 * mode is off; `research: false` under savings mode, or while the owner's setting is not known (`config` null: not
 * read yet, or the read failed), as the sheet's switch stays off then.
 */
export function followResearch(config: { savingsMode?: unknown } | null): { research?: false } {
  return config && normalizeSavingsMode(config.savingsMode) === 'off' ? {} : { research: false };
}
