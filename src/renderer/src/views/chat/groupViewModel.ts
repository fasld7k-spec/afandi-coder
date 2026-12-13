/**
 * General chat groups, the view's pure decisions (spec 2026-12-10-chat-channel, section 4): the one tick of a group
 * message, which entries answer which send, the digest a member gets with the next message, unread, who is typing
 * in the group, the contact row's latest line, and where the groups sit among the contacts.
 * No React, no store, no window; test/chat-groups-ui.test.cjs pins them.
 */
import type { ChatEntry } from '@shared/chatLog';
import { groupPrompt, type GroupSend } from '@shared/chatGroups';
import { splitChoices } from '@shared/chatChoices';
import type { Tick } from './chatViewModel';

/** Least advanced first. `dropped` (taken back) and `none` are left out of a group's tick. */
const TICK_ORDER: readonly Tick[] = ['failed', 'clock', 'one', 'two', 'blue'];
/** These reached the member's session. */
const REACHED: ReadonlySet<Tick> = new Set<Tick>(['one', 'two', 'blue']);

/**
 * A group message's one tick: the least advanced of the members' ticks (`failed` < `clock` < `one` < `two` <
 * `blue`), how many of them reached the member (`one` and on), and of how many sent (taken back ones not counted).
 * Every one taken back: `dropped`, 0 of 0.
 */
export function groupTick(ticks: Tick[]): { tick: Tick; reached: number; of: number } {
  const counted = ticks.filter((t) => TICK_ORDER.includes(t));
  if (!counted.length) return { tick: ticks.includes('dropped') ? 'dropped' : 'none', reached: 0, of: 0 };
  let low = TICK_ORDER.length - 1;
  for (const t of counted) low = Math.min(low, TICK_ORDER.indexOf(t));
  return { tick: TICK_ORDER[low], reached: counted.filter((t) => REACHED.has(t)).length, of: counted.length };
}

export type GroupReply = { agentId: string; entry: ChatEntry };

/** The queued send id an entry answers: `groupSendId` on a finish or mail, `sendId` on a steered reply. */
export function answers(entry: ChatEntry, sendId: string): boolean {
  if (entry.kind === 'finish' || entry.kind === 'mail') return entry.groupSendId === sendId;
  if (entry.kind === 'reply') return entry.sendId === sendId;
  return false;
}

/**
 * A reply's words as the digest carries them: the full text, else the short words. A choices block at its end is
 * the owner's buttons, not words for the other members: it is left out (the sealed check found it in the digest).
 */
export function replyText(entry: ChatEntry): string {
  if (entry.kind === 'finish') return splitChoices(entry.text ?? entry.words).body.trim();
  if (entry.kind === 'reply' || entry.kind === 'mail') return splitChoices(entry.text).body.trim();
  return '';
}

/** A tapped choice recorded in the group («↩ <member>: <label>»): one member, the arrow first. Not a group message. */
export function isChoiceLine(send: GroupSend): boolean {
  return Object.keys(send.sends).length === 1 && send.text.startsWith('↩');
}

/** The owner's last group message (a tapped choice is not one), or undefined. */
export function previousGroupSend(sends: readonly GroupSend[]): GroupSend | undefined {
  for (let i = sends.length - 1; i >= 0; i--) if (!isChoiceLine(sends[i])) return sends[i];
  return undefined;
}

/**
 * What `member` gets with the next message: per OTHER member the previous message went to, his replies to it
 * (joined, oldest first), or null when he has not answered. A reply with no words (only tools) says so in English,
 * as the rest of the prompt.
 */
export function digestFor(
  prev: GroupSend | undefined, replies: readonly GroupReply[], member: string, nameOf: (id: string) => string
): Array<{ name: string; reply: string | null }> {
  if (!prev) return [];
  const out: Array<{ name: string; reply: string | null }> = [];
  for (const [id, sendId] of Object.entries(prev.sends)) {
    if (id === member) continue;
    const mine = replies.filter((r) => r.agentId === id && answers(r.entry, sendId));
    out.push({ name: nameOf(id), reply: mine.length ? mine.map((r) => replyText(r.entry) || '(no words, only work)').join('\n') : null });
  }
  return out;
}

/**
 * The names the prompts use for the live members, by id: each member's name, and when two share one, each of them
 * with its id after it («Mona (a1)»), so no member is mistaken for another (groupPrompt drops `to`'s name from the
 * others and the digest).
 */
export function promptNames(live: ReadonlyArray<{ id: string; name: string }>): Map<string, string> {
  const count = new Map<string, number>();
  for (const a of live) count.set(a.name, (count.get(a.name) ?? 0) + 1);
  return new Map(live.map((a) => [a.id, (count.get(a.name) ?? 0) > 1 ? `${a.name} (${a.id})` : a.name]));
}

