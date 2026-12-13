import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatEntry } from '@shared/chatLog';
import type { ChatGroup } from '@shared/chatGroups';
import { isOpen, seriesIdOf, type MeetingSummary } from '@shared/meeting';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import { useStore } from '@/store/store';
import { useRtl } from '@/i18n/useDirection';
import { useFmtNum } from '@/design/digits';
import { SpritePortrait } from '@/components/SpritePortrait';
import { messageDir } from '@/markdown/contentDir';
import { statusColor, type HeaderStatus } from '@/components/chatStatus';
import { statusWord } from './chatViewModel';
import { entryPreview, groupStatusText, useChatTr, whenText, type NameOf } from './chatText';
import { archivedGroups, contactSlots, groupAvatarIds, seriesHeads } from './meetingViewModel';
import { placeChatGroups } from './groupViewModel';
import { GroupAvatar } from './GroupAvatar';
import { NewGroupSheet } from './NewGroupSheet';

/** One contact: an agent seat and what its conversation last said. */
export interface ContactRow {
  id: string;
  name: string;
  character: OfficeCharacterName;
  isGod: boolean;
  status: HeaderStatus;
  latest: ChatEntry | null;
  /** The newest entry's time, 0 with none (orderContacts' key). */
  lastAt: number;
  unread: number;
  /** A turn is open: the employee is "typing". */
  typing: boolean;
}

/** One general chat group: its newest line, unread replies and the members typing in it. */
export interface ChatGroupRow {
  group: ChatGroup;
  /** The newest send or reply, else when it was made (the contacts' order). */
  lastAt: number;
  latest: { at: number; text: string; agentId?: string } | null;
  unread: number;
  /** Members whose open turn the group opened (or steered). */
  typing: string[];
}

interface ContactListProps {
  rows: readonly ContactRow[];
  /**
   * The opinion meetings, one per meeting (contactSlots places their groups: the open ones under the manager, the
   * ended ones by time). A group holds a series of meetings: one row each, its newest meeting (seriesHeads).
   */
  groups: readonly MeetingSummary[];
  query: string;
  onQuery: (q: string) => void;
  selected?: string;
  onPick: (agentId: string) => void;
  selectedGroup?: string;
  onPickGroup: (meetingId: string) => void;
  /** The general chat groups, placed among the contacts by their latest time. */
  chatGroups: readonly ChatGroupRow[];
  selectedChatGroup?: string;
  onPickChatGroup: (groupId: string) => void;
}

/** A sender as a message names it (an id or a name) → the agent's name. */
export function useNameOf(): NameOf {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  return useCallback<NameOf>((from) => {
    const f = from.trim();
    const a = agents.find((x) => x.id === f || x.name === f);
    // The owner's own mail (a meeting's ask from the app): «أنت بعتلي: …».
    if (!a && f === 'human') return t('chat.you');
    // The office gateway (2026-12-11): a request from a Claude Code session outside the office.
    if (!a && f === 'gateway') return t('chat.claudeCode');
    return a?.name ?? f;
  }, [agents, t]);
}

/** The contacts column: «جروب جديد» and a name search on top, then the manager, the open meeting's group, and the
 *  other agents with the ended meetings and the chat groups among them by time. The search matches an agent's name,
 *  a meeting's question or a chat group's name. Archived meeting groups leave the list: the last row «المؤرشفة (N)»
 *  opens them; a search finds them too, each marked «مؤرشف». A series of meetings is one group: its newest meeting's
 *  row, found by any of its questions, active while any of its meetings is open in the conversation. */
