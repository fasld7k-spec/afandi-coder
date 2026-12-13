import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AvatarRecipe } from '../../shared/avatars';
import type { GraphicsMode, GraphicsStatusView } from '../../shared/graphicsMode';
import type { FloorState } from '../../shared/hivePicker';
import type { ContextRule, ContextTriggerConfig } from '../../shared/triggers';
import type { HarnessConfig } from '../index';

/** Settings (config.json), their change events, and the context triggers. Part of `window.cth` (see ../index.ts). */
export const configApi = {
  // ─── Config ──────────────────────────────────────────────────────────────
  /** Dev builds only: true when launched with `--no-god` / MD_NO_GOD=1, in
   *  which case useHive does not spawn the orchestrator. Always false packaged. */
  devNoGod: (): Promise<boolean> => ipcRenderer.invoke('dev:noGod'),
  getConfig: (): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:get'),
  /** Settings, agent list or board files that exist but do not read. Each is
   *  kept as it is, `copy` names the copy saved beside it, and writes to it are
   *  paused until it reads again. Empty when all is well. */
  integrityIssues: (): Promise<Array<{ file: string; copy: string | null; error: string }>> =>
    ipcRenderer.invoke('integrity:issues'),
  /** The banner's "show the file": select a listed damaged file (by its `file`
   *  name from integrityIssues) in the file manager. Any other name: not-listed. */
  revealDamagedFile: (file: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('integrity:reveal', file),
  /** Settings, Graphics: the mode in force this run, the saved one, and what
   *  Chromium is really doing. */
  graphicsStatus: (): Promise<GraphicsStatusView> => ipcRenderer.invoke('graphics:status'),
  /** Save the Graphics mode; it applies on the next start. Resolves to the new status. */
  setGraphicsMode: (mode: GraphicsMode): Promise<GraphicsStatusView> => ipcRenderer.invoke('graphics:setMode', mode),
  /** Restart the app so a new Graphics mode applies. Stops every agent terminal. */
  graphicsRestart: (): Promise<void> => ipcRenderer.invoke('graphics:restart'),
  updateConfig: (patch: Partial<HarnessConfig>): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:update', patch),
  /** Set or clear one agent's token cap against main's latest config. */
  setAgentTokenCap: (agentId: string, tokenCap?: number): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:setAgentTokenCap', agentId, tokenCap),
  /** Set or clear one per-agent token ceiling against main's latest config. */
  /** Create (no id) or update (id) one custom avatar. Main validates the
   *  recipe and merges against the config on disk; resolves to the full config. */
  saveAvatar: (input: { id?: string; name: string; recipe: AvatarRecipe }): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:saveAvatar', input),
  deleteAvatar: (id: string): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:deleteAvatar', id),
  /** Usage limits (limits-bar): each engine's 5 hour and weekly limits, as last read.
   *  `fresh` asks Codex and Antigravity again when their reading is old (at most once per 5 minutes). */
  usageLimits: (opts?: import('../../shared/usageLimits').UsageLimitsReadOptions): Promise<import('../../shared/usageLimits').UsageLimitsSnapshot> =>
    ipcRenderer.invoke('telemetry:usageLimits', opts ?? {}),
  /** What an agent's model can do in general, from models.dev; null when it is not listed. */
  modelProfile: (provider: string | undefined, model: string): Promise<import('../../shared/modelProfile').ModelProfile | null> =>
    ipcRenderer.invoke('models:profile', provider, model),
  /** Grant or revoke one MCP server for one agent, or clear the row (null) so
   *  the agent follows the floor-wide default again. */
  setAgentMcp: (agentId: string, mcpId: string, enabled: boolean | null): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:setAgentMcp', agentId, mcpId, enabled),
  /** The owner's per-agent desktop switches: Codex computer use or Claude in Chrome. Next start. */
  setAgentDesktop: (agentId: string, kind: 'computerUse' | 'chrome', on: boolean): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:setAgentDesktop', agentId, kind, on),
  /** Whether the Codex desktop app's computer-use setup is in ~/.codex/config.toml (read only). */
  codexComputerUseStatus: (): Promise<{ available: boolean; why?: 'no-node-repl' | 'no-plugin' }> =>
    ipcRenderer.invoke('config:codexComputerUseStatus'),
  /** One + / − press on a model's liking (delta +1 or −1), clamped to −3..+3; returns the saved config. */
  setModelPreference: (provider: string, model: string, delta: number): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:setModelPreference', provider, model, delta),
  /** Turn one skill off (`off` true) or back on for one agent. Applied the
   *  next time that agent starts; the skill folder is never touched. */
  setAgentSkillOff: (agentId: string, skill: string, off: boolean): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:setAgentSkillOff', agentId, skill, off),
  /** Copy one Codex agent's own memories into search, or stop and remove the copy. Codex agents only. */
  setAgentCodexMemory: (agentId: string, on: boolean): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:setAgentCodexMemory', agentId, on),
  /** The skill folders each agent was started with turned off, this run of the
   *  app, by agent id. A running agent whose row differs needs a restart. */
  skillsOffAtLaunch: (): Promise<Record<string, string[]>> =>
    ipcRenderer.invoke('config:skillsOffAtLaunch'),
  /** Tell main whether the floor is actually open or parked on the launch-time
   *  hive picker, so fleet.json / log.jsonl can say so (#595). Fire-and-forget. */
  reportFloorState: (state: FloorState): void =>
    ipcRenderer.send('floor:state', state),
  ensureHarnessHome: (path: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('config:ensureHome', path),
  /** Change the harness home folder. 'move' copies the existing hive + palace
   *  into the new folder (old kept as a safety net); 'fresh' just re-points and
   *  bootstraps an empty home. On success the app relaunches (never resolves);
   *  on failure (e.g. copy error) returns { ok: false, error }. */
  changeHome: (newHome: string, mode: 'move' | 'fresh'): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('config:changeHome', { newHome, mode }),
  /** Is there anything at `path`, and is it an empty folder
   *  (nothing but .DS_Store)? Null for a path that is not absolute after `~`
   *  is expanded. Read only. */
  folderState: (path: string): Promise<{ exists: boolean; empty: boolean } | null> =>
    ipcRenderer.invoke('folder:state', path),

  // ─── Config changes ──────────────────────────────────────────────────────
  /** Fired whenever a setting is saved, with the full updated config. */
  onConfigChanged: (cb: (config: HarnessConfig) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, config: HarnessConfig) => cb(config);
    ipcRenderer.on('config:changed', listener);
    return () => ipcRenderer.removeListener('config:changed', listener);
  },

  // ─── Triggers: context (auto-compact / auto-clear) ──────────────────────────
  /** The two context rules (cadence + pressure gate + message), deep-filled. */
  getContextTrigger: (): Promise<ContextTriggerConfig> =>
    ipcRenderer.invoke('triggers:getContext'),
  /** Persist both rules and RE-ARM main's timers; resolves to what was stored
   *  (main clamps the cadence/percentages, so the echo is authoritative). */
  setContextTrigger: (cfg: ContextTriggerConfig): Promise<ContextTriggerConfig> =>
    ipcRenderer.invoke('triggers:setContext', cfg),
  /** Fires when a context rule comes due. `rule` rides along because main owns
   *  only the CADENCE — the renderer applies the per-agent pressure gate and
   *  queues the command for each agent that qualifies. */
  onContextTrigger: (cb: (evt: { action: 'compact' | 'clear'; rule: ContextRule }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { action: 'compact' | 'clear'; rule: ContextRule }) => cb(payload);
    ipcRenderer.on('trigger:context', listener);
    return () => ipcRenderer.removeListener('trigger:context', listener);
  },
};
