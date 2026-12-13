import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import type { ChatEntry } from '@shared/chatLog';
import type { HistoryItem } from '@shared/history';
import { useFmtNum } from '@/design/digits';
import { useRtl } from '@/i18n/useDirection';
import { MarkdownPreview } from '@/markdown/MarkdownPreview';
import { messageDir } from '@/markdown/contentDir';
import { clockHM, groupChatRows } from '@/components/chatModel';
import { ChatRowView, foldKey } from '@/components/HistoryView';
import { choiceText, pickedChoice, splitChoices, type ChatChoice } from '@shared/chatChoices';
import { foldsLong, toolFactsText, type Tick } from './chatViewModel';
import { iso, startText, systemText, useChatTr, type NameOf } from './chatText';
import { ChoiceButtons } from './ChoiceButtons';
import { sendToAgent } from './sendToAgent';

type Owner = Extract<ChatEntry, { kind: 'owner' }>;
type Start = Extract<ChatEntry, { kind: 'start' }>;
type Finish = Extract<ChatEntry, { kind: 'finish' }>;
type System = Extract<ChatEntry, { kind: 'system' }>;
type Reply = Extract<ChatEntry, { kind: 'reply' }>;
type Mail = Extract<ChatEntry, { kind: 'mail' }>;

/** The time in a bubble's corner: in the user's digits, laid out as written. */
export function Time({ at }: { at: number }) {
  const fmt = useFmtNum();
  const clock = clockHM(at);
  if (!clock) return null;
  return <span className="mc-wa-time" dir="ltr" title={new Date(at).toLocaleString()}>{fmt(clock)}</span>;
}

const CHECK = 'M1 8.5l3 3 6.5-7.5';
/** The second check of ✓✓, 4 px further on, so the two read apart at 16 px. */
const CHECK2 = 'M7.5 11l.5.5 6.5-7.5';

/** WhatsApp's marks beside the owner's message (chatViewModel.tickFor). */
function TickMark({ tick }: { tick: Tick }) {
  if (tick === 'none' || tick === 'dropped') return null;
  const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  let body: ReactNode = null;
  switch (tick) {
    case 'clock': body = <><circle cx="8" cy="8" r="5.5" {...stroke} strokeWidth={1.3} /><path d="M8 5v3.2l2 1.3" {...stroke} strokeWidth={1.3} /></>; break;
    case 'one': body = <path d={CHECK} {...stroke} />; break;
    case 'two':
    case 'blue': body = <><path d={CHECK} {...stroke} /><path d={CHECK2} {...stroke} /></>; break;
    case 'failed': body = <><circle cx="8" cy="8" r="6" fill="currentColor" /><path d="M8 4.5v4.2M8 10.8v.4" stroke="var(--mc-bg-sheet)" strokeWidth={1.8} strokeLinecap="round" /></>; break;
  }
  return <svg className="mc-wa-tick" data-tick={tick} viewBox="0 0 16 16" width={16} height={16} aria-hidden focusable="false">{body}</svg>;
}

/** Markdown as HistoryView's chat draws it: each block's direction from its own script. */
export function Text({ source }: { source: string }) {
  return (
    <div className="mc-wa-text" dir={messageDir(source) ?? undefined}>
      <MarkdownPreview source={source} variant="card" dir="content" />
    </div>
  );
}

/** A reply's text, folded past about 18 lines under «اقرا الباقي» / «أقل». */
export function LongText({ source }: { source: string }) {
  const t = useChatTr();
  const [open, setOpen] = useState(false);
  const long = useMemo(() => foldsLong(source), [source]);
  if (!long) return <Text source={source} />;
  return (
    <>
      <div className="mc-wa-fold" data-lines="reply" data-folded={open ? undefined : 'true'}><Text source={source} /></div>
      <button type="button" className="mc-wa-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t(open ? 'chat.view.readLess' : 'chat.view.readMore')}
      </button>
    </>
  );
}

