import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MeetingLeftOut, MeetingRecord, MeetingSummary, MemberProblem, OwnerResult, ResearchSkip } from '@shared/meeting';
import type { PlanSummary } from '@shared/modelEstimate';
import { MEETING_CHANGE_CAP, QUESTION_MAX, isOpen, meetingEvents, ownerMayVote, seriesMemberIds, voters } from '@shared/meeting';
import { isComposingKey } from '@shared/imeGuard';
import { useStore } from '@/store/store';
import { useRtl } from '@/i18n/useDirection';
import { useFmtNum } from '@/design/digits';
import { messageDir } from '@/markdown/contentDir';
import { shouldMarkRead } from './chatViewModel';
import { groupStatusText, iso, useChatTr } from './chatText';
import {
  followResearch, followUpView, groupAvatarIds, leftLine, memberChipText, openMeetingOf, opinionsClosedAt, ownerToggle, pastOutcome,
  pendingLabelKey, pendingMembers, pollRows, researchLine, seriesOf, silentRounds, withoutProblems
} from './meetingViewModel';
import { checkMembers, refreshMeetings, releaseHeld, useHeldMembers, useMeetings } from './meetings';
import { MemberProblemsWarn } from './MemberProblems';
import { Text, Time } from './ChatBubbles';
import { Face, GroupAvatar } from './GroupAvatar';
import { OpinionBubble, memberInk } from './OpinionBubble';
import { NOTE_MAX, RecommendationBubble } from './RecommendationBubble';
import { FollowUpBlock, ResearchBubble } from './ResearchBubble';

/** meeting:changed closer together than this is read once. */
const COALESCE_MS = 150;
/** This close to the bottom counts as at the bottom (follows new messages, marks them read). */
const STICK_PX = 24;
/** «إنهاء الاجتماع» waits this long for its second press. */
const END_ARM_MS = 4000;
/** The note box grows with its text up to this many pixels, then scrolls. */
const MAX_BOX_PX = 140;

/** The group's line for each reason a meeting has no paper. */
const SKIP_KEY: Readonly<Record<ResearchSkip, string>> = {
  off: 'chat.group.research.skipped.off',
  'no-secretary': 'chat.group.research.skipped.noSecretary',
  deadline: 'chat.group.research.skipped.deadline',
  owner: 'chat.group.research.skipped.owner'
};

const windowSeen = (): boolean => document.visibilityState === 'visible' && document.hasFocus();

/** The open round's count, as main counts it for the contact list (meetingStore `list`). */
function roundCount(rec: MeetingRecord): { answered: number; expected: number } {
  return rec.step === 'votes'
    ? { answered: rec.votes.length, expected: voters(rec).length }
    : { answered: rec.opinions.length, expected: rec.members.length };
}

/**
 * When each opinion sits in the timeline: in number order (`n` is the order of
 * first arrival), each at the earliest time of itself and the ones after it, so
 * a re-sent opinion keeps its place among the notes and recommendations.
 */
function opinionSlots(ats: number[]): number[] {
  const out = [...ats];
  for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1]);
  return out;
}

/** One owner action on a meeting: true when main took it. */
type Act = (run: () => Promise<OwnerResult>) => Promise<boolean>;
/** The app's estimate of the staff line in the recommendation the owner decides on (G4), with its meeting and time. */
type Estimate = { id: string; at: number; e: PlanSummary };

/**
 * An opinion meeting's group: one group per series of meetings (spec 2026-12-12-meeting-groups, section 3). The
 * series' newest meeting is the conversation; the earlier ones sit above it, each folded to one line and opened on a
 * press. `meetingId` may be any meeting of the series (the contact list opens the newest; a link may name an older).
 */
export function GroupConversation({ meetingId: picked }: { meetingId: string }) {
  const meetings = useMeetings();
  const series = useMemo(() => seriesOf(meetings, picked), [meetings, picked]);
  const head = series.length ? series[series.length - 1].id : picked;
  const older = useMemo(() => series.slice(0, -1), [series]);
  // A new meeting in the series becomes the conversation: a fresh one, its own state.
  return <MeetingConversation key={head} meetingId={head} older={older} />;
}

