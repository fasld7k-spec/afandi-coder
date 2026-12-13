import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ChatGroup, GroupSend } from '../../shared/chatGroups';
import type { ChatEntry } from '../../shared/chatLog';

/** General chat groups (main/ipc/chatGroupIpc.ts). Part of `window.cth` (see ../index.ts). Errors are i18n keys. */
export const chatGroupsApi = {
  /** Every group, in the order made; members only those live in the registry. */
  groupList: (): Promise<ChatGroup[]> => ipcRenderer.invoke('group:list'),
  /** A new group: a name (1..60 characters) and at least two live members. */
  groupCreate: (name: string, members: string[]): Promise<ChatGroup | { error: string }> =>
    ipcRenderer.invoke('group:create', name, members),
  /** null: no such group. */
  groupRename: (id: string, name: string): Promise<ChatGroup | { error: string } | null> =>
    ipcRenderer.invoke('group:rename', id, name),
  /** null: no such group, or the agent is not live. */
  groupAddMember: (id: string, agentId: string): Promise<ChatGroup | { error: string } | null> =>
    ipcRenderer.invoke('group:addMember', id, agentId),
  /** null: no such group or member; an error when fewer than two live members would be left. */
  groupRemoveMember: (id: string, agentId: string): Promise<ChatGroup | { error: string } | null> =>
    ipcRenderer.invoke('group:removeMember', id, agentId),
  /** The group and its log go; members' own conversations keep everything. */
  groupDelete: (id: string): Promise<boolean> => ipcRenderer.invoke('group:delete', id),
  /** The owner's messages to the group, oldest first. */
  groupSends: (id: string): Promise<GroupSend[]> => ipcRenderer.invoke('group:sends', id),
  /** Every reply the group has, oldest first, from the members' whole chat logs (not only their newest pages). */
  groupReplies: (id: string): Promise<Array<{ agentId: string; entry: ChatEntry }>> => ipcRenderer.invoke('group:replies', id),
  /** A group message was queued to each live member: its text once and the queued send id per member. */
  groupRecordSend: (id: string, send: GroupSend): Promise<boolean> => ipcRenderer.invoke('group:recordSend', id, send),
  /** The owner read the group up to `at`. */
  groupMarkRead: (id: string, at: number): Promise<void> => ipcRenderer.invoke('group:markRead', id, at),
  /** A group changed (made, renamed, members, deleted, a message sent, read). */
  onGroupChanged: (cb: (id: string) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, id: string) => cb(id);
    ipcRenderer.on('group:changed', listener);
    return () => ipcRenderer.removeListener('group:changed', listener);
  }
};
