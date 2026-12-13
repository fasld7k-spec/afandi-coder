/** IPC for the hive: registry, board, tasks, messages, agent state and wakes (split out of main/index.ts). */
import { ipcMain } from 'electron';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { archiveProject, deleteProject, readProjects, saveProject, startMeeting } from '../projectsStore';
import { deleteMachine, lastSnapshots, probeMachine, readMachines, runAction, saveMachine, sshHosts, localOs } from '../machines';
import { fullBuildBuild, fullBuildList, fullBuildStart, fullBuildStop } from '../fullBuildStore';
import { costTableNow, modelKeyOf, withPlanEstimate } from '../modelCostStore';
import { recentTurns, TURN_KEEP_MS } from '../../core/turnLog';
import { workCards } from '../../shared/cardProgress';
import { agentBuildList, agentBuildSet } from '../agentBuildStore';
import { clearOwnerQueued, setOwnerQueued } from '../ownerQueue';
import { appendOrder, readOrders } from '../ordersLog';
import { listMinutes, readInboxState, writeInboxState } from '../inboxState';
import type { HiveMessage, HiveTask, HumanQAChange, HumanQARef } from '../hive';
import { readAgentUsage, readContextTokens } from '../transcript';
import { switchClear, inboxWakeFor, askedHandoffFor, codexSizeHandoffFor } from '../contextRequests';
import { bootGate } from '../missions';
import { readConfig, writeConfig } from '../config';
import { makeManager } from '../managerSwap';
import { CapabilityService } from '../agentCapabilities';
import { redactSecrets } from '../../shared/redactSecrets';
import { forgetStuckSender, noteStuckReport } from '../agentProblems';
import { pickVoiceClip } from '../../shared/voiceMood';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type HiveIpcDeps = Pick<MainContext, 'agentDemand' | 'breaker' | 'historyService' | 'hive' | 'hookServer' | 'skillsResourceDir' | 'telemetry' | 'wakeFiling' | 'workerWake'>;

/** The "tasks" array of the board as hive.tasks() answers it; an empty one for anything else. */
function tasksOf(board: unknown): readonly unknown[] {
  const list = board && typeof board === 'object' ? (board as { tasks?: unknown }).tasks : undefined;
  return Array.isArray(list) ? list : [];
}