/**
 * An opinion meeting as a WhatsApp group (spec 2026-12-10-model-meeting, «The
 * group in the Chat view»): the header, the series' earlier meetings folded, the
 * meeting's timeline (MeetingTimeline), «اجتماع جديد هنا» once it ended, and the
 * notes composer. The record is read from main and again on meeting:changed
 * (coalesced); the owner's actions set it from main's answer. The model refuses
 * what a step does not allow; this view only offers what the step allows.
 */
function MeetingConversation({ meetingId, older }: { meetingId: string; older: readonly MeetingSummary[] }) {
  const t = useChatTr();
  const fmt = useFmtNum();

  const [rec, setRec] = useState<MeetingRecord | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** The last failure was «أرشف» on a meeting main still holds open. */
  const [openRefused, setOpenRefused] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let reading = false;
    let again = false;
    const read = async (): Promise<void> => {
      if (reading) { again = true; return; }
      reading = true;
      try {
        const next = await window.cth.meetingGet(meetingId);
        if (alive) { setRec(next); setLoaded(true); setReadFailed(false); }
      } catch {
        // Keep what is shown; with nothing shown yet, say the read failed (not that the meeting is gone).
        if (alive) setReadFailed(true);
      } finally {
        reading = false;
        if (again && alive) { again = false; soon(); }
      }
    };
    const soon = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; void read(); }, COALESCE_MS);
    };
    void read();
    const off = window.cth.onMeetingChanged?.((id) => { if (id === meetingId) soon(); });
    return () => {
      alive = false;
      off?.();
      if (timer) clearTimeout(timer);
    };
  }, [meetingId]);

  /** One owner action: the record from main's answer, or the failure line (never an earlier action's reason). */
  const act = useCallback<Act>(async (run) => {
    setBusy(true);
    setFailed(false);
    setOpenRefused(false);
    try {
      const r = await run();
      if (!r.ok) { setFailed(true); return false; }
      setRec(r.meeting);
      refreshMeetings();
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  // Follow the bottom; at the bottom of a window the owner sees, the group is read up to its latest event.
  const scroller = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [rec]);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    stick.current = bottom;
    if (bottom !== atBottom) setAtBottom(bottom);
  };
  const [seen, setSeen] = useState(windowSeen);
  useEffect(() => {
    const check = () => setSeen(windowSeen());
    window.addEventListener('focus', check);
    window.addEventListener('blur', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('focus', check);
      window.removeEventListener('blur', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  const readAt = useRef(0);
  const latestAt = useMemo(() => {
    const events = rec ? meetingEvents(rec) : [];
    return events.length ? events[events.length - 1].at : 0;
  }, [rec]);
  useEffect(() => {
    if (!shouldMarkRead({ seen, atBottom, latestAt, readAt: readAt.current })) return;
    const at = latestAt;
    window.cth.meetingMarkRead(meetingId, at).then(() => {
      if (at > readAt.current) readAt.current = at;
      refreshMeetings();
    }, () => {});
  }, [meetingId, atBottom, latestAt, seen]);
  // The series' earlier meetings are over: seen with the group, they are read (the contact list sums their unread).
  useEffect(() => {
    if (!seen) return;
    for (const o of older) {
      if (o.unread > 0) window.cth.meetingMarkRead(o.id, o.latestAt).then(() => refreshMeetings(), () => {});
    }
  }, [older, seen]);

  // G4: the app's estimate of the staff line in the recommendation the owner decides on, read once for each
  // new one (main/ipc/meetingIpc.ts meeting:estimate); kept with the recommendation's time, so a newer one
  // never shows an older one's numbers.
  const decideAt = rec && rec.step === 'awaiting-owner' && !rec.godSilent ? rec.recommendations[rec.recommendations.length - 1]?.at ?? 0 : 0;
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  useEffect(() => {
    if (!decideAt) return;
    let alive = true;
    window.cth.meetingEstimate(meetingId).then(
      (e) => { if (alive) setEstimate(e ? { id: meetingId, at: decideAt, e } : null); },
      () => { if (alive) setEstimate(null); }
    );
    return () => { alive = false; };
  }, [meetingId, decideAt]);

  if (!rec) {
    return (
      <div className="mc-wa-conv">
        <div className="mc-wa-pick"><p>{loaded ? t('chat.group.gone') : readFailed ? t('chat.group.failed') : ''}</p></div>
      </div>
    );
  }

  const open = isOpen(rec);
  /** «أرشف» / «رجّعه» from the header menu; main refuses an open meeting ('open'), said in the failure line. */
  const setArchived = (on: boolean) => {
    void act(async () => {
      const r = await (on ? window.cth.meetingArchive(rec.id) : window.cth.meetingUnarchive(rec.id));
      if (!r.ok && r.error === 'open') setOpenRefused(true);
      return r;
    });
  };

  return (
    <div className="mc-wa-conv" data-group="true">
      <GroupHeader rec={rec} status={fmt(groupStatusText({ step: rec.step, godSilent: rec.godSilent, ...roundCount(rec) }, t))}>
        {!open && <ArchiveMenu archived={rec.archivedAt !== undefined} busy={busy} onSet={setArchived} />}
      </GroupHeader>
      <div ref={scroller} className="mc-wa-scroll" onScroll={onScroll}>
        <div className="mc-wa-list">
          {older.map((o, i) => <PastMeeting key={o.id} summary={o} n={i + 1} />)}
          <MeetingTimeline rec={rec} busy={busy} act={act} estimate={estimate} />
          {!open && <NewMeetingHere rec={rec} older={older} />}
        </div>
      </div>
      {failed && <div className="mc-wa-failed" role="alert">{openRefused ? t('chat.group.archiveOpen') : t('chat.group.failed')}</div>}
      <NoteComposer
        disabled={!open}
        onSend={(text) => { stick.current = true; return act(() => window.cth.meetingNote(rec.id, text)); }}
      />
    </div>
  );
}

/**
 * One meeting's timeline in the group: the opening line with the members, the «لسه» chips while a round waits,
 * «ما ردّش» under a closed round for who never answered it, the paper, each opinion with its poll bar (and the
 * owner's «صوّت» from the opinions round on), the manager's recommendation with «موافق» / «عدّل», the owner's notes,
 * the owner's controls while it is open, the outcome and the minutes. An ended meeting offers no control.
 */
function MeetingTimeline({ rec, busy, act, estimate }: { rec: MeetingRecord; busy: boolean; act: Act; estimate?: Estimate | null }) {
  const t = useChatTr();
  const fmt = useFmtNum();
  const rtl = useRtl();
  const god = useStore((s) => s.agents.find((a) => a.isGod));
  const godName = god?.name ?? t('chat.view.manager');
  const [picking, setPicking] = useState(false);
  const rows = useMemo(() => pollRows(rec), [rec]);
  // «اختار رأي» belongs to the manager's silence: once he answers (or the step moves on) it is off.
  const silentNow = rec.step === 'awaiting-owner' && rec.godSilent;
  useEffect(() => { if (!silentNow) setPicking(false); }, [silentNow]);

  const open = isOpen(rec);
  const deciding = rec.step === 'awaiting-owner';
  const silent = deciding && rec.godSilent;
  const roundOpen = open && (rec.step === 'opinions' || rec.step === 'votes');
  const showPoll = rec.log.some((l) => l.what === 'step votes');
  // From when opinions show until he decides (the models' bar itself waits for the votes round).
  const canVote = ownerMayVote(rec);
  const memberIndex = new Map(rec.members.map((m, i) => [m.id, i]));
  const nameOfMember = (id: string) => rec.members.find((m) => m.id === id)?.name ?? id;
  // «ما ردّش» and the waiting row: a problem found at the start shows beside the name («ياسر · لوجين منتهي»).
  const chipOfMember = (id: string) => memberChipText(rec, id, t);
  const pending = roundOpen ? pendingMembers(rec) : [];
  const voterCount = voters(rec).length;
  const latestRec = rec.recommendations.length - 1;
  const research = researchLine(rec);
  // Blind while the round runs: the questions to the secretary show only once opinions have closed.
  const followUps = followUpView(rec);

  // The timeline: the paper (or why there is none), opinions in number order, recommendations and notes by time.
  const items: Array<{ at: number; rank: number; key: string; node: ReactNode }> = [];
  if (rec.research) {
    items.push({ at: rec.research.at, rank: -1, key: 'research', node: <ResearchBubble research={rec.research} /> });
  }
  // Who was ticked but did not join, and why: first in the group, never left out silently.
  const left = leftLine(rec, t, iso, rtl ? '، ' : ', ');
  if (left) {
    items.push({ at: rec.createdAt, rank: -2, key: 'left', node: <div className="mc-wa-system" data-left="true"><span>{left}</span></div> });
  }
  if (rec.researchSkipped) {
    // Off or no secretary: from the start; ran out or skipped: when the research step closed.
    const at = rec.log.find((l) => l.what.startsWith('research skipped'))?.at ?? rec.createdAt;
    items.push({
      at, rank: -1, key: 'research-skipped',
      node: <div className="mc-wa-system" data-research="skipped"><span>{t(SKIP_KEY[rec.researchSkipped])}</span></div>
    });
  }
  if (followUps.show) {
    items.push({
      at: opinionsClosedAt(rec) ?? rec.createdAt, rank: 4, key: 'followups',
      node: <FollowUpBlock items={followUps.items} members={rec.members} />
    });
  }
  const slots = opinionSlots(rows.map((r) => r.at));
  rows.forEach((row, i) => {
    const reasons = rec.votes
      .filter((v) => v.note && v.picks.includes(row.n))
      .map((v) => ({ member: v.member, name: nameOfMember(v.member), note: v.note as string }));
    items.push({
      at: slots[i], rank: 0, key: `o${row.n}`,
      node: (
        <OpinionBubble
          row={row}
          member={rec.members.find((m) => m.id === row.member)}
          ink={memberInk(memberIndex.get(row.member) ?? 0)}
          showPoll={showPoll}
          voterCount={voterCount}
          reasons={reasons}
          canVote={canVote}
          picking={silent && picking}
          busy={busy}
          onVote={(n) => { void act(() => window.cth.meetingOwnerVotes(rec.id, ownerToggle(rec.ownerVotes, n))); }}
          onPick={(n) => { void act(() => window.cth.meetingPickOpinion(rec.id, n)); }}
        />
      )
    });
  });
  rec.recommendations.forEach((r, i) => items.push({
    at: r.at, rank: 1, key: `r${i}`,
    node: (
      <RecommendationBubble
        rec={r}
        godId={god?.id ?? ''}
        godName={godName}
        deciding={deciding && !rec.godSilent && i === latestRec}
        canChange={rec.changeRequests < MEETING_CHANGE_CAP}
        busy={busy}
        estimate={i === latestRec && estimate?.id === rec.id && estimate.at === r.at ? estimate.e : undefined}
        onApprove={() => { void act(() => window.cth.meetingApprove(rec.id)); }}
        onChanges={(note) => act(() => window.cth.meetingRequestChanges(rec.id, note))}
      />
    )
  }));
  // Who never answered a round, under it once it closed.
  silentRounds(rec).forEach((s) => items.push({
    at: s.at, rank: 3, key: `s-${s.round}`,
    node: <MemberChips ids={s.ids} nameOf={chipOfMember} label={t('chat.group.silent')} kind="silent" />
  }));
  rec.notes.forEach((n, i) => items.push({
    at: n.at, rank: 2, key: `n${i}`,
    node: (
      <div className="mc-wa-msg" data-side="end">
        <div className="mc-wa-bubble" data-mine="true">
          <Text source={n.text} />
          <div className="mc-wa-foot"><Time at={n.at} /></div>
        </div>
      </div>
    )
  }));
  items.sort((a, b) => a.at - b.at || a.rank - b.rank);

  const outcome = rec.outcome;
  const outcomeText = !outcome ? null
    : outcome.kind === 'approved' ? t('chat.group.outcome.approved')
      : outcome.kind === 'picked' ? fmt(t('chat.group.outcome.picked', { n: outcome.opinion }))
        : outcome.kind === 'ended' ? t('chat.group.outcome.ended')
          : t('chat.group.outcome.noOpinions');

  return (
    <>
      <div className="mc-wa-system" data-opened="true">
        <span dir={rtl ? 'rtl' : 'ltr'}>{t('chat.group.opened', { question: iso(rec.question) })}</span>
      </div>
      <MemberChips ids={rec.members.map((m) => m.id)} nameOf={nameOfMember} />
      {pending.length > 0 && <MemberChips ids={pending} nameOf={chipOfMember} label={t(pendingLabelKey(rec.step))} kind="pending" />}
      {items.map((it) => <Fragment key={it.key}>{it.node}</Fragment>)}
      {research?.kind === 'waiting' && (
        <div className="mc-wa-system" data-research="waiting"><span>{t('chat.group.status.research')}</span></div>
      )}
      {silent && (
        <div className="mc-wa-system" data-silent="true">
          <span>{t('chat.group.status.godSilent')}</span>
          <div className="mc-wa-sys-actions">
            <button type="button" className="mc-wa-chip-btn" disabled={busy} onClick={() => { void act(() => window.cth.meetingAskAgain(rec.id)); }}>
              {t('chat.group.askAgain')}
            </button>
            <button type="button" className="mc-wa-chip-btn" aria-pressed={picking} disabled={busy} onClick={() => setPicking((v) => !v)}>
              {t('chat.group.pickOpinion')}
            </button>
            <EndButton busy={busy} onEnd={() => { void act(() => window.cth.meetingEnd(rec.id)); }} />
          </div>
        </div>
      )}
      {open && !silent && (
        <div className="mc-wa-sys-actions" data-owner="true">
          {rec.step === 'research' && (
            <button type="button" className="mc-wa-chip-btn" disabled={busy} onClick={() => { void act(() => window.cth.meetingCloseRound(rec.id)); }}>
              {t('chat.group.research.skip')}
            </button>
          )}
          {roundOpen && (
            <button type="button" className="mc-wa-chip-btn" disabled={busy} onClick={() => { void act(() => window.cth.meetingCloseRound(rec.id)); }}>
              {t('chat.group.closeRound')}
            </button>
          )}
          <EndButton busy={busy} onEnd={() => { void act(() => window.cth.meetingEnd(rec.id)); }} />
        </div>
      )}
      {outcomeText && <div className="mc-wa-system" data-outcome={outcome?.kind}><span>{outcomeText}</span></div>}
      {rec.minutesPath && (
        <div className="mc-wa-minutes">
          {t('mission.meeting.minutesFolder')} <bdi dir="ltr">{rec.minutesPath}</bdi>
        </div>
      )}
    </>
  );
}

/** An earlier meeting is over: nothing to act on. */
const NO_ACT: Act = async () => false;

/**
 * An earlier meeting of the group's series, folded to «اجتماع N: <السؤال> — <النتيجة>»; a press opens its whole
 * timeline (read once: an ended meeting does not change) and a second folds it again.
 */
function PastMeeting({ summary, n }: { summary: MeetingSummary; n: number }) {
  const t = useChatTr();
  const fmt = useFmtNum();
  const [shown, setShown] = useState(false);
  const [rec, setRec] = useState<MeetingRecord | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!shown || rec) return;
    let alive = true;
    window.cth.meetingGet(summary.id).then(
      (r) => { if (alive) { setRec(r); setFailed(!r); } },
      () => { if (alive) setFailed(true); }
    );
    return () => { alive = false; };
  }, [shown, rec, summary.id]);
  // How it ended («اتاخد رأي <name>», «الاجتماع انتهى من غير تنفيذ», …), else its status word.
  const past = pastOutcome(summary);
  const line = t('chat.group.series.folded', {
    n: fmt(n), question: iso(summary.question),
    outcome: past ? t(past.key, past.name !== undefined ? { name: iso(past.name) } : undefined) : groupStatusText(summary, t)
  });
  return (
    <div className="mc-wa-past" data-open={shown ? 'true' : undefined}>
      <div className="mc-wa-system">
        <button type="button" className="mc-wa-past-head" aria-expanded={shown} onClick={() => setShown((v) => !v)}>
          {line}
        </button>
      </div>
      {shown && rec && <MeetingTimeline rec={rec} busy={false} act={NO_ACT} />}
      {shown && !rec && failed && <div className="mc-wa-system"><span>{t('chat.group.failed')}</span></div>}
    </div>
  );
}

/**
 * «اجتماع جديد هنا» under an ended group's newest meeting: a box with the new question and Start. Main gives the new
 * meeting the same project, the members still on the team, the same round length and research (start with
 * `followsId`); under savings mode (read as the meeting sheet reads it) research is off. The group then shows the
 * new meeting as its newest. Its members are every member the series had (one left out once comes back), checked
 * before the start as the sheet checks them (checkMembers): with a problem found the box lists them and offers
 * «ابدأ من غيرهم» (`memberIds` without them) or «ابدأ بيهم كلهم», and what was found goes to the start.
 */
function NewMeetingHere({ rec, older }: { rec: MeetingRecord; older: readonly MeetingSummary[] }) {
  const t = useChatTr();
  const rtl = useRtl();
  const { i18n } = useTranslation();
  const [shown, setShown] = useState(false);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  // What the check before the start found (null: not run yet).
  const [found, setFound] = useState<Record<string, MemberProblem> | null>(null);
  const [checking, setChecking] = useState(false);
  // The owner's savings mode, once read; until then (or if the read fails) no research is asked for.
  const [config, setConfig] = useState<{ savingsMode?: unknown } | null>(null);
  useEffect(() => {
    if (!shown) return;
    let live = true;
    void Promise.resolve(window.cth.getConfig()).then((c) => { if (live) setConfig({ savingsMode: c?.savingsMode }); }).catch(() => { /* stays off */ });
    return () => { live = false; };
  }, [shown]);
  // The members the new meeting will have (every member of the series, still live agents) that a stop holds: warned of, and their stop
  // lifted before the start, as the meeting sheet does (owner, 12 Dec 2026); the rest of the floor stays stopped.
  const agents = useStore((s) => s.agents);
  const liveIds = seriesMemberIds([...older, rec]).filter((id) => agents.some((a) => a.id === id));
  const memberName = (id: string) => [rec, ...older].flatMap((m) => m.members).find((m) => m.id === id)?.name ?? id;
  // A meeting open elsewhere: the start is refused 'busy' (startError), so nobody is warned of or released for it.
  const openMeeting = openMeetingOf(useMeetings());
  const { held, recheck } = useHeldMembers(liveIds, shown && !openMeeting);
  const heldNames = held.map(memberName).join(i18n.language === 'ar' ? '، ' : ', ');

  /** Why main refused, in the owner's words: with no one left to seat, who was left out and why (leftLine). */
  const startError = (error: string, left?: MeetingLeftOut[]): string => {
    if (error === 'busy') return t('mission.meeting.busy');
    if (error === 'need members') {
      const why = leftLine({ left }, t, iso, rtl ? '، ' : ', ');
      return why ? `${t('chat.group.series.noMembers')} — ${why}` : t('chat.group.series.noMembers');
    }
    if (error === 'need question') return t('mission.meeting.questionNeeded');
    return t('chat.group.failed');
  };
  /** `choice`: the owner's answer to the warning ('without': those members left out; 'all': everyone). */
  const start = async (choice?: 'without' | 'all') => {
    const q = question.trim();
    if (!q) { setNote(t('mission.meeting.questionNeeded')); return; }
    setBusy(true);
    setNote('');
    try {
      let ids = liveIds;
      let problems: Record<string, MemberProblem> = found ?? {};
      // A meeting open elsewhere: refused 'busy' below, nothing to check.
      if (!choice && !openMeeting) {
        setChecking(true);
        try { problems = await checkMembers(liveIds); } finally { setChecking(false); }
        if (Object.keys(problems).length) { setFound(problems); return; }
      } else if (choice === 'without') {
        ids = withoutProblems(liveIds, problems);
        problems = {};
        if (!ids.length) { setNote(t('chat.group.series.noMembers')); return; }
      }
      setFound(null);
      if (!openMeeting) {
        const refused = await releaseHeld(ids, held, q);
        recheck();
        if (refused) { setNote(refused); return; }
      }
      const only = choice === 'without' ? { memberIds: ids } : {};
      const r = await window.cth.meetingStart({ followsId: rec.id, question: q, ...followResearch(config), ...only, ...(Object.keys(problems).length ? { problems } : {}) });
      if (!r.ok) { setNote(startError(r.error, r.left)); return; }
      const next = r.meeting;
      // As the meeting sheet does: a meeting that opens in its research step keeps everyone at their desks.
      if (next.step !== 'research') useStore.getState().setMeeting({
        projectId: next.projectId, name: next.projectName, members: next.members.map((m) => m.id),
        until: next.deadline ?? Date.now() + next.roundMs, meetingId: next.id
      });
      refreshMeetings();
      useStore.getState().navigate({ view: 'chat', meetingId: next.id });
    } catch {
      setNote(t('chat.group.failed'));
    } finally {
      setBusy(false);
    }
  };

  if (!shown) {
    return (
      <div className="mc-wa-sys-actions" data-series="new">
        <button type="button" className="mc-wa-chip-btn" data-primary="true" onClick={() => setShown(true)}>
          {t('chat.group.series.newHere')}
        </button>
      </div>
    );
  }
  const label = t('chat.group.series.question');
  return (
    <div className="mc-wa-series-box">
      <textarea
        className="mc-wa-box"
        rows={2}
        dir={rtl ? 'auto' : undefined}
        value={question}
        maxLength={QUESTION_MAX}
        placeholder={label}
        aria-label={label}
        disabled={busy}
        autoFocus
        onChange={(e) => { setQuestion(e.target.value); if (note) setNote(''); }}
      />
      {held.length > 0 && <div className="mc-wa-series-held" role="status">{t('mission.meeting.heldWarn', { names: iso(heldNames) })}</div>}
      {found && <MemberProblemsWarn problems={found} nameOf={memberName} className="mc-wa-series-held" />}
      {note && <div className="mc-wa-series-note" role="alert">{note}</div>}
      <div className="mc-wa-sys-actions">
        {found ? (
          <>
            <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={busy || !question.trim()} onClick={() => { void start('without'); }}>
              {t('mission.meeting.startWithout')}
            </button>
            <button type="button" className="mc-wa-chip-btn" disabled={busy || !question.trim()} onClick={() => { void start('all'); }}>
              {t('mission.meeting.startAll')}
            </button>
          </>
        ) : (
          <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={busy || !question.trim()} onClick={() => { void start(); }}>
            {checking ? t('mission.meeting.checking') : held.length ? t('mission.meeting.startRelease') : t('chat.group.series.start')}
          </button>
        )}
        <button type="button" className="mc-wa-chip-btn" disabled={busy} onClick={() => { setShown(false); setNote(''); setFound(null); }}>
          {t('chat.group.series.cancel')}
        </button>
      </div>
    </div>
  );
}

/** The group's stacked faces, the question, the status word and who sits in it; `children`: the header's menu. */
function GroupHeader({ rec, status, children }: { rec: MeetingRecord; status: string; children?: ReactNode }) {
  const { i18n } = useTranslation();
  const members = rec.members.map((m) => m.name).join(i18n.language === 'ar' ? '، ' : ', ');
  return (
    <header className="mc-wa-head">
      <GroupAvatar ids={groupAvatarIds(rec)} size={36} />
      <div className="mc-wa-head-text">
        <div className="mc-wa-head-name"><bdi dir={messageDir(rec.question) ?? 'auto'}>{rec.question}</bdi></div>
        <div className="mc-wa-head-status">
          <span>{status}</span>
          <span aria-hidden>·</span>
          <span className="mc-wa-head-members" dir="auto">{members}</span>
        </div>
      </div>
      {children}
    </header>
  );
}

/**
 * The header menu of an ended meeting's group (the ordinary group menu's look, GroupChat.tsx): «أرشف» moves the
 * group out of the contact list into «المؤرشفة», «رجّعه» brings it back. A press outside, or Esc, closes it.
 */
function ArchiveMenu({ archived, busy, onSet }: { archived: boolean; busy: boolean; onSet: (archived: boolean) => void }) {
  const t = useChatTr();
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!shown) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setShown(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [shown]);
  return (
    <div className="mc-wa-menu-wrap" ref={box} onKeyDown={(e) => { if (e.key === 'Escape' && shown) { e.stopPropagation(); setShown(false); } }}>
      <button
        type="button"
        className="mc-wa-head-btn"
        aria-haspopup="menu"
        aria-expanded={shown}
        aria-label={t('chat.group.menu')}
        title={t('chat.group.menu')}
        onClick={() => setShown((v) => !v)}
      >
        ⋯
      </button>
      {shown && (
        <div className="mc-wa-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            className="mc-wa-menu-item"
            disabled={busy}
            onClick={() => { setShown(false); onSet(!archived); }}
          >
            {t(archived ? 'chat.group.unarchive' : 'chat.group.archive')}
          </button>
        </div>
      )}
    </div>
  );
}

