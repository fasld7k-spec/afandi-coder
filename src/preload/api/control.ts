import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { BaseSpec, ChangeEntry, Checkpoint, ReviewResult } from '../../main/checkpoints';
import type { ActiveStop, AgentControlSnapshot, StopMode, StopResult } from '../index';

/** Operator control over agents, and rewind / the Changes pane. Part of `window.cth` (see ../index.ts). */
export const controlApi = {
  // ─── Operator control over agents (#7C.1–7C.3) ──────────────────────────────
  /** Pause/unpause an agent — paused → its tool calls are denied at PreToolUse. */
  controlPause: (agentId: string, on: boolean): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:pause', agentId, on),
  /** Pause/resume automatic inbox and queued-message delivery for one agent. */
  controlAutoDelivery: (agentId: string, paused: boolean): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:autoDelivery', agentId, paused),
  /** Clear pause + halt so the agent can run again. */
  controlResume: (agentId: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:resume', agentId),
  /** Stop a project's agents, temps and waiting temp requests; '*' = everyone but the manager. */
  controlStopProject: (projectId: string, mode: StopMode): Promise<StopResult> =>
    ipcRenderer.invoke('control:stopProject', projectId, mode),
  /** Undo controlStopProject (its halts and delivery pauses); '*' lifts every stop. */
  controlResumeProject: (projectId: string): Promise<{ ok: boolean; error?: string; resumed: string[] }> =>
    ipcRenderer.invoke('control:resumeProject', projectId),
  /** Stop one card: halt its assignee, cancel temps on it, move it to blocked. */
  controlStopTask: (taskId: string, mode: StopMode): Promise<StopResult> =>
    ipcRenderer.invoke('control:stopTask', taskId, mode),
  controlResumeTask: (taskId: string): Promise<{ ok: boolean; error?: string; resumed: string[] }> =>
    ipcRenderer.invoke('control:resumeTask', taskId),
  /** The stops in force now. */
  controlStops: (): Promise<ActiveStop[]> => ipcRenderer.invoke('control:stops'),
  /** Every agent a stop holds now, or whose automatic delivery is paused (sorted). */
  controlHeldAgents: (): Promise<string[]> =>
    ipcRenderer.invoke('control:heldAgents'),
  /** Lift the stops for these agents only (a meeting's members); the rest of the floor stays stopped. */
  controlReleaseAgents: (ids: string[], why: string): Promise<{ ok: boolean; error?: string; released: string[] }> =>
    ipcRenderer.invoke('control:releaseAgents', ids, why),
  /** Gate/ungate a specific tool for an agent (denied at PreToolUse). */
  controlGateTool: (agentId: string, tool: string, on: boolean): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:gateTool', agentId, tool, on),
  /** Queue a steer note — injected as context on the agent's next hook (#7C.2). */
  controlSteer: (agentId: string, text: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:steer', agentId, text),
  /** Request a graceful stop at the next hook boundary (#7C.3). */
  controlHalt: (agentId: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:halt', agentId),
  /** Cancel a pending stop-after-this-step (the #7C.3 halt is a toggle now).
   *  Clears ONLY the halt: a pause set alongside it stays set. */
  controlUnhalt: (agentId: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:unhalt', agentId),
  /** Read an agent's current control snapshot. */
  controlSnapshot: (agentId: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:snapshot', agentId),

  // ─── Rewind (checkpoints) and the Changes pane (main/checkpoints.ts) ─────────
  /** The agent's checkpoints, newest first. */
  checkpointsList: (agentId: string): Promise<Checkpoint[]> => ipcRenderer.invoke('checkpoints:list', agentId),
  /** Take a checkpoint now. */
  checkpointsSnapshot: (agentId: string): Promise<{ ok: true; checkpoint: Checkpoint } | { ok: false; error: string }> =>
    ipcRenderer.invoke('checkpoints:snapshot', agentId),
  /** The files a restore to `id` would change. */
  checkpointsPreview: (agentId: string, id: string): Promise<{ ok: true; checkpoint: Checkpoint; files: ChangeEntry[] } | { ok: false; error: string }> =>
    ipcRenderer.invoke('checkpoints:preview', agentId, id),
  /** Restore the files changed since `id`; refused ('busy') while the agent is mid-turn. */
  checkpointsRestore: (agentId: string, id: string, onlyPaths?: string[]): Promise<{ ok: true; undoId: string | null; restored: string[]; skipped: string[] } | { ok: false; error: string }> =>
    ipcRenderer.invoke('checkpoints:restore', agentId, id, onlyPaths),
  /** The agent's folder against its base, by file and hunk. */
  changesReview: (agentId: string, base: BaseSpec): Promise<ReviewResult | { ok: false; error: string }> =>
    ipcRenderer.invoke('changes:review', agentId, base),
  /** Mark a file (as it is now) or one hunk reviewed. */
  changesAccept: (agentId: string, path: string, hunk?: { key: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('changes:accept', agentId, path, hunk),
  /** Write the base back for a file, or undo one hunk. */
  changesRevert: (agentId: string, base: BaseSpec, path: string, hunk?: { key: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('changes:revert', agentId, base, path, hunk),
  /** Subscribe to gate/deny events (a tool was blocked); returns unsubscribe fn. */
  onApprovalRequest: (cb: (e: { agentId: string; tool?: string; reason?: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; tool?: string; reason?: string }) => cb(payload);
    ipcRenderer.on('control:approvalRequest', listener);
    return () => ipcRenderer.removeListener('control:approvalRequest', listener);
  },
};
