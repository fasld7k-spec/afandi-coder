/**
 * IPC for general chat groups (main/chatGroupStore.ts, shared/chatGroups.ts). Sending is the renderer's (the queue
 * lives there): it builds each member's prompt, queues it tagged with the group, then records the send here with the
 * queued ids. Members are checked against the live registry by the store; every argument is checked here. Each
 * change sends 'group:changed' (index.ts gives the store its emit).
 */
import { ipcMain } from 'electron';
import { safeAgentId } from '../chatLogStore';
import { CHAT_TEXT_MAX, GROUP_ID_RE, type ChatEntry } from '../../shared/chatLog';
import { groupReplies, type ChatGroup, type GroupSend } from '../../shared/chatGroups';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type ChatGroupIpcDeps = Pick<MainContext, 'chatGroups' | 'chatLog'>;

type Result = ChatGroup | { error: string } | null;

/** A send id: what the renderer's queue makes, at most this long. */
const SEND_ID_MAX = 120;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const groupId = (v: unknown): v is string => typeof v === 'string' && GROUP_ID_RE.test(v);
const sendId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= SEND_ID_MAX;

/** A group send from the renderer, or null when its shape is wrong. */
function sendOf(v: unknown): GroupSend | null {
  const s = (v ?? {}) as Record<string, unknown>;
  if (!sendId(s.id) || !finite(s.at) || typeof s.text !== 'string' || s.text.length > CHAT_TEXT_MAX) return null;
  if (!s.sends || typeof s.sends !== 'object' || Array.isArray(s.sends)) return null;
  const sends: Record<string, string> = {};
  for (const [member, id] of Object.entries(s.sends as Record<string, unknown>)) {
    if (!safeAgentId(member) || !sendId(id)) return null;
    sends[member] = id;
  }
  return { id: s.id, at: s.at, text: s.text, sends };
}

export function registerChatGroupIpc(deps: ChatGroupIpcDeps): void {
  const store = () => deps.chatGroups;
  /** Every group; members only those live in the registry. */
  ipcMain.handle('group:list', (): ChatGroup[] => store().list());
  ipcMain.handle('group:create', (_evt, name: unknown, members: unknown): ChatGroup | { error: string } => {
    if (typeof name !== 'string') return { error: 'chat.group.err.name' };
    if (!Array.isArray(members) || !members.every((m) => typeof m === 'string')) return { error: 'chat.group.err.members' };
    return store().create(name, members as string[]);
  });
  ipcMain.handle('group:rename', (_evt, id: unknown, name: unknown): Result => {
    if (!groupId(id)) return null;
    if (typeof name !== 'string') return { error: 'chat.group.err.name' };
    return store().rename(id, name);
  });
  ipcMain.handle('group:addMember', (_evt, id: unknown, agentId: unknown): Result =>
    groupId(id) && safeAgentId(agentId) ? store().addMember(id, agentId) : null);
  ipcMain.handle('group:removeMember', (_evt, id: unknown, agentId: unknown): Result =>
    groupId(id) && safeAgentId(agentId) ? store().removeMember(id, agentId) : null);
  /** The group and its log; members' own conversations keep everything. */
  ipcMain.handle('group:delete', (_evt, id: unknown): boolean => groupId(id) && store().delete(id));
  /** The owner's messages to the group, oldest first. */
  ipcMain.handle('group:sends', (_evt, id: unknown): GroupSend[] => groupId(id) ? store().sends(id) : []);
  /** Every reply the group has, oldest first: each reader's (members, and anyone a send went to) finish, reply and
   *  mail entries tagged with the group, from his whole chat log on disk, not only its newest page. */
  ipcMain.handle('group:replies', (_evt, id: unknown): Array<{ agentId: string; entry: ChatEntry }> => {
    if (!groupId(id)) return [];
    const logs: Record<string, ChatEntry[]> = {};
    for (const m of store().readers(id)) if (safeAgentId(m)) logs[m] = deps.chatLog.groupEntries(m, id);
    return groupReplies(id, logs);
  });
  /** The renderer queued a group message to each live member: its text once and the queued send id per member. */
  ipcMain.handle('group:recordSend', (_evt, id: unknown, send: unknown): boolean => {
    const s = sendOf(send);
    return groupId(id) && s !== null && store().appendSend(id, s);
  });
  /** The owner read the group up to `at`. */
  ipcMain.handle('group:markRead', (_evt, id: unknown, at: unknown): void => {
    if (groupId(id) && finite(at)) store().markRead(id, at);
  });
}