/** A centred row of members as small face chips, with an optional word before them («لسه», «ما ردّش»). */
export function MemberChips({ ids, nameOf, label, kind }: { ids: readonly string[]; nameOf: (id: string) => string; label?: string; kind?: 'pending' | 'silent' }) {
  return (
    <div className="mc-wa-chips" data-pending={kind === 'pending' ? 'true' : undefined} data-silent={kind === 'silent' ? 'true' : undefined}>
      {label && <span className="mc-wa-chips-label">{label}</span>}
      {ids.map((id) => (
        <span key={id} className="mc-wa-chip">
          <Face id={id} size={16} />
          <bdi>{nameOf(id)}</bdi>
        </span>
      ))}
    </div>
  );
}

/** «إنهاء الاجتماع»: the first press asks «متأكد؟ اضغط تاني للإنهاء», the second within a few seconds ends it. */
function EndButton({ busy, onEnd }: { busy: boolean; onEnd: () => void }) {
  const t = useChatTr();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), END_ARM_MS);
    return () => clearTimeout(id);
  }, [armed]);
  return (
    <button
      type="button"
      className="mc-wa-chip-btn"
      data-danger="true"
      data-armed={armed ? 'true' : undefined}
      disabled={busy}
      onClick={() => {
        if (!armed) { setArmed(true); return; }
        setArmed(false);
        onEnd();
      }}
    >
      {t(armed ? 'mission.meeting.endSure' : 'chat.group.end')}
    </button>
  );
}

/**
 * The owner's notes to the manager: Enter sends, Shift+Enter a new line, never
 * while an IME is choosing (as ChatComposer). A note shows in the group and goes
 * to the manager with the recommendation request, never to the members. Shut
 * once the meeting is approved or closed.
 */
function NoteComposer({ disabled, onSend }: { disabled: boolean; onSend: (text: string) => Promise<boolean> }) {
  const t = useChatTr();
  const rtl = useRtl();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + borders, MAX_BOX_PX)}px`;
  }, [text]);

  const canSend = !disabled && !sending && !!text.trim();
  const send = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      if (await onSend(text)) setText('');
    } finally {
      setSending(false);
      boxRef.current?.focus();
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };
  const placeholder = t('chat.group.placeholder');
  return (
    <div className="mc-wa-composer">
      <div className="mc-wa-composer-row">
        <textarea
          ref={boxRef}
          className="mc-wa-box"
          rows={1}
          dir={rtl ? 'auto' : undefined}
          value={text}
          maxLength={NOTE_MAX}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        <button type="button" className="mc-wa-send" onClick={() => { void send(); }} disabled={!canSend}>
          {t('chat.view.send')}
        </button>
      </div>
    </div>
  );
}