/**
 * A message's options as buttons. A tap sends the option to the agent through its queue as the owner's words; once
 * he wrote after the message (`later`, his first words after it) they are inactive and the one he sent is marked.
 * A tap turns them inactive at once (his bubble lands a moment later), unless nothing was queued. `onSend`, when
 * given, sends the option instead (a group: to that member only, with a line in the group); false: nothing went.
 */
export function MessageChoices({ agentId, choices, later, onSend }: {
  agentId: string; choices: ChatChoice[] | null | undefined; later: string | undefined; onSend?: (choice: ChatChoice) => boolean;
}) {
  const [tapped, setTapped] = useState(false);
  if (!choices?.length) return null;
  const answered = later !== undefined;
  const pick = (i: number) => {
    if (answered || tapped) return;
    setTapped(true);
    const sent = onSend ? onSend(choices[i]) : !!sendToAgent(agentId, choiceText(choices[i]));
    if (!sent) setTapped(false);
  };
  return <ChoiceButtons choices={choices} picked={answered ? pickedChoice(choices, later) : null} disabled={answered || tapped} onPick={pick} />;
}

/** The owner's message on the inline-end side, its time and tick in the corner; «ابعت تاني» under a failed one,
 *  until it was sent again (`retried`). A message he sent in a group says which one, when its name is known. In the
 *  group's own conversation, `reached` («وصلت 2/3») sits in the corner before the time. */
export const OwnerBubble = memo(function OwnerBubble({ entry, tick, retried, onRetry, group, reached }: {
  entry: Owner; tick: Tick; retried: boolean; onRetry: (entry: Owner) => void; group?: string; reached?: string;
}) {
  const t = useChatTr();
  const dropped = tick === 'dropped';
  return (
    <div className="mc-wa-msg" data-side="end">
      <div className="mc-wa-bubble" data-mine="true" data-dropped={dropped ? 'true' : undefined}>
        {group && <div className="mc-wa-in-group">{t('chat.view.inGroup', { name: iso(group) })}</div>}
        <Text source={entry.text} />
        <div className="mc-wa-foot">
          {dropped && <span className="mc-wa-dropped">{t('chat.view.dropped')}</span>}
          {reached && <span className="mc-wa-reached">{reached}</span>}
          <Time at={entry.at} />
          <TickMark tick={tick} />
        </div>
      </div>
      {tick === 'failed' && !retried && (
        <button type="button" className="mc-wa-retry" onClick={() => onRetry(entry)}>{t('chat.view.retry')}</button>
      )}
    </div>
  );
});

/** Who gave the employee the work, in his voice. The sentence is the UI's
 *  (its direction), the name and subject in it are isolated (startText). */
export const StartBubble = memo(function StartBubble({ entry, nameOf }: { entry: Start; nameOf: NameOf }) {
  const t = useChatTr();
  const rtl = useRtl();
  const text = startText(entry.origin, t, nameOf);
  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-bubble">
        <div className="mc-wa-text" dir={rtl ? 'rtl' : 'ltr'}>{text}</div>
        <div className="mc-wa-foot"><Time at={entry.at} /></div>
      </div>
    </div>
  );
});

/** A centred grey line: he cleared his memory, a new session began. */
export function SystemLine({ entry }: { entry: System }) {
  const t = useChatTr();
  return <div className="mc-wa-system"><span>{systemText(entry.what, t)}</span></div>;
}

type Details = null | 'loading' | 'gone' | HistoryItem[];

