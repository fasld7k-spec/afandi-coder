/**
 * THE MEETING SHEET (Mission Control redesign 2026-12, blueprint 3.6).
 *
 * The mission layout's meeting room: a 560px sheet on the overlay stack (the
 * host draws MeetingModal for 'meeting', which hands over to this sheet in the
 * mission layout). The project comes from the caller (a card's Meeting button),
 * else the lens, else the first active project. A kind switch picks the meeting:
 *
 * - Opinion meeting (the default, shared/meeting.ts): the question (required),
 *   who joins (the project's team ticked, any other agent a guest; never saved
 *   to the project) and the time per round. [Start] goes through meetingStart,
 *   puts the team in the boardroom and opens the meeting's group in the chat.
 *   While one is open the sheet says so and offers its group instead, for
 *   either kind (one meeting at a time).
 * - Status meeting, as before: the team chips (a change is saved to the
 *   project), the agenda and the length (MEETING_MS by default), through the
 *   same projectsMeeting door as the classic room.
 *
 * Before an opinion meeting starts the ticked members are checked (owner, 2026-12-12: meeting:health, at most 15 s):
 * a member whose login expired, whose model is gone or whose engine is not installed would never answer. With any
 * found, the sheet lists them with the reason and offers «ابدأ من غيرهم» (those unticked) or «ابدأ بيهم كلهم»; what
 * was found goes to the start, so the group can say why beside their names.
 *
 * The project picker always ends with «+ مشروع جديد» (newProjectDraft.ts):
 * choosing it shows the new project's name and folder in the sheet, and Start
 * saves the project (its team = the chips ticked) and starts the meeting on it,
 * for either kind. Editing projects lives on the projects view; with none yet,
 * the sheet still leads there.
 *
 * MeetingBanner is the strip over the floor while a meeting runs: the project,
 * a countdown and [End], which sends the team back to their desks. For an
 * opinion meeting it also shows the round and a link to the group, and [End]
 * (pressed twice) ends the meeting itself.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { MEETING_MAX_MS, MEETING_MIN_MS, MEETING_MS, isProjectColor, type ProjectColor } from '@shared/projects';
import {
  MEETING_RESEARCH_CHOICES_MIN, MEETING_RESEARCH_MS, MEETING_ROUND_CHOICES_MIN, MEETING_ROUND_MS, QUESTION_MAX, type MeetingLeftOut,
  type MemberProblem
} from '@shared/meeting';
import { isOfficeStaff } from '@shared/officeStaff';
import { PixelButton } from '@/components/PixelButton';
import { TeamChips, requestNewProject, sheetStyles as S } from '@/views/ProjectsView';
import { checkMembers, refreshMeetings, releaseHeld, useHeldMembers, useMeetings } from '@/views/chat/meetings';
import { hasLiveSecretary, leftLine, openMeetingOf, researchSwitch, withoutProblems } from '@/views/chat/meetingViewModel';
import { MemberProblemsWarn } from '@/views/chat/MemberProblems';
import { iso } from '@/views/chat/chatText';
import { NEW_PROJECT, PROJECT_NAME_MAX, newProjectDraftError } from './newProjectDraft';

interface SheetProject {
  id: string;
  name: string;
  goal: string;
  cwd?: string;
  members: string[];
  color?: ProjectColor;
  archived?: boolean;
}

/** The lengths offered, in minutes; the default is always among them. */
const LENGTHS_MIN = [...new Set([2, MEETING_MS / 60_000, 6, 10, 15, 20])]
  .filter((m) => m * 60_000 >= MEETING_MIN_MS && m * 60_000 <= MEETING_MAX_MS)
  .sort((a, b) => a - b);

/** The round lengths offered for an opinion meeting, in minutes; the default is always among them. */
const ROUNDS_MIN = [...new Set([...MEETING_ROUND_CHOICES_MIN, MEETING_ROUND_MS / 60_000])].sort((a, b) => a - b);

