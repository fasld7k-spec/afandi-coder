import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ChatEntry, TurnLocator } from '../../shared/chatLog';
import type { HistoryItem } from '../../shared/history';

/** The chat view: each agent seat's conversation (main/ipc/chatIpc.ts). Part of `window.cth` (see ../index.ts). */
export const chatApi = {
  /** Every agent not archived by a person: its newest entry, unread count, the start of its open turn and when that
   *  turn's first output (a tool run) came. */
  chatContacts: (): Promise<Array<{ agentId: string; latest: ChatEntry | null; unread: number; turnOpenAt: number | null; firstOutputAt: number | null }>> =>
    ipcRenderer.invoke('chat:contacts'),
  /** A page of a seat's conversation, oldest first: the newest, or with `before` (an entry's `at`) older ones.
   *  `transcript`: the agent's transcript file is found, so a turn's details can open. */
  chatList: (agentId: string, before?: number): Promise<{ entries: ChatEntry[]; atStart: boolean; transcript: boolean }> =>
    ipcRenderer.invoke('chat:list', agentId, before),
  /** A turn's transcript items; `gone` once its file is not the agent's current one. */
  chatDetails: (agentId: string, locator: TurnLocator): Promise<{ ok: true; items: HistoryItem[] } | { ok: false; reason: 'gone' | 'unavailable' }> =>
    ipcRenderer.invoke('chat:details', agentId, locator),
  /** The owner read a seat's conversation up to `at`. */
  chatMarkRead: (agentId: string, at: number): Promise<void> => ipcRenderer.invoke('chat:markRead', agentId, at),
  /** The owner sent a message from the chat: their bubble goes in now. */
  chatNoteSend: (agentId: string, send: { id: string; text: string; at: number; groupId?: string }): Promise<void> =>
    ipcRenderer.invoke('chat:noteSend', agentId, send),
  /** A person's queued message to a busy agent: 'steered' (main holds it for the agent's next tool call; the queue
   *  must not type it until onChatSteerSettled) or 'not-now' (the queue types it as usual). */
  chatSteer: (agentId: string, sendId: string, text: string, groupId?: string): Promise<'steered' | 'not-now'> =>
    ipcRenderer.invoke('chat:steer', agentId, sendId, text, groupId),
  /** The person edits or crosses out a held row: true, main took the steer back and the queue may go on; false, a
   *  hook already took it (it lands), so the row stays held. */
  chatUnsteer: (agentId: string, sendId: string): Promise<boolean> => ipcRenderer.invoke('chat:unsteer', agentId, sendId),
  /** A steered send is done: `landed` (the agent has it) or `withdrawn` (the turn ended first: the queue types it). */
  onChatSteerSettled: (cb: (e: { agentId: string; sendId: string; outcome: 'landed' | 'withdrawn' }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, e: { agentId: string; sendId: string; outcome: 'landed' | 'withdrawn' }) => cb(e);
    ipcRenderer.on('chat:steerSettled', listener);
    return () => ipcRenderer.removeListener('chat:steerSettled', listener);
  },
  /** A seat's conversation changed (an entry was added). */
  onChatChanged: (cb: (agentId: string) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, agentId: string) => cb(agentId);
    ipcRenderer.on('chat:changed', listener);
    return () => ipcRenderer.removeListener('chat:changed', listener);
  }
};
