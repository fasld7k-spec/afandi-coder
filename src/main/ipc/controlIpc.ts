/** IPC for telemetry, agent control, missions, context triggers and the worker list (split out of main/index.ts). */
import { ipcMain } from 'electron';
import { readConfig, writeConfig, type ScheduledMission } from '../config';
import type { UsageLimitsReadOptions } from '../../shared/usageLimits';
import { listWorkerHistory } from '../workerHistory';
import { CONTEXT_MESSAGE_TOO_LONG, contextMessageOverCap, DEFAULT_CONTEXT_TRIGGER, type ContextRule, type ContextTriggerConfig } from '../../shared/triggers';
import { sanitizeSwitchClear } from '../../shared/switchClear';
import { teardownPty } from '../workerTeardown';
import { syncContextTriggers } from '../missions';
import { liveWebContents } from '../windows';
import { workerTokensUsed } from '../spawnRequests';
import type { MainContext } from '../index';
import { modelProfile } from '../modelProfiles';
import type { AgentProvider } from '../../shared/agentProvider';
import { readProjects } from '../projectsStore';
import { heldAgents, readStops, reapplyStops, releaseAgents, resumeProject, resumeTask, stopProject, stopTask, type StopDeps } from '../stopWork';
import { agentBuildOwnerStop } from '../agentBuildStore';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type ControlIpcDeps = Pick<MainContext, 'control' | 'hive' | 'ptyToAgent' | 'liveWorkers' | 'preservedWorktrees' | 'ptyManager' | 'storeMissions' | 'telemetry' | 'usageLimits' | 'usageProvider'>;

/** What the Stop buttons reach beyond the agents (index.ts): Stop all also ends the secretary's follow-up runs. */
export interface ControlIpcExtras { onStopAll?(): void }

