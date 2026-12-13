import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatEntry } from '@shared/chatLog';
import { GROUP_NAME_MAX, type ChatGroup, type GroupSend } from '@shared/chatGroups';
import { choiceText, splitChoices, type ChatChoice } from '@shared/chatChoices';
import { hasTranscript } from '@shared/history';
import { inferAgentProvider } from '@shared/agentProvider';
import { isComposingKey } from '@shared/imeGuard';
import { useStore } from '@/store/store';
import { useFmtNum } from '@/design/digits';
import { useRtl } from '@/i18n/useDirection';
import { messageDir } from '@/markdown/contentDir';
import { agentHeaderStatus } from '@/components/chatStatus';
import {
  daySeparator, isTyping, lastOutputAt, nextOwnerText, readAfterLeft, shouldMarkRead, tickFor, toolFactsText, type Tick
} from './chatViewModel';
import { dayText, iso, useChatTr } from './chatText';
import { useChatContacts } from './chatContacts';
import { groupLogs, groupRepliesOf, refreshChatGroups, useChatGroups } from './chatGroups';
import { groupTick, groupTimeline, memberPrompt, previousGroupSend, typingMembers } from './groupViewModel';
import { LongText, MessageChoices, OwnerBubble, Time, useTurnDetails } from './ChatBubbles';
import { Face, GroupAvatar } from './GroupAvatar';
import { MemberChips } from './GroupConversation';
import { memberInk } from './OpinionBubble';
import { ChatComposer } from './ChatComposer';
import { sendToAgentWithId } from './sendToAgent';

type Owner = Extract<ChatEntry, { kind: 'owner' }>;
type Answer = Extract<ChatEntry, { kind: 'finish' | 'reply' | 'mail' }>;

