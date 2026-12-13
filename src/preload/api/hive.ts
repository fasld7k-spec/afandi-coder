import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AgentProvider } from '../../shared/agentProvider';
import type { WorkCard } from '../../shared/cardProgress';
import type { HireManifest } from '../../shared/hire';
import type { HookEvent } from '../../shared/hookEvents';
import type { WorkerHistoryEntry } from '../../shared/workerHistory';
import type { AgentDirectory, HiveMessage, HiveRegistry, HiveRouteEvent, HiveTerminalHandoffEvent, PreservedWorktreeSnapshot, VoiceMessage, WorkerSnapshot } from '../index';

/** The hive: agents, mail, wake, floor events, ephemeral workers, shareable hires, archival. Part of `window.cth` (see ../index.ts). */
export const hiveApi = {
  // ─── Hive (multi-agent coordination) ─────────────────────────────────────
  wakeAgent: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('hive:wake', id),
  hiveRegistry: (): Promise<HiveRegistry> => ipcRenderer.invoke('hive:registry'),
  /** Persist a hire/job role to hive registry.json + identity.md (no respawn). */
  hivePatchAgentRole: (id: string, role: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:patchAgentRole', id, role),
  /** Rename an agent's display name. Its id, hive directory, and PTY are unchanged. */
  hiveRenameAgent: (id: string, name: string): Promise<{ ok: boolean; name?: string; error?: string }> =>
    ipcRenderer.invoke('hive:renameAgent', id, name),
  /** Make another agent the manager (main/managerSwap.ts): hive files and config
   *  only. The window then changes its rows and terminals. dryRun only checks. */
  hiveMakeManager: (id: string, req?: { model?: string; command?: string; dryRun?: boolean }): Promise<{
    ok: boolean; error?: string; sId?: string; backupDir?: string;
    former?: { name: string; provider: AgentProvider; sessionId?: string };
    god?: { name: string; provider: AgentProvider; model?: string; command?: string };
    warnings?: Array<'no-remote-control' | 'no-live-roster' | 'type-into-tui'>;
  }> => ipcRenderer.invoke('hive:makeManager', id, req ?? {}),
  /** Put an agent on hold (the human has them 1:1) or take it off. Held agents
   *  keep running; Michael is told to stop routing work to them. */
  hiveSetAgentHold: (id: string, hold: boolean): Promise<{ ok: boolean; onHold?: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:setAgentHold', id, hold),
  hiveBoard: (): Promise<string> => ipcRenderer.invoke('hive:board'),

  hiveTasks: (): Promise<unknown> => ipcRenderer.invoke('hive:tasks'),
  /** The board only when it changed: the same stamp back, and no `tasks`, while it has not. */
  hiveTasksSince: (since: string): Promise<{ stamp: string; tasks?: unknown }> => ipcRenderer.invoke('hive:tasksSince', since),
  hiveTicketPrefix: (): Promise<string> => ipcRenderer.invoke('hive:ticketPrefix'),
  /** The archive ledger (hive/tasks-archive.json): cards the hourly hygiene
   *  sweep moved off the live ledger, newest first, each with archivedAt and
   *  archiveReason. Read only; the Archived chip on Tasks reads it. */
  hiveTasksArchive: (): Promise<unknown> => ipcRenderer.invoke('hive:tasksArchive'),
  /** The work card over each employee on the floor (shared/cardProgress.ts): one per agent with a card in work. */
  hiveWorkCards: (): Promise<WorkCard[]> => ipcRenderer.invoke('hive:workCards'),
  hiveLog: (n?: number): Promise<unknown[]> => ipcRenderer.invoke('hive:log', n ?? 200),
  hiveMemory: (id: string): Promise<string> => ipcRenderer.invoke('hive:memory', id),
  hiveInbox: (id: string): Promise<HiveMessage[]> => ipcRenderer.invoke('hive:inbox', id),
  /** The agent's absolute inbox directory, named in the wake nudge (#559). */
  hiveInboxPath: (id: string): Promise<string | null> => ipcRenderer.invoke('hive:inboxPath', id),
  /** The inbox wake as it is to be typed right now (0.5.6): every pending
   *  message no earlier wake has carried. Null when there is none. */
  hiveWakeText: (id: string): Promise<string | null> => ipcRenderer.invoke('hive:wakeText', id),
  /** Mail a wake typed to this agent with no proof it was taken (trigger-prompt-058): its ids. Never typed again by itself. */
  hiveWakeUnconfirmed: (id: string): Promise<string[]> => ipcRenderer.invoke('hive:wakeUnconfirmed', id),
  /** The person's word on that mail: the next wake types it again, once. Returns the ids let go. */
  hiveWakeRetry: (id: string): Promise<string[]> => ipcRenderer.invoke('hive:wakeRetry', id),
  /** The clear on a switch of work (0.5.6): may the clear queued behind a hand
   *  off request be typed now? `hold` while a sub agent is open, `drop` when the
   *  switch has ended. */
  hiveSwitchClearGate: (id: string): Promise<'go' | 'hold' | 'drop'> => ipcRenderer.invoke('hive:switchClearGate', id),
  /** A Codex conversation file past 100 MB (0.5.6, shared/codexSizeClear.ts),
   *  or a clear the orchestrator asked for (shared/askedClear.ts): the hand off
   *  request to queue in front of the clear, or null when none may go now. */
  hiveCodexSizeClearText: (id: string): Promise<string | null> => ipcRenderer.invoke('hive:codexSizeClearText', id),
  /** Main found this Codex agent's conversation file past 100 MB, or (`asked`)
   *  the orchestrator asked to clear this agent. Sent to every window; the one
   *  that owns the agent queues the clear when it is idle. */
  onCodexSizeClear: (cb: (e: { agentId: string; asked?: boolean }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; asked?: boolean }) => cb(payload);
    ipcRenderer.on('hive:codexSizeClear', listener);
    return () => ipcRenderer.removeListener('hive:codexSizeClear', listener);
  },
  /** An agent asked the app to compact this agent
   *  (shared/askedCompact.ts). Sent to every window each beat until the compact
   *  goes in; the one that owns the agent queues it when the agent is idle. */
  onCompactAsked: (cb: (e: { agentId: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string }) => cb(payload);
    ipcRenderer.on('hive:compactAsked', listener);
    return () => ipcRenderer.removeListener('hive:compactAsked', listener);
  },
  /** Plan 9 Dec, Phase 3: the manager asked to restart this agent (shared/controlRequest.ts). Sent to the main
   *  window only; it runs the same Restart & Continue as the agent's own button. `fresh` (main/autoRecover.ts,
   *  the last fix for a hung session): a new session instead, its first prompt waiting in its inbox. */
  onRestartAsked: (cb: (e: { agentId: string; reason?: string; fresh?: boolean }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; reason?: string; fresh?: boolean }) => cb(payload);
    ipcRenderer.on('hive:restartAsked', listener);
    return () => ipcRenderer.removeListener('hive:restartAsked', listener);
  },
  /** Plan 9 Dec, Phase 3: how many queued messages are stuck in each agent's box in this window, for the
   *  manager's [ATTENTION] line (fleet.json `problems`). Sent when the counts change. */
  reportStuckQueues: (counts: Record<string, number>): void => { ipcRenderer.send('hive:stuckReport', counts); },
  /** Voice read-layer: recent message CONTENT (inbox/outbox bodies), REDACTED in
   *  main. Pass { id } for one message, { agentId } to scope to one mailbox, or
   *  {} for the whole floor. Backs Realtime Michael's get_messages. The renderer
   *  never sees a raw body or a secret — stripping happens main-side. */
  hiveMessages: (opts?: { agentId?: string; id?: string; limit?: number; includeArchived?: boolean }): Promise<VoiceMessage[]> =>
    ipcRenderer.invoke('hive:messages', opts ?? {}),
  /** Consolidated per-agent directory (registry + telemetry + context), incl.
   *  archived agents. Backs Realtime Michael's get_agent_detail / list_agents. */
  hiveAgentDirectory: (): Promise<AgentDirectory> => ipcRenderer.invoke('hive:agentDirectory'),
  /** Agent ids a PERSON had archived when this launch began (0.5.8). The
   *  restore gate retires these. See src/shared/agentLive.ts. */
  hiveArchivedAtBoot: (): Promise<string[]> => ipcRenderer.invoke('hive:archivedAtBoot'),
  /** Stopped agents the automatic restore leaves alone, and why (0.5.8). */
  hiveHeldAtBoot: (): Promise<Array<{ id: string; why: 'crash-loop' | 'guardrail' }>> => ipcRenderer.invoke('hive:heldAtBoot'),
  /** Agents whose process ended on its own in this run of the app, and how
   * . A reloaded window keeps saying so. */
  hiveEndedAgents: (): Promise<Array<{ agentId: string; exitCode?: number; signal?: number; printMode?: boolean; at: number }>> => ipcRenderer.invoke('hive:endedAgents'),

  // ─── Ephemeral workers (P4 — god-triggered isolated workers) ───────────
  /** Live ephemeral workers + worktrees preserved awaiting integration/GC. */
  listWorkers: (): Promise<{ live: WorkerSnapshot[]; preserved: PreservedWorktreeSnapshot[]; maxWorkers: number }> =>
    ipcRenderer.invoke('workers:list'),
  /** Manually stop a live ephemeral worker (safety-gated teardown; work preserved). */
  stopWorker: (workerId: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('workers:stop', workerId),
  /** The Temps ledger, newest first: one row per worker teardown. */
  workersHistory: (): Promise<WorkerHistoryEntry[]> => ipcRenderer.invoke('workers:history'),
  onWorkersHistoryUpdated: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('workers:historyUpdated', listener);
    return () => ipcRenderer.removeListener('workers:historyUpdated', listener);
  },

  // ─── Hive mail and floor-wide agent events ───────────────────────────────
  hiveSend: (msg: Partial<HiveMessage>, from?: string): Promise<{ ok: boolean; error?: string; message?: HiveMessage }> =>
    ipcRenderer.invoke('hive:send', msg, from),

  onHiveHookEvent: (
    cb: (e: HookEvent) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: HookEvent) => cb(payload);
    ipcRenderer.on('hive:hookEvent', listener);
    return () => ipcRenderer.removeListener('hive:hookEvent', listener);
  },
  /** A steer reached the agent's CLI in a hook reply: its proof. The tail only, never the text. */
  onSteerLanded: (cb: (e: { agentId: string; tail: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; tail: string }) => cb(payload);
    ipcRenderer.on('hive:steerLanded', listener);
    return () => ipcRenderer.removeListener('hive:steerLanded', listener);
  },
  /** Push-based context accounting from the status line: live tokens + the
   *  session's EXACT context-window size. Same pattern as onHiveHookEvent. */
  onHiveContextUpdate: (
    cb: (e: { agentId: string; tokens: number; limit: number }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; tokens: number; limit: number }) => cb(payload);
    ipcRenderer.on('hive:contextUpdate', listener);
    return () => ipcRenderer.removeListener('hive:contextUpdate', listener);
  },
  /** An agent's process ended on its own (0.5.3 feature 18). Floor wide, unlike
   *  `pty:exit:<id>`, which only a terminal that has been opened listens to. */
  onHiveAgentExited: (
    cb: (e: { agentId: string; exitCode?: number; signal?: number; printMode?: boolean }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; exitCode?: number; signal?: number; printMode?: boolean }) => cb(payload);
    ipcRenderer.on('hive:agentExited', listener);
    return () => ipcRenderer.removeListener('hive:agentExited', listener);
  },
  /** The CLI refused to reopen an agent's session and the same agent is starting
   *  again with no session. Floor wide, like `hive:agentExited`, which
   *  is NOT sent for it: it never crashed. */
  onHiveAgentStartedFresh: (cb: (e: { agentId: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string }) => cb(payload);
    ipcRenderer.on('hive:agentStartedFresh', listener);
    return () => ipcRenderer.removeListener('hive:agentStartedFresh', listener);
  },
  /** The model an agent is actually running, sent when it CHANGES (0.5.3 bug 2):
   *  read from Claude Code's status line and from Codex's hook payloads. */
  onHiveModelUpdate: (
    cb: (e: { agentId: string; model: string }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; model: string }) => cb(payload);
    ipcRenderer.on('hive:modelUpdate', listener);
    return () => ipcRenderer.removeListener('hive:modelUpdate', listener);
  },
  onHiveMessage: (cb: (e: HiveRouteEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: HiveRouteEvent) => cb(payload);
    ipcRenderer.on('hive:message', listener);
    return () => ipcRenderer.removeListener('hive:message', listener);
  },
  /** 0.5.8: the needs a fix notices no floor has shown yet; taking them clears them. */
  hiveTakeDegraded: (): Promise<Array<{ agentId: string; name: string; reason: string; message: string }>> =>
    ipcRenderer.invoke('hive:takeDegraded').then((v) => (Array.isArray(v) ? v : []), () => []),
  /** An agent started without something it needs: its hooks cannot run on this
   *  machine, or its proxy bridge never bound (plan F, gate of #190 W2). Shown
   *  in the app by default; the native toast stays gated on notifications. */
  onHiveDegraded: (cb: (e: { agentId: string; name: string; reason: string; message: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; name: string; reason: string; message: string }) => cb(payload);
    ipcRenderer.on('hive:degraded', listener);
    return () => ipcRenderer.removeListener('hive:degraded', listener);
  },
  /** An agent's 1:1 hold changed, from any surface (0.5.3, F25). */
  onAgentHold: (cb: (e: { agentId: string; onHold: boolean }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; onHold: boolean }) => cb(payload);
    ipcRenderer.on('hive:agentHold', listener);
    return () => ipcRenderer.removeListener('hive:agentHold', listener);
  },
  /** Register a listener for hive tasks routed to non-Claude agents (e.g.
   *  Codex). Main emits this instead of bouncing; the renderer enqueues the
   *  raw text so the drain effect types it into the agent's REPL when idle. */
  onHiveEnqueue: (cb: (e: { targetId: string; text: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { targetId: string; text: string }) => cb(payload);
    ipcRenderer.on('hive:enqueueToAgent', listener);
    return () => ipcRenderer.removeListener('hive:enqueueToAgent', listener);
  },
  /** A MAIN-initiated agent spawn (e.g. a voice hire via rt-5) — the renderer adds
   *  the floor card from this descriptor since it didn't initiate the hire itself. */
  onHiveAgentSpawned: (
    cb: (rec: {
      id: string; ptyId?: string; name: string; provider?: string; cwd: string;
      command?: string; model?: string; role?: string; worktreePath?: string;
      character?: string; accent?: string;
    }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on('hive:agentSpawned', listener);
    return () => ipcRenderer.removeListener('hive:agentSpawned', listener);
  },
  /** A MAIN-initiated agent kill/archive (e.g. a voice kill via rt-5) — the renderer
   *  archives the floor card since it didn't initiate the kill itself. */
  onHiveAgentArchived: (cb: (e: { id: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { id: string }) => cb(payload);
    ipcRenderer.on('hive:agentArchived', listener);
    return () => ipcRenderer.removeListener('hive:agentArchived', listener);
  },
  /** Register a listener for terminal work-order handoffs (#53) — hive mail to a
   *  hookless provider that can't drain an inbox; the renderer types it into the
   *  agent's REPL as a work order. */
  onHiveTerminalHandoff: (cb: (e: HiveTerminalHandoffEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: HiveTerminalHandoffEvent) => cb(payload);
    ipcRenderer.on('hive:terminalHandoff', listener);
    return () => ipcRenderer.removeListener('hive:terminalHandoff', listener);
  },

  // ─── Shareable hires (deep link / file import) ────────────────────────────
  /** Fired when a validated hire manifest arrives via the munderdifflin://
   *  deep link. The renderer opens the Add-Agent modal pre-filled — import
   *  never spawns anything by itself. */
  onHireImport: (cb: (manifest: HireManifest) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, manifest: HireManifest) => cb(manifest);
    ipcRenderer.on('hire:import', listener);
    return () => ipcRenderer.removeListener('hire:import', listener);
  },
  /** Fired when a deep-linked manifest failed validation/fetch. */
  onHireError: (cb: (info: { error: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, info: { error: string }) => cb(info);
    ipcRenderer.on('hire:error', listener);
    return () => ipcRenderer.removeListener('hire:error', listener);
  },
  /** Signal readiness and pull any queued deep-linked manifests (cold-start
   *  links, links that arrived during load). Resolves the queued list. */
  drainPendingHires: (): Promise<HireManifest[]> =>
    ipcRenderer.invoke('hire:drainPending'),
  /** Open a multi-file picker and validate every selected hire manifest. */
  importHireFiles: (): Promise<{
    ok: boolean;
    manifests: HireManifest[];
    errors: string[];
    error?: string;
  }> =>
    ipcRenderer.invoke('hire:openFile'),

  // ─── Agent lifecycle (archival) ─────────────────────────────────────────────
  /** Archive/unarchive a hive agent in the registry. Closing a terminal tab
   *  archives it automatically via pty:kill; this is the explicit primitive. */
  hiveSetArchived: (id: string, archived: boolean): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:setArchived', id, archived),
  /** One of an agent's recorded voice lines as a data URL, or null (tools/voices records them). */
  hiveVoiceClip: (id: string, mood?: string): Promise<string | null> => ipcRenderer.invoke('hive:voiceClip', id, mood),
};
