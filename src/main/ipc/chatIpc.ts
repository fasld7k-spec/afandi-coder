/**
 * IPC for the chat view: each agent seat's conversation (chatLogStore.ts), what
 * the recorder knows of its open turn (chatRecorder.ts), and a turn's details
 * read back from its transcript (historyService.ts). The renderer names an
 * agent, never a path; every argument is checked here.
 */
import { ipcMain } from 'electron';
import { safeAgentId } from '../chatLogStore';
import { GROUP_ID_RE, unreadCount, type ChatEntry, type TurnLocator } from '../../shared/chatLog';
import type { HistoryItem } from '../../shared/history';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type ChatIpcDeps = Pick<MainContext, 'chatLog' | 'chatRecorder' | 'hive' | 'historyService' | 'personSteer'>;

/** Transcript items a turn's details read, at most (HISTORY_PAGE_MAX). */
const DETAILS_LIMIT = 400;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
/** An optional group id: absent, or well formed. `false` for anything else. */
function groupOf(v: unknown): string | undefined | false {
  if (v === undefined || v === null) return undefined;
  return typeof v === 'string' && GROUP_ID_RE.test(v) ? v : false;
}

function locatorOf(v: unknown): TurnLocator | null {
  const l = (v ?? {}) as Record<string, unknown>;
  if (typeof l.fileId !== 'string' || !l.fileId || !finite(l.start) || !finite(l.end) || l.start < 0 || l.end < l.start) return null;
  return { fileId: l.fileId, start: l.start, end: l.end };
}

export function registerChatIpc(deps: ChatIpcDeps): void {
  /** Every agent not archived by a person, with its newest entry, unread count, open turn and that turn's first output. */
  ipcMain.handle('chat:contacts', () => {
    const agents = deps.hive.registry().agents;
    return Object.keys(agents)
      .filter((id) => !agents[id]?.archived && safeAgentId(id))
      .map((agentId) => ({
        agentId,
        latest: deps.chatLog.latest(agentId),
        unread: unreadCount(deps.chatLog.page(agentId).entries, deps.chatLog.lastRead(agentId)),
        turnOpenAt: deps.chatRecorder.turnOpenAt(agentId),
        firstOutputAt: deps.chatRecorder.firstOutputAt(agentId)
      }));
  });
  /** A page of a seat's conversation; `transcript`: the agent's transcript file is found (details can open). */
  ipcMain.handle('chat:list', (_evt, agentId: unknown, before: unknown): { entries: ChatEntry[]; atStart: boolean; transcript: boolean } => {
    if (!safeAgentId(agentId) || (before !== undefined && !finite(before))) return { entries: [], atStart: true, transcript: false };
    const page = deps.chatLog.page(agentId, { before });
    return { ...page, transcript: 'file' in deps.historyService.resolve(agentId) };
  });
  /** A turn's transcript items, while its file is the agent's current one. */
  ipcMain.handle('chat:details', (_evt, agentId: unknown, locator: unknown):
    { ok: true; items: HistoryItem[] } | { ok: false; reason: 'gone' | 'unavailable' } => {
    const where = locatorOf(locator);
    if (!safeAgentId(agentId) || !where) return { ok: false, reason: 'unavailable' };
    const page = deps.historyService.page({ agentId, after: where.start, limit: DETAILS_LIMIT });
    if (!page.ok) return { ok: false, reason: 'unavailable' };
    // Another session's file, or this one cut short since: the turn is no longer there.
    if (page.fileId !== where.fileId || page.reset) return { ok: false, reason: 'gone' };
    return { ok: true, items: page.items.filter((i) => i.offset < where.end) };
  });
  ipcMain.handle('chat:markRead', (_evt, agentId: unknown, at: unknown): void => {
    if (!safeAgentId(agentId) || !finite(at)) return;
    deps.chatLog.markRead(agentId, at);
  });
  /** The person sent a message from the chat: their bubble goes in now. */
  ipcMain.handle('chat:noteSend', (_evt, agentId: unknown, send: unknown): void => {
    const s = (send ?? {}) as Record<string, unknown>;
    const groupId = groupOf(s.groupId);
    if (!safeAgentId(agentId) || typeof s.id !== 'string' || !s.id || typeof s.text !== 'string' || !finite(s.at) || groupId === false) return;
    deps.chatRecorder.noteSend(agentId, { id: s.id, text: s.text, at: s.at, ...(groupId ? { groupId } : {}) });
  });
  /** A person's queued message to a busy agent: main steers it into the running turn ('steered', the queue holds it
   *  until `chat:steerSettled`) or leaves it to the queue ('not-now'). See main/personSteer.ts. */
  ipcMain.handle('chat:steer', (_evt, agentId: unknown, sendId: unknown, text: unknown, groupId: unknown): 'steered' | 'not-now' => {
    const group = groupOf(groupId);
    if (!safeAgentId(agentId) || typeof sendId !== 'string' || !sendId || typeof text !== 'string' || group === false) return 'not-now';
    return deps.personSteer.offer(agentId, sendId, text, group);
  });
  /** The person edits or crosses out a held row: true, main took it back (or never held it) and the queue goes on;
   *  false, a hook already took it and it lands, so the row stays held. */
  ipcMain.handle('chat:unsteer', (_evt, agentId: unknown, sendId: unknown): boolean => {
    if (!safeAgentId(agentId) || typeof sendId !== 'string' || !sendId) return false;
    return deps.personSteer.unsteer(agentId, sendId);
  });
}