const EMPTY_SENDS: GroupSend[] = [];
/** This close to the bottom counts as at the bottom (follows new messages, marks them read). */
const STICK_PX = 24;
/** The window is seen: visible and focused. Read is marked only then. */
const windowSeen = (): boolean => document.visibilityState === 'visible' && document.hasFocus();
/** A group send's id (the group log's key; main takes up to 120 characters). */
const newSendId = (): string => `gs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const noRetry = (): void => {};

/**
 * A general chat group (spec 2026-12-10-chat-channel, section 4): the header (the stacked faces, the name, who is in
 * it or who is typing, and the menu: add or remove a member, rename, delete), the owner's messages with one tick
 * (groupViewModel.groupTick, «وصلت 2/3» while some have not got it), each member's reply as his bubble (his face,
 * his name in his colour, the full text, the details, the choices), «<name> بيكتب…» for each member whose open turn
 * the group opened, and the composer. Writing once queues, per live member, his own prompt (shared groupPrompt: the
 * header, the others' replies to the last group message, the text) through his queue as the owner's words, then
 * records the send with the queued ids (group:recordSend). A tapped choice goes to that member only and shows here as
 * «↩ <member>: <label>». Data from useChatGroups (the groups, sends and members' newest pages).
 */
export function GroupChat({ groupId }: { groupId: string }) {
  const t = useChatTr();
  const { i18n } = useTranslation();
  const fmt = useFmtNum();
  const rtl = useRtl();
  const data = useChatGroups();
  const contacts = useChatContacts();
  const agents = useStore((s) => s.agents);
  const sentLog = useStore((s) => s.sentLog);
  const group = data.groups.find((g) => g.id === groupId);
  const [failed, setFailed] = useState<string | null>(null);

  const logs = useMemo(() => (group ? groupLogs(data, group) : {}), [data, group]);
  const sends = data.sends[groupId] ?? EMPTY_SENDS;
  // Every reply, from each member's whole log (main reads it): not only those on his newest page.
  const replies = groupRepliesOf(data, groupId);
  const timeline = useMemo(() => groupTimeline(sends, replies), [sends, replies]);
  const later = useMemo(() => {
    const out = new Map<string, Map<string, string>>();
    for (const [id, entries] of Object.entries(logs)) out.set(id, nextOwnerText(entries));
    return out;
  }, [logs]);
  const nameOf = useCallback((id: string) => agents.find((a) => a.id === id)?.name ?? id, [agents]);
  const contactOf = useMemo(() => new Map(contacts.map((c) => [c.agentId, c])), [contacts]);
  const typing = useMemo(() => {
    if (!group) return [];
    const working = (id: string) => {
      const a = agents.find((x) => x.id === id && !x.archived);
      return !!a && isTyping(contactOf.get(id)?.turnOpenAt ?? null, agentHeaderStatus(a));
    };
    return typingMembers(groupId, group.members, logs, working);
  }, [agents, contactOf, group, groupId, logs]);

  // Follow the bottom; at the bottom of a window the owner sees, the group is read up to its newest reply.
  const scroller = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [timeline, typing]);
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
  const latestAt = replies.length ? replies[replies.length - 1].entry.at : 0;
  const storedReadAt = group?.readAt ?? 0;
  useEffect(() => {
    if (!shouldMarkRead({ seen, atBottom, latestAt, readAt: Math.max(readAt.current, storedReadAt) })) return;
    const at = latestAt;
    window.cth.groupMarkRead(groupId, at).then(() => {
      if (at > readAt.current) readAt.current = at;
    }, () => {});
  }, [groupId, atBottom, latestAt, seen, storedReadAt]);

  // A member's tick, as his own conversation draws it; once blue, it stays blue (Conversation's tickOf).
  const blue = useRef(new Set<string>());
  const tickOf = (member: string, sendId: string): Tick => {
    const send = (sentLog[member] ?? []).find((s) => s.id === sendId);
    const page = data.logs[member];
    const read = readAfterLeft({
      transcript: !!page?.transcript, lastOutputAt: lastOutputAt(page?.entries ?? []),
      firstOutputAt: contactOf.get(member)?.firstOutputAt ?? null, leftAt: send?.leftAt
    });
    const tick = tickFor(send, false, read);
    if (tick === 'blue') blue.current.add(sendId);
    return tick === 'two' && blue.current.has(sendId) ? 'blue' : tick;
  };

  /**
   * Write once: each live member gets his own prompt through his queue; the send is recorded with the queued ids.
   * Once any member has it queued the send succeeded (the box empties): a send that could not be recorded in the
   * group says so («recordFailed», never «try again»: sending again would give the members the message twice).
   * Only when nobody got it does the text stay with «sendFailed».
   */
  const sendToGroup = useCallback(async (text: string): Promise<boolean> => {
    if (!group) return false;
    setFailed(null);
    const live = group.members.map((id) => agents.find((a) => a.id === id && !a.archived)).filter((a): a is NonNullable<typeof a> => !!a);
    const prev = previousGroupSend(sends);
    const queued: Record<string, string> = {};
    let reached = 0;
    for (const a of live) {
      const m = a.id;
      const r = sendToAgentWithId(m, text, { groupId, instruction: memberPrompt({
        groupName: group.name, live, member: m, prev, replies, text, nameOf,
        mailFallback: !hasTranscript(inferAgentProvider(a.command, a.provider))
      }) });
      if (!r) continue;
      reached++;
      if (r.sendId) queued[m] = r.sendId;
    }
    if (!reached) { setFailed('chat.group.sendFailed'); return false; }
    stick.current = true;
    let recorded = false;
    if (Object.keys(queued).length) {
      try {
        recorded = await window.cth.groupRecordSend(groupId, { id: newSendId(), at: Date.now(), text, sends: queued });
      } catch {
        recorded = false;
      }
    }
    if (!recorded) setFailed('chat.group.recordFailed');
    refreshChatGroups();
    return true;
  }, [agents, group, groupId, nameOf, replies, sends]);

  /** A tapped choice: to that member only, and «↩ <member>: <label>» in the group. */
  const onChoice = useCallback((member: string, c: ChatChoice): boolean => {
    const r = sendToAgentWithId(member, choiceText(c), { groupId });
    if (!r) return false;
    stick.current = true;
    if (r.sendId) {
      const line = t('chat.group.choiceLine', { name: nameOf(member), label: c.label });
      Promise.resolve(window.cth.groupRecordSend(groupId, { id: newSendId(), at: Date.now(), text: line, sends: { [member]: r.sendId } }))
        .then((ok) => { if (!ok) setFailed('chat.group.recordFailed'); refreshChatGroups(); }, () => setFailed('chat.group.recordFailed'));
    } else {
      setFailed('chat.group.recordFailed');
    }
    return true;
  }, [groupId, nameOf, t]);

  if (!group) {
    return (
      <div className="mc-wa-conv">
        <div className="mc-wa-pick"><p>{data.loaded ? t('chat.group.groupGone') : ''}</p></div>
      </div>
    );
  }

  // Each member's name colour, in member order; one no longer in the group is greyed.
  const inkOf = (id: string): string => {
    const i = group.members.indexOf(id);
    return i < 0 ? 'var(--mc-text-3)' : memberInk(i);
  };

  const rows: ReactNode[] = [];
  const now = Date.now();
  let prevAt: number | null = null;
  for (const item of timeline) {
    const at = item.kind === 'send' ? item.send.at : item.reply.entry.at;
    const key = item.kind === 'send' ? `s:${item.send.id}` : `r:${item.reply.agentId}:${item.reply.entry.id}`;
    const sep = at > 0 ? daySeparator(prevAt, at, now) : null;
    if (at > 0) prevAt = at;
    if (sep) rows.push(<div key={`day:${key}`} className="mc-wa-day"><span>{fmt(dayText(sep, t, i18n.language))}</span></div>);
    if (item.kind === 'send') {
      const s = item.send;
      const merged = groupTick(Object.entries(s.sends).map(([m, id]) => tickOf(m, id)));
      const reached = merged.reached < merged.of ? fmt(t('chat.group.reached', { reached: merged.reached, of: merged.of })) : undefined;
      const entry: Owner = { kind: 'owner', id: s.id, at: s.at, text: s.text };
      rows.push(<OwnerBubble key={key} entry={entry} tick={merged.tick} retried onRetry={noRetry} reached={reached} />);
    } else {
      const { agentId, entry } = item.reply;
      rows.push(
        <GroupReplyBubble
          key={key}
          agentId={agentId}
          entry={entry as Answer}
          name={nameOf(agentId)}
          ink={inkOf(agentId)}
          former={!group.members.includes(agentId)}
          later={later.get(agentId)?.get(entry.id)}
          onChoice={onChoice}
        />
      );
    }
  }

  return (
    <div className="mc-wa-conv" data-group="true">
      <GroupChatHeader group={group} typing={typing} nameOf={nameOf} onError={setFailed} />
      <div ref={scroller} className="mc-wa-scroll" onScroll={onScroll}>
        <div className="mc-wa-list">
          <MemberChips ids={group.members} nameOf={nameOf} />
          {!timeline.length && <div className="mc-wa-system"><span dir={rtl ? 'rtl' : 'ltr'}>{t('chat.group.empty')}</span></div>}
          {rows}
          {typing.map((m) => (
            <div key={`typing:${m}`} className="mc-wa-msg" data-side="start">
              <div className="mc-wa-bubble" data-typing="true">{t('chat.group.memberTyping', { name: iso(nameOf(m)) })}</div>
            </div>
          ))}
        </div>
      </div>
      {failed && <div className="mc-wa-failed" role="alert">{t(failed)}</div>}
      <ChatComposer onSend={sendToGroup} onSent={() => { stick.current = true; }} />
    </div>
  );
}

/**
 * A member's reply in the group: his face beside the bubble, his name in his colour (grey once he left the group),
 * the full text (folded when long), the choices (a tap goes to him only), the grey facts of a turn's tool runs, its
 * details, and «بالميل» for an answer by mail.
 */
const GroupReplyBubble = memo(function GroupReplyBubble({ agentId, entry, name, ink, former, later, onChoice }: {
  agentId: string; entry: Answer; name: string; ink: string; former: boolean; later: string | undefined;
  onChoice: (member: string, c: ChatChoice) => boolean;
}) {
  const t = useChatTr();
  const finish = entry.kind === 'finish' ? entry : null;
  const details = useTurnDetails(agentId, finish?.locator, name);
  const { body, choices } = useMemo<{ body: string; choices: ChatChoice[] | null }>(() => {
    if (entry.kind === 'mail') return { body: entry.text, choices: entry.options ?? null };
    return splitChoices(entry.kind === 'finish' ? entry.text ?? entry.words : entry.text);
  }, [entry]);
  const facts = finish ? toolFactsText(finish.tools, t) : '';
  const mail = entry.kind === 'mail' ? entry : null;
  const send = useCallback((c: ChatChoice) => onChoice(agentId, c), [agentId, onChoice]);
  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-gmsg" data-former={former ? 'true' : undefined}>
        <Face id={agentId} size={28} />
        <div className="mc-wa-bubble" data-mail={mail ? 'true' : undefined}>
          <div className="mc-wa-ghead">
            <span className="mc-wa-gname" style={{ color: ink }} title={former ? t('chat.group.former') : undefined}><bdi>{name}</bdi></span>
          </div>
          {mail?.subject.trim() && <div className="mc-wa-subject" dir="auto">{mail.subject.trim()}</div>}
          {body && <LongText source={body} />}
          <MessageChoices agentId={agentId} choices={choices} later={later} onSend={send} />
          {facts && <div className="mc-wa-facts">{facts}</div>}
          <div className="mc-wa-foot">
            {details.button}
            {mail && <span className="mc-wa-bymail">{t('chat.view.byMail')}</span>}
            <Time at={entry.at} />
          </div>
        </div>
      </div>
      {details.panel}
    </div>
  );
});

type MenuMode = null | 'menu' | 'add' | 'remove' | 'rename';
type GroupResult = ChatGroup | { error: string } | null;

/** The group's stacked faces, its name, who is typing or how many are in it, and the menu. */
function GroupChatHeader({ group, typing, nameOf, onError }: {
  group: ChatGroup; typing: readonly string[]; nameOf: (id: string) => string; onError: (key: string | null) => void;
}) {
  const t = useChatTr();
  const { i18n } = useTranslation();
  const fmt = useFmtNum();
  const sep = i18n.language === 'ar' ? '، ' : ', ';
  const members = group.members.map(nameOf).join(sep);
  return (
    <header className="mc-wa-head" data-group="true">
      <GroupAvatar ids={group.members.slice(0, 3)} size={36} />
      <div className="mc-wa-head-text">
        <div className="mc-wa-head-name"><bdi dir={messageDir(group.name) ?? 'auto'}>{group.name}</bdi></div>
        <div className="mc-wa-head-status" data-typing={typing.length ? 'true' : undefined}>
          {typing.length
            ? <span>{t('chat.group.typing', { names: typing.map(nameOf).join(sep) })}</span>
            : <>
                <span>{fmt(t('chat.group.count', { count: group.members.length }))}</span>
                <span aria-hidden>·</span>
                <span className="mc-wa-head-members" dir="auto">{members}</span>
              </>}
        </div>
      </div>
      <GroupMenu group={group} nameOf={nameOf} onError={onError} />
    </header>
  );
}

/**
 * The header's menu: add a member (a live agent not in it), remove one (main refuses to leave fewer than two live
 * members: its error shows), rename (up to GROUP_NAME_MAX characters), delete after one confirm
 * («تمسح الجروب؟ رسايل كل عضو في الشات بتاعه هتفضل»): the group and its log go, the members' own chats keep everything.
 */
function GroupMenu({ group, nameOf, onError }: { group: ChatGroup; nameOf: (id: string) => string; onError: (key: string | null) => void }) {
  const t = useChatTr();
  const fmt = useFmtNum();
  const rtl = useRtl();
  const agents = useStore((s) => s.agents);
  const openOverlay = useStore((s) => s.openOverlay);
  const navigate = useStore((s) => s.navigate);
  const [mode, setMode] = useState<MenuMode>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(group.name);
  const box = useRef<HTMLDivElement | null>(null);

  // A press outside, or Esc, closes it.
  useEffect(() => {
    if (!mode) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setMode(null); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [mode]);
  useEffect(() => { if (!mode) setError(null); }, [mode]);

  const run = async (call: () => Promise<GroupResult>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await call();
      if (!r) setError('chat.group.failed');
      else if ('error' in r) setError(r.error);
      else { setMode(null); refreshChatGroups(); }
    } catch {
      setError('chat.group.err.save');
    } finally {
      setBusy(false);
    }
  };
  const remove = () => {
    setMode(null);
    openOverlay('confirm', {
      message: t('chat.group.deleteConfirm'),
      confirmLabel: t('chat.group.delete'),
      danger: true,
      onConfirm: () => {
        Promise.resolve(window.cth.groupDelete(group.id)).then((ok) => {
          if (!ok) { onError('chat.group.failed'); return; }
          refreshChatGroups();
          navigate({ view: 'chat' });
        }, () => onError('chat.group.failed'));
      }
    });
  };

  const outside = agents.filter((a) => !a.archived && !group.members.includes(a.id));
  const pickRow = (id: string, onPick: () => void) => (
    <li key={id}>
      <button type="button" className="mc-wa-menu-item" disabled={busy} onClick={onPick}>
        <Face id={id} size={20} />
        <bdi>{nameOf(id)}</bdi>
      </button>
    </li>
  );

  return (
    <div className="mc-wa-menu-wrap" ref={box} onKeyDown={(e) => { if (e.key === 'Escape' && mode) { e.stopPropagation(); setMode(null); } }}>
      <button
        type="button"
        className="mc-wa-head-btn"
        aria-haspopup="menu"
        aria-expanded={mode !== null}
        aria-label={t('chat.group.menu')}
        title={t('chat.group.menu')}
        onClick={() => setMode((m) => (m ? null : 'menu'))}
      >
        ⋯
      </button>
      {mode && (
        <div className="mc-wa-menu" role={mode === 'menu' ? 'menu' : 'dialog'}>
          {mode === 'menu' && (
            <>
              <button type="button" role="menuitem" className="mc-wa-menu-item" disabled={!outside.length} onClick={() => setMode('add')}>{t('chat.group.addMember')}</button>
              <button type="button" role="menuitem" className="mc-wa-menu-item" onClick={() => setMode('remove')}>{t('chat.group.removeMember')}</button>
              <button type="button" role="menuitem" className="mc-wa-menu-item" onClick={() => { setName(group.name); setMode('rename'); }}>{t('chat.group.rename')}</button>
              <button type="button" role="menuitem" className="mc-wa-menu-item" data-danger="true" onClick={remove}>{t('chat.group.delete')}</button>
            </>
          )}
          {mode === 'add' && (
            <ul className="mc-wa-pick-list" role="list" aria-label={t('chat.group.addMember')}>
              {outside.map((a) => pickRow(a.id, () => { void run(() => window.cth.groupAddMember(group.id, a.id)); }))}
            </ul>
          )}
          {mode === 'remove' && (
            <ul className="mc-wa-pick-list" role="list" aria-label={t('chat.group.removeMember')}>
              {group.members.map((id) => pickRow(id, () => { void run(() => window.cth.groupRemoveMember(group.id, id)); }))}
            </ul>
          )}
          {mode === 'rename' && (
            <div className="mc-wa-rec-note">
              <input
                className="mc-wa-note-box"
                value={name}
                maxLength={GROUP_NAME_MAX}
                dir={rtl ? 'auto' : undefined}
                aria-label={t('chat.group.nameLabel')}
                autoFocus
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isComposingKey(e)) { e.preventDefault(); void run(() => window.cth.groupRename(group.id, name)); }
                }}
              />
              <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={busy || !name.trim()} onClick={() => { void run(() => window.cth.groupRename(group.id, name)); }}>
                {t('common.save')}
              </button>
            </div>
          )}
          {error && <div className="mc-wa-sheet-error" role="alert">{fmt(t(error))}</div>}
        </div>
      )}
    </div>
  );
}
