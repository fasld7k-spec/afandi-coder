import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { orderContacts } from '@shared/chatLog';
import { agentHeaderStatus } from '@/components/chatStatus';
import { useChatContacts } from './chatContacts';
import { isTyping } from './chatViewModel';
import { ContactList, type ChatGroupRow, type ContactRow } from './ContactList';
import { Conversation } from './Conversation';
import { GroupConversation } from './GroupConversation';
import { GroupChat } from './GroupChat';
import { useMeetings } from './meetings';
import { orderGroups } from './meetingViewModel';
import { groupLogs, groupRepliesOf, useChatGroups } from './chatGroups';
import { groupLatest, groupUnread, typingMembers } from './groupViewModel';
import './chat.css';

/**
 * «الشات» (spec 2026-12-09-whatsapp-chat): every agent as a contact, and each
 * one's working day as short employee-to-boss messages. The contacts column
 * on the inline-start side (the manager pinned on top, then the newest
 * conversation), the open conversation beside it. Which conversation is open
 * lives in the nav (`{ view: 'chat', agentId }`), so Back returns to the last
 * one and other places can open a given agent's chat. An opinion meeting is a
 * group among the contacts; its conversation opens on `{ view: 'chat', meetingId }`.
 * A general chat group (the owner's own) opens on `{ view: 'chat', groupId }`.
 */
export function ChatView(): JSX.Element {
  const { t } = useTranslation();
  const navigate = useStore((s) => s.navigate);
  const openId = useStore((s) => (s.nav.view === 'chat' ? s.nav.agentId : undefined));
  const meetingId = useStore((s) => (s.nav.view === 'chat' ? s.nav.meetingId : undefined));
  const groupId = useStore((s) => (s.nav.view === 'chat' ? s.nav.groupId : undefined));
  const agents = useStore((s) => s.agents);
  const contacts = useChatContacts();
  const meetings = useMeetings();
  const groups = useMemo(() => orderGroups(meetings), [meetings]);
  const chat = useChatGroups();
  const [query, setQuery] = useState('');

  const rows = useMemo<ContactRow[]>(() => {
    const byId = new Map(contacts.map((c) => [c.agentId, c]));
    return orderContacts(agents.filter((a) => !a.archived).map((a) => {
      const c = byId.get(a.id);
      const status = agentHeaderStatus(a);
      return {
        id: a.id,
        name: a.name,
        character: a.character,
        isGod: !!a.isGod,
        status,
        latest: c?.latest ?? null,
        lastAt: c?.latest?.at ?? 0,
        unread: c?.unread ?? 0,
        typing: isTyping(c?.turnOpenAt ?? null, status)
      };
    }));
  }, [agents, contacts]);

  // Each chat group's row: its newest line, unread replies, and who is typing in it.
  const chatRows = useMemo<ChatGroupRow[]>(() => {
    const typingIds = new Set(rows.filter((r) => r.typing).map((r) => r.id));
    return chat.groups.map((group) => {
      const logs = groupLogs(chat, group);
      const sends = chat.sends[group.id] ?? [];
      const replies = groupRepliesOf(chat, group.id);
      const latest = groupLatest(sends, replies);
      return {
        group,
        lastAt: latest?.at ?? group.createdAt,
        latest,
        unread: groupUnread(replies, group.readAt),
        typing: typingMembers(group.id, group.members, logs, (id) => typingIds.has(id))
      };
    });
  }, [chat, rows]);
  const groupName = useCallback((id: string) => chat.groups.find((g) => g.id === id)?.name, [chat.groups]);

  const open = openId && rows.some((r) => r.id === openId) ? openId : undefined;
  const openContact = open ? contacts.find((c) => c.agentId === open) : undefined;

  return (
    <div className="mc-wa" data-open={open || meetingId || groupId ? 'true' : undefined}>
      <ContactList
        rows={rows}
        groups={groups}
        query={query}
        onQuery={setQuery}
        selected={open}
        onPick={(id) => navigate({ view: 'chat', agentId: id })}
        selectedGroup={meetingId}
        onPickGroup={(id) => navigate({ view: 'chat', meetingId: id })}
        chatGroups={chatRows}
        selectedChatGroup={groupId}
        onPickChatGroup={(id) => navigate({ view: 'chat', groupId: id })}
      />
      <section className="mc-wa-main">
        {meetingId
          ? <GroupConversation key={meetingId} meetingId={meetingId} />
          : groupId
            ? <GroupChat key={groupId} groupId={groupId} />
            : open
              ? <Conversation key={open} agentId={open} turnOpenAt={openContact?.turnOpenAt ?? null} firstOutputAt={openContact?.firstOutputAt ?? null} groupName={groupName} />
              : <div className="mc-wa-pick"><p>{t('chat.view.pick')}</p></div>}
      </section>
    </div>
  );
}
