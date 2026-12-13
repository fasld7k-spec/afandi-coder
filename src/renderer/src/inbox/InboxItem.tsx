/**
 * One inbox row (blueprint 3.3): folded, 64px with the priority stripe on the
 * start side, the asker's portrait, a one-line title and a meta line (kind,
 * project, age, how many tasks it holds up). Opened in place, it is answerable
 * where it is read; Snooze and the task's details stay in sight, and the rest
 * (pin, archive, "why here?") sit in the row's ⋯ (office cleanup, audit F11):
 *
 *   question / approval / review  the ask as ASK ME draws it (AskChoices), the
 *                                 note box and [Send], through the SAME answer
 *                                 path ASK ME uses (askMeActions); the line
 *                                 that is already the title is not drawn again.
 *                                 A choice question offers "take the
 *                                 recommended" (no Reject: the person picks);
 *                                 a free answer offers Approve / Reject
 *   approval                      a question marked `approval: true`: Approve
 *                                 and continue / No lead
 *   alert                         the actions its old floating notice had
 *   minutes                       open the file, or turn it into a task for Sayed
 *
 * The task sheet shows the same component for that task's open question
 * (`standalone`). The panel drives the keys through `register` (inboxKeys.ts).
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useStore } from '@/store/store';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import { refreshTaskLedger, type HiveTask, type HumanQA } from '@/store/taskLedger';
import { openQuestion } from '@shared/humanAsk';
import { isComposingKey } from '@shared/imeGuard';
import { useRtl } from '@/i18n/useDirection';
import { MarkdownPreview } from '@/markdown/MarkdownPreview';
import { SpritePortrait } from '@/components/SpritePortrait';
import { PixelButton } from '@/components/PixelButton';
import { Icon, type IconName } from '@/components/Icon';
import { AskNotSentRow, AskOptions, AskTags, AskText, askButtonLabel, failedOn, useAskAnswer, type AskNotSent } from '@/components/AskChoices';
import { answerOpenQuestion, declineOpenQuestion } from '@/components/askMeActions';
import { composeAnswer } from '@/components/humanQuestion';
import { useRailProjects } from '@/shell/ProjectRail';
import { questionRest, type InboxEntry, type InboxKind, type InboxReason } from './inboxModel';
import { SNOOZE_CHOICES, TOMORROW_TIME } from './inboxKeys';
import { useFmtNum } from '@/design/digits';
import { listKeyStep } from '@/shell/officeChip';
import { prefillOrder, type InboxApi } from './useInbox';
import './inbox.css';

/** What the panel's keys can ask of an open row. */
export interface InboxItemHandle {
  pick?: (index: number) => void;
  send?: () => void;
  approve?: () => void;
  reject?: () => void;
  reply?: () => void;
}

export interface InboxItemProps {
  entry: InboxEntry;
  inbox: InboxApi;
  expanded: boolean;
  onToggle?: () => void;
  /** The keyboard's current row. */
  active?: boolean;
  /** Focus moved into this row (Tab): it becomes the keyboard's current row. */
  onFocusRow?: () => void;
  /** Ticked for a bulk answer (questions with a recommended choice only). */
  checked?: boolean;
  onCheck?: (on: boolean) => void;
  /** Just arrived: the stripe flashes twice. */
  fresh?: boolean;
  snoozeOpen?: boolean;
  onSnoozeOpen?: (open: boolean) => void;
  register?: (handle: InboxItemHandle | null) => void;
  /** Inside the task sheet: always open, no row chrome. */
  standalone?: boolean;
}

/* The words sent to the agent for a bare A / X, as askMeActions writes its
   notices: the protocol is English, whatever the person's language. */
const APPROVED_TEXT = 'Approved.';
/* An approval ask (`approval: true`, phase 4) is a go-ahead: say so. */
const APPROVED_CONTINUE_TEXT = 'Approved. Go ahead and continue.';
const REJECTED_REASON = 'Rejected by the person.';
/* A / X pick an option only when its label IS a yes / a no: the word leads the
   label and ends it or is followed by punctuation ("Yes", "Ship it.", "No, keep
   it"). "Don't ship yet" or "Cancel the old job and continue" are not a bare
   yes / no, so the key opens the choices instead of guessing. */