export function registerControlIpc(deps: ControlIpcDeps, extras: ControlIpcExtras = {}): void {
  ipcMain.handle('telemetry:usage', (_evt, agentId: unknown) => (typeof agentId === 'string' ? deps.usageProvider.getAgentUsage(agentId) : null));
  ipcMain.handle('telemetry:spans', (_evt, agentId: unknown) => (typeof agentId === 'string' ? deps.telemetry.getSpans(agentId) : []));
  ipcMain.handle('telemetry:snapshot', () => deps.telemetry.snapshot());
  ipcMain.handle('telemetry:usageLimits', (_evt, opts: unknown) =>
    deps.usageLimits.read(opts && typeof opts === 'object' ? (opts as UsageLimitsReadOptions) : {}));
  // What an agent's model can do in general (models.dev), for its panel.
  ipcMain.handle('models:profile', (_evt, provider: unknown, model: unknown) =>
    typeof model === 'string' ? modelProfile(typeof provider === 'string' ? (provider as AgentProvider) : undefined, model) : null);
  ipcMain.handle('control:setBreakerState', (_evt, state: unknown) => {
    try { liveWebContents()?.send('control:breakerState', state); } catch { /* window tore down */ }
    return { ok: true };
  });
  ipcMain.handle('control:pause', (_evt, agentId: unknown, on: unknown) => {
    if (typeof agentId !== 'string') return null;
    deps.control.pause(agentId, on === true);
    return deps.control.snapshot(agentId);
  });
  ipcMain.handle('control:autoDelivery', (_evt, agentId: unknown, paused: unknown) => {
    if (typeof agentId !== 'string') return null;
    const on = paused === true;
    deps.control.pauseAutoDelivery(agentId, on);
    const current = new Set(readConfig().autoDeliveryPausedAgents ?? []);
    if (on) current.add(agentId); else current.delete(agentId);
    writeConfig({ autoDeliveryPausedAgents: Array.from(current).sort() });
    return deps.control.snapshot(agentId);
  });
  ipcMain.handle('control:resume', (_evt, agentId: unknown) => {
    if (typeof agentId !== 'string') return null;
    deps.control.resume(agentId);
    return deps.control.snapshot(agentId);
  });
  ipcMain.handle('control:gateTool', (_evt, agentId: unknown, tool: unknown, on: unknown) => {
    if (typeof agentId !== 'string' || typeof tool !== 'string') return null;
    deps.control.gateTool(agentId, tool, on === true);
    return deps.control.snapshot(agentId);
  });
  ipcMain.handle('control:steer', (_evt, agentId: unknown, text: unknown) => {
    if (typeof agentId !== 'string' || typeof text !== 'string') return null;
    deps.control.steer(agentId, text);

    return deps.control.snapshot(agentId);
  });
  ipcMain.handle('control:halt', (_evt, agentId: unknown) => {
    if (typeof agentId !== 'string') return null;
    deps.control.halt(agentId);
    return deps.control.snapshot(agentId);
  });
  ipcMain.handle('control:unhalt', (_evt, agentId: unknown) => {
    if (typeof agentId !== 'string') return null;
    deps.control.unhalt(agentId);
    return deps.control.snapshot(agentId);
  });
  ipcMain.handle('control:snapshot', (_evt, agentId: unknown) => (typeof agentId === 'string' ? deps.control.snapshot(agentId) : null));
  ipcMain.handle('missions:list', () => readConfig().missions ?? []);
  ipcMain.handle('missions:save', (_evt, missions: unknown) => {
    deps.storeMissions((Array.isArray(missions) ? missions : []) as ScheduledMission[]);
    return { ok: true };
  });
  ipcMain.handle('workers:history', () => listWorkerHistory());
  // ─── IPC: Triggers — context (auto-compact / auto-clear) ────────────────────
  // The context trigger is an office setting, kept in this computer's config.
  const nextContextTrigger = (arg: unknown, current: ContextTriggerConfig): ContextTriggerConfig => {
    // `arg` is a screen's, or an office's stored value: anything but an object is no change.
    const p = (arg && typeof arg === 'object' && !Array.isArray(arg) ? arg : {}) as Partial<ContextTriggerConfig>;
    const half = (v: unknown): Partial<ContextRule> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? v as Partial<ContextRule> : undefined);
    return { compact: sanitizeContextRule(half(p.compact), current.compact), clear: sanitizeContextRule(half(p.clear), current.clear), switchClear: sanitizeSwitchClear(p.switchClear, current.switchClear) };
  };
  ipcMain.handle('triggers:getContext', (): ContextTriggerConfig => readConfig().contextTrigger ?? DEFAULT_CONTEXT_TRIGGER);
  ipcMain.handle('triggers:setContext', (_evt, arg: unknown) => {
    const stored = readConfig().contextTrigger ?? DEFAULT_CONTEXT_TRIGGER;
    if (contextMessageOverCap(arg, stored)) throw new Error(CONTEXT_MESSAGE_TOO_LONG);
    const next = nextContextTrigger(arg, stored);
    writeConfig({ contextTrigger: next });
    // The timers ARE the setting — a cadence saved but not re-armed would keep
    // firing on the old rhythm until the next boot.
    syncContextTriggers();
    return next;
  });
  /** Clamp one half of the context trigger. The renderer is not trusted with the
   *  arming maths: a zero/negative/NaN `everyMs` would arm a runaway timer, and an
   *  out-of-range percentage would silently disable (or permanently trip) the
   *  pressure gate. */
  function sanitizeContextRule(patch: Partial<ContextRule> | undefined, current: ContextRule): ContextRule {
    const p = (patch ?? {}) as Partial<ContextRule>;
    const num = (v: unknown, fallback: number, min: number, max: number): number =>
      typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
    // Force compact (19 Oct 2026): kept only while on, so a rule saved off reads as before.
    const force = typeof p.force === 'boolean' ? p.force : current.force === true;
    return {
      enabled: typeof p.enabled === 'boolean' ? p.enabled : current.enabled,
      everyMs: num(p.everyMs, current.everyMs, 60_000, 86_400_000),
      minContextPct: num(p.minContextPct, current.minContextPct, 0, 100),
      minContextPctLargeWindow: num(p.minContextPctLargeWindow, current.minContextPctLargeWindow, 0, 100),
      // Never cut here: a save past the cap is refused where the value is
      // stored (`contextMessageOverCap`), and a longer message already stored
      // is shown and kept whole, so a save of another field writes back the
      // words that were there.
      message: typeof p.message === 'string' ? p.message : current.message,
      ...(force ? { force: true } : {})
    };
  }
  /** Snapshot of one live ephemeral worker for the renderer Workers tab. */
  interface WorkerSnapshot {
    workerId: string;
    reqId: string;
    name: string;
    job?: string;
    model?: string;
    effort?: string;
    baseBranch: string;
    spawnedAt: number;
    ageMs: number;
    idleMs: number | null;        // null = PTY already gone
    tokensUsed: number;
    tokenCap: number | null;      // effective cap (per-request or config default); null = unlimited
    releasing: boolean;
    status: 'releasing' | 'working';
    from: string;                 // who asked: `god` for the orchestrator's queue, else an agent id (0.5.6)
    cloneOf: string | null;       // the lasting agent it was cloned from, if any (0.5.6)
  }
  /** Snapshot of a preserved-but-not-yet-GC'd worktree for the tab. */
  interface PreservedSnapshot {
    workerId: string;
    wtPath: string;
    baseBranch: string;
    preservedAt: number;
  }
  /** List live ephemeral workers (+ preserved worktrees awaiting GC) for the tab. */
  ipcMain.handle('workers:list', (): { live: WorkerSnapshot[]; preserved: PreservedSnapshot[]; maxWorkers: number } => {
    const cfg = readConfig();
    const defaultCap = typeof cfg.defaultWorkerTokenCap === 'number' && cfg.defaultWorkerTokenCap > 0
      ? cfg.defaultWorkerTokenCap : 0;
    const now = Date.now();
    const live: WorkerSnapshot[] = [...deps.liveWorkers.values()].map((rec) => {
      const idle = deps.ptyManager.idleFor(rec.workerId);
      const effCap = (rec.tokenCap && rec.tokenCap > 0) ? rec.tokenCap : (defaultCap > 0 ? defaultCap : 0);
      return {
        workerId: rec.workerId,
        reqId: rec.reqId,
        name: rec.name ?? rec.workerId,
        job: rec.job, model: rec.model, effort: rec.effort,
        baseBranch: rec.baseBranch,
        spawnedAt: rec.spawnedAt,
        ageMs: Math.max(0, now - rec.spawnedAt),
        idleMs: idle === undefined ? null : idle,
        tokensUsed: workerTokensUsed(rec.workerId),
        tokenCap: effCap > 0 ? effCap : null,
        releasing: !!rec.releasing,
        status: rec.releasing ? 'releasing' : 'working',
        from: rec.from,
        cloneOf: rec.cloneOf ?? null
      };
    });
    const preserved: PreservedSnapshot[] = [...deps.preservedWorktrees.values()].map((e) => ({
      workerId: e.workerId, wtPath: e.wtPath, baseBranch: e.baseBranch, preservedAt: e.preservedAt
    }));
    return { live, preserved, maxWorkers: Math.max(1, cfg.maxConcurrentWorkers ?? 4) };
  });
  /** Manually stop a live ephemeral worker. Mirrors the done-release path: mark
   *  releasing, then kill + teardownPty runs the SAFETY-GATED worktree teardown
   *  (committed work is preserved, never force-discarded). Idempotent. teardownPty
   *  is called explicitly (D10) rather than left to the PTY's natural exit: kill()
   *  frees the manager's id slot synchronously, so by the time the process's real
   *  exit arrives the exit-handler's stale-id guard already misreads it as a
   *  reclaimed id and skips teardown — the worker would stay "live" in registry.json
   *  and fleet.json forever after this call. */
  const stopWorker = (workerId: string): { ok: boolean; error?: string } => {
    if (typeof workerId !== 'string' || !workerId) return { ok: false, error: 'invalid worker id' };
    const rec = deps.liveWorkers.get(workerId);
    if (!rec) return { ok: false, error: 'no such live worker' };
    if (rec.releasing) return { ok: true }; // already stopping
    rec.releasing = true;
    rec.result = 'stopped';
    console.log(`[worker] manual stop requested for ${workerId}`);
    try { deps.ptyManager.kill(workerId); } catch (e) { return { ok: false, error: String(e) }; }
    teardownPty(workerId, 'worker');
    return { ok: true };
  };
  ipcMain.handle('workers:stop', (_evt, workerId: string): { ok: boolean; error?: string } => stopWorker(workerId));

  // ─── Stop buttons (plan 2026-12-09 Phase 4): Stop task / Stop project / Stop all ───
  const stopDeps: StopDeps = {
    root: () => deps.hive.root(),
    registry: () => deps.hive.registry(),
    projects: () => readProjects(deps.hive),
    tasks: () => deps.hive.tasks(),
    liveWorkers: () => deps.liveWorkers.values(),
    ptyForAgent: (id) => { for (const [ptyId, a] of deps.ptyToAgent) if (a === id) return ptyId; return deps.liveWorkers.has(id) ? id : undefined; },
    write: (ptyId, data) => { deps.ptyManager.write(ptyId, data); },
    killTemp: (workerId) => { const r = stopWorker(workerId); if (!r.ok) throw new Error(r.error); },
    control: deps.control,
    persistDeliveryPauses: (add, remove) => {
      const current = new Set(readConfig().autoDeliveryPausedAgents ?? []);
      for (const id of add) current.add(id);
      for (const id of remove) current.delete(id);
      writeConfig({ autoDeliveryPausedAgents: Array.from(current).sort() });
    },
    // stopNote is a field of its own; the ledger keeps unknown fields as written.
    patchTasks: (patches) => deps.hive.patchTasks(patches as Parameters<typeof deps.hive.patchTasks>[0]),
    send: (msg, from) => { deps.hive.send(msg, from); },
    // Full Build per agent: a stop pauses the switches of the agents it holds, now (Ruling 18).
    onStopped: (ids) => agentBuildOwnerStop(deps.hive, ids),
    // Stop all: the secretary's follow-up runs (headless `claude -p`, no terminal of their own) end too.
    onStopAll: () => extras.onStopAll?.(),
  };
  // A stop outlives a restart: its halts are in memory only, so set them again now.
  try { reapplyStops(stopDeps); } catch (e) { console.error('[stop] reapply failed', e); }
  ipcMain.handle('control:stopProject', (_evt, projectId: unknown, mode: unknown) => stopProject(stopDeps, projectId, mode));
  ipcMain.handle('control:resumeProject', (_evt, projectId: unknown) => resumeProject(stopDeps, projectId));
  ipcMain.handle('control:stopTask', (_evt, taskId: unknown, mode: unknown) => stopTask(stopDeps, taskId, mode));
  ipcMain.handle('control:resumeTask', (_evt, taskId: unknown) => resumeTask(stopDeps, taskId));
  ipcMain.handle('control:stops', () => readStops(deps.hive.root()).map((s) => ({ scope: s.scope, mode: s.mode, at: s.at })));
  // A meeting about to start: who is held, and lifting the stop for its members only (the rest stays stopped).
  ipcMain.handle('control:heldAgents', () => heldAgents(stopDeps));
  ipcMain.handle('control:releaseAgents', (_evt, ids: unknown, why: unknown) => releaseAgents(stopDeps, ids, why));
}