/** The research step's lengths offered, in minutes; the default is always among them. */
const RESEARCH_MIN = [...new Set([...MEETING_RESEARCH_CHOICES_MIN, MEETING_RESEARCH_MS / 60_000])].sort((a, b) => a - b);

type Kind = 'opinion' | 'status';
const KINDS: readonly Kind[] = ['opinion', 'status'];

export function MeetingSheet({ initialProjectId }: { initialProjectId?: string } = {}) {
  const { t, i18n } = useTranslation();
  const close = () => useStore.getState().setMeetingModalOpen(false);
  const lens = useStore((s) => s.nav.lensProjectId);
  const agents = useStore((s) => s.agents);
  // Members are workers: never office staff (the manager, his assistant, the secretary, who researches for them).
  const team = useMemo(() => agents.filter((a) => !isOfficeStaff(a) && a.status !== 'ghost'), [agents]);
  const [projects, setProjects] = useState<SheetProject[] | null>(null);
  const [sel, setSel] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [agenda, setAgenda] = useState('');
  const [minutes, setMinutes] = useState(MEETING_MS / 60_000);
  const [kind, setKind] = useState<Kind>('opinion');
  const [question, setQuestion] = useState('');
  const [roundMin, setRoundMin] = useState(MEETING_ROUND_MS / 60_000);
  // «بحث السكرتير»: the owner's own choice once he flips it; before that the default (off under savings mode).
  const [researchChosen, setResearchChosen] = useState<boolean | undefined>(undefined);
  const [researchMin, setResearchMin] = useState(MEETING_RESEARCH_MS / 60_000);
  // The owner's savings mode, once read: until then the switch stays off and disabled, so a quick Start under
  // savings mode never asks for research.
  const [config, setConfig] = useState<{ savingsMode?: unknown } | null>(null);
  const hasSecretary = hasLiveSecretary(agents);
  const research = config
    ? researchSwitch({ hasSecretary, savingsMode: config.savingsMode, chosen: researchChosen })
    : { on: false, disabled: true };
  const [busy, setBusy] = useState(false);
  // The health check before an opinion start: running, and what it found (null: not run for these members yet).
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<Record<string, MemberProblem> | null>(null);
  // The members ticked now: a check answered for another set (changed while it ran) is not used.
  const membersNow = useRef(members);
  membersNow.current = members;
  const [note, setNote] = useState('');
  // The note sits under the last field: with the new-project fields the body scrolls, so a refusal is brought into
  // sight (else Start looks dead), on every refused Start, the same words again included (the count).
  const [refusals, setRefusals] = useState(0);
  const noteRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (note) noteRef.current?.scrollIntoView({ block: 'nearest' }); }, [note, refusals]);
  /** Start refused: the note says why. */
  const refuse = (text: string) => { setNote(text); setRefusals((n) => n + 1); };
  const nameRef = useRef<HTMLInputElement | null>(null);
  // «+ مشروع جديد»: the new project's name and folder, saved only when Start is pressed.
  const [newName, setNewName] = useState('');
  const [newCwd, setNewCwd] = useState('');
  // One meeting at a time, of either kind: while an opinion meeting is open, the sheet points at its group.
  const openMeeting = openMeetingOf(useMeetings());
  // The ticked members a stop holds (owner, 12 Dec 2026: «ينبهني ويرفعه عن الأعضاء»): the sheet warns of them and Start
  // lifts their stop first, for either kind; the rest of the floor stays stopped.
  const { held, recheck } = useHeldMembers(members, !openMeeting);
  const heldNames = held.map((id) => agents.find((a) => a.id === id)?.name ?? id).join(i18n.language === 'ar' ? '، ' : ', ');
  /**
   * Lift the stop for the held members before a start (who is held is read again now): false (the note says why) when
   * main refused. Not while a meeting is open: that start is refused 'busy' anyway, and nobody is released for it.
   */
  async function releaseFirst(why: string, ids: readonly string[] = members): Promise<boolean> {
    if (openMeeting) return true;
    const refused = await releaseHeld(ids, held, why);
    recheck();
    if (refused) { refuse(refused); return false; }
    return true;
  }

  // Savings mode turns the research switch off by default: read the owner's setting once.
  useEffect(() => {
    let live = true;
    // A failed read leaves the switch off: without knowing the savings mode, research is not asked for.
    void Promise.resolve(window.cth.getConfig()).then((c) => { if (live) setConfig({ savingsMode: c?.savingsMode }); }).catch(() => { /* stays off */ });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(window.cth.projectsList()).catch(() => []).then((raw) => {
      if (cancelled) return;
      const list: SheetProject[] = (Array.isArray(raw) ? raw : [])
        .filter((p) => !!p && typeof p.id === 'string' && typeof p.name === 'string' && p.archived !== true)
        .map((p) => ({
          id: p.id, name: p.name, goal: typeof p.goal === 'string' ? p.goal : '',
          ...(typeof p.cwd === 'string' && p.cwd ? { cwd: p.cwd } : {}),
          members: Array.isArray(p.members) ? p.members.filter((m) => typeof m === 'string') : [],
          ...(isProjectColor(p.color) ? { color: p.color } : {})
        }));
      setProjects(list);
      const want = [initialProjectId, useStore.getState().nav.lensProjectId].find((id) => id && list.some((p) => p.id === id));
      const first = want ?? list[0]?.id ?? '';
      setSel(first);
      setMembers(list.find((p) => p.id === first)?.members ?? []);
    });
    return () => { cancelled = true; };
  }, [initialProjectId]);

  const project = projects?.find((p) => p.id === sel);
  const isNew = sel === NEW_PROJECT;
  const choose = (id: string) => {
    setSel(id);
    setMembers(projects?.find((p) => p.id === id)?.members ?? []);
    setFound(null);
    setNote('');
  };
  // Another set of members: what the check found no longer holds.
  const toggle = (id: string) => {
    if (checking) return;
    setFound(null);
    setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
  };
  // The chips start again from the project's team: guests picked for an opinion meeting must not reach the
  // status meeting, whose chips are saved to the project.
  const chooseKind = (k: Kind) => { setKind(k); setMembers(project?.members ?? []); setFound(null); setNote(''); };

  const pickFolder = async () => {
    const r = await Promise.resolve(window.cth.chooseFolder()).catch(() => null);
    if (r && r.ok) setNewCwd(r.path);
  };

  /**
   * The new project's name, checked before anything is saved: false when it will not do; the note says why and the
   * caret goes to the name (without scrolling: the note is the one brought into sight).
   */
  const draftOk = (): boolean => {
    if (!isNew) return !!project;
    const e = newProjectDraftError(newName);
    if (!e) return true;
    nameRef.current?.focus({ preventScroll: true });
    refuse(e === 'empty' ? t('mission.meeting.newProjectNameMissing') : t('mission.meeting.newProjectNameLong', { max: PROJECT_NAME_MAX }));
    return false;
  };

  /**
   * The project the meeting is for: the one picked, or the new one, saved now from the draft (its team = the
   * chips ticked). Null when the save failed; the note says why and nothing starts.
   */
  async function ensureProject(): Promise<SheetProject | null> {
    if (!isNew) return project ?? null;
    const cwd = newCwd.trim();
    const saved = await window.cth.projectsSave({ name: newName.trim(), goal: '', cwd, members });
    if (!saved.ok || !saved.project) { refuse(saved.error ?? t('mission.projects.saveFailed')); return null; }
    const made: SheetProject = { id: saved.project.id, name: saved.project.name, goal: '', ...(cwd ? { cwd } : {}), members: [...members] };
    // Saved once: a Start that fails after this tries again on the same project, never a second copy of it.
    setProjects((list) => [...(list ?? []).filter((p) => p.id !== made.id), made]);
    setSel(made.id);
    setNewName('');
    setNewCwd('');
    return made;
  }

  /** Why main refused to start the meeting, in the owner's words: with no one to seat, who was left out and why. */
  const startError = (error: string, left?: MeetingLeftOut[]): string => {
    if (error === 'busy') return t('mission.meeting.busy');
    if (error === 'need question') return t('mission.meeting.questionNeeded');
    if (error === 'need members') {
      const tr = (key: string, opts?: Record<string, unknown>): string => String(t(key, opts ?? {}));
      const why = leftLine({ left }, tr, iso, i18n.language === 'ar' ? '، ' : ', ');
      return why ? `${t('meeting.needTeam')} — ${why}` : t('meeting.needTeam');
    }
    return t('mission.meeting.startFailed');
  };

  // The opinion meeting: who joins is this meeting's alone, so an existing project's team is never saved here (a new
  // project is saved once, by ensureProject, with the chips ticked as its team). Start checks the members first
  // (checkMembers); with a problem found it stops at the warning, and `choice` is the owner's answer to it:
  // 'without' starts with those members unticked, 'all' with everyone, the problems recorded.
  async function startOpinion(choice?: 'without' | 'all') {
    if (!draftOk()) return;
    const q = question.trim();
    if (!q) { refuse(t('mission.meeting.questionNeeded')); return; }
    if (!members.length) { refuse(t('meeting.needTeam')); return; }
    setBusy(true);
    try {
      let ids: string[] = members;
      let problems: Record<string, MemberProblem> = found ?? {};
      if (!choice) {
        setChecking(true);
        try { problems = await checkMembers(members); } finally { setChecking(false); }
        // The members changed while it ran: its answer is for another meeting; Start again checks these.
        if (membersNow.current.join('\n') !== members.join('\n')) return;
        if (Object.keys(problems).length) { setFound(problems); return; }
      } else if (choice === 'without') {
        ids = withoutProblems(members, problems);
        problems = {};
        if (!ids.length) { refuse(t('meeting.needTeam')); return; }
        setMembers(ids);
        setFound(null);
      }
      const p = await ensureProject();
      if (!p) return;
      if (!(await releaseFirst(q, ids))) return;
      // What the check found goes on the record: the group shows it beside those members' names.
      const recorded = Object.keys(problems).length ? { problems } : {};
      const r = await window.cth.meetingStart({
        projectId: p.id, question: q, memberIds: ids, roundMs: roundMin * 60_000,
        research: research.on, researchMs: researchMin * 60_000, ...recorded
      });
      if (!r.ok) { refuse(startError(r.error, r.left)); return; }
      const rec = r.meeting;
      // A meeting that opens in its research step keeps everyone at their desks: the floor sync (meetings.ts)
      // seats the members when the opinions start.
      if (rec.step !== 'research') useStore.getState().setMeeting({
        projectId: rec.projectId, name: rec.projectName, members: rec.members.map((m) => m.id),
        until: rec.deadline ?? Date.now() + rec.roundMs, meetingId: rec.id
      });
      refreshMeetings();
      close();
      useStore.getState().navigate({ view: 'chat', meetingId: rec.id });
    } catch {
      refuse(t('mission.meeting.startFailed'));
    } finally {
      setBusy(false);
    }
  }

  const openGroup = (meetingId: string) => {
    close();
    useStore.getState().navigate({ view: 'chat', meetingId });
  };

  const start = async () => {
    if (!draftOk()) return;
    if (!members.length) { refuse(t('meeting.needTeam')); return; }
    setBusy(true);
    try {
      // A new project is saved here with the chips as its team, so the check below finds nothing to save again.
      const p = await ensureProject();
      if (!p) return;
      // The chips are the team: a change is saved before the meeting starts, as in the classic room.
      const same = members.length === p.members.length && members.every((m) => p.members.includes(m));
      if (!same) {
        const saved = await window.cth.projectsSave({
          id: p.id, name: p.name, goal: p.goal, cwd: p.cwd ?? '', members,
          ...(p.color ? { color: p.color } : {})
        });
        if (!saved.ok) { refuse(saved.error ?? t('mission.projects.saveFailed')); return; }
      }
      if (!(await releaseFirst(agenda.trim() || p.name))) return;
      const r = await window.cth.projectsMeeting(p.id, agenda, minutes * 60_000);
      if (!r.ok || !r.meeting) { refuse(r.error ?? t('mission.meeting.startFailed')); return; }
      useStore.getState().setMeeting(r.meeting);
      close();
    } catch {
      refuse(t('mission.meeting.startFailed'));
    } finally {
      setBusy(false);
    }
  };

  const makeProject = () => {
    close();
    useStore.getState().navigate({ view: 'projects' });
    requestNewProject();
  };

  const opinion = kind === 'opinion';
  const busyWith = openMeeting;
  const draftName = isNew ? newName.trim() : '';
  const title = project
    ? t('mission.meeting.titleFor', { name: project.name })
    : draftName ? t('mission.meeting.titleFor', { name: draftName }) : t('meeting.title');
  return (
    <div style={S.SCRIM} onClick={close}>
      <div role="dialog" aria-modal="true" aria-label={title} style={S.SHEET} onClick={(e) => e.stopPropagation()}>
        <div style={S.SHEET_HEAD}>
          {project?.color && <span aria-hidden style={{ width: 6, alignSelf: 'stretch', background: `var(--cth-${project.color})` }} />}
          <h3 style={{ ...S.CARD_TITLE, flex: 1 }}>{title}</h3>
          <button type="button" onClick={close} aria-label={t('common.close')} style={S.LINK_BUTTON}>✕</button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, overflow: 'auto' }}>
          <div role="radiogroup" aria-label={t('mission.meeting.kind')} style={{ display: 'flex', gap: 6 }}>
            {KINDS.map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => chooseKind(k)}
                style={kindChip(kind === k)}
              >
                {k === 'opinion' ? t('mission.meeting.kindOpinion') : t('mission.meeting.kindStatus')}
              </button>
            ))}
          </div>

          {projects !== null && projects.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
              <p style={{ margin: 0, fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-2)' }}>{t('mission.meeting.noProjects')}</p>
              <PixelButton variant="primary" size="md" onClick={makeProject}>{t('meeting.newProject')}</PixelButton>
            </div>
          ) : (
            <>
              <label style={S.FIELD}>
                <span style={S.LABEL}>{t('meeting.project')}</span>
                <select value={sel} onChange={(e) => choose(e.target.value)} style={S.INPUT} disabled={!projects}>
                  {(projects ?? []).map((p) => (
                    <option key={p.id} value={p.id}>{p.id === lens ? t('mission.meeting.lensed', { name: p.name }) : p.name}</option>
                  ))}
                  <option value={NEW_PROJECT}>{t('mission.meeting.newProject')}</option>
                </select>
              </label>

              {busyWith ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, ...EXPLAINER }}>
                  <span role="status" style={{ color: 'var(--mc-text-1)', fontSize: 'var(--mc-fs-small)' }}>{t('mission.meeting.busy')}</span>
                  <bdi style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' }}>{busyWith.question}</bdi>
                </div>
              ) : (
                <>
                  {isNew && (
                    <>
                      <label style={S.FIELD}>
                        <span style={S.LABEL}>{t('mission.meeting.newProjectName')}</span>
                        <input
                          ref={nameRef}
                          value={newName}
                          onChange={(e) => { setNewName(e.target.value); if (note) setNote(''); }}
                          maxLength={PROJECT_NAME_MAX}
                          required
                          aria-required="true"
                          autoFocus
                          style={S.INPUT}
                        />
                      </label>
                      <div style={S.FIELD}>
                        <span style={S.LABEL}>{t('mission.meeting.newProjectFolder')}</span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            value={newCwd}
                            onChange={(e) => setNewCwd(e.target.value)}
                            dir="ltr"
                            aria-label={t('mission.meeting.newProjectFolder')}
                            style={{ ...S.INPUT, flex: 1, fontFamily: 'var(--mc-font-mono)', textAlign: 'start' }}
                          />
                          <PixelButton variant="secondary" size="md" onClick={() => void pickFolder()}>
                            {t('mission.meeting.chooseFolder')}
                          </PixelButton>
                        </div>
                      </div>
                    </>
                  )}

                  <div style={S.FIELD}>
                    <span style={S.LABEL}>
                      {opinion ? t('mission.meeting.whoJoins') : t('meeting.team', { count: members.length })}
                    </span>
                    <TeamChips agents={team} members={members} onToggle={toggle} disabled={checking} />
                  </div>

                  {opinion ? (
                    <label style={S.FIELD}>
                      <span style={S.LABEL}>{t('mission.meeting.question')}</span>
                      <textarea
                        value={question}
                        onChange={(e) => { setQuestion(e.target.value); if (note) setNote(''); }}
                        rows={4}
                        maxLength={QUESTION_MAX}
                        required
                        aria-required="true"
                        placeholder={t('mission.meeting.questionHint')}
                        style={{ ...S.INPUT, resize: 'vertical', lineHeight: 1.6 }}
                      />
                    </label>
                  ) : (
                    <label style={S.FIELD}>
                      <span style={S.LABEL}>{t('meeting.agenda')}</span>
                      <textarea
                        value={agenda}
                        onChange={(e) => setAgenda(e.target.value)}
                        rows={4}
                        placeholder={t('meeting.agendaHint')}
                        style={{ ...S.INPUT, resize: 'vertical', lineHeight: 1.6 }}
                      />
                    </label>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    {opinion ? (
                      <label style={S.FIELD}>
                        <span style={S.LABEL}>{t('mission.meeting.roundLength')}</span>
                        <select value={roundMin} onChange={(e) => setRoundMin(Number(e.target.value))} style={S.INPUT}>
                          {ROUNDS_MIN.map((m) => (
                            <option key={m} value={m}>
                              {m * 60_000 === MEETING_ROUND_MS ? t('mission.meeting.minutesDefault', { count: m }) : t('mission.meeting.minutes', { count: m })}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <label style={S.FIELD}>
                        <span style={S.LABEL}>{t('mission.meeting.length')}</span>
                        <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} style={S.INPUT}>
                          {LENGTHS_MIN.map((m) => (
                            <option key={m} value={m}>
                              {m * 60_000 === MEETING_MS ? t('mission.meeting.minutesDefault', { count: m }) : t('mission.meeting.minutes', { count: m })}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <div style={S.FIELD}>
                      <span style={S.LABEL}>{t('mission.meeting.minutesFolder')}</span>
                      <bdi
                        dir="ltr"
                        style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-caption)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' }}
                      >
                        {/* A new project has no id before it is saved: a blank line, at the box's height. */}
                        {project ? `projects/${project.id}/meetings/` : '\u00a0'}
                      </bdi>
                    </div>
                  </div>

                  {opinion && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, alignItems: 'start' }}>
                      <div style={S.FIELD}>
                        <span style={S.LABEL}>{t('mission.meeting.research')}</span>
                        <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: research.disabled ? 'not-allowed' : 'pointer', opacity: research.disabled ? 0.6 : 1 }}>
                          <input
                            type="checkbox"
                            role="switch"
                            checked={research.on}
                            disabled={research.disabled}
                            aria-describedby="mc-meeting-research-hint"
                            onChange={(e) => setResearchChosen(e.target.checked)}
                            style={{ width: 16, height: 16 }}
                          />
                          <span style={{ fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-1)' }}>{t('mission.meeting.research')}</span>
                        </label>
                        <span id="mc-meeting-research-hint" style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' }}>
                          {!hasSecretary ? t('mission.meeting.researchNeedsSecretary') : t('mission.meeting.researchHint')}
                        </span>
                      </div>
                      {research.on && (
                        <label style={S.FIELD}>
                          <span style={S.LABEL}>{t('mission.meeting.researchLength')}</span>
                          <select value={researchMin} onChange={(e) => setResearchMin(Number(e.target.value))} style={S.INPUT}>
                            {RESEARCH_MIN.map((m) => (
                              <option key={m} value={m}>
                                {m * 60_000 === MEETING_RESEARCH_MS ? t('mission.meeting.minutesDefault', { count: m }) : t('mission.meeting.minutes', { count: m })}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  )}

                  <p style={{ margin: 0, ...EXPLAINER }}>
                    {opinion ? t('mission.meeting.howItGoesOpinion') : t('mission.meeting.howItGoesGod')}
                  </p>
                </>
              )}
            </>
          )}
          {!busyWith && held.length > 0 && projects?.length !== 0 && (
            <div role="status" style={{ ...EXPLAINER, color: 'var(--mc-warn-ink)', fontSize: 'var(--mc-fs-small)' }}>
              {t('mission.meeting.heldWarn', { names: iso(heldNames) })}
            </div>
          )}
          {!busyWith && opinion && found && (
            <MemberProblemsWarn
              problems={found}
              nameOf={(id) => agents.find((a) => a.id === id)?.name ?? id}
              style={{ ...EXPLAINER, color: 'var(--mc-warn-ink)', fontSize: 'var(--mc-fs-small)' }}
            />
          )}
          {note && <div ref={noteRef} role="alert" style={{ fontSize: 'var(--mc-fs-small)', color: 'var(--mc-danger-ink)' }}>{note}</div>}
        </div>

        <div style={S.SHEET_FOOT}>
          <PixelButton variant="ghost" size="md" onClick={close}>{t('meeting.cancel')}</PixelButton>
          {busyWith ? (
            <PixelButton variant="primary" size="md" onClick={() => openGroup(busyWith.id)}>
              {t('mission.meeting.openGroup')}
            </PixelButton>
          ) : opinion && found ? (
            <>
              <PixelButton variant="secondary" size="md" onClick={() => void startOpinion('all')} disabled={busy}>
                {t('mission.meeting.startAll')}
              </PixelButton>
              <PixelButton variant="primary" size="md" onClick={() => void startOpinion('without')} disabled={busy}>
                {t('mission.meeting.startWithout')}
              </PixelButton>
            </>
          ) : (
            <PixelButton
              variant="primary"
              size="md"
              onClick={() => void (opinion ? startOpinion() : start())}
              disabled={busy || (!project && !isNew)}
            >
              {checking ? t('mission.meeting.checking') : held.length ? t('mission.meeting.startRelease') : t('meeting.start')}
            </PixelButton>
          )}
        </div>
      </div>
    </div>
  );
}

const EXPLAINER: CSSProperties = {
  fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)', background: 'var(--mc-bg-inbox)',
  paddingInline: 10, paddingBlock: 8, boxShadow: 'var(--mc-elev-0)'
};

/** One side of the kind switch. */
function kindChip(on: boolean): CSSProperties {
  return {
    flex: 1, paddingBlock: 6, paddingInline: 10, cursor: 'pointer', border: 'none', fontFamily: 'inherit',
    fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-1)',
    background: on ? 'var(--cth-mint-light)' : 'var(--mc-bg-stage)',
    boxShadow: on ? 'inset 0 0 0 2px var(--mc-text-2)' : 'var(--mc-elev-0)'
  };
}

/* ---- the strip over the floor while a meeting runs ---------------------------- */

/** How long the opinion meeting's [End] waits for its second press. */
const END_CONFIRM_MS = 4000;

/**
 * "Meeting in progress" with a countdown and [End]. Nothing while no meeting
 * runs. For an opinion meeting: the round, a link to the group, and an [End]
 * that asks once inline (no browser dialog), then ends the meeting in main and
 * clears the floor.
 */
export function MeetingBanner() {
  const { t } = useTranslation();
  const meeting = useStore((s) => s.meeting);
  const meetingId = meeting?.meetingId;
  const [now, setNow] = useState(() => Date.now());
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!meeting) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [meeting]);
  useEffect(() => { setSure(false); }, [meetingId]);
  useEffect(() => {
    if (!sure) return;
    const id = window.setTimeout(() => setSure(false), END_CONFIRM_MS);
    return () => window.clearTimeout(id);
  }, [sure]);
  if (!meeting) return null;
  const remaining = meeting.until - now;
  if (remaining <= 0) return null;
  const s = Math.ceil(remaining / 1000);
  const clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  const end = () => {
    if (!meetingId) { useStore.getState().setMeeting(null); return; }
    if (!sure) { setSure(true); return; }
    setSure(false);
    const clear = () => { if (useStore.getState().meeting?.meetingId === meetingId) useStore.getState().setMeeting(null); };
    void Promise.resolve(window.cth.meetingEnd(meetingId)).catch(() => null).then(clear);
  };

  // A region, not a live one: the clock ticks every second and must not be
  // read out each time. The start is announced once in the hidden status below.
  return (
    <div
      role="region"
      aria-label={t('mission.meeting.inProgress', { name: meeting.name })}
      style={{
        position: 'absolute', insetBlockStart: 8, insetInlineStart: 0, insetInlineEnd: 0, marginInline: 'auto', width: 'fit-content',
        zIndex: 'var(--mc-z-floor-chrome)', display: 'flex', alignItems: 'center', gap: 10,
        paddingInline: 12, paddingBlock: 6, background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-2)',
        color: 'var(--mc-text-1)', fontSize: 'var(--mc-fs-small)', maxWidth: 'calc(100% - 16px)'
      }}
    >
      <span aria-hidden style={{ width: 8, height: 8, background: 'var(--mc-status-working)', flexShrink: 0 }} />
      <span role="status" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {t('mission.meeting.inProgress', { name: meeting.name })}
      </span>
      {meetingId && <MeetingStepWord meetingId={meetingId} />}
      <bdi aria-hidden="true" style={{ fontFamily: 'var(--mc-font-mono)', color: 'var(--mc-text-2)' }}>{clock}</bdi>
      {meetingId && (
        <button
          type="button"
          onClick={() => useStore.getState().navigate({ view: 'chat', meetingId })}
          style={{ ...S.LINK_BUTTON, textDecoration: 'underline', whiteSpace: 'nowrap' }}
        >
          {t('mission.meeting.openGroup')}
        </button>
      )}
      <PixelButton variant="secondary" size="sm" onClick={end}>
        {sure ? t('mission.meeting.endSure') : t('mission.meeting.end')}
      </PixelButton>
    </div>
  );
}

/** The opinion meeting's round as the banner shows it: «بيكتبوا آراءهم 2/4», «بيصوّتوا 1/3». */
function MeetingStepWord({ meetingId }: { meetingId: string }) {
  const { t } = useTranslation();
  const m = useMeetings().find((x) => x.id === meetingId);
  if (!m || (m.step !== 'opinions' && m.step !== 'votes')) return null;
  const counts = { answered: m.answered, expected: m.expected };
  return (
    <span style={{ color: 'var(--mc-text-2)', whiteSpace: 'nowrap' }}>
      {m.step === 'opinions' ? t('mission.meeting.stepOpinions', counts) : t('mission.meeting.stepVotes', counts)}
    </span>
  );
}
