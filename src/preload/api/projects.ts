import { ipcRenderer } from 'electron';
import type { Machine, MachineAction, MachineInput, MachineOs, MachineSnapshot } from '../../shared/machines';
import type { FullBuildState, InboxMinutes, InboxState, OrderLogEntry } from '../index';
import type { AgentBuildEntry, AgentBuildState } from '../../shared/agentBuild';

/** Projects, test machines, PRs, phone alerts, Full Build (a project's and an agent's), the order log, and the Inbox. Part of `window.cth` (see ../index.ts). */
export const projectsApi = {
  // ─── Projects, machines, PRs, alerts, Full Build, orders, Inbox ────────────
  /** Projects and their teams (<hive>/projects.json), and the meeting room (shared/projects.ts). */
  /** `color` is one of the six agent accents (sky, mint, lilac, peach, lemon, coral); `archived` only when put away. */
  projectsList: (): Promise<Array<{ id: string; name: string; goal: string; cwd?: string; members: string[]; color: string; archived?: boolean; allowPr?: boolean; machine?: string; createdAt: string; updatedAt: string }>> =>
    ipcRenderer.invoke('projects:list'),
  /** `allowPr` (shared/prFlow.ts): the owner lets the app push branches and open PRs; left out, the project keeps its own.
   *  `machine` (shared/machines.ts): where its tests, builds and renders run; '' clears it, left out it stays. */
  projectsSave: (p: { id?: string; name: string; goal?: string; cwd?: string; members: string[]; color?: string; allowPr?: boolean; machine?: string }): Promise<{ ok: boolean; error?: string; project?: { id: string; name: string } }> =>
    ipcRenderer.invoke('projects:save', p),
  projectsDelete: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('projects:delete', id),
  /** Archive (true) or bring back (false) one project; its team, folder and minutes stay. */
  projectsArchive: (id: string, archived: boolean): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('projects:archive', id, archived),
  /** `durationMs` defaults to MEETING_MS (4 min) and is kept between 1 and 30 minutes by main. */
  projectsMeeting: (id: string, agenda: string, durationMs?: number): Promise<{ ok: boolean; error?: string; meeting?: { projectId: string; name: string; members: string[]; until: number } }> =>
    ipcRenderer.invoke('projects:meeting', id, agenda, durationMs),
  /** Test machines (shared/machines.ts): This PC and SSH machines, with the last usage read of each. */
  machinesList: (): Promise<{ machines: Machine[]; localOs: MachineOs; snapshots: Record<string, MachineSnapshot> }> =>
    ipcRenderer.invoke('machines:list'),
  machinesSave: (m: MachineInput): Promise<{ ok: boolean; error?: string; machine?: Machine }> => ipcRenderer.invoke('machines:save', m),
  machinesDelete: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('machines:delete', id),
  /** Live specs and usage; `force` reads again even when the last answer is a few seconds old. */
  machinesProbe: (id: string, force?: boolean): Promise<MachineSnapshot | null> => ipcRenderer.invoke('machines:probe', id, force === true),
  /** One maintenance action (shared/machines.ts MACHINE_ACTIONS); folders come from the machine's saved lists. */
  machinesAction: (id: string, action: MachineAction, opts?: Record<string, unknown>): Promise<{ ok: boolean; error?: string; result?: Record<string, unknown> }> =>
    ipcRenderer.invoke('machines:action', id, action, opts ?? {}),
  /** Host aliases from ~/.ssh/config, to pick from when adding a machine. */
  machinesSshHosts: (): Promise<string[]> => ipcRenderer.invoke('machines:sshHosts'),
  /** The PRs the app opened for cards (shared/prFlow.ts chipOf): number, link, checks. Never merged by the app. */
  prsList: (): Promise<Array<{ number: number; url: string; card: string; author: string; state: 'open' | 'merged' | 'closed'; checks: 'none' | 'pending' | 'passing' | 'failing'; watching: boolean }>> =>
    ipcRenderer.invoke('prs:list'),
  /** A PR was opened or its state changed: read prsList again. */
  onPrsChanged: (cb: () => void): (() => void) => {
    const listener = () => cb();
    ipcRenderer.on('prs:changed', listener);
    return () => ipcRenderer.removeListener('prs:changed', listener);
  },
  /** Phone alerts (shared/phoneAlerts.ts). `get` says whether the topic and token are kept, never their values. */
  phoneAlertsGet: (): Promise<{ enabled: boolean; ntfyServer: string; hasNtfyTopic: boolean; telegramChatId: string; hasTelegramToken: boolean; kinds: Record<'needsHuman' | 'fullBuildDone' | 'blocked' | 'plansOut', boolean> }> =>
    ipcRenderer.invoke('phoneAlerts:get'),
  /** Write-only for the secrets: a topic or token given as '' is removed, left out it is kept. */
  phoneAlertsSave: (patch: { enabled?: boolean; ntfyServer?: string; ntfyTopic?: string; telegramChatId?: string; telegramToken?: string; kinds?: Partial<Record<'needsHuman' | 'fullBuildDone' | 'blocked' | 'plansOut', boolean>> }): Promise<{ ok: boolean; error?: string; view?: { enabled: boolean; ntfyServer: string; hasNtfyTopic: boolean; telegramChatId: string; hasTelegramToken: boolean; kinds: Record<'needsHuman' | 'fullBuildDone' | 'blocked' | 'plansOut', boolean> } }> =>
    ipcRenderer.invoke('phoneAlerts:save', patch),
  phoneAlertsTest: (): Promise<{ ok: boolean; sent: Array<'ntfy' | 'telegram'>; errors: string[]; skipped?: string }> => ipcRenderer.invoke('phoneAlerts:test'),
  /** Full Build (shared/fullBuild.ts): each project's build.json, for the chat header. */
  fullBuildList: (): Promise<FullBuildState[]> => ipcRenderer.invoke('fullbuild:list'),
  /** Turn Full Build on for a project, or for a new goal (main makes the project). God gets the discussion request. */
  fullBuildStart: (input: { projectId?: string; goal?: string; name?: string }): Promise<{ ok: boolean; error?: string; state?: FullBuildState }> =>
    ipcRenderer.invoke('fullbuild:start', input),
  /** Build it (the spec is agreed), or Resume a build the loop guard paused. */
  fullBuildBuild: (projectId: string): Promise<{ ok: boolean; error?: string; state?: FullBuildState }> => ipcRenderer.invoke('fullbuild:build', projectId),
  fullBuildStop: (projectId: string): Promise<{ ok: boolean; error?: string; state?: FullBuildState }> => ipcRenderer.invoke('fullbuild:stop', projectId),
  /** Full Build per agent (shared/agentBuild.ts): every agent's switch as last written (<hive>/agent-builds.json), on or off,
   *  each with `waiting` (main computes it with the Stop decision's rule). */
  agentBuildList: (): Promise<AgentBuildEntry[]> => ipcRenderer.invoke('agentbuild:list'),
  /** The owner's switch for one agent: on (or Resume when paused) sends it the start mail (a Resume whose cards are all
   *  done, the report instead); off, one quiet note. Refused with `error` 'unknown-agent', 'manager' (he has the project
   *  build), 'engine' (its engine never reaches a Stop), 'nothing' (no open card or request) or 'no-hive'. */
  agentBuildSet: (agentId: string, on: boolean): Promise<{ ok: boolean; error?: string; state?: AgentBuildState | null }> =>
    ipcRenderer.invoke('agentbuild:set', agentId, on),
  /** This window's whole list of agents the owner has a message queued for; [] when the queue is empty. */
  agentBuildOwnerQueued: (agentIds: string[]): Promise<void> =>
    ipcRenderer.invoke('agentbuild:ownerQueued', agentIds),
  /** The order line's log (<hive>/orders.json, main/ordersLog.ts), oldest first. */
  ordersList: (): Promise<OrderLogEntry[]> => ipcRenderer.invoke('orders:list'),
  /** Add one order; id and time are filled in by main when absent. Never rejects for a bad write: { ok: false }. */
  ordersAppend: (entry: Omit<OrderLogEntry, 'id' | 'at'> & { id?: string; at?: string }): Promise<{ ok: true; entry: OrderLogEntry } | { ok: false; error: string }> =>
    ipcRenderer.invoke('orders:append', entry),
  /** The Inbox's pins, archive (30-day history), snoozes and quiet hour (main/inboxState.ts). Empty with no hive. */
  inboxStateGet: (): Promise<InboxState> => ipcRenderer.invoke('inbox:state:get'),
  /** Replace the Inbox state; main checks, prunes and caps it and answers with what it stored. Never rejects for a bad write. */
  inboxStateSet: (s: InboxState): Promise<{ ok: true; state: InboxState } | { ok: false; error: string }> =>
    ipcRenderer.invoke('inbox:state:set', s),
  /** Meeting minutes modified in the last 30 days, newest first. */
  inboxMinutes: (): Promise<InboxMinutes[]> => ipcRenderer.invoke('inbox:minutes'),
};