const END = String.raw`\s*(?:$|[,.:;!?\-\u2013\u2014(\u060C\u061B])`;
const APPROVE_LABEL_RE = new RegExp(String.raw`^\s*(?:approve|approved|yes|ok|okay|accept|go ahead|ship it|موافق|نعم|أيوه|اعتمد)` + END, 'i');
const REJECT_LABEL_RE = new RegExp(String.raw`^\s*(?:reject|rejected|no|deny|decline|لا|ارفض|رفض|مرفوض)` + END, 'i');
const NEGATION_RE = /\b(?:don'?t|do not|not|never|no)\b|(?:^|\s)(?:لا|مش|ما|بلاش)(?:\s|$)/i;

/** The one option whose label is a clear yes (approve) or no (reject), or -1. */
export function clearChoice(labels: readonly string[], want: 'approve' | 'reject'): number {
  const hits: number[] = [];
  labels.forEach((label, i) => {
    if (want === 'approve' ? APPROVE_LABEL_RE.test(label) && !NEGATION_RE.test(label) : REJECT_LABEL_RE.test(label)) hits.push(i);
  });
  return hits.length === 1 ? hits[0] : -1;
}

/** The "why here?" line: the age reads as the meta line does (minutes, hours, days). */
function reasonText(t: TFunction, r: InboxReason): string {
  if (r.key === 'inbox.reason.age') {
    const minutes = Number(r.params?.minutes);
    if (Number.isFinite(minutes)) return t('inbox.reason.waitedFor', { age: `\u2068${ageText(t, minutes * 60000)}\u2069` });
  }
  return t(r.key, { ...(r.params ?? {}) });
}

const KIND_ICON: Record<InboxKind, IconName> = {
  question: 'info', approval: 'check', review: 'code', alert: 'bell', minutes: 'ledger'
};

export function ageText(t: TFunction, ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return t('inbox.age.now');
  if (m < 60) return t('inbox.age.minutes', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('inbox.age.hours', { n: h });
  return t('inbox.age.days', { n: Math.floor(h / 24) });
}

export function entryTitle(t: TFunction, entry: InboxEntry): string {
  return entry.titleKey ? t(entry.titleKey, { defaultValue: entry.title }) : entry.title;
}

export function InboxItem(props: InboxItemProps) {
  const { entry, inbox, expanded, onToggle, active, onFocusRow, checked, onCheck, fresh, snoozeOpen, onSnoozeOpen, register, standalone } = props;
  const { t } = useTranslation();
  const character = useStore((s) => {
    const id = entry.agentId;
    if (!id) return undefined;
    return (s.agents.find((a) => a.id === id) ?? s.agents.find((a) => a.name === id))?.character;
  });
  const agentId = useStore((s) => {
    const id = entry.agentId;
    if (!id) return undefined;
    return (s.agents.find((a) => a.id === id) ?? s.agents.find((a) => a.name === id))?.id;
  });
  const projects = useRailProjects();
  const project = entry.projectId
    ? projects.find((p) => p.id === entry.projectId)
    : agentId ? projects.find((p) => p.members.includes(agentId)) : undefined;
  const projectName = project?.name ?? entry.projectId;
  // The task sheet has no panel to hold the snooze menu's state.
  const [ownSnooze, setOwnSnooze] = useState(false);
  const snoozeShown = onSnoozeOpen ? !!snoozeOpen : ownSnooze;
  const setSnoozeShown = onSnoozeOpen ?? setOwnSnooze;
  const title = entryTitle(t, entry);
  const pinned = inbox.isPinned(entry.id);
  const task = entry.taskId ? inbox.tasks.find((x) => x.id === entry.taskId) : undefined;
  const asksTask = entry.source.type === 'task';
  const bulkable = !standalone && asksTask && !!entry.choices?.some((c) => c.recommended);

  // Bodies register their own handle; a folded row has none.
  useEffect(() => {
    if (!expanded) register?.(null);
  }, [expanded, register]);

  const meta = (
    <span className="mc-inbox-meta">
      <span className={`mc-inbox-kind mc-inbox-kind-${entry.kind}`}>{t(`inbox.kind.${entry.kind}`)}</span>
      {projectName && <span className="mc-inbox-project" dir="auto">{projectName}</span>}
      <span className="mc-inbox-age"><bdi>{ageText(t, Date.now() - entry.createdAt)}</bdi></span>
      {entry.blocks > 0 && (
        <span className="mc-inbox-blocks">
          {entry.blocks === 1 ? t('inbox.blocksOne') : t('inbox.blocksMany', { count: entry.blocks })}
        </span>
      )}
      {pinned && <span className="mc-inbox-pin-mark" aria-label={t('inbox.pinned')} title={t('inbox.pinned')}>◆</span>}
    </span>
  );

  const body = expanded ? (
    <div className="mc-inbox-open-body">
      {asksTask && task ? (
        <QuestionBody entry={entry} task={task} inbox={inbox} register={register} standalone={standalone} />
      ) : asksTask ? (
        <p className="mc-inbox-muted">{t('inbox.gone')}</p>
      ) : entry.kind === 'minutes' ? (
        <MinutesBody entry={entry} inbox={inbox} />
      ) : (
        <AlertBody entry={entry} inbox={inbox} />
      )}
      <div className="mc-inbox-actions">
        <span className="mc-inbox-snooze-wrap">
          <PixelButton variant="ghost" size="sm" onClick={() => setSnoozeShown(!snoozeShown)} title={t('inbox.snoozeKey')}>
            {t('inbox.snooze')} ▾
          </PixelButton>
          {snoozeShown && <SnoozeMenu entry={entry} inbox={inbox} onClose={() => setSnoozeShown(false)} />}
        </span>
        {!standalone && entry.taskId && (
          <button type="button" className="mc-inbox-link" onClick={() => useStore.getState().openTaskDetail(entry.taskId!)}>
            {t('askMe.openDetail')}
          </button>
        )}
        <span className="mc-inbox-actions-end">
          <RowMenu entry={entry} inbox={inbox} pinned={pinned} canPin={!standalone} />
        </span>
      </div>
    </div>
  ) : null;

  if (standalone) {
    return (
      <section className="mc-inbox-item mc-inbox-standalone" data-inbox-id={entry.id} data-priority={entry.priority} data-open="true">
        <span className="mc-inbox-stripe" aria-hidden="true" />
        <div className="mc-inbox-row-main">
          <Portrait character={character} kind={entry.kind} />
          <div className="mc-inbox-text">
            <span className="mc-inbox-title" dir="auto" title={title}>{title}</span>
            {meta}
          </div>
        </div>
        {body}
      </section>
    );
  }

  return (
    <div
      className="mc-inbox-item"
      data-inbox-id={entry.id}
      data-priority={entry.priority}
      data-open={expanded ? 'true' : undefined}
      data-active={active ? 'true' : undefined}
      data-fresh={fresh ? 'true' : undefined}
      role="listitem"
      onFocus={onFocusRow}
    >
      <span className="mc-inbox-stripe" aria-hidden="true" />
      <div className="mc-inbox-row-main">
        {bulkable && (
          <input
            type="checkbox"
            className="mc-inbox-check"
            checked={!!checked}
            aria-label={t('inbox.bulk.select')}
            onChange={(e) => onCheck?.(e.target.checked)}
          />
        )}
        <button
          type="button"
          className="mc-inbox-row-btn"
          aria-expanded={expanded}
          data-inbox-row={entry.id}
          onClick={onToggle}
        >
          <Portrait character={character} kind={entry.kind} />
          <span className="mc-inbox-text">
            <span className="mc-inbox-title" dir="auto" title={title}>{title}</span>
            {meta}
          </span>
        </button>
      </div>
      {body}
    </div>
  );
}

function Portrait({ character, kind }: { character: OfficeCharacterName | undefined; kind: InboxKind }) {
  return (
    <span className="mc-inbox-portrait" aria-hidden="true">
      {character ? <SpritePortrait character={character} size={28} /> : <Icon name={KIND_ICON[kind]} />}
    </span>
  );
}

/** The row's ⋯: pin, archive, and "why here?". A menu of menu items only: the
 *  reasons open beside it, outside the menu. Opened, focus goes to its first
 *  item; the arrow keys, Home and End move (mirrored in Arabic); Esc closes it
 *  and gives focus back to the ⋯; Tab away closes it. */
function RowMenu({ entry, inbox, pinned, canPin }: { entry: InboxEntry; inbox: InboxApi; pinned: boolean; canPin: boolean }) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const reasonsId = `mc-inbox-why-${entry.id}`;
  const close = (refocus = false): void => {
    setOpen(false);
    setWhy(false);
    if (refocus) buttonRef.current?.focus();
  };
  const canArchive = inbox.canArchive(entry);
  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);
  const onMenuKeys = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const next = listKeyStep(items.indexOf(document.activeElement as HTMLElement), items.length, e.key, rtl);
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    items[next]?.focus();
  };
  return (
    <span
      className="mc-inbox-more-wrap"
      onBlur={(e) => { if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) close(); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); close(true); } }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="mc-inbox-more cth-tip"
        data-inbox-more
        data-tip={t('inbox.more')}
        aria-label={t('inbox.more')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); if (open) close(); else setOpen(true); }}
      >
        ⋯
      </button>
      {open && (
        <div className="mc-inbox-menu mc-inbox-menu-end">
          <div ref={menuRef} role="menu" aria-label={t('inbox.more')} onKeyDown={onMenuKeys}>
            {canPin && (
              <button type="button" role="menuitem" tabIndex={-1} title={t('inbox.pinKey')} onClick={() => { inbox.togglePin(entry.id); close(true); }}>
                {pinned ? t('inbox.unpin') : t('inbox.pin')}
              </button>
            )}
            {canArchive && (
              <button type="button" role="menuitem" tabIndex={-1} title={t('inbox.archiveKey')} onClick={() => { close(); inbox.archive(entry); }}>
                {t('inbox.archive')}
              </button>
            )}
            <button type="button" role="menuitem" tabIndex={-1} aria-expanded={why} aria-controls={reasonsId} onClick={() => setWhy((v) => !v)}>
              {t('inbox.why')}
            </button>
          </div>
          {why && (
            <ul id={reasonsId} className="mc-inbox-menu-why" aria-label={t('inbox.why')}>
              {entry.reasons.map((r, i) => <li key={i}>{reasonText(t, r)}</li>)}
            </ul>
          )}
        </div>
      )}
    </span>
  );
}

