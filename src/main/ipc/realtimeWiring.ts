/** The realtime voice session's actions, wired to the hive, the floor and the agents (split out of main/index.ts). */
import type { AgentSpawnOptions } from '../../core/spawnAgent';
import { readConfig, writeConfig, configIntegrityIssues, type HarnessConfig } from '../config';
import type { HiveTask } from '../hive';
import { registerRealtimeActionIpc } from '../realtimeActionIpc';
import { spawnedCard } from '../../shared/spawnedCard';
import { teardownPty } from '../workerTeardown';
import { automationArming } from '../missions';
import { ptyForAgent } from '../floorBeats';
import { liveWebContents } from '../windows';
import { wakeDemand, spawnAgentCore } from '../agentStart';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type RealtimeWiringDeps = Pick<MainContext, 'completionWatcher' | 'control' | 'hive' | 'ptyManager'>;

export function registerRealtimeActions(deps: RealtimeWiringDeps): void {
  registerRealtimeActionIpc({
    hiveEnabled: () => deps.hive.enabled(),
    hiveSend: (partial, from) => deps.hive.send(partial, from),
    hiveTasks: () => deps.hive.tasks(),
    hiveAddTask: (task) => deps.hive.addTask(task as HiveTask),
    hivePatchTask: (id, patch) => deps.hive.patchTask(id, patch as Partial<Omit<HiveTask, 'id'>>),
    hiveDeleteTask: (id) => deps.hive.deleteTask(id),
    hiveRegistry: () => deps.hive.registry(),
    hiveLog: (event) => deps.hive.appendLog(event),
    controlPause: (id, on) => deps.control.pause(id, on),
    controlSteer: (id, text) => {
      if (deps.hive.registry().agents[id]?.sleeping) return;
      deps.control.steer(id, text); wakeDemand(id);
    },
    controlHalt: (id) => deps.control.halt(id),
    controlSnapshot: (id) => deps.control.snapshot(id),
    killAgent: (id) => {
      // The voice spine hands us a HIVE registry id, but the pty and worktree maps
      // are keyed by PTY id, and a renderer hire makes them differ (`pty-<id>`).
      // Killed under the bare hive id, the process, its worktree and the hive
      // archive all survived while the card below disappeared. Resolve first,
      // exactly like the breaker stop path does.
      const ptyId = ptyForAgent(id);
      if (!ptyId) return { ok: false, error: `no agent is live: ${id}` };
      const r = deps.ptyManager.kill(ptyId);
      teardownPty(ptyId, 'person');
      // A voice (MAIN-initiated) kill: the renderer never removed the card itself
      // (unlike a UI kill), so tell the floor to archive it. Mirrors hive:agentSpawned.
      // The card is keyed by the HIVE id, so the payload keeps the caller's id.
      try { liveWebContents()?.send('hive:agentArchived', { id }); } catch { /* window torn down */ }
      return r;
    },
    spawnAgent: async (opts) => {
      const o = opts as AgentSpawnOptions;
      // A main initiated spawn (a voice hire, a temp) has nobody at the card, so
      // a missing CLI installs itself as before (I2 keeps the card for a person's
      // own terminal, where the button is).
      const res = await spawnAgentCore({ ...o, installNow: true }, null);
      // The renderer roster is only mutated by renderer-initiated hires (AddAgentModal),
      // so a MAIN-initiated spawn is invisible on the floor until we broadcast it. The
      // renderer (useHive) builds the Agent card from this descriptor; addAgent is
      // idempotent so a renderer-initiated hire is never double-carded.
      if (res.ok) {
        try {
          // spawnAgentCore wrote the resolved provider and the final argv (default
          // model included) back onto `o`, so the card says what actually started.
          liveWebContents()?.send('hive:agentSpawned', spawnedCard({
            id: o.id,
            name: o.hive?.name,
            provider: o.provider ?? o.hive?.provider,
            cwd: res.worktreePath ?? o.cwd,
            command: o.command,
            args: o.args,
            role: o.hive?.role,
            worktreePath: res.worktreePath
          }));
        } catch { /* window torn down */ }
      }
      return res;
    },
    listMissions: () => { automationArming?.check(); return readConfig().missions ?? []; },
    // The spec carries lastFiredAt through from listMissions(), so a wholesale write
    // preserves the scheduler's stamps; edit_schedule is deliberate + rare.
    // Armed by the config write itself (automationArming), like every other door.
    saveMissions: (missions) => { writeConfig({ missions }); },
    // rt-12: register each voice dispatch so the watcher can detect its completion.
    trackDispatch: (d) => { try { deps.completionWatcher.track({ ...d, kind: 'dispatch' }); } catch { /* watcher unavailable */ } },
    // ── v0.3.4 full-control extensions ──
    controlResume: (id) => { deps.control.resume(id); wakeDemand(id); },
    controlAutoDelivery: (id, paused) => deps.control.pauseAutoDelivery(id, paused),
    controlGateTool: (id, toolName, on) => deps.control.gateTool(id, toolName, on),
    setArchived: (id, archived) => {
      if (!deps.hive.enabled()) return { ok: false, error: 'hive disabled' };
      deps.hive.setArchived(id, archived);
      // Unarchive used to send the id alone, and the renderer builds a whole card
      // from this descriptor: the row came back named after its raw id with no
      // engine and no folder. The registry record survives archiving, so ask it.
      const rec = deps.hive.registry().agents[id];
      try { liveWebContents()?.send(archived ? 'hive:agentArchived' : 'hive:agentSpawned', archived ? { id } : spawnedCard({ id, name: rec?.name, provider: rec?.provider, cwd: rec?.cwd, role: rec?.role })); } catch { /* window gone */ }
      return { ok: true };
    },
    // clear_context: hand the text to the renderer's queue so delivery rides every
    // existing gate (idle-only, boot grace, draft/picker safety).
    enqueueToAgent: (id, text) => {
      try { liveWebContents()?.send('realtime:enqueue', { agentId: id, text }); } catch { /* window gone */ }
    },
    getConfigValue: (key) => (readConfig() as unknown as Record<string, unknown>)[key],
    // False when the save was not written: a damaged or unreadable config.json skips it silently (R2).
    patchConfig: (patch) => {
      writeConfig(patch as Partial<HarnessConfig>);
      return configIntegrityIssues().length === 0;
    }
  });
}
