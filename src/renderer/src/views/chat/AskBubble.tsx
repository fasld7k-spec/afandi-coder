import { memo, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { refreshTaskLedger, type HiveTask, type HumanQA } from '@/store/taskLedger';
import { useRtl } from '@/i18n/useDirection';
import { openQuestion } from '@shared/humanAsk';
import { isComposingKey } from '@shared/imeGuard';
import type { AnswerRoster } from '@shared/askMeBadge';
import {
  AskAnswered, AskNotSentRow, AskOptions, AskTags, AskText, askButtonLabel, failedOn, useAskAnswer, type AskNotSent
} from '@/components/AskChoices';
import { composeAnswer, normalizeHumanQA } from '@/components/humanQuestion';
import { answerOpenQuestion, declineOpenQuestion, type AnswerOutcome } from '@/components/askMeActions';
import { Time } from './ChatBubbles';
import { useChatTr } from './chatText';
import { APPROVE_TEXT, DECLINE_REASON, askOutcome } from './askInChat';

/** The roster answerRecipient reads (hive:registry), read again when the floor's agents change; null until read. */
export function useAnswerRoster(): AnswerRoster | null {
  const floor = useStore((s) => s.agents.map((a) => `${a.id}${a.archived ? '!' : ''}`).join(','));
  const [roster, setRoster] = useState<AnswerRoster | null>(null);
  useEffect(() => {
    let alive = true;
    window.cth.hiveRegistry().then((r) => { if (alive) setRoster(r); }, () => { /* unread: every ask is the manager's */ });
    return () => { alive = false; };
  }, [floor]);
  return roster;
}

/**
 * An ASK ME question in the chat, as a card bubble on the agent's side: the card's
 * key and title (opening the card), the question, its options or Approve / No
 * (`approval`), and a one-line box for a free answer or a reason to decline.
 * Answering and declining take the board's own path (answerOpenQuestion /
 * declineOpenQuestion), and the picks and the box are the board's draft for the
 * card (useAskAnswer), so the chat and the board never disagree. An answer that
 * meets a question changed or closed on disk (`gone`) keeps what he typed and
 * says it was not sent, as the board does. An answered or dismissed entry shows
 * its answer and no buttons.
 */
export const AskBubble = memo(function AskBubble({ task, entry, at }: { task: HiveTask; entry: HumanQA; at: number }) {
  const t = useChatTr();
  const { t: tf } = useTranslation();
  const rtl = useRtl();
  const isOpen = openQuestion<HumanQA>(task) === entry;
  const ask = useAskAnswer(task.id, isOpen ? entry : undefined);
  const shown = useMemo(() => normalizeHumanQA(entry), [entry]);
  const [sending, setSending] = useState(false);
  const [notSent, setNotSent] = useState<AskNotSent | undefined>(undefined);
  const answered = typeof entry.a === 'string' && entry.a !== '';
  const hasOptions = !!shown?.options?.length;

  /** Run an answer or a decline and settle the bubble by its outcome (askOutcome). */
  const run = async (typed: string, go: () => Promise<AnswerOutcome>) => {
    if (sending) return;
    setSending(true);
    const clear = ask.clear;
    let outcome: AnswerOutcome;
    try { outcome = await go(); } catch { outcome = 'failed'; }
    const r = askOutcome(outcome, typed, failedOn(entry));
    if (r.clear) clear();
    setNotSent(r.notSent);
    setSending(false);
    if (outcome !== 'failed') void refreshTaskLedger();
  };
  const answer = (text = ask.text, picked = ask.picked) => {
    const body = text.trim();
    if (!body) return;
    void run(body, () => answerOpenQuestion(task, body, picked.length ? picked : undefined));
  };
  const approve = () => {
    const note = ask.note.trim();
    answer(note ? `${APPROVE_TEXT} ${note}` : APPROVE_TEXT, []);
  };
  const decline = () => {
    const why = ask.note.trim();
    void run(why, () => declineOpenQuestion(task, why || DECLINE_REASON));
  };
  // A choice question answers as the inbox row does: the person picks, or takes the recommended one; no Decline.
  const rec = shown?.recommended;
  const recommended = hasOptions && typeof rec === 'number' && !!shown?.options?.[rec] ? rec : null;
  const takeRecommended = () => {
    if (recommended === null || !shown?.options) return;
    answer(composeAnswer(shown.options, [recommended], ask.note) ?? shown.options[recommended].label, [recommended]);
  };

  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-bubble" data-ask="true" data-closed={isOpen ? undefined : 'true'}>
        <div className="mc-wa-ask-head">
          <span className="mc-wa-tag">{t('chat.ask.tag')}</span>
          <button type="button" className="mc-wa-link" title={t('chat.ask.openCard')} onClick={() => useStore.getState().openTaskDetail(task.id)}>
            <bdi dir="ltr">{task.id}</bdi>
          </button>
          {task.title && <bdi className="mc-wa-ask-title">{task.title}</bdi>}
        </div>
        {shown && <AskTags entry={shown} answered={answered} />}
        <AskText q={entry.q} size={14} />
        {shown && hasOptions && (
          <AskOptions
            entry={shown}
            picked={isOpen ? ask.picked : (shown.chosen ?? [])}
            answered={!isOpen && answered}
            closed={!isOpen && !answered}
            disabled={sending}
            onToggle={isOpen ? (i) => ask.toggle(i) : undefined}
          />
        )}
        {answered && <AskAnswered entry={entry} />}
        {!isOpen && !answered && <div className="mc-wa-ask-closed">{t('chat.ask.dismissed')}</div>}
        {isOpen && (
          <>
            <div className="mc-wa-rec-note">
              <input
                type="text"
                className="mc-wa-note-box"
                value={ask.note}
                // Empty, "auto" resolves to left-to-right and scrambles the Arabic placeholder: the UI's direction until
                // something is typed, then the text's own (as the inbox note box).
                dir={rtl ? (ask.note.trim() ? 'auto' : 'rtl') : undefined}
                placeholder={t('chat.ask.placeholder')}
                aria-label={t('chat.ask.placeholder')}
                disabled={sending}
                onChange={(e) => ask.setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (isComposingKey(e)) return;
                  if (e.key === 'Enter') { e.preventDefault(); answer(); }
                }}
              />
            </div>
            <div className="mc-wa-rec-actions">
              {entry.approval === true && !hasOptions ? (
                <>
                  <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={sending} onClick={approve}>{t('chat.ask.approve')}</button>
                  <button type="button" className="mc-wa-chip-btn" disabled={sending} onClick={decline}>{t('chat.ask.no')}</button>
                </>
              ) : (
                <>
                  <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={sending || !ask.text.trim()} onClick={() => answer()}>
                    {sending ? tf('askMe.sending') : (askButtonLabel(tf, ask, ask.note) ?? t('chat.view.send'))}
                  </button>
                  {hasOptions ? (
                    recommended !== null && (
                      <button type="button" className="mc-wa-chip-btn" data-take-recommended="true" disabled={sending} onClick={takeRecommended}>{tf('inbox.takeRecommended')}</button>
                    )
                  ) : (
                    <button type="button" className="mc-wa-chip-btn" data-danger="true" disabled={sending} onClick={decline}>{t('chat.ask.decline')}</button>
                  )}
                </>
              )}
            </div>
          </>
        )}
        <AskNotSentRow state={notSent} />
        <div className="mc-wa-foot">{at > 0 && <Time at={at} />}</div>
      </div>
    </div>
  );
});
