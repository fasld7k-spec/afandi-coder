import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatEntry } from '@shared/chatLog';
import type { SentEntry } from '@shared/inboxThread';
import { useStore } from '@/store/store';
import { useFmtNum } from '@/design/digits';
import { SpritePortrait } from '@/components/SpritePortrait';
import { agentHeaderStatus, statusColor, toolWord } from '@/components/chatStatus';
import { FullBuildBar } from '@/components/FullBuildBar';
import { AgentBuildSwitch } from '@/components/AgentBuildSwitch';
import { useTaskLedger } from '@/store/taskLedger';
import {
  EMPTY_LOG, carriedFinishes, daySeparator, isTyping, lastOutputAt, nextOwnerText, noTurnsNote, placeReplies, readAfterLeft,
  shouldMarkRead, statusWord, tickFor, withOlder, withTail, type ChatLogView, type Tick
} from './chatViewModel';
import { dayText, useChatTr } from './chatText';
import { refreshChatContacts } from './chatContacts';
import { useNameOf } from './ContactList';
import { FinishBubble, MailBubble, OwnerBubble, ReplyBubble, StartBubble, SystemLine } from './ChatBubbles';
import { AskBubble, useAnswerRoster } from './AskBubble';
import { asksForAgent, withAsks } from './askInChat';
import { ChatComposer } from './ChatComposer';

const EMPTY_SENT: SentEntry[] = [];
/** This close to the top reads an older page. */
const OLDER_AT_PX = 40;
/** This close to the bottom counts as at the bottom (follows new messages, marks them read). */
const STICK_PX = 24;

type Owner = Extract<ChatEntry, { kind: 'owner' }>;

/** Failed messages sent again from «ابعت تاني», by entry id, for this window's life: the button goes, and a second
 *  confirm still open sends nothing (a third copy). */
const retriedIds = new Set<string>();

/** The window is seen: visible and focused. Read is marked only then. */
const windowSeen = (): boolean => document.visibilityState === 'visible' && document.hasFocus();

const EMPTY_ASKS: ReturnType<typeof asksForAgent> = [];

/**
 * One agent's conversation: the header, the messages (paged from the chat
 * log, newest at the bottom, older pages read on reaching the top) and the
 * composer. Read again whenever main says this seat's log changed. Being at
 * the bottom of a window the owner sees marks it read. A steered reply is drawn
 * right after the message it answers; the open ASK ME questions that are this
 * agent's (the manager's: all of them) sit among the messages at their time,
 * read from the task ledger. `groupName`: a chat group's name by id, when known
 * (an owner message sent in a group says which).
 */