function SnoozeMenu({ entry, inbox, onClose }: { entry: InboxEntry; inbox: InboxApi; onClose: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  return (
    <div className="mc-inbox-menu" role="menu" aria-label={t('inbox.snooze')}>
      {SNOOZE_CHOICES.map((c, i) => (
        <button
          key={c}
          type="button"
          role="menuitem"
          disabled={!inbox.snoozeUsable(entry, c)}
          onClick={() => { inbox.snooze(entry, c); onClose(); }}
        >
          <kbd><bdi>{i + 1}</bdi></kbd>
          <span>{t(`inbox.snoozeChoice.${c}`, { time: fmt(TOMORROW_TIME) })}</span>
        </button>
      ))}
    </div>
  );
}

/* ---- question / approval / review ---------------------------------------- */

function QuestionBody({ entry, task, inbox, register, standalone }: {
  entry: InboxEntry; task: HiveTask; inbox: InboxApi; register?: (h: InboxItemHandle | null) => void; standalone?: boolean;
}) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const open = openQuestion<HumanQA>(task);
  const ask = useAskAnswer(task.id, open);
  const [sending, setSending] = useState(false);
  const [notSent, setNotSent] = useState<AskNotSent | undefined>(undefined);
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const choicesRef = useRef<HTMLDivElement | null>(null);

  /** No clear option for A / X: put focus on the choices so the person picks. */
  const focusChoices = (): void => {
    window.requestAnimationFrame(() => {
      const first = choicesRef.current?.querySelector<HTMLElement>('button:not([disabled]), [role="radio"], [role="checkbox"]');
      if (first) first.focus();
      else noteRef.current?.focus();
    });
  };

  const done = (): void => {
    ask.clear();
    setNotSent(undefined);
    inbox.archive(entry);
    void refreshTaskLedger();
  };

  const send = async (override?: { picked: number[]; text: string }): Promise<void> => {
    if (!open || sending) return;
    const text = (override?.text ?? ask.text).trim();
    const picked = override?.picked ?? ask.picked;
    if (!text) return;
    setSending(true);
    try {
      // The same path ASK ME takes: write the answer on the card, then tell the asker.
      const outcome = await answerOpenQuestion(task, text, picked.length ? picked : undefined);
      if (outcome === 'sent') done();
      else if (outcome === 'gone') { ask.clear(); setNotSent({ why: 'gone', kept: text }); void refreshTaskLedger(); }
      else setNotSent(failedOn(open));
    } catch { setNotSent(failedOn(open)); }
    setSending(false);
  };

  const approve = (): void => {
    const options = ask.shown?.options ?? [];
    if (!options.length) {
      const note = ask.note.trim();
      const yes = entry.kind === 'approval' ? APPROVED_CONTINUE_TEXT : APPROVED_TEXT;
      void send({ picked: [], text: note ? `${yes} ${note}` : yes });
      return;
    }
    // Approve = take what the asker recommends; else the one option that is a plain yes.
    const rec = ask.shown?.recommended;
    const i = typeof rec === 'number' && options[rec] ? rec : clearChoice(options.map((o) => o.label), 'approve');
    if (i < 0) { focusChoices(); return; }
    void send({ picked: [i], text: composeAnswer(options, [i], ask.note) ?? options[i].label });
  };

  const reject = async (): Promise<void> => {
    const options = ask.shown?.options ?? [];
    const i = clearChoice(options.map((o) => o.label), 'reject');
    if (i >= 0) { void send({ picked: [i], text: composeAnswer(options, [i], ask.note) ?? options[i].label }); return; }
    // Options but none is a plain no: let the person pick rather than guess.
    if (options.length) { focusChoices(); return; }
    if (!open || sending) return;
    setSending(true);
    try {
      const outcome = await declineOpenQuestion(task, ask.note.trim() || REJECTED_REASON);
      if (outcome === 'sent') done();
      else if (outcome === 'gone') { setNotSent({ why: 'gone', kept: ask.note }); void refreshTaskLedger(); }
      else setNotSent(failedOn(open));
    } catch { setNotSent(failedOn(open)); }
    setSending(false);
  };

  // The keys reach this row through the panel.
  const latest = useRef({ send, approve, reject, toggle: ask.toggle, count: ask.shown?.options?.length ?? 0 });
  latest.current = { send, approve, reject, toggle: ask.toggle, count: ask.shown?.options?.length ?? 0 };
  useEffect(() => {
    if (!register) return;
    register({
      pick: (i) => { if (i < latest.current.count) latest.current.toggle(i); },
      send: () => void latest.current.send(),
      approve: () => latest.current.approve(),
      reject: () => void latest.current.reject(),
      reply: () => noteRef.current?.focus()
    });
    return () => register(null);
  }, [register]);

  if (!open) return <p className="mc-inbox-muted">{t('inbox.gone')}</p>;
  const label = askButtonLabel(t, ask, ask.note);
  const rest = questionRest(entryTitle(t, entry), open.q);
  const rec = ask.shown?.recommended;
  const hasRecommended = typeof rec === 'number' && !!ask.shown?.options?.[rec];

  return (
    <div className="mc-inbox-ask">
      {ask.shown && <AskTags entry={ask.shown} />}
      {/* The row's title already says the question's first line: only the rest shows. */}
      {rest === open.q
        ? <AskText q={open.q} size={14} />
        : rest !== null && (
          <div dir={rtl ? 'auto' : undefined} style={{ fontSize: 14, color: 'var(--cth-ink-900)' }}>
            <MarkdownPreview source={rest} variant="card" />
          </div>
        )}
      {ask.shown && (
        <div ref={choicesRef}>
          <AskOptions entry={ask.shown} picked={ask.picked} disabled={sending} onToggle={(i) => ask.toggle(i)} />
        </div>
      )}
      <textarea
        ref={noteRef}
        className="mc-inbox-note"
        // Empty, "auto" resolves to left-to-right and scrambles the Arabic placeholder: the UI's direction until
        // something is typed, then the text's own.
        dir={rtl ? (ask.note.trim() ? 'auto' : 'rtl') : undefined}
        value={ask.note}
        rows={ask.hasOptions ? 2 : 3}
        placeholder={t(ask.hasOptions ? 'askMe.notePlaceholder' : 'askMe.answerPlaceholder')}
        onChange={(e) => ask.setNote(e.target.value)}
        onKeyDown={(e) => {
          if (isComposingKey(e)) return;
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); void send(); }
        }}
      />
      <AskNotSentRow state={notSent} />
      <div className="mc-inbox-actions">
        <PixelButton variant={entry.kind === 'approval' ? 'secondary' : 'primary'} size="sm" disabled={!ask.text.trim() || sending} onClick={() => void send()}>
          {sending ? t('askMe.sending') : (label ?? t('askMe.respond'))}
        </PixelButton>
        <kbd className="mc-inbox-kbd">{t('inbox.sendKey')}</kbd>
        {/* A free answer: Approve / Reject. A choice question: the person picks,
            or takes the recommended one (what A did there already); no Reject. */}
        {entry.kind === 'question' && !ask.hasOptions && (
          <>
            <PixelButton variant="secondary" size="sm" disabled={sending} onClick={approve} title={t('inbox.approveKey')}>{t('inbox.approve')}</PixelButton>
            <PixelButton variant="ghost" size="sm" disabled={sending} onClick={() => void reject()} title={t('inbox.rejectKey')}>{t('inbox.reject')}</PixelButton>
          </>
        )}
        {entry.kind === 'question' && ask.hasOptions && hasRecommended && (
          <PixelButton variant="secondary" size="sm" disabled={sending} onClick={approve} title={t('inbox.takeRecommendedKey')} dataAttrs={{ 'data-take-recommended': 'true' }}>
            {t('inbox.takeRecommended')}
          </PixelButton>
        )}
        {/* An approval ask (phase 4): the two quick choices lead. */}
        {entry.kind === 'approval' && (
          <>
            <PixelButton variant="primary" size="sm" disabled={sending} onClick={approve} title={t('inbox.approveKey')} dataAttrs={{ 'data-approve-continue': 'true' }}>{t('inbox.approveContinue')}</PixelButton>
            <PixelButton variant="secondary" size="sm" disabled={sending} onClick={() => void reject()} title={t('inbox.rejectKey')} dataAttrs={{ 'data-approve-no': 'true' }}>{t('inbox.no')}</PixelButton>
          </>
        )}
        {entry.kind === 'approval' && !standalone && (
          <PixelButton variant="ghost" size="sm" onClick={() => useStore.getState().openTaskDetail(task.id)}>{t('inbox.openPlan')}</PixelButton>
        )}
        {entry.kind === 'review' && (
          <PixelButton variant="ghost" size="sm" onClick={() => useStore.getState().setIdeOpen(true, task.assignee ?? entry.agentId ?? null)}>{t('inbox.openInIde')}</PixelButton>
        )}
      </div>
    </div>
  );
}

