import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AgentCapabilities } from '../../shared/agentCapabilities';
import type { HistoryPage, HistoryRequest } from '../../shared/history';
import type { AgentUsage, AgentUsageSample, BreakerState, TelemetryEvent, TelemetrySnapshot, ToolSpan } from '../index';

/** Token usage, live telemetry, and the circuit breaker. Part of `window.cth` (see ../index.ts). */
export const telemetryApi = {
  // ─── Token telemetry (real usage + est. cost from CC transcripts) ──────────
  /** Sum input/output/cache tokens + estimated USD cost for an agent from its
   *  Claude Code transcripts (reconciler/fallback). Returns null for an invalid cwd. */
  agentUsage: (cwd: string): Promise<AgentUsage | null> =>
    ipcRenderer.invoke('hive:agentUsage', cwd),
  /** Current context size (tokens) of an agent's live session, read from the
   *  last assistant message of its transcript. Null until the agent's hooks
   *  have fired at least once (the transcript path is learned from them). */
  agentContext: (agentId: string): Promise<number | null> =>
    ipcRenderer.invoke('hive:agentContext', agentId),
  /** The window size (tokens) the agent's status line last reported, or null
   *  before its first one. Not kept in the window, so a reload asks again. */
  agentContextLimit: (agentId: string): Promise<number | null> =>
    ipcRenderer.invoke('hive:agentContextLimit', agentId),
  /** One bounded page of the agent's conversation from its CLI's own
   *  transcript, read only. Tail by default; `before` pages older, `after` follows
   *  growth (byte cursors). The agent is named by id, never by a path. */
  historyPage: (req: HistoryRequest): Promise<HistoryPage> =>
    ipcRenderer.invoke('hive:history', req),
  /** The workspace's Skills & MCP tab: servers and skills this agent has, and what it used. Names only. */
  agentCapabilities: (agentId: string): Promise<AgentCapabilities> =>
    ipcRenderer.invoke('hive:agentCapabilities', agentId),

  // ─── Live telemetry (OTel collector — the usage-provider seam + spans) ──────
  /** Live cumulative usage for an agent (OTel-preferred, transcript fallback). */
  telemetryUsage: (agentId: string): Promise<AgentUsageSample | null> =>
    ipcRenderer.invoke('telemetry:usage', agentId),
  /** Recent tool spans for an agent's waterfall (#7B.2). */
  telemetrySpans: (agentId: string): Promise<ToolSpan[]> =>
    ipcRenderer.invoke('telemetry:spans', agentId),
  /** Cold-start backfill of all agents' usage + recent spans. */
  telemetrySnapshot: (): Promise<TelemetrySnapshot> =>
    ipcRenderer.invoke('telemetry:snapshot'),
  /** Subscribe to live telemetry pushes; returns an unsubscribe fn. */
  onTelemetryEvent: (cb: (e: TelemetryEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: TelemetryEvent) => cb(payload);
    ipcRenderer.on('telemetry:event', listener);
    return () => ipcRenderer.removeListener('telemetry:event', listener);
  },

  // ─── Circuit breaker (Lane A #6 state → avatars/meter) ──────────────────────
  /** Subscribe to breaker-state changes; returns an unsubscribe fn. */
  onBreakerState: (cb: (s: BreakerState) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: BreakerState) => cb(payload);
    ipcRenderer.on('control:breakerState', listener);
    return () => ipcRenderer.removeListener('control:breakerState', listener);
  },
  /** Push a breaker state to the renderer (Lane A's policy / interim glue calls this). */
  setBreakerState: (state: BreakerState): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('control:setBreakerState', state),
};