export function Conversation({ agentId, turnOpenAt, firstOutputAt, groupName }: {
  agentId: string; turnOpenAt: number | null; firstOutputAt: number | null; groupName?: (id: string) => string | undefined;
}) {
  const t = useChatTr();
  const { i18n } = useTranslation();
  const fmt = useFmtNum();
  const nameOf = useNameOf();
  const agentName = useStore((s) => s.agents.find((a) => a.id === agentId)?.name ?? '');
  const carrying = useStore((s) => s.agents.find((a) => a.id === agentId)?.carrying);
  const status = useStore((s) => {
    const a = s.agents.find((x) => x.id === agentId);
    return a ? agentHeaderStatus(a) : null;
  });
  const sent = useStore((s) => s.sentLog[agentId]) ?? EMPTY_SENT;
  const enqueueMessage = useStore((s) => s.enqueueMessage);
  const godId = useStore((s) => s.agents.find((a) => a.isGod)?.id ?? '');
  const { tasks } = useTaskLedger();
  const roster = useAnswerRoster();
  const asks = useMemo(() => (tasks ? asksForAgent(tasks, agentId, godId, roster) : EMPTY_ASKS), [tasks, agentId, godId, roster]);
  const openOverlay = useStore((s) => s.openOverlay);
  const typing = isTyping(turnOpenAt, status);

  const [log, setLog] = useState<ChatLogView>(EMPTY_LOG);
  const logRef = useRef(log);
  logRef.current = log;
  const scroller = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  // An older page being read, and where the view sat from the bottom before it went in front.
  const older = useRef<{ busy: boolean; fromBottom: number | null }>({ busy: false, fromBottom: null });

  const loadTail = useCallback(async () => {
    try {
      const page = await window.cth.chatList(agentId);
      setLog((prev) => withTail(prev, page));
    } catch {
      setLog((prev) => ({ ...prev, loaded: true }));
    }
  }, [agentId]);

  useEffect(() => {
    void loadTail();
    return window.cth.onChatChanged((id) => { if (id === agentId) void loadTail(); });
  }, [agentId, loadTail]);

  const loadOlder = useCallback(async () => {
    const cur = logRef.current;
    if (older.current.busy || !cur.loaded || cur.atStart || !cur.entries.length) return;
    older.current.busy = true;
    try {
      const page = await window.cth.chatList(agentId, cur.entries[0].at);
      const el = scroller.current;
      older.current.fromBottom = el ? el.scrollHeight - el.scrollTop : null;
      setLog((prev) => withOlder(prev, page));
    } catch { /* keep what is shown */ } finally {
      older.current.busy = false;
    }
  }, [agentId]);

  // After new entries: keep the reader's place over an older page, else follow the bottom.
  // A page too short to scroll reads the next older one by itself.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (older.current.fromBottom !== null) {
      el.scrollTop = el.scrollHeight - older.current.fromBottom;
      older.current.fromBottom = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
    if (el.scrollHeight <= el.clientHeight + OLDER_AT_PX) void loadOlder();
  }, [log.entries, asks, typing, loadOlder]);

  // The header (the Full Build bar, the build switch) and the bubbles can change height after the entries are drawn:
  // the scroller shrinks or the list grows with no scroll event. A reader at the bottom stays there.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current && older.current.fromBottom === null) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    stick.current = bottom;
    if (bottom !== atBottom) setAtBottom(bottom);
    if (el.scrollTop < OLDER_AT_PX) void loadOlder();
  };

  // Whether the owner can see this window: asked again when it is shown, hidden, focused or left.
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

  // At the bottom of a window he sees, everything up to the newest message is read; the mark moves once main has it.
  const readAt = useRef(0);
  const latestAt = log.entries.length ? log.entries[log.entries.length - 1].at : 0;
  useEffect(() => {
    if (!shouldMarkRead({ seen, atBottom, latestAt, readAt: readAt.current })) return;
    const at = latestAt;
    window.cth.chatMarkRead(agentId, at).then(() => {
      if (at > readAt.current) readAt.current = at;
      refreshChatContacts();
    }, () => {});
  }, [agentId, atBottom, latestAt, seen]);

  // The ticks. Blue needs a readable transcript and the agent's output after the message left.
  const sentById = useMemo(() => new Map(sent.map((s) => [s.id, s])), [sent]);
  const outputAt = useMemo(() => lastOutputAt(log.entries), [log.entries]);
  // A message once read stays read: between his Stop (the open turn is gone)
  // and the turn's entries landing in the log, nothing says his output came
  // after it left, and ✓✓ went blue → grey → blue (seen in the real send, 2026-12-09).
  const readSends = useRef(new Set<string>());
  const tickOf = (e: Owner): Tick => {
    const send = e.sendId ? sentById.get(e.sendId) : undefined;
    const read = readAfterLeft({ transcript: log.transcript, lastOutputAt: outputAt, firstOutputAt, leftAt: send?.leftAt });
    const tick = tickFor(send, !!e.typed, read);
    if (tick === 'blue') readSends.current.add(e.id);
    return tick === 'two' && readSends.current.has(e.id) ? 'blue' : tick;
  };

  const [, setRetried] = useState(0);
  const retry = useCallback((entry: Owner) => {
    if (retriedIds.has(entry.id)) return;
    openOverlay('confirm', {
      message: t('chat.view.retryConfirm'),
      confirmLabel: t('chat.view.retry'),
      onConfirm: () => {
        // Two confirms opened before either was pressed: the second sends nothing.
        if (retriedIds.has(entry.id)) return;
        retriedIds.add(entry.id);
        setRetried((n) => n + 1);
        stick.current = true;
        enqueueMessage(agentId, entry.text, { person: true });
      }
    });
  }, [agentId, enqueueMessage, openOverlay, t]);

  // Drawing order: steered replies after their messages, the asks at their time; then who wrote after each bubble.
  const drawn = useMemo(() => placeReplies(log.entries), [log.entries]);
  const carried = useMemo(() => carriedFinishes(log.entries), [log.entries]);
  const later = useMemo(() => nextOwnerText(drawn), [drawn]);
  const timeline = useMemo(() => withAsks(drawn, asks), [drawn, asks]);

  const rows: ReactNode[] = [];
  const now = Date.now();
  let prevAt: number | null = null;
  for (const row of timeline) {
    const at = row.kind === 'entry' ? row.entry.at : row.ask.at;
    const key = row.kind === 'entry' ? row.entry.id : `ask:${row.ask.task.id}:${(row.ask.task.humanQA ?? []).indexOf(row.ask.open)}`;
    // An ask whose time is not known has no day of its own.
    const sep = at > 0 ? daySeparator(prevAt, at, now) : null;
    if (at > 0) prevAt = at;
    if (sep) rows.push(<div key={`day:${key}`} className="mc-wa-day"><span>{fmt(dayText(sep, t, i18n.language))}</span></div>);
    if (row.kind === 'ask') { rows.push(<AskBubble key={key} task={row.ask.task} entry={row.ask.open} at={at} />); continue; }
    const e = row.entry;
    if (e.kind === 'owner') {
      const group = e.groupId ? groupName?.(e.groupId) : undefined;
      rows.push(<OwnerBubble key={e.id} entry={e} tick={tickOf(e)} retried={retriedIds.has(e.id)} onRetry={retry} group={group} />);
    }
    else if (e.kind === 'start') rows.push(<StartBubble key={e.id} entry={e} nameOf={nameOf} />);
    else if (e.kind === 'finish') rows.push(<FinishBubble key={e.id} agentId={agentId} entry={e} agentName={agentName} later={later.get(e.id)} carried={carried.has(e.id)} />);
    else if (e.kind === 'reply') rows.push(<ReplyBubble key={e.id} agentId={agentId} entry={e} later={later.get(e.id)} />);
    else if (e.kind === 'mail') rows.push(<MailBubble key={e.id} agentId={agentId} entry={e} later={later.get(e.id)} />);
    else if (e.kind === 'system') rows.push(<SystemLine key={e.id} entry={e} />);
  }
  const tool = typing ? toolWord(carrying) : null;

  return (
    <div className="mc-wa-conv">
      <ConversationHeader agentId={agentId} typing={typing} />
      <div ref={scroller} className="mc-wa-scroll" onScroll={onScroll}>
        <div className="mc-wa-list">
          {rows}
          {typing && (
            <div className="mc-wa-msg" data-side="start">
              <div className="mc-wa-bubble" data-typing="true">
                {t('chat.facts.openTurn')}{tool && <> · {t(`chat.status.tool.${tool}`)}</>}
              </div>
            </div>
          )}
          {log.loaded && log.atStart && noTurnsNote(log.entries, log.transcript) && (
            <div className="mc-wa-system"><span>{t('chat.view.noTurns')}</span></div>
          )}
        </div>
      </div>
      <ChatComposer agentId={agentId} onSent={() => { stick.current = true; }} />
    </div>
  );
}