/**
 * One live member's prompt for a group message (shared groupPrompt): the others are every OTHER live member by id,
 * the digest the others' replies to the previous group message, names from promptNames (`nameOf` for one who left).
 */
export function memberPrompt(o: {
  groupName: string; live: ReadonlyArray<{ id: string; name: string }>; member: string; prev: GroupSend | undefined;
  replies: readonly GroupReply[]; text: string; mailFallback: boolean; nameOf: (id: string) => string;
}): string {
  const names = promptNames(o.live);
  const name = (id: string) => names.get(id) ?? o.nameOf(id);
  return groupPrompt({
    name: o.groupName,
    to: name(o.member),
    others: o.live.filter((a) => a.id !== o.member).map((a) => name(a.id)),
    digest: digestFor(o.prev, o.replies, o.member, name),
    text: o.text,
    mailFallback: o.mailFallback
  });
}

/** Who a new group can be made of: every live agent, the manager included; not the prep assistant (he works for
 *  the owner's prompts, not in a team) and not the secretary (it takes requests from the manager and the owner only). */
export function groupCandidates<A extends { archived?: boolean; isAssistant?: boolean; isSecretary?: boolean }>(agents: readonly A[]): A[] {
  return agents.filter((a) => !a.archived && !a.isAssistant && !a.isSecretary);
}

/** The members' replies the owner has not read: newer than the group's `readAt`. */
export function groupUnread(replies: readonly GroupReply[], readAt: number | undefined): number {
  const after = readAt ?? 0;
  return replies.filter((r) => r.entry.at > after).length;
}

/** The group's newest line: the owner's last send, or the newest reply (with its member). null with neither. */
export function groupLatest(sends: readonly GroupSend[], replies: readonly GroupReply[]): { at: number; text: string; agentId?: string } | null {
  const s = sends.length ? sends[sends.length - 1] : undefined;
  const r = replies.length ? replies[replies.length - 1] : undefined;
  if (r && (!s || r.entry.at > s.at)) return { at: r.entry.at, text: replyText(r.entry), agentId: r.agentId };
  return s ? { at: s.at, text: s.text } : null;
}

/** The members typing in this group: at work (`working`), and the newest owner entry in their log carries it. */
export function typingMembers(
  groupId: string, members: readonly string[], logs: Readonly<Record<string, readonly ChatEntry[]>>, working: (id: string) => boolean
): string[] {
  return members.filter((m) => {
    if (!working(m)) return false;
    const log = logs[m] ?? [];
    for (let i = log.length - 1; i >= 0; i--) {
      const e = log[i];
      if (e.kind === 'owner') return e.groupId === groupId;
    }
    return false;
  });
}

/** The group conversation's timeline: the owner's sends and the members' replies by time (a send first on a tie). */
export type GroupItem = { kind: 'send'; send: GroupSend } | { kind: 'reply'; reply: GroupReply };
export function groupTimeline(sends: readonly GroupSend[], replies: readonly GroupReply[]): GroupItem[] {
  const items: Array<GroupItem & { at: number; rank: number }> = [
    ...sends.map((send) => ({ kind: 'send' as const, send, at: send.at, rank: 0 })),
    ...replies.map((reply) => ({ kind: 'reply' as const, reply, at: reply.entry.at, rank: 1 }))
  ];
  items.sort((a, b) => a.at - b.at || a.rank - b.rank);
  return items.map(({ at: _at, rank: _rank, ...item }) => item as GroupItem);
}

/**
 * The chat groups among the contact slots (after contactSlots): the open meetings stay on top (`pinned`), then
 * everything by its latest time, newest first. `rows` come newest first; a tie keeps the agent or meeting first.
 */
export function placeChatGroups<S extends { kind: string }, R extends { lastAt: number }>(
  slots: readonly S[], rows: readonly R[], pinned: (slot: S) => boolean
): Array<S | { kind: 'chat'; row: R }> {
  const timeOf = (s: S): number => {
    const x = s as unknown as { row?: { lastAt?: number }; group?: { latestAt?: number } };
    return x.row?.lastAt ?? x.group?.latestAt ?? 0;
  };
  const sorted = [...rows].sort((a, b) => b.lastAt - a.lastAt);
  const out: Array<S | { kind: 'chat'; row: R }> = [];
  let i = 0;
  while (i < slots.length && pinned(slots[i])) out.push(slots[i++]);
  let j = 0;
  while (i < slots.length || j < sorted.length) {
    if (j >= sorted.length || (i < slots.length && timeOf(slots[i]) >= sorted[j].lastAt)) out.push(slots[i++]);
    else out.push({ kind: 'chat', row: sorted[j++] });
  }
  return out;
}
