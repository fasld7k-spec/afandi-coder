/**
 * The general chat groups, shared by the chat view (the contact rows) and the
 * open group (GroupChat): the groups (window.cth.groupList), each one's sends
 * (groupSends), each one's replies (groupReplies: main reads every member's
 * whole chat log, so a reply older than a member's newest page still counts in
 * the group, its unread, its latest line and the next digest), and the newest
 * page of every member's chat log (chatList: who is typing, the ticks). Read
 * again when a group changes (group:changed: the groups, sends and replies) and
 * when a member's conversation changes (chat:changed: that member's page and the
 * replies of the groups he is in). Read only while someone listens; reads are
 * coalesced, as in meetings.ts.
 */
import { useSyncExternalStore } from 'react';
import type { ChatEntry } from '@shared/chatLog';
import type { ChatGroup, GroupSend } from '@shared/chatGroups';
import type { ChatLogPage } from './chatViewModel';
import type { GroupReply } from './groupViewModel';

export interface ChatGroupsData {
  groups: ChatGroup[];
  /** Each group's sends, oldest first, by group id. */
  sends: Record<string, GroupSend[]>;
  /** Each group's replies, oldest first, by group id (main/ipc/chatGroupIpc.ts group:replies). */
  replies: Record<string, GroupReply[]>;
  /** The newest page of each member's log (members, and anyone a send went to), by agent id. */
  logs: Record<string, ChatLogPage>;
  loaded: boolean;
}

const EMPTY: ChatGroupsData = { groups: [], sends: {}, replies: {}, logs: {}, loaded: false };
/** Changes closer together than this are read once. */
const COALESCE_MS = 150;

let data: ChatGroupsData = EMPTY;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let reading = false;
let readAgain = false;
/** The groups and their sends must be read again. */
let groupsDirty = true;
/** Members whose page must be read again. */
const dirtyLogs = new Set<string>();
/** Groups whose replies must be read again. */
const dirtyReplies = new Set<string>();

/** Everyone whose log a group reads: its members, and anyone one of its sends went to. */
function logIds(groups: readonly ChatGroup[], sends: Record<string, GroupSend[]>): Set<string> {
  const ids = new Set<string>();
  for (const g of groups) {
    for (const m of g.members) ids.add(m);
    for (const s of sends[g.id] ?? []) for (const m of Object.keys(s.sends)) ids.add(m);
  }
  return ids;
}

async function read(): Promise<void> {
  if (reading) { readAgain = true; return; }
  reading = true;
  try {
    let { groups, sends } = data;
    if (groupsDirty) {
      groupsDirty = false;
      try {
        const list = await window.cth.groupList();
        groups = Array.isArray(list) ? list : [];
        const next: Record<string, GroupSend[]> = {};
        await Promise.all(groups.map(async (g) => {
          const s = await window.cth.groupSends(g.id);
          next[g.id] = Array.isArray(s) ? s : [];
        }));
        sends = next;
        // A changed group (a send, a member in or out) may have new replies too.
        for (const g of groups) dirtyReplies.add(g.id);
      } catch (e) {
        groupsDirty = true;
        throw e;
      }
    }
    const logs: Record<string, ChatLogPage> = {};
    const wanted = logIds(groups, sends);
    // A page no group reads any more is not waited for.
    for (const id of [...dirtyLogs]) if (!wanted.has(id)) dirtyLogs.delete(id);
    await Promise.all([...wanted].map(async (id) => {
      const cached = data.logs[id];
      if (cached && !dirtyLogs.has(id)) { logs[id] = cached; return; }
      dirtyLogs.delete(id);
      try {
        logs[id] = await window.cth.chatList(id);
      } catch {
        dirtyLogs.add(id);
        if (cached) logs[id] = cached;
      }
    }));
    const replies: Record<string, GroupReply[]> = {};
    for (const id of [...dirtyReplies]) if (!groups.some((g) => g.id === id)) dirtyReplies.delete(id);
    await Promise.all(groups.map(async (g) => {
      const cached = data.replies[g.id];
      if (cached && !dirtyReplies.has(g.id)) { replies[g.id] = cached; return; }
      dirtyReplies.delete(g.id);
      try {
        const r = await window.cth.groupReplies(g.id);
        replies[g.id] = Array.isArray(r) ? r : [];
      } catch {
        dirtyReplies.add(g.id);
        if (cached) replies[g.id] = cached;
      }
    }));
    data = { groups, sends, replies, logs, loaded: true };
    for (const l of listeners) l();
  } catch { /* keep what is shown; read again below */ } finally {
    reading = false;
    if (readAgain) { readAgain = false; soon(); }
    // Something could not be read (the groups, or a member's page): try again later, waiting longer each time.
    else if (groupsDirty || dirtyLogs.size || dirtyReplies.size) { soon(retryMs); retryMs = Math.min(retryMs * 2, RETRY_MAX_MS); }
    else retryMs = RETRY_MS;
  }
}

/** A read that failed is tried again after this long, doubled each time up to RETRY_MAX_MS. */
const RETRY_MS = 1000;
const RETRY_MAX_MS = 30_000;
let retryMs = RETRY_MS;

/** Read once, after `ms` (coalesced: a read already waiting is the one). */
function soon(ms: number = COALESCE_MS): void {
  if (timer || !listeners.size) return;
  timer = setTimeout(() => { timer = null; void read(); }, ms);
}

/** Read the groups and their sends again soon (coalesced). */
export function refreshChatGroups(): void {
  groupsDirty = true;
  soon();
}

function start(): void {
  // Nothing was heard while no one listened: everything is read again.
  groupsDirty = true;
  for (const id of Object.keys(data.logs)) dirtyLogs.add(id);
  for (const id of Object.keys(data.replies)) dirtyReplies.add(id);
  const offGroup = window.cth.onGroupChanged?.(() => refreshChatGroups());
  const offChat = window.cth.onChatChanged?.((id) => {
    if (!(id in data.logs)) return;
    dirtyLogs.add(id);
    // His new entry may be a reply to any group whose log he is read for.
    for (const g of data.groups) if (logIds([g], data.sends).has(id)) dirtyReplies.add(g.id);
    soon();
  });
  unsubscribe = () => { offGroup?.(); offChat?.(); };
  void read();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(fn);
    if (listeners.size) return;
    unsubscribe?.();
    unsubscribe = null;
    if (timer) { clearTimeout(timer); timer = null; }
  };
}

const snapshot = (): ChatGroupsData => data;

/** The groups, their sends and their members' newest pages, as last read. */
export function useChatGroups(): ChatGroupsData {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const EMPTY_REPLIES: GroupReply[] = [];
/** A group's replies, oldest first, from every member's whole log (empty until read). */
export function groupRepliesOf(d: ChatGroupsData, groupId: string): GroupReply[] {
  return d.replies[groupId] ?? EMPTY_REPLIES;
}

/** The members' newest pages a group reads (who is typing, the ticks), by agent id. */
export function groupLogs(d: ChatGroupsData, group: ChatGroup): Record<string, ChatEntry[]> {
  const out: Record<string, ChatEntry[]> = {};
  for (const id of logIds([group], d.sends)) out[id] = d.logs[id]?.entries ?? [];
  return out;
}