/** Portrait, name, the status word (or «بيكتب…» and the tool in use), the agent's Full Build switch, and the way to
 *  his desk. The manager has his project build instead, on a line of its own under the rest. */
function ConversationHeader({ agentId, typing }: { agentId: string; typing: boolean }) {
  const t = useChatTr();
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const navigate = useStore((s) => s.navigate);
  if (!agent) return null;
  const status = agentHeaderStatus(agent);
  const tool = typing ? toolWord(agent.carrying) : null;
  return (
    <header className="mc-wa-head">
      <span className="mc-wa-avatar" aria-hidden><SpritePortrait character={agent.character} size={36} /></span>
      <div className="mc-wa-head-text">
        <div className="mc-wa-head-name">
          <bdi>{agent.name}</bdi>
          {agent.isGod && <span className="mc-wa-tag">{t('chat.view.manager')}</span>}
        </div>
        <div className="mc-wa-head-status" data-typing={typing ? 'true' : undefined}>
          <span className="mc-wa-status-dot" aria-hidden style={{ background: statusColor(status) }} />
          {typing ? t('chat.status.typing') : t(statusWord(status))}
          {tool && <> · {t(`chat.status.tool.${tool}`)}</>}
        </div>
      </div>
      {!agent.isGod && <div className="mc-wa-head-build"><AgentBuildSwitch agentId={agentId} /></div>}
      <button type="button" className="mc-wa-head-btn" onClick={() => navigate({ view: 'workspace', agentId })}>
        {t('chat.view.openWorkspace')}
      </button>
      {agent.isGod && <div className="mc-wa-head-build" data-wide="true"><FullBuildBar /></div>}
    </header>
  );
}
