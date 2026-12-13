/** Starting an agent: the hook transport, the spawn core, demand wakes and the shared start path (split out of main/index.ts). */
import { localDemandAllowed } from '../shared/localDemand';
import { DemandWakeGate, demandCardOf } from './demandStart';
import { app } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { notePaidKey } from './gatewayService';
import { createSpawnAgent, type AgentSpawnOptions, type SpawnResult } from '../core/spawnAgent';
import { readConfig, ensureClaudePermissionsAccepted, modelForRole } from './config';
import type { CodexWaitingFolder } from '../shared/codexFolders';
import { findCodexHomeForSession } from '../core/codexHome';
import { chooseHookTransport, claudeVersionOnce, httpHookAllowlistReason, type HookTransport } from './hookTransport';
import * as integrations from './integrations';
import { QUICK_EXIT_MS } from '../shared/agentLive';
import { enableCodexRemoteForSpawn } from './codexRemoteSpawn';
import { pendingCliSetup, sendCliSetup, pendingInstallRelaunch, pendingCliMissing, endCliSetup, sendCliMissing, agentRuns, watchSignIn, holdForCodexFolders, probeCodexFolders, commitCodexHold } from './cliSetupFlow';
import { switchClear } from './contextRequests';
import { syncKeepAwake } from './missions';
import { ptyForAgent, breakerToast } from './floorBeats';
import type { MainContext } from './index';
import { AccountStartGate, type StartTurn } from './accountStartGate';
import { claudeAccountKey } from '../shared/claudeAccountKey';
import { homedir } from 'node:os';
import type { AgentProvider } from '../shared/agentProvider';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type AgentStartDeps = Pick<MainContext, 'agentDemand' | 'BACKEND_KEY_ENV' | 'brokerGrants' | 'hive' | 'hookServer' | 'knowledge' | 'launchEnvReady' | 'loginWatcher' | 'memory' | 'providerKeyRef' | 'ptyManager' | 'ptyOwners' | 'ptyToAgent' | 'restoreSlowSeq' | 'roster' | 'skillsOffAtLaunch' | 'skillsResourceDir' | 'workerWake' | 'worktreeBases' | 'worktreeFinalizing' | 'worktreeOrigins' | 'worktreePaths'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: AgentStartDeps;
export function initAgentStart(main: AgentStartDeps): void {
  deps = main;
}

/** 0.5.5 perf, item 6: native http hooks for this Claude spawn, or the command
 *  hooks and the reason (hookTransport.ts). The version probe runs the same
 *  binary the terminal is about to launch, once per binary per app run. */
async function claudeHookTransport(command: string, cwd: string): Promise<HookTransport> {
  await deps.launchEnvReady();
  const endpoint = deps.hookServer.httpEndpoint();
  if (!endpoint) return chooseHookTransport({ endpoint, version: null, allowlistReason: null });
  const bin = command.trim().split(/\s+/)[0] || command;
  const binPath = deps.ptyManager.commandPath(bin);
  const version = binPath ? await claudeVersionOnce(binPath, deps.ptyManager.childEnv()) : null;
  return chooseHookTransport({
    endpoint,
    version,
    allowlistReason: httpHookAllowlistReason(cwd, { configDir: process.env.CLAUDE_CONFIG_DIR })
  });
}
/** Core agent-spawn logic, now in src/core/spawnAgent.ts:
 *  provider inference, the missing-CLI installer short-circuit, git-worktree
 *  isolation, hive provisioning, model/resume flags, and the final PTY spawn.
 *  Called by the `pty:spawn` IPC handler and the god-triggered ephemeral-worker
 *  watcher (which has no renderer `evt`). `owner` is the window that should
 *  receive this PTY's output (null → the primary window). Bound on first use,
 *  so every index.ts object it reads exists by then. */
let boundSpawnAgent: ((opts: AgentSpawnOptions, owner: Electron.WebContents | null) => Promise<SpawnResult>) | null = null;
export function spawnAgentCore(opts: AgentSpawnOptions, owner: Electron.WebContents | null): Promise<SpawnResult> {
  return startAgent(opts, owner);
}
/** One lifecycle per office. A terminal view only reads its existing xterm buffer. */
export function keepDemandScreen(ptyId: string): void {
  const id = deps.ptyToAgent.get(ptyId);
  const root = deps.hive.root();
  if (!id || !root) return;
  try { writeFileSync(join(root, 'agents', id, 'sleep-screen.ansi'), deps.ptyManager.tail(ptyId), 'utf8'); } catch { /* screen is a cache */ }
}
/** Automatic wakes only: no start of one who never started here while their folder is missing, and none again for a
 *  while after a failed start (demandStart.ts). A person's own start does not ask it. */