export function registerHiveIpc(deps: HiveIpcDeps): void {
  // ─── IPC: hive, control, memory, files and git (this computer) ──────────────
  // Every core call is answered here, by this computer's own hive and stores.
  ipcMain.handle('hive:registry', () => deps.hive.registry());
  // Plan 9 Dec, Phase 3: each window's stuck queued messages per agent, for fleet.json `problems`.
  const stuckSenders = new Set<number>();
  ipcMain.on('hive:stuckReport', (evt, counts: unknown) => {
    const id = evt.sender.id;
    noteStuckReport(id, counts);
    if (!stuckSenders.has(id)) {
      stuckSenders.add(id);
      evt.sender.once('destroyed', () => { stuckSenders.delete(id); forgetStuckSender(id); });
    }
  });
  ipcMain.handle('hive:renameAgent', (_evt, id: unknown, name: unknown) => {
    if (typeof id !== 'string' || typeof name !== 'string') return { ok: false, error: 'Invalid rename request' };
    return deps.hive.renameAgent(id, name);
  });
  // Make another agent the manager: hive files and config only (managerSwap.ts).
  ipcMain.handle('hive:makeManager', (_evt, id: unknown, req: unknown) => {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'bad id' };
    const r = (req && typeof req === 'object' ? req : {}) as Record<string, unknown>;
    try {
      return makeManager({ hive: deps.hive, readConfig, writeConfig }, id, {
        model: typeof r.model === 'string' && r.model ? r.model : undefined,
        command: typeof r.command === 'string' ? r.command : undefined,
        dryRun: r.dryRun === true
      });
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  });
  ipcMain.handle('hive:setAgentHold', (_evt, id: unknown, hold: unknown) => {
    if (typeof id !== 'string' || typeof hold !== 'boolean') return { ok: false, error: 'Invalid hold request' };
    return deps.hive.setAgentHold(id, hold);
  });
  ipcMain.handle('hive:wake', async (_evt, id: unknown) => {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'invalid id' };
    try { await deps.agentDemand.wake(id); return { ok: true }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  });
  ipcMain.handle('hive:board', () => deps.hive.board());
  ipcMain.handle('hive:tasks', () => deps.hive.tasks());
  ipcMain.handle('hive:tasksSince', (_evt, since: unknown) => deps.hive.tasksSince(typeof since === 'string' ? since : ''));
  ipcMain.handle('hive:ticketPrefix', () => deps.hive.ticketMeta(deps.hive.tasks()).prefix);
  ipcMain.handle('hive:tasksArchive', () => deps.hive.tasksArchive());
  // The work card over each employee on the floor (shared/cardProgress.ts): its card, stage and progress.
  // A failure answers [] (no cards); the first one is logged, not every poll's.
  let workCardsFailed = false;
  ipcMain.handle('hive:workCards', () => {
    try {
      const now = Date.now();
      return workCards({ now, cards: tasksOf(deps.hive.tasks()), turns: recentTurns(now - TURN_KEEP_MS), modelOf: modelKeyOf, table: costTableNow() });
    } catch (e) {
      if (!workCardsFailed) { workCardsFailed = true; console.error('[hive:workCards]', e); }
      return [];
    }
  });
  ipcMain.handle('hive:log', (_evt, n: unknown) => deps.hive.logTail(typeof n === 'number' ? n : 200));
  ipcMain.handle('hive:memory', (_evt, id: unknown) => (typeof id === 'string' ? deps.hive.memory(id) : ''));
  ipcMain.handle('hive:inbox', (_evt, id: unknown) => (typeof id === 'string' ? deps.hive.inbox(id) : []));
  ipcMain.handle('hive:inboxPath', (_evt, id: unknown) => (typeof id === 'string' ? deps.hive.inboxPath(id) : null));
  ipcMain.handle('hive:messages', (_evt, opts: unknown) =>
    deps.hive.voiceMessages(opts && typeof opts === 'object' ? (opts as Parameters<typeof deps.hive.voiceMessages>[0]) : {}));
  ipcMain.handle('hive:send', (_evt, partial: Partial<HiveMessage>, from: unknown) => {
    if (!deps.hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
    const sender = typeof from === 'string' ? from : 'system';
    const msg = deps.hive.send(partial ?? {}, sender);
    return { ok: true, message: msg };
  });
  ipcMain.handle('hive:addTask', (_evt, task: unknown) => {
    if (!task || typeof task !== 'object' || Array.isArray(task) || typeof (task as { id?: unknown }).id !== 'string') {
      return { ok: false, error: 'invalid task' };
    }
    if (!deps.hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
    return { ok: deps.hive.addTask(task as HiveTask) };
  });
  ipcMain.handle('hive:patchTask', (_evt, id: unknown, patch: unknown) => {
    if (typeof id !== 'string' || !id || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, error: 'invalid task patch' };
    }
    if (!deps.hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
    return { ok: deps.hive.patchTask(id, patch as Partial<Omit<HiveTask, 'id'>>) };
  });
  ipcMain.handle('hive:patchTasks', (_evt, patches: unknown) => {
    if (!Array.isArray(patches)) return { ok: false, applied: [], error: 'invalid task patches' };
    if (!deps.hive.enabled()) return { ok: false, applied: [], error: 'hive disabled (no harnessHome)' };
    const list = patches.filter((p): p is { id: string; patch: Partial<Omit<HiveTask, 'id'>> } =>
      !!p && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string'
      && !!(p as { patch?: unknown }).patch && typeof (p as { patch?: unknown }).patch === 'object');
    return { ok: true, applied: deps.hive.patchTasks(list) };
  });
  ipcMain.handle('hive:answerQuestion', (_evt, taskId: unknown, ref: unknown, change: unknown) => {
    if (typeof taskId !== 'string' || !taskId) return { ok: false, error: 'invalid task id' };
    if (!deps.hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
    const [r] = deps.hive.answerQuestions([{ taskId, ref: ref as HumanQARef, change: change as HumanQAChange }]);
    return r?.ok ? { ok: true } : { ok: false, error: r?.error ?? 'invalid' };
  });
  ipcMain.handle('hive:answerQuestions', (_evt, items: unknown) => {
    if (!Array.isArray(items)) return { ok: false, applied: [], error: 'invalid answers' };
    if (!deps.hive.enabled()) return { ok: false, applied: [], error: 'hive disabled (no harnessHome)' };
    const results = deps.hive.answerQuestions(items as Array<{ taskId: string; ref: HumanQARef; change: HumanQAChange }>);
    const failed = results.find((r) => !r.ok);
    return { ok: !failed, applied: results.filter((r) => r.ok).map((r) => r.taskId), ...(failed ? { error: failed.error ?? 'invalid' } : {}) };
  });
  ipcMain.handle('hive:deleteTask', (_evt, id: unknown) => {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'invalid task id' };
    if (!deps.hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
    return { ok: deps.hive.deleteTask(id) };
  });
  ipcMain.handle('hive:setArchived', (_evt, id: unknown, archived: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    if (!deps.hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
    deps.hive.setArchived(id, archived === true);
    return { ok: true };
  });
  ipcMain.handle('hive:patchAgentRole', (_evt, id: unknown, role: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    if (typeof role !== 'string') return { ok: false, error: 'invalid role' };
    if (!deps.hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
    return deps.hive.patchAgentRole(id, role);
  });
  // Projects, their teams and the meeting room (owner, 2026-12-08; shared/projects.ts).
  ipcMain.handle('projects:list', () => readProjects(deps.hive));
  ipcMain.handle('projects:save', (_evt, p: unknown) => saveProject(deps.hive, p));
  ipcMain.handle('projects:delete', (_evt, id: unknown) => deleteProject(deps.hive, id));
  ipcMain.handle('projects:archive', (_evt, id: unknown, archived: unknown) => archiveProject(deps.hive, id, archived));
  ipcMain.handle('projects:meeting', (_evt, id: unknown, agenda: unknown, durationMs: unknown) => startMeeting(deps.hive, id, agenda, durationMs));
  // Test machines (shared/machines.ts): This PC and the SSH machines, their live usage and maintenance.
  ipcMain.handle('machines:list', () => ({ machines: readMachines(deps.hive.root()), localOs: localOs(), snapshots: lastSnapshots() }));
  ipcMain.handle('machines:save', (_evt, m: unknown) => saveMachine(deps.hive, m));
  ipcMain.handle('machines:delete', (_evt, id: unknown) => deleteMachine(deps.hive, id));
  ipcMain.handle('machines:probe', (_evt, id: unknown, force: unknown) => probeMachine(deps.hive, id, force === true ? 0 : 4000));
  ipcMain.handle('machines:action', (_evt, id: unknown, action: unknown, opts: unknown) => runAction(deps.hive, id, action, opts));
  ipcMain.handle('machines:sshHosts', () => sshHosts());
  // Full Build (shared/fullBuild.ts): the chat header's state, and the owner's three buttons.
  // G4: a build being discussed carries the app's estimate of its "staff" line, shown beside Build it.
  ipcMain.handle('fullbuild:list', () => fullBuildList(deps.hive).map(withPlanEstimate));
  ipcMain.handle('fullbuild:start', (_evt, input: unknown) => fullBuildStart(deps.hive, input));
  ipcMain.handle('fullbuild:build', (_evt, id: unknown) => fullBuildBuild(deps.hive, id));
  ipcMain.handle('fullbuild:stop', (_evt, id: unknown) => fullBuildStop(deps.hive, id));
  // Full Build per agent (shared/agentBuild.ts): the switch in the chat headers, and each window's list of agents the
  // owner has a message queued for (ownerQueue.ts; a closed window's list goes with it).
  ipcMain.handle('agentbuild:list', () => agentBuildList(deps.hive));
  ipcMain.handle('agentbuild:set', (_evt, agentId: unknown, on: unknown) => {
    try { return agentBuildSet(deps.hive, agentId, on === true); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  });
  const ownerQueueSenders = new Set<number>();
  ipcMain.handle('agentbuild:ownerQueued', (evt, agentIds: unknown) => {
    const id = evt.sender.id;
    setOwnerQueued(agentIds, `wc:${id}`);
    if (!ownerQueueSenders.has(id)) {
      ownerQueueSenders.add(id);
      evt.sender.once('destroyed', () => { ownerQueueSenders.delete(id); clearOwnerQueued(`wc:${id}`); });
    }
  });
  // The order line's log (<hive>/orders.json, ordersLog.ts): the receipts button reads it.
  ipcMain.handle('orders:list', () => readOrders(deps.hive.root()));
  ipcMain.handle('orders:append', (_evt, entry: unknown) => appendOrder(deps.hive.root(), entry));
  // The Inbox's own state (<hive>/inbox-state.json, inboxState.ts): pins, archive (30-day history),
  // snoozes, quiet hour; and the meeting minutes of the last 30 days it lists.
  ipcMain.handle('inbox:state:get', () => readInboxState(deps.hive.root()));
  ipcMain.handle('inbox:state:set', (_evt, state: unknown) => writeInboxState(deps.hive.root(), state));
  ipcMain.handle('inbox:minutes', () => listMinutes(deps.hive.root()));
  // One of an agent's recorded voice lines (<harnessHome>/voices/<id>/*.mp3, tools/voices), at random,
  // as a data URL the floor plays when the agent is clicked; null when it has none. `mood`
  // (shared/voiceMood.ts) picks a `<mood>-*.mp3` clip, falling back to the older unprefixed ones.
  ipcMain.handle('hive:voiceClip', (_evt, id: unknown, mood?: unknown) => {
    const root = deps.hive.root();
    if (!root || typeof id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(id) || id.startsWith('.')) return null;
    try {
      const dir = join(dirname(root), 'voices', id);
      const pick = pickVoiceClip(readdirSync(dir), mood);
      if (!pick) return null;
      return 'data:audio/mpeg;base64,' + readFileSync(join(dir, pick)).toString('base64');
    } catch { return null; }
  });
  ipcMain.handle('hive:archivedAtBoot', () => bootGate.snapshot());
  ipcMain.handle('hive:heldAtBoot', () => bootGate.heldAtBoot());
  ipcMain.handle('hive:history', (_evt, req: unknown) => deps.historyService.page(req));
  // The workspace's Skills & MCP tab (agentCapabilities.ts): what one agent has in its
  // project and what its transcript shows it used. Names only, never a key.
  const capabilities = new CapabilityService({
    agent: (id) => {
      const agents = deps.hive.enabled() ? deps.hive.registry().agents : undefined;
      const a = agents && Object.hasOwn(agents, id) ? agents[id] : undefined;
      return a ? { provider: a.provider, cwd: a.cwd } : null;
    },
    agentDir: (id) => (deps.hive.root() ? deps.hive.agentDir(id) : null),
    config: () => readConfig(),
    transcript: (id) => deps.historyService.resolve(id),
    codexHomeFor: (id) => {
      const root = deps.hive.root();
      const agents = root ? deps.hive.registry().agents : undefined;
      return root && agents && Object.hasOwn(agents, id) && agents[id]?.provider === 'codex' ? join(root, 'agents', id, '.codex') : null;
    },
    bundledSkillsDir: () => deps.skillsResourceDir(),
    redact: redactSecrets
  });
  ipcMain.handle('hive:agentCapabilities', (_evt, agentId: unknown) => {
    try { return capabilities.get(agentId); } catch (e) { console.error('[capabilities]', e); return { ok: false, reason: 'no-agent' }; }
  });
  ipcMain.handle('hive:agentUsage', (_evt, cwd: unknown) => (typeof cwd === 'string' ? readAgentUsage(cwd) : null));
  ipcMain.handle('hive:agentContext', (_evt, agentId: unknown) => {
    if (typeof agentId !== 'string') return null;
    const tp = deps.hookServer.transcriptPath(agentId);
    if (!tp) return null;
    return readContextTokens(tp) ?? 0;
  });
  ipcMain.handle('hive:agentContextLimit', (_evt, agentId: unknown) =>
    (typeof agentId === 'string' ? deps.hookServer.contextFor(agentId)?.limit ?? null : null));
  ipcMain.handle('hive:agentDirectory', () => {
    if (!deps.hive.enabled()) return { godId: null, agents: [] };
    const reg = deps.hive.registry();
    const snap = deps.telemetry.snapshot();
    const usageById = new Map(snap.usage.map((u) => [u.agentId, u]));
    const now = Date.now();
    const agents = Object.entries(reg.agents).map(([id, a]) => {
      const u = usageById.get(id);
      const spans = snap.spans[id] ?? [];
      const tokens = u ? u.input + u.output + u.cacheRead + u.cacheCreation : 0;
      const ctx = deps.hookServer.contextFor(id);
      return {
        id,
        name: a.name,
        role: a.role ?? (a.isGod ? 'orchestrator' : 'agent'),
        provider: a.provider ?? 'claude',
        model: u?.model ?? null,
        status: a.status ?? 'idle',
        cwd: a.cwd ?? null,
        cwdValid: a.cwdValid ?? null,
        archived: !!a.archived,
        isGod: !!a.isGod,
        isAssistant: !!a.isAssistant,
        isSecretary: !!a.isSecretary,
        sessionId: a.sessionId ?? null,
        hasMemory: deps.hive.hasMemory(id),
        inboxBacklog: deps.hive.inboxBacklog(id),
        breaker: deps.breaker.levelFor(id),
        tokens,
        usd: u ? Number(u.usd.toFixed(4)) : 0,
        lastTool: spans.length ? spans[spans.length - 1].tool : null,
        lastActiveSecAgo: u ? Math.round((now - u.ts) / 1000) : null,
        contextTokens: ctx?.tokens ?? null,
        contextLimit: ctx?.limit ?? null,
        contextPct: ctx && ctx.limit > 0 ? Math.round((ctx.tokens / ctx.limit) * 100) : null
      };
    });
    return { godId: reg.godId, agents };
  });
  // 0.5.6: the wake as it is to be typed right now, asked for by the renderer's
  // drain at delivery. Null: nothing is pending that an earlier wake has not
  // already carried, so the queued wake is dropped.
  ipcMain.handle('hive:wakeText', (_evt, id: unknown) => (typeof id === 'string' ? inboxWakeFor(id) : null));
  // trigger-prompt-058: mail a wake typed with no proof it was taken (WakeFiling.unconfirmed). Said on the agent's
  // queue, and typed again only on the person's word (Type again): the watchdog's next wake prints it, once.
  ipcMain.handle('hive:wakeUnconfirmed', (_evt, id: unknown) =>
    (typeof id === 'string' ? deps.wakeFiling.unconfirmed(id, deps.hive.inbox(id)).map((m) => String(m.id)) : []));
  ipcMain.handle('hive:wakeRetry', (_evt, id: unknown) => {
    if (typeof id !== 'string') return [];
    const ids = deps.wakeFiling.retry(id);
    if (ids.length) {
      deps.workerWake.unannounce(id);
      try { deps.hive.appendLog({ kind: 'wake-retry', agentId: id, ids }); } catch { /* the log is best effort */ }
    }
    return ids;
  });
  // 0.5.6: the window asks this before it types the clear it queued behind a
  // hand off request. `go`, `hold` (a sub agent is open, no ceiling) or `drop`
  // (the switch ended: a wake went in first, or the context is already clear).
  ipcMain.handle('hive:switchClearGate', (_evt, id: unknown) => (typeof id === 'string' ? switchClear.clearGate(id) : 'drop'));
  // A Codex conversation file too large (0.5.6): the hand off request the window
  // queues in front of the clear, or null when none may go now.
  ipcMain.handle('hive:codexSizeClearText', (_evt, id: unknown) => (typeof id === 'string' ? askedHandoffFor(id) ?? codexSizeHandoffFor(id) : null));
}