export function ContactList({
  rows, groups, query, onQuery, selected, onPick, selectedGroup, onPickGroup, chatGroups, selectedChatGroup, onPickChatGroup
}: ContactListProps) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const nameOf = useNameOf();
  const [making, setMaking] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => (q ? rows.filter((r) => r.name.toLowerCase().includes(q)) : rows), [rows, q]);
  const heads = useMemo(() => seriesHeads(groups), [groups]);
  const shownGroups = useMemo(() => {
    if (!q) return heads;
    const found = new Set(groups.filter((g) => g.question.toLowerCase().includes(q)).map(seriesIdOf));
    return heads.filter((h) => found.has(seriesIdOf(h)));
  }, [groups, heads, q]);
  // The conversation may show any meeting of a series: its group's row is the one marked.
  const selectedSeries = useMemo(() => {
    const g = selectedGroup ? groups.find((x) => x.id === selectedGroup) : undefined;
    return g ? seriesIdOf(g) : selectedGroup;
  }, [groups, selectedGroup]);
  const pinned = shown.filter((r) => r.isGod);
  const meetingSlots = useMemo(() => contactSlots(shown.filter((r) => !r.isGod), shownGroups), [shown, shownGroups]);
  const shownChats = useMemo(() => (q ? chatGroups.filter((g) => g.group.name.toLowerCase().includes(q)) : chatGroups), [chatGroups, q]);
  const slots = useMemo(
    () => placeChatGroups(meetingSlots, shownChats, (s) => s.kind === 'group' && isOpen(s.group)),
    [meetingSlots, shownChats]
  );
  // contactSlots leaves the archived groups out; they show under «المؤرشفة (N)», or among a search's results.
  const archived = useMemo(() => archivedGroups(heads), [heads]);
  // The group open in the conversation is archived (the owner just archived it, or opened it from a search): the
  // section opens, so its row stays in sight and marked; again for each other archived group opened. The owner may
  // fold it again.
  const selectedArchived = useMemo(() => archived.some((g) => seriesIdOf(g) === selectedSeries), [archived, selectedSeries]);
  const archivedSelected = selectedArchived ? selectedSeries : undefined;
  useEffect(() => { if (archivedSelected) setShowArchived(true); }, [archivedSelected]);
  const archivedShown = useMemo(
    () => (q ? archivedGroups(shownGroups) : showArchived ? archived : []),
    [q, shownGroups, showArchived, archived]
  );
  const agentItem = (r: ContactRow) => (
    <li key={r.id}>
      <ContactItem row={r} active={r.id === selected} onPick={onPick} nameOf={nameOf} />
    </li>
  );
  return (
    <aside className="mc-wa-contacts" aria-label={t('mission.rail.views.chat')}>
      <div className="mc-wa-contacts-top">
        <button type="button" className="mc-wa-chip-btn" aria-expanded={making} onClick={() => setMaking((v) => !v)}>
          + {t('chat.group.new')}
        </button>
      </div>
      {making && (
        <NewGroupSheet
          onClose={() => setMaking(false)}
          onMade={(id) => { setMaking(false); onPickChatGroup(id); }}
        />
      )}
      <div className="mc-wa-search">
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={t('chat.view.search')}
          aria-label={t('chat.view.search')}
          spellCheck={false}
        />
      </div>
      <ul className="mc-wa-contact-list" role="list">
        {pinned.map(agentItem)}
        {slots.map((slot) => (slot.kind === 'agent' ? agentItem(slot.row) : slot.kind === 'chat' ? (
          <li key={slot.row.group.id}>
            <ChatGroupItem row={slot.row} active={slot.row.group.id === selectedChatGroup} onPick={onPickChatGroup} />
          </li>
        ) : (
          <li key={slot.group.id}>
            <GroupItem group={slot.group} active={seriesIdOf(slot.group) === selectedSeries} onPick={onPickGroup} />
          </li>
        )))}
        {!q && archived.length > 0 && (
          <li>
            <button
              type="button"
              className="mc-wa-archived-row"
              aria-expanded={showArchived}
              onClick={() => setShowArchived((v) => !v)}
            >
              {t('chat.group.archivedRow', { n: fmt(archived.length) })}
            </button>
          </li>
        )}
        {archivedShown.map((g) => (
          <li key={g.id}>
            <GroupItem group={g} active={seriesIdOf(g) === selectedSeries} onPick={onPickGroup} archived />
          </li>
        ))}
      </ul>
    </aside>
  );
}

const ContactItem = memo(function ContactItem({ row, active, onPick, nameOf }: { row: ContactRow; active: boolean; onPick: (id: string) => void; nameOf: NameOf }) {
  const t = useChatTr();
  const { i18n } = useTranslation();
  const fmt = useFmtNum();
  const rtl = useRtl();
  const preview = row.typing ? t('chat.status.typing') : row.latest ? entryPreview(row.latest, t, nameOf) : '';
  const when = row.latest ? fmt(whenText(row.latest.at, Date.now(), t, i18n.language)) : '';
  return (
    <button
      type="button"
      className="mc-wa-contact"
      data-active={active ? 'true' : undefined}
      aria-current={active ? 'true' : undefined}
      onClick={() => onPick(row.id)}
    >
      <span className="mc-wa-avatar" aria-hidden>
        <SpritePortrait character={row.character} size={40} />
      </span>
      <span className="mc-wa-contact-body">
        <span className="mc-wa-contact-top">
          <span className="mc-wa-contact-name" dir={rtl ? 'auto' : undefined}>{row.name}</span>
          {row.isGod && <span className="mc-wa-tag">{t('chat.view.manager')}</span>}
          <span className="mc-wa-contact-when" data-unread={row.unread > 0 ? 'true' : undefined}>{when}</span>
        </span>
        <span className="mc-wa-contact-bottom">
          <span className="mc-wa-contact-preview" dir="auto" data-typing={row.typing ? 'true' : undefined}>{preview}</span>
          {row.unread > 0 && <span className="mc-wa-unread"><bdi>{fmt(row.unread)}</bdi></span>}
        </span>
        <span className="mc-wa-contact-status">
          <span className="mc-wa-status-dot" aria-hidden style={{ background: statusColor(row.status) }} />
          {t(statusWord(row.status))}
        </span>
      </span>
    </button>
  );
});