/* ---- alert ---------------------------------------------------------------- */

function AlertBody({ entry, inbox }: { entry: InboxEntry; inbox: InboxApi }) {
  const actions = inbox.alertActions(entry);
  return (
    <div className="mc-inbox-ask">
      {entry.body && <p className="mc-inbox-alert-body" dir="auto">{entry.body}</p>}
      {actions.length > 0 && (
        <div className="mc-inbox-actions">
          {actions.map((a) => (
            <PixelButton
              key={a.key}
              variant={a.primary ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => { a.run(); if (a.archives) inbox.archive(entry); }}
            >
              {a.label}
            </PixelButton>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---- minutes -------------------------------------------------------------- */

function MinutesBody({ entry, inbox }: { entry: InboxEntry; inbox: InboxApi }) {
  const { t } = useTranslation();
  const m = inbox.minutes(entry);
  const path = m?.path ?? entry.source.ref;
  return (
    <div className="mc-inbox-ask">
      <code className="mc-inbox-path" dir="ltr">{path}</code>
      <div className="mc-inbox-actions">
        <PixelButton variant="primary" size="sm" onClick={() => useStore.getState().openFileInIde(path)}>{t('inbox.minutes.open')}</PixelButton>
        <PixelButton
          variant="secondary"
          size="sm"
          onClick={() => prefillOrder(t('inbox.minutes.toTaskText', { title: entry.title, path }))}
        >
          {t('inbox.minutes.toTask')}
        </PixelButton>
      </div>
    </div>
  );
}