/** «التفاصيل» of a finish: the button for its foot and what opens under the bubble (the whole turn, or «gone»). */
export function useTurnDetails(agentId: string, locator: Finish['locator'], agentName: string): { button: ReactNode; panel: ReactNode } {
  const t = useChatTr();
  const [details, setDetails] = useState<Details>(null);
  const toggle = async () => {
    if (details !== null) { setDetails(null); return; }
    if (!locator) return;
    setDetails('loading');
    try {
      const r = await window.cth.chatDetails(agentId, locator);
      setDetails(r.ok ? r.items : 'gone');
    } catch {
      setDetails('gone');
    }
  };
  const button = locator ? (
    <button type="button" className="mc-wa-details-btn" aria-expanded={details !== null} onClick={() => { void toggle(); }}>
      <span className="mc-chat-chev" aria-hidden>▸</span> {t('chat.view.details')}
    </button>
  ) : null;
  const panel = details === 'gone'
    ? <div className="mc-wa-details-gone">{t('chat.view.detailsGone')}</div>
    : Array.isArray(details) ? <TurnDetails items={details} agentName={agentName} /> : null;
  return { button, panel };
}

/**
 * The employee's whole last reply of a turn (its `words` on a log from before full replies; nothing when a steered
 * reply above already shows it, `carried`), folded when long, its choices as buttons, the grey facts of its tool
 * runs, and «التفاصيل» opening the whole turn. `later`: the owner's first words after it.
 */
export const FinishBubble = memo(function FinishBubble({ agentId, entry, agentName, later, carried }: {
  agentId: string; entry: Finish; agentName: string; later?: string; carried?: boolean;
}) {
  const t = useChatTr();
  const facts = toolFactsText(entry.tools, t);
  const locator = entry.locator;
  const details = useTurnDetails(agentId, locator, agentName);
  const { body, choices } = useMemo(() => splitChoices(entry.text ?? (carried ? '' : entry.words)), [entry.text, entry.words, carried]);
  if (!body && !choices && !facts && !locator) return null;
  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-bubble">
        {body && <LongText source={body} />}
        <MessageChoices agentId={agentId} choices={choices} later={later} />
        {facts && <div className="mc-wa-facts">{facts}</div>}
        <div className="mc-wa-foot">
          {details.button}
          <Time at={entry.at} />
        </div>
      </div>
      {details.panel}
    </div>
  );
});

/** The employee's answer to a message the owner sent while he was busy, drawn right after that message. */
export const ReplyBubble = memo(function ReplyBubble({ agentId, entry, later }: { agentId: string; entry: Reply; later?: string }) {
  const { body, choices } = useMemo(() => splitChoices(entry.text), [entry.text]);
  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-bubble">
        {body && <LongText source={body} />}
        <MessageChoices agentId={agentId} choices={choices} later={later} />
        <div className="mc-wa-foot"><Time at={entry.at} /></div>
      </div>
    </div>
  );
});

/** Mail from the employee to the owner (an engine whose screen cannot be read, or an old habit): its subject, its
 *  body (the recorder took a choices block off its end into `options`), its options, and «بالميل» in its foot. */
export const MailBubble = memo(function MailBubble({ agentId, entry, later }: { agentId: string; entry: Mail; later?: string }) {
  const t = useChatTr();
  const subject = entry.subject.trim();
  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-bubble" data-mail="true">
        {subject && <div className="mc-wa-subject" dir="auto">{subject}</div>}
        {entry.text && <LongText source={entry.text} />}
        <MessageChoices agentId={agentId} choices={entry.options} later={later} />
        <div className="mc-wa-foot">
          <span className="mc-wa-bymail">{t('chat.view.byMail')}</span>
          <Time at={entry.at} />
        </div>
      </div>
    </div>
  );
});

/** A turn drawn with HistoryView's own chat rows: messages, tool runs folded into one row, and the app's own
 *  prompts (a wake, the roster) folded as «From the app», never as the owner's words. */
function TurnDetails({ items, agentName }: { items: HistoryItem[]; agentName: string }) {
  const rows = useMemo(() => groupChatRows(items), [items]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((key: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  }), []);
  return (
    <div className="mc-wa-details">
      {rows.map((row) => <ChatRowView key={row.id} row={row} agentName={agentName} open={open.has(foldKey(row))} onToggle={toggle} />)}
    </div>
  );
}