/** One meeting group: the stacked faces, the question as its name (with «مؤرشف» when `archived`), the latest time,
 *  the status word, the unread count and who sits in it. */
const GroupItem = memo(function GroupItem({ group, active, onPick, archived }: {
  group: MeetingSummary; active: boolean; onPick: (id: string) => void; archived?: boolean;
}) {
  const t = useChatTr();
  const { i18n } = useTranslation();
  const fmt = useFmtNum();
  const when = group.latestAt ? fmt(whenText(group.latestAt, Date.now(), t, i18n.language)) : '';
  const members = group.members.map((m) => m.name).join(i18n.language === 'ar' ? '، ' : ', ');
  return (
    <button
      type="button"
      className="mc-wa-contact"
      data-group="true"
      data-active={active ? 'true' : undefined}
      aria-current={active ? 'true' : undefined}
      onClick={() => onPick(group.id)}
    >
      <GroupAvatar ids={groupAvatarIds(group)} />
      <span className="mc-wa-contact-body">
        <span className="mc-wa-contact-top">
          <span className="mc-wa-contact-name" dir={messageDir(group.question) ?? 'auto'}>{group.question}</span>
          {archived && <span className="mc-wa-tag" data-archived="true">{t('chat.group.archivedTag')}</span>}
          <span className="mc-wa-contact-when" data-unread={group.unread > 0 ? 'true' : undefined}>{when}</span>
        </span>
        <span className="mc-wa-contact-bottom">
          <span className="mc-wa-contact-preview">{fmt(groupStatusText(group, t))}</span>
          {group.unread > 0 && <span className="mc-wa-unread"><bdi>{fmt(group.unread)}</bdi></span>}
        </span>
        <span className="mc-wa-contact-status"><span className="mc-wa-contact-members" dir="auto">{members}</span></span>
      </span>
    </button>
  );
});

/**
 * One general chat group: the stacked faces, its name, the newest line («منى: …» for a member's reply), its time and
 * unread replies, and under them «بيكتب: منى، كريم» while members' turns the group opened run, else how many are in it.
 */
const ChatGroupItem = memo(function ChatGroupItem({ row, active, onPick }: { row: ChatGroupRow; active: boolean; onPick: (id: string) => void }) {
  const t = useChatTr();
  const { i18n } = useTranslation();
  const fmt = useFmtNum();
  const nameOf = useNameOf();
  const sep = i18n.language === 'ar' ? '، ' : ', ';
  const when = row.latest ? fmt(whenText(row.latest.at, Date.now(), t, i18n.language)) : '';
  const line = row.latest ? row.latest.text.split('\n').map((l) => l.trim()).find(Boolean) ?? '' : '';
  const preview = row.latest?.agentId ? `${nameOf(row.latest.agentId)}: ${line}` : line;
  const typing = row.typing.length > 0;
  return (
    <button
      type="button"
      className="mc-wa-contact"
      data-group="true"
      data-active={active ? 'true' : undefined}
      aria-current={active ? 'true' : undefined}
      onClick={() => onPick(row.group.id)}
    >
      <GroupAvatar ids={row.group.members.slice(0, 3)} />
      <span className="mc-wa-contact-body">
        <span className="mc-wa-contact-top">
          <span className="mc-wa-contact-name" dir={messageDir(row.group.name) ?? 'auto'}>{row.group.name}</span>
          <span className="mc-wa-contact-when" data-unread={row.unread > 0 ? 'true' : undefined}>{when}</span>
        </span>
        <span className="mc-wa-contact-bottom">
          <span className="mc-wa-contact-preview" dir="auto">{preview}</span>
          {row.unread > 0 && <span className="mc-wa-unread"><bdi>{fmt(row.unread)}</bdi></span>}
        </span>
        <span className="mc-wa-contact-status" data-typing={typing ? 'true' : undefined}>
          <span className="mc-wa-contact-members" dir="auto">
            {typing
              ? t('chat.group.typing', { names: row.typing.map(nameOf).join(sep) })
              : fmt(t('chat.group.count', { count: row.group.members.length }))}
          </span>
        </span>
      </span>
    </button>
  );
});