const demandGate = new DemandWakeGate({
  log: (e) => { try { if (deps.hive.enabled()) deps.hive.appendLog(e); } catch { /* log only */ } }
});
export function wakeDemand(id: string): void {
  const reg = deps.hive.registry();
  const snap = deps.roster.read();
  if (!localDemandAllowed(id, reg.agents[id], snap, reg.godId)) return;
  if (!demandGate.mayWake(id, reg.agents[id], demandCardOf(snap, id))) return;
  void deps.agentDemand.wake(id).then(() => demandGate.started(id), (e) => {
    demandGate.failed(id, String(e));
    console.warn('[agent-demand]', id, String(e));
  });
}
export function demandBeat(): void {
  const reg = deps.hive.registry();
  for (const id of Object.keys(reg.agents)) {
    if (deps.hive.inboxBacklog(id) > 0 && reg.agents[id]?.role !== 'temp') wakeDemand(id);
    const pty = ptyForAgent(id);
    if (pty) deps.agentDemand.touch(id, deps.ptyManager.lastOutputAt(pty) ?? 0);
  }
  void deps.agentDemand.tick(Object.keys(reg.agents)).catch((e) => console.warn('[agent-sleep]', String(e)));
}
/** Agents that share a Claude account start one after another (accountStartGate.ts); every start below waits its
 *  turn right before its pty. Delayed starts are logged as `start-staggered`. */
const accountGate = new AccountStartGate({
  log: (e) => { try { if (deps.hive.enabled()) deps.hive.appendLog({ ...e }); } catch { /* log only */ } }
});
/** An agent's hook (index.ts hook sink): one that proves an API round trip finished frees its account for the next. */
export function accountHookSeen(agentId: string, event: string | undefined): void {
  accountGate.noteHook(agentId, event);
}
/** An agent's process exited (ptyExit.ts): the next start on its account may go. */
export function accountPtyExited(agentId: string): void {
  accountGate.exited(agentId);
}
/** The app is quitting (index.ts, before its ptys are killed): every waiting start and every later one is refused. */
export function closeAccountGate(): void {
  accountGate.close();
}
/** Wait for this run's turn on its Claude account folder (shared/claudeAccountKey.ts): agents here, and the
 *  secretary's headless follow-up runs (index.ts). At once for a run that is not Claude. */
export function accountStartTurn(runId: string, command: string, env: Record<string, string | undefined>, provider: AgentProvider | undefined): Promise<StartTurn> {
  return accountGate.enter(claudeAccountKey(command, env, provider, homedir()), runId);
}
function startAgent(opts: AgentSpawnOptions, owner: Electron.WebContents | null): Promise<SpawnResult> {
  boundSpawnAgent ??= createSpawnAgent<Electron.WebContents>({
    ptyManager: deps.ptyManager, launchEnvReady: deps.launchEnvReady, ptyOwners: deps.ptyOwners, loginWatcher: deps.loginWatcher, enableCodexRemoteForSpawn, ptyToAgent: deps.ptyToAgent,
    pendingInstallRelaunch, pendingCliMissing, sendCliMissing, pendingCliSetup, agentRuns, watchSignIn,
    endCliSetup, sendCliSetup, hive: deps.hive, workerWake: deps.workerWake, memory: deps.memory, knowledge: deps.knowledge,
    nextRestoreSlowSeq: () => ++deps.restoreSlowSeq,
    isPackaged: () => app.isPackaged,
    worktreePaths: deps.worktreePaths, worktreeOrigins: deps.worktreeOrigins, worktreeBases: deps.worktreeBases, worktreeFinalizing: deps.worktreeFinalizing, brokerGrants: deps.brokerGrants, BACKEND_KEY_ENV: deps.BACKEND_KEY_ENV,
    providerKeyRef: deps.providerKeyRef, syncKeepAwake, breakerToast, skillsResourceDir: deps.skillsResourceDir, findCodexHomeForSession,
    claudeHookTransport, readConfig, ensureClaudePermissionsAccepted, modelForRole, integrations,
    // 0.5.8: the Codex folder hold, the switch of work clear and the skills started off are this app's.
    codexHold: {
      hold: holdForCodexFolders,
      probe: probeCodexFolders,
      commit: (id, probe, held, holder, card) => commitCodexHold(id, probe as CodexWaitingFolder[], held, holder, card)
    },
    noteSpawn: (agentId) => {
      switchClear.noteSpawn(agentId);
      // 0.5.8 crash loop guard (src/shared/agentLive.ts): a run that is still up
      // after QUICK_EXIT_MS has lasted, so its quick exit count goes back to none.
      // Here rather than at its exit because a quit ends it with no exit at all.
      const ptyAtSpawn = ptyForAgent(agentId);
      setTimeout(() => {
        if (ptyAtSpawn && ptyForAgent(agentId) === ptyAtSpawn && deps.hive.enabled()) {
          try { deps.hive.noteEndedOnItsOwn(agentId, null); } catch { /* best-effort */ }
        }
      }, QUICK_EXIT_MS).unref?.();
    },
    startedWithSkillsOff: (agentId, folders) => { deps.skillsOffAtLaunch.set(agentId, folders); },
    notePaidKey,
    accountStartTurn
  });
  return boundSpawnAgent(opts, owner);
}
