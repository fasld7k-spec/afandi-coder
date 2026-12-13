// Afandi Coder — Copyright (c) 2026 م.سيد أفندي — https://sayedafandy.com/ — MIT licence (see LICENSE and NOTICE).
// First, for its side effect: the office's data folder is registered before any
// other module here is evaluated (src/core/paths.ts).
import './electronPaths';
import { savingsMissions } from '../shared/savingsMode';
import { AgentDemand } from '../core/agentDemand';
import { demandStartPlan } from './demandStart';
import { isOfficeStaff } from '../shared/officeStaff';
import { tokenizeCommand } from '../shared/commandLine';
import { officePaths } from '../core/paths';
import { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileBackedMessage } from './submitMessageFile';
import { PtyManager } from './pty';
import { setGitPrivateRoot } from '../core/gitSafe';
import { createElectronHost } from './electronHost';
import { installProcessHealth, logHealthEvent, logQuitPromptDecision } from './rendererHealth';
import { startCrashRecords, startMemorySamples } from './crashRecords';
import { AgentLedger, sweepStaleAgents, takePreviousLedger } from './staleAgents';
import { CodexDaemons } from './codexDaemons';
import { shellPathGeneration, shellPathReady } from './shellEnv';
import { RealtimeFloorWatcher } from './realtimeFloorWatcher';
import { readConfig, writeConfig, onConfigWritten, ensureHarnessHome, type ScheduledMission, pruneRecentHivesOnDisk } from './config';
import { createContextTriggerTimer } from '../core/contextTriggerTimer';
import { applyGraphicsModeAtStartup, logGraphicsWhenKnown, watchGpuReports } from './graphics';
import { HistoryService } from './historyService';
import { sessionTurnRead } from './sessionTurn';
import { createMissionScheduler, mergeSavedMissions } from './automationArming';
import { HiveManager, redactSecrets } from './hive';
import { HookServer } from '../core/hookServer';
import { fanOutHookSink } from './hookSink';
import { claudeVersionOnce } from './hookTransport';
import { PtySubmitter, TerminalProbes } from './ptySubmit';
import type { WindowVisibility } from './windowVisibility';
import { registerFloorIpc, setFloorSpawner, type FloorGateDeps } from './floorGate';
import { parseFloorArgs, floorDataDirFor, floorSpawnPlan, floorSpawnEnv, seedFloorConfig } from './floorArgs';
import { setSharedDataDir, sharedDataDir, isFloorProcess } from './sharedData';
import { claimFloorNumber, releaseFloorNumber } from './floorNumber';
import { pidAlive } from './floorLock';
import { CircuitBreaker } from './breaker';
import { CumulativeSampleGate, type AgentUsageSample, type UsageProvider } from './usage';
import { MemoryManager } from './memory';
import { MemorySearchService } from './memorySearchService';
import { writeMemoryGate } from './memoryGate';
import Database from 'better-sqlite3';
import { codexMemoryOnFor } from '../shared/codexMemory';
import { KnowledgeManager } from './knowledge';
import { MemoryReflector, type ReflectSettings } from './reflect';
import { HandoffJob } from './handoffJob';
import { PersistStore } from './db';
import { stopTaskHygiene } from './taskHygiene';
import { stopCodexSessionPrune } from './codexSessionPrune';
import type { WorkerResult } from '../shared/workerHistory';
import { missionSummary, processConnectionRequests, type ConnDeps } from './connectionRequests';
import { registerRealtimeIpc } from './realtime';
import { initCompletionWatcher } from './realtimeCompletionWatcher';
import type { TaskCard, InboxMessage } from './realtimeCompletionWatcher';
import { TelemetryCollector } from './telemetry';
import { CodexUsageScheduler } from './codexUsage';
import { AgyUsageScheduler } from './agyUsage';
import { UsageLimits, engineEnv } from './usageLimits';
import { limitAccountsOf } from '../shared/usageLimits';
import { limitsAnswer } from '../shared/limitsText';
import { LIMIT_HIT_REASON, type TwinAgent } from '../shared/limitHit';
import { alertOwner, registerPhoneAlertsIpc } from './ipc/phoneAlertsIpc';
import { registerPrayerIpc, prayerRecheck, prayerSuspend } from './ipc/prayerIpc';
import { installNotifier, setToastIdentity, type NotifierWiring } from './notifierWiring';
import { emitAttention, onAttention } from './notifier';
import { attentionFromChat, phoneAlertOf } from './attentionSources';
import { initPrFlow } from './prWiring';
import { readProjects } from './projectsStore';
import { LimitWatch } from './limitWatch';
import { createAutoRecover, startAutoRecoverBeat } from './autoRecoverWiring';
import { CostLedgerTotals } from './costLifetime';
import { IntegrationBroker } from './integrationBroker';
import { BrokerGrants } from './brokerAccess';
import { agentSecretsRoute } from './agentSecrets';
import * as integrations from './integrations';
import { guardNavigation } from './navigationGuard';
import { debugSwitch, devRendererUrl, floorFoldersAllowed, floorRefusedWords, FLOOR_REFUSED_TITLE } from './packagedRoads';
import { RosterStore, meetingRosterRow, rosterEnrollMeta } from './roster';
import { ControlRegistry } from './control';
import { WorkerWakeWatchdog } from './workerWake';
import { spawnedCard } from '../shared/spawnedCard';
import { IdeDirtyLedger, ideQuitWarning } from '../shared/ideBuffers';
import { WakeFiling } from './wakeFiling';
import { MidTurnMail } from './midTurnMail';
import { PersonSteer } from './personSteer';
import { FounderTurns } from './founderTurn';
import { ChatLogStore } from './chatLogStore';
import { ChatGroupStore } from './chatGroupStore';
import { ChatRecorder, mailSender } from './chatRecorder';
import { classifyTyped } from '../shared/chatLog';
import { MeetingStore } from './meetingStore';
import { createMemberHealth, memberLaunchOf } from './meetingHealth';
import { secretaryCard, sweepRunScratch } from './meetingSecretary';
import { SecretaryRuns, runEnv, spawnEngineRun } from './secretaryRuns';
import { saveResearchPaper } from './researchSave';
import { noteFailure } from '../core/failureLog';
import { commandForExplicitProvider } from '../shared/agentProvider';
import { createEngineModels } from '../core/engineModels';
import { startModelGuide } from './modelGuide';
import { estimateAnswer } from './modelCostStore';
import { checkSignedIn, hasSignInCheck } from './cliReadiness';
import { CliLoginWatcher } from './cliLoginWatcher';
import { isFloorState, type FloorState } from '../shared/hivePicker';
import { TokenUsage } from './tokenUsage';
import { LiveCountGuard } from './liveCount';
import { initCodexRemoteSpawn, runCodexDaemonCommand } from './codexRemoteSpawn';
import { initCliSetupFlow, pendingCliSetup, agentRuns } from './cliSetupFlow';
import { askedClear, askedCompact, initContextRequests, loginPastOnHook, switchClear } from './contextRequests';
import { initWorkerTeardown, teardownPty } from './workerTeardown';
import { installPtyExitHandler } from './ptyExit';
import { initMissions, fireMission, contextRule, CONTEXT_LAST_RUN_KV_KEY, emitContextTrigger, stopAutomationArming, clearMissionTimers, clearContextTimers, automationArming, syncMissions } from './missions';
import { initFloorBeats, ptyForAgent, breakerToast, armHeartbeat, writeFleetSnapshot } from './floorBeats';
import { initWindows, liveWebContents, allLiveWebContents, primaryWindow, createWindow, applyOfficeLabel, installAppMenu } from './windows';
import { initAgentStart, keepDemandScreen, spawnAgentCore, accountHookSeen, accountStartTurn, closeAccountGate } from './agentStart';
import { initSpawnRequests, type SpawnRequest, stopEphemeralWorkerWatcher } from './spawnRequests';
import { initHiveServices, bootstrapHiveServices, onSystemResume } from './hiveServices';
import { registerPtyIpc } from './ipc/ptyIpc';
import { registerIntegrationsIpc } from './ipc/integrationsIpc';
import { registerConfigIpc } from './ipc/configIpc';
import { registerHiveIpc } from './ipc/hiveIpc';
import { registerMemoryIpc } from './ipc/memoryIpc';
import { registerChatIpc } from './ipc/chatIpc';
import { registerChatGroupIpc } from './ipc/chatGroupIpc';
import { registerMeetingIpc } from './ipc/meetingIpc';
import { registerControlIpc } from './ipc/controlIpc';
import { registerChangesIpc } from './ipc/changesIpc';
import { CheckpointStore, promptHead } from './checkpoints';
import { repoBaseFor } from './git';
import { registerFilesIpc } from './ipc/filesIpc';
import { registerAppIpc } from './ipc/appIpc';
import { registerRealtimeActions } from './ipc/realtimeWiring';
import { initHires, handleDeepLink } from './hires';
import { fullBuildOnStop } from './fullBuildStore';
import { agentBuildOnStop } from './agentBuildStore';
import { AgentBuildFiles } from './agentBuildFiles';
import { ownerQueued } from './ownerQueue';
import { randomBytes } from 'node:crypto';
import { GatewayStore } from './gatewayStore';
import { createGatewayRoutes } from './gatewayService';
import { discoveryPath, publishDiscovery, removeDiscovery } from './gatewayDiscovery';
import { claudeCandidates, ensureRegistered, mcpEntryFor, pickClaude, writeMcpScript } from './gatewayRegister';
import { GATEWAY_MCP_SCRIPT } from '../shared/gatewayMcpScript';
import { spawn as spawnChild } from 'node:child_process';
import { readFileSync as readFileSyncGw } from 'node:fs';
import { dirname as dirnameGw } from 'node:path';
import { resolveCommands } from './shellEnv';
// ─── The state the modules split out of this file read ───────────────────────
// One object of getters (and a setter where a module assigns), read lazily: nothing here is evaluated
// until a module asks, so its place in the file changes no initialisation order. Each module names the
// keys it uses (`type XDeps = Pick<MainContext, ...>`) and is handed this object once, below or where
// its IPC handlers used to be registered.
const mainContext = {
  get agentDemand() { return agentDemand; },
  get agyUsage() { return agyUsage; },
  get allowQuit() { return allowQuit; }, set allowQuit(v: typeof allowQuit) { allowQuit = v; },
  get allWindows() { return allWindows; },
  get BACKEND_KEY_ENV() { return BACKEND_KEY_ENV; },
  get breaker() { return breaker; },
  get breakerBeatTimer() { return breakerBeatTimer; }, set breakerBeatTimer(v: typeof breakerBeatTimer) { breakerBeatTimer = v; },
  get brokerGrants() { return brokerGrants; },
  get chatGroups() { return chatGroups; },
  get chatLog() { return chatLog; },
  get chatRecorder() { return chatRecorder; },
  get codexDaemons() { return codexDaemons; },
  get codexSizeTimer() { return codexSizeTimer; }, set codexSizeTimer(v: typeof codexSizeTimer) { codexSizeTimer = v; },
  get codexUsage() { return codexUsage; },
  get completionWatcher() { return completionWatcher; },
  get confirmLosingIdeEdits() { return confirmLosingIdeEdits; },
  get contextTriggerTimer() { return contextTriggerTimer; },
  get control() { return control; },
  get costTotals() { return costTotals; },
  get DEV_NO_GOD() { return DEV_NO_GOD; },
  get endedAgents() { return endedAgents; },
  get engineUsage() { return engineUsage; },
  get fleetTimer() { return fleetTimer; }, set fleetTimer(v: typeof fleetTimer) { fleetTimer = v; },
  get floorGateDeps() { return floorGateDeps; },
  get floorSeq() { return floorSeq; }, set floorSeq(v: typeof floorSeq) { floorSeq = v; },
  get floorState() { return floorState; },
  get floorWatcher() { return floorWatcher; },
  get founderTurns() { return founderTurns; },
  get handoffJob() { return handoffJob; },
  get historyService() { return historyService; },
  get hive() { return hive; },
  get hookServer() { return hookServer; },
  get ideDirtyByWindow() { return ideDirtyByWindow; },
  get inboundTemps() { return inboundTemps; },
  get integrationBroker() { return integrationBroker; },
  /** The office gateway's discovery file, written once the broker listens (hiveServices.ts). */
  get gatewayPublish() { return gatewayPublish; },
  get knowledge() { return knowledge; },
  get lastSuspendAt() { return lastSuspendAt; },
  get launchEnvReady() { return launchEnvReady; },
  get ledgerGate() { return ledgerGate; },
  get liveCount() { return liveCount; },
  get liveWorkers() { return liveWorkers; },
  get limitWatch() { return limitWatch; },
  get autoRecover() { return autoRecover; },
  get loginWatcher() { return loginWatcher; },
  get mainWindow() { return mainWindow; }, set mainWindow(v: typeof mainWindow) { mainWindow = v; },
  get meetingStore() { return meetingStore; },
  get memberHealth() { return memberHealth; },
  get memory() { return memory; },
  get missionScheduler() { return missionScheduler; },
  get missionTimers() { return missionTimers; },
  get officeNumber() { return officeNumber; },
  get ORCHESTRATOR_ASKER() { return ORCHESTRATOR_ASKER; },
  get personSteer() { return personSteer; },
  get persist() { return persist; },
  get plainCloneFolders() { return plainCloneFolders; },
  get preservedWorktrees() { return preservedWorktrees; },
  get providerKeyRef() { return providerKeyRef; },
  get ptyManager() { return ptyManager; },
  get ptyOwners() { return ptyOwners; },
  get ptySubmitter() { return ptySubmitter; },
  get ptyToAgent() { return ptyToAgent; },
  get reflector() { return reflector; },
  get rendererReadyForHires() { return rendererReadyForHires; }, set rendererReadyForHires(v: typeof rendererReadyForHires) { rendererReadyForHires = v; },
  get rendererUrl() { return rendererUrl; },
  get restoreSlowSeq() { return restoreSlowSeq; }, set restoreSlowSeq(v: typeof restoreSlowSeq) { restoreSlowSeq = v; },
  get roster() { return roster; },
  get secretScriptPath() { return secretScriptPath; },
  get skillsOffAtLaunch() { return skillsOffAtLaunch; },
  get skillsResourceDir() { return skillsResourceDir; },
  get startConnectionRequests() { return startConnectionRequests; },
  get storeMissions() { return storeMissions; },
  get teardownAndQuit() { return teardownAndQuit; },
  get telemetry() { return telemetry; },
  get terminalProbes() { return terminalProbes; },
  get tokenUsage() { return tokenUsage; },
  get usageLimits() { return usageLimits; },
  get usageProvider() { return usageProvider; },
  get wakeFiling() { return wakeFiling; },
  get windowVisibility() { return windowVisibility; },
  get workerWake() { return workerWake; },
  get worktreeBases() { return worktreeBases; },
  get worktreeFinalizing() { return worktreeFinalizing; },
  get worktreeOrigins() { return worktreeOrigins; },
  get worktreePaths() { return worktreePaths; },
};
export type MainContext = typeof mainContext;

// Hand it to the split-out modules of functions now, before any statement below can call into them.
initCodexRemoteSpawn(mainContext);
initCliSetupFlow(mainContext);
initContextRequests(mainContext);
initWorkerTeardown(mainContext);
initMissions(mainContext);
initFloorBeats(mainContext);
initWindows(mainContext);
initAgentStart(mainContext);
initSpawnRequests(mainContext);
initHiveServices(mainContext);
initHires(mainContext);

// A packaged app does not start with a debug switch. One line, and out, before anything else runs.
const startedWithDebug = app.isPackaged ? debugSwitch({ argv: process.argv, execArgv: process.execArgv, env: process.env, hasSwitch: (name) => app.commandLine.hasSwitch(name) }) : null;
if (startedWithDebug) {
  console.error(`[main] a packaged app does not start with ${startedWithDebug}: quitting`);
  process.exit(1);
}

// The dev renderer address is used only by a build that is not packaged (packagedRoads.ts).
const rendererUrl = devRendererUrl(app.isPackaged, process.env);

// DEV ONLY, AND FIRST: a dev instance pointed at its own userData can run
// beside the packaged app without sharing its state or its single instance
// lock (the lock scopes to userData). Must precede every userData read and
// requestSingleInstanceLock below. The packaged app never honors it, so a
// stray env var can never move real data.
if (!app.isPackaged && process.env.MD_USER_DATA) {
  app.setPath('userData', process.env.MD_USER_DATA);
}

// 0.5.3, B23 PART 2: A FLOOR IS A PROCESS. New Floor spawns this same binary
// with `--floor-data=<dir>`, its own userData (so its own single instance
// lock, config, windows, hook server and hive), and `--floor-shared=<dir>`,
// the main install's userData, where every floor finds the records the floors
// share (the floor numbers, each floor's own folder) and its first config.
// Honoured in packaged builds, which is exactly where New Floor runs, and
// before every userData read. The picker's folder arrives as `--floor-home`
// and goes into this floor's config on its first boot, so the floor opens on
// that hive and never sees the onboarding wizard.
const floorArgs = parseFloorArgs(process.argv, process.env);
// Where git's private folders are made (src/core/gitSafe.ts): under this
// app's (this floor's) data folder, which no agent sandbox mounts. Read when
// first used, so after the floor's own userData is set just below.
setGitPrivateRoot(() => join(app.getPath('userData'), 'git-private'));
// A packaged app opens a floor only on the folders it would have made itself. Asked before the
// data folder is moved, so `userData` here is still this install's own.
const floorCheck = floorArgs && app.isPackaged ? floorFoldersAllowed(floorArgs, app.getPath('userData'), (p) => realpathSync(p)) : null;
if (floorCheck && !floorCheck.ok) {
  console.error(`[floor] refused: ${floorCheck.why}`);
  dialog.showErrorBox(FLOOR_REFUSED_TITLE, floorRefusedWords(floorCheck.why));
  process.exit(1);
}
if (floorArgs) {
  app.setPath('userData', floorArgs.dataDir);
  setSharedDataDir(floorArgs.sharedDir);
  // First boot of this floor: its config is the main install's, seeded once
  // (onboarding done, models, keys), minus the per hive and per
  // listener keys, on the picker's folder. Later boots keep the floor's own.
  const floorConfig = join(floorArgs.dataDir, 'config.json');
  if (floorArgs.home && !existsSync(floorConfig)) {
    let seed: Record<string, unknown> = {};
    try { seed = JSON.parse(readFileSync(join(floorArgs.sharedDir, 'config.json'), 'utf8')) as Record<string, unknown>; } catch { /* a main install with no config yet: defaults */ }
    mkdirSync(floorArgs.dataDir, { recursive: true });
    writeFileSync(floorConfig, JSON.stringify(seedFloorConfig(seed, floorArgs.home), null, 2), 'utf8');
  }
}

// Crash dumps (plan 2026-12-09): after the user data folder is final (MD_USER_DATA and a floor move it
// above), before app ready. Local only: nothing is uploaded.
startCrashRecords();

// Settings, Graphics: applied HERE, after the user data folder is final (the
// mode is in its config.json) and before app ready (disableHardwareAcceleration
// works only then). The GPU process's first report is watched from now on, so
// the startup 'graphics' log row can wait for Chromium to know.
const graphicsAtStartup = applyGraphicsModeAtStartup(app);
watchGpuReports(app);

// Keep the main process alive on an unexpected throw/rejection. The harness is a
// multi-agent supervisor — a single stray throw (e.g. node-pty's ConPTY console
// helper choking when a fast-exiting agent CLI's console is already gone) must
// NOT take the whole app and every running agent down with it. Log and continue
// rather than letting the default handler exit the process.
// (Restored during the #71 merge — the PR's rebase dropped these handlers.)
process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException (kept alive):', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection (kept alive):', reason);
});

// The app quit with exit code 1 twelve hours after it started, and
// log.jsonl had no line to say why (hive/shared/eng/crash-1027/REPORT.md). Every
// process.exit now writes its code and its caller's stack first, and the exit
// itself one more line. Both synchronous: appendLog is appendFileSync. Before
// the hive exists (`hive` below) there is nowhere to write, so nothing is.
const exitThrough = process.exit.bind(process);
process.exit = ((code?: number | string | null) => {
  try { hive.appendLog({ kind: 'app-exit-call', code: code ?? null, stack: new Error('process.exit').stack ?? '' }); } catch { /* no hive yet */ }
  return exitThrough(code);
}) as typeof process.exit;
process.on('exit', (code) => {
  try { hive.appendLog({ kind: 'app-exit', code }); } catch { /* no hive yet */ }
});

const ptyManager = new PtyManager();
// 0.5.5, Plan G: the person's login shell is asked for its PATH ONCE, in the
// background, from the moment the app starts. It used to be asked on the main
// thread (1.5 to 3.5 s with the window frozen), and once more per command.
void shellPathReady();
/** The PATH generation the node launcher was last written for. */
let launcherGeneration = -1;
/** Wait for the login shell's PATH (at most its 10 s limit), then bring what
 *  was set up before it landed in line with it. Everything that starts an
 *  agent waits here first, so no agent starts with a short PATH or with a
 *  launcher written for one. Answers at once when the PATH is known. */
async function launchEnvReady(): Promise<void> {
  await shellPathReady();
  const gen = shellPathGeneration();
  if (launcherGeneration === gen) return;
  launcherGeneration = gen;
  try { hive.refreshNodeLauncher(); } catch (e) { console.error('[hive] node launcher refresh failed:', e); }
}
/** I2 part 2: a fresh CLI's sign in prompt, read from its output and shown
 *  to the terminal that owns the pty as a modal. The watcher is told which
 *  pty runs which provider at spawn and forgets it at teardown. */
const ptyOwners = new Map<string, Electron.WebContents | null>();
const loginWatcher = new CliLoginWatcher((id, e) => {
  const owner = ptyOwners.get(id);
  const wc = (owner && !owner.isDestroyed()) ? owner : liveWebContents();
  try { wc?.send(`pty:login:${id}`, e); } catch { /* window gone */ }
});
ptyManager.setDataHook((id, data) => loginWatcher.observe(id, data));

/** The daemons started below, stopped when their agent ends, at quit
 *  and, for an earlier run's, at launch (codexDaemons.ts). */
const codexDaemons = new CodexDaemons({ run: runCodexDaemonCommand, log: (m, d) => console.log(m, d ?? '') });

/** Live PTY id → its hive agent id, recorded at spawn. The pty:kill handler only
 *  gets the PTY id, so this lets a closed tab archive the right registry agent. */
const ptyToAgent = new Map<string, string>();
/** Agents whose process ended on its own in this run of the app, and
 *  how. A window that reloads reads it (`hive:endedAgents`), so Crashed is still
 *  said after a reload instead of the agent being started again. Kept until the
 *  agent runs again or a person ends it (teardownPty). */
const endedAgents = new Map<string, { exitCode?: number; signal?: number; printMode?: boolean; at: number }>();
// The office core's view of this process (src/core/host.ts): the harness home
// and config, a sink for floor events (the live window), a toast: the same
// values main handed the hive before, through one object.
// The desktop notifier (notifier.ts, notifierWiring.ts) also reads what the hive pushes to the window.
let notifyWiring: NotifierWiring | null = null;
const officeHost = createElectronHost({ liveWebContents, notify: breakerToast, onEmit: (channel, payload) => notifyWiring?.onHiveEmit(channel, payload) });
const hive = new HiveManager(officeHost);
/** The office gateway (design 2026-12-11-office-gateway-design.md): requests from Claude Code sessions outside the
 *  office, in <userData>/gateway/requests.json. Replies to `gateway` reach it through the router's intercept; the
 *  `/gateway/*` routes ride the integration broker with a token minted here, new every run, published only in the
 *  discovery file (gatewayDiscovery.ts). Logs carry ids and statuses, never text. */
const gatewayStore = new GatewayStore({
  file: () => join(app.getPath('userData'), 'gateway', 'requests.json'),
  log: (e) => { try { hive.appendLog(e); } catch { /* hive not bootstrapped yet */ } }
});
gatewayStore.load();
hive.setGatewayIntercept((m) => gatewayStore.accept(m));
const gatewayToken = randomBytes(32).toString('base64url');
const gatewayFile = discoveryPath(process.env, homedir(), app.isPackaged);
setInterval(() => { try { gatewayStore.sweep(); } catch (e) { noteFailure('gateway.sweep', e); } }, 60 * 60_000).unref();
// Every toast goes through one notifier: the app's own name and icon on Windows (the installer's
// appId as the AppUserModelID), categories, quiet hours, batching and a click that opens the thing.
setToastIdentity();
notifyWiring = installNotifier({
  hive, liveWebContents, allLiveWebContents,
  projectName: (id) => { try { return id ? readProjects(hive).find((p) => p.id === id)?.name : undefined; } catch { return undefined; } }
});
// #7C — operator control state (pause/gate/steer/halt), read by the HookServer
// when deciding hook returns.
const control = new ControlRegistry();
// Stage 7A — the live observability tap. Receives Claude Code's first-party OTel
// over loopback OTLP/JSON and exposes the locked usage-provider seam. resolveCwd
// lets the transcript fallback find an agent's cwd from the hive registry.
const telemetry = new TelemetryCollector({
  emit: (channel, payload) => { try { liveWebContents()?.send(channel, payload); } catch { /* window tore down */ } },
  resolveCwd: (agentId) => hive.registry().agents[agentId]?.cwd ?? null,
  // D11: scopes the transcript fallback to this agent's own session instead of
  // summing every transcript in a (routinely shared) cwd.
  resolveSessionId: (agentId) => hive.lastSession(agentId)
});
// Usage provider (Seam 1) — the INTEGRATION swap: Oscar's telemetry collector (#7)
// IS the provider, replacing Lane A's interim StubUsageProvider. Same
// getAgentUsage(agentId) pull seam, so the breaker + cost ledger consumers are
// untouched; telemetry has a transcript fallback built in, so it works before any
// live OTel arrives. Codex and Antigravity export no OTel and keep no Claude
// transcript: their newest sample, read from their own session files
// (codexUsage.ts, agyUsage.ts), waits in engineUsage and answers when telemetry
// has nothing for that agent.
const engineUsage = new Map<string, AgentUsageSample>();
const usageProvider: UsageProvider = {
  getAgentUsage: (agentId) => telemetry.getAgentUsage(agentId) ?? engineUsage.get(agentId) ?? null
};
// Every provider's sample is cumulative, so an idle agent hands the beat the
// same totals every 30 s. The liveness gate below only asks "is there a live
// session"; this one asks "would the row differ from the last one", and the
// ledger gets a row only when it would (0.5.5: 20,056 rows, 688 distinct).
// Grok ignores ts (see CumulativeSampleGate); everyone else keeps it.
const ledgerGate = new CumulativeSampleGate();
// Circuit breaker (Lane A #6.6b) — the REAL policy (replaces Lane C's interim
// glue). POLICY only; the heartbeat beat feeds it signals (via usageProvider) +
// enforces its decisions. Config read live so a settings change applies next beat.
const breaker = new CircuitBreaker(() => {
  const c = readConfig();
  return { ...(c.circuitBreaker ?? {}), costCapUsd: c.costCapUsd, agentTokenCaps: c.agentTokenCaps };
});
// 0.5.6: tokens per agent by quarter hour, for the token limits per period
// (shared/tokenLimits). Fed by the breaker beat below, kept in the hive.
/** Agents run only while their tokens are counted (0.5.8, liveCount.ts): a Claude agent whose live count never
 *  arrives after its first turn is stopped. */
const liveCount = new LiveCountGuard();
const tokenUsage = new TokenUsage(() => { const root = hive.root(); return root ? join(root, 'token-usage.json') : null; });
// Always-on beats (decoupled from the optional heartbeat): the live fleet snapshot
// Michael reads + the breaker beat, so guardrails + monitoring work even when the
// heartbeat mission is disabled (it ships off).
let fleetTimer: ReturnType<typeof setInterval> | null = null;
let breakerBeatTimer: ReturnType<typeof setInterval> | null = null;
// Feed the breaker's api_error-storm trip from Oscar's OTel api_error spans —
// Jim's one breaker input with no on-branch source (telemetry.onApiError seam).
telemetry.onApiError((agentId) => breaker.recordError(agentId));
// Shared roster on disk — created early so HookServer can re-read standing goals
// on every UserPromptSubmit (Edit Agent saves land here via persistAgents).
const roster = new RosterStore(() => readConfig().harnessHome);
function standingGoalFromRoster(agentId: string): string | null {
  const snap = roster.read();
  if (!snap || !Array.isArray(snap.agents)) return null;
  for (const entry of snap.agents) {
    if (!entry || typeof entry !== 'object') continue;
    const a = entry as { id?: unknown; goal?: unknown };
    if (a.id !== agentId) continue;
    return typeof a.goal === 'string' && a.goal.trim() ? a.goal.trim() : null;
  }
  return null;
}
// Worker inbox-wake watchdog (#151): finds idle workers with undrained inbox mail
// and types the same guarded nudge the renderer would have (so a throttled
// background window can't leave a worker parked on an unread inbox forever).
// HookServer feeds it the hook stream so a permission/HITL prompt blocks nudges.
const workerWake = new WorkerWakeWatchdog();
// Plan 9 Dec, Phase 2: an agent that runs out of plan is told to the manager at once (naming its
// twin, the same model on another account) and shown to the person in the Inbox. Fed by every
// usage limits read and by the engines' own limit errors (main/limitWatch.ts).
const limitWatch = new LimitWatch({
  agents: () => {
    const root = hive.root();
    if (!root) return [];
    try {
      const snap = JSON.parse(readFileSync(join(root, 'fleet.json'), 'utf8')) as { agents?: TwinAgent[] };
      return Array.isArray(snap.agents) ? snap.agents.filter((a) => a && typeof a.id === 'string') : [];
    } catch { return []; }
  },
  accounts: () => limitAccountsOf(readConfig().limitAccounts),
  tellManager: (subject, body) => { hive.send({ to: 'god', act: 'inform', requires_reply: false, subject, body }, 'system'); },
  log: (event) => hive.appendLog(event),
  alert: (agentId, name, message) => {
    // The desktop and the phone hear of it through the notifier (the hive:degraded push; plansOut
    // when no twin is left: attentionSources.ts phoneAlertOf).
    hive.emitDegraded(agentId, name, LIMIT_HIT_REASON, message);
  },
  read: () => usageLimits.read(),
  // Owner, 2026-12-09: the app moves an out of plan agent's card to its twin itself (main/autoRecover.ts).
  onHit: (agentId, resetsAt, twin) => autoRecover.onLimitHit(agentId, resetsAt, twin)
});
// Owner, 2026-12-09: automatic recovery (shared/recovery.ts): out of plan, frozen or crashed, failing
// a card again and again. The app fixes or switches; the manager gets one line and decides escalations.
const autoRecover = createAutoRecover(mainContext);
startAutoRecoverBeat(mainContext, autoRecover);
// Usage limits (limits-bar, DATA.md): each engine's 5 hour and weekly limits, kept in memory. Claude
// Code's from its status line, Codex's from its session file as agents run; Codex and Antigravity asked
// themselves on a fresh read, with this person's environment and no agent's own home.
const usageLimits = new UsageLimits({
  commandPath: (command) => ptyManager.commandPath(command),
  env: () => engineEnv(ptyManager.childEnv()),
  cwd: () => homedir(),
  ready: () => launchEnvReady(),
  accounts: () => limitAccountsOf(readConfig().limitAccounts),
  onRead: (snap) => limitWatch.check(snap),
  // An engine that is not on PATH can still be here: OpenCode's desktop app keeps its CLI in its own
  // folder, and its agents start it by full path. The program an agent of that engine runs is it.
  fallbackCommandPath: (engine) => {
    for (const a of (roster.read()?.agents ?? []) as Array<{ provider?: unknown; command?: unknown }>) {
      if (a.provider !== engine || typeof a.command !== 'string') continue;
      const first = tokenizeCommand(a.command)[0];
      const found = first ? ptyManager.commandPath(first) : null;
      if (found) return found;
    }
    return null;
  }
});
// #629: Codex token usage from its own rollout JSONL. A Codex agent pushes no
// OTel, so it read as zero tokens to the breaker and the cost ledger. Read on
// the hook boundaries that end a unit of work (PostToolUse, Stop, PostCompact),
// debounced 2 s per agent, async, and never polled: no timer runs unless a hook
// just fired (CodexUsageScheduler). The sample lands in telemetry; the breaker
// beat writes the ledger row through ledgerGate, exactly as for every other
// provider.
const codexUsage = new CodexUsageScheduler({
  codexHomeFor: (agentId) => {
    const root = hive.root();
    if (!root || hive.registry().agents[agentId]?.provider !== 'codex') return null;
    return join(root, 'agents', agentId, '.codex');
  },
  ingest: (sample) => { engineUsage.set(sample.agentId, sample); },
  limits: (agentId, tail) => { usageLimits.noteCodexSession(agentId, tail); limitWatch.poke(); },
  limitError: (agentId, ts) => limitWatch.noteCodexLimitError(agentId, ts)
});
// An agy agent's tokens, from its conversation's transcript_full.jsonl
// under ~/.gemini/antigravity-cli/brain, keyed by the hook's session_id. Read
// on the same hooks as Codex, the same way (AgyUsageScheduler).
const agyUsage = new AgyUsageScheduler({
  isAgy: (agentId) => hive.registry().agents[agentId]?.provider === 'antigravity',
  ingest: (sample) => { engineUsage.set(sample.agentId, sample); }
});
// HookServer needs BOTH: Oscar's control registry (HITL pause/gate/steer/halt via
// hook returns) AND Jim's breaker (feed recordToolUse on each PostToolUse).
const hookServer = new HookServer(
  hive,
  // Hook events fan out to EVERY floor window (#463): each floor keeps its own
  // agents, statuses and queue, so an unfocused floor that only heard the
  // focused window's copy never saw its own agents' hooks. Approval requests
  // still go to the live window alone.
  () => fanOutHookSink(allLiveWebContents, liveWebContents),
  () => readConfig(),
  control,
  breaker,
  standingGoalFromRoster,
  // I2 part 2: a hook event means the CLI is working, past any sign in, so
  // the watcher stops reading that agent's pty first (loginPastOnHook is
  // always true).
  // 0.5.6: the same stream tells wakeFiling when a turn ends (Stop), which is
  // when the mail that turn's wake printed is filed.
  (agentId, event, message, tool, source) => {
    // First, and never in the way of the rest: an agent's first API round trip done frees its Claude account for the
    // next start (accountStartGate.ts).
    if (agentId) { try { accountHookSeen(agentId, event); } catch (e) { noteFailure('accountGate.hook', e); } }
    loginPastOnHook(agentId, event); if (agentId && event !== 'Status') agentDemand.touch(agentId); workerWake.noteHook(agentId, event, message, undefined, tool); wakeFiling.noteHook(agentId, event, source); midTurnMail.noteHook(agentId, event); personSteer.noteHook(agentId, event);
    // An Antigravity agent at work: its quota is asked again, at most every 10 minutes (usageLimits.ts).
    if (agentId && event !== 'Status') usageLimits.noteAntigravityActive(() => hive.registry().agents[agentId]?.provider === 'antigravity');
    // An agent waiting on the owner's approval reaches the desktop and the phone through setNotifier below.
  }
);
// The hook server says what happened (an approval waiting, a turn ended, the hooks down); the
// notifier decides whether and how the owner hears of it (desktop, and the phone for approvals).
hookServer.setNotifier((ev) => {
  emitAttention({ ...ev, name: ev.agentId ? hive.registry().agents[ev.agentId]?.name : undefined });
});
// 0.5.6: the wake carries the mail, and the app files it when the turn that
// read it ends (wakeFiling.ts). Every typed wake is reported here by the two
// submit sites below (pty:submit and nudgeWorker); the mover is settleInbox,
// narrowed to the ids that wake printed in full.
const wakeFiling = new WakeFiling({
  file: (agentId, ids) => { hive.settleInbox(agentId, Number.POSITIVE_INFINITY, new Set(ids)); },
  promptSeen: (agentId, sinceMs, tail) => hookServer.proof.promptSeen(agentId, sinceMs, tail)
});
// Urgent mail to a busy agent rides its next tool hook (steer), not the turn-end wake (midTurnMail.ts).
const midTurnMail = new MidTurnMail({
  steer: (id, text) => control.steer(id, text),
  withdrawSteer: (id, text) => control.withdrawSteer(id, text),
  haltOnce: (id, reason) => control.haltOnce(id, reason),
  halted: (id) => control.shouldHalt(id),
  busy: (id) => workerWake.openTurn(id),
  provider: (id) => hive.registry().agents[id]?.provider,
  godId: () => hive.registry().godId ?? 'god',
  inboxPath: (id) => join(hive.agentDir(id), 'inbox'),
  injected: (id, filed, yours) => wakeFiling.noteInjected(id, filed, yours),
  log: (event) => hive.appendLog(event)
});
hive.setMidTurnMail((msg, toId) => { midTurnMail.consider(msg, toId); });
// A person's message to a busy agent rides the same path (personSteer.ts): the queue holds its row until main says
// it landed (the recorder marks it part of the open turn) or was taken back at the turn's end (the queue types it).
const personSteer = new PersonSteer({
  steer: (id, text) => control.steer(id, text),
  withdrawSteer: (id, text) => control.withdrawSteer(id, text),
  busy: (id) => workerWake.openTurn(id),
  provider: (id) => hive.registry().agents[id]?.provider,
  halted: (id) => control.shouldHalt(id),
  settled: (agentId, sendId, outcome, groupId, again) => {
    // `again`: landed earlier, offered again by a reloaded window. The recorder has it already; the window is told.
    if (outcome === 'landed' && !again) { try { chatRecorder.noteSteerLanded(agentId, sendId, groupId); } catch (e) { noteFailure('chat.noteSteerLanded', e); } }
    for (const wc of allLiveWebContents()) { try { wc.send('chat:steerSettled', { agentId, sendId, outcome }); } catch { /* window gone */ } }
  },
  log: (event) => { try { hive.appendLog(event); } catch { /* hive not bootstrapped yet */ } }
});
// One observer slot: both mid-turn paths hear every landed steer, each takes only its own text.
hookServer.setSteerLandedObserver((agentId, text) => { midTurnMail.noteLanded(agentId, text); personSteer.noteLanded(agentId, text); });
hookServer.setFactsObserver((facts) => {
  // The chat view's turns (chatRecorder.ts), from here for the session id a SessionStart is matched by. After the
  // hook is answered: a Stop reads the transcript, which is no work for the hook's critical path.
  setImmediate(() => {
    try { chatRecorder.onHook(facts.agentId, facts.event, facts.source, facts.sessionId); } catch (e) { noteFailure('chat.onHook', e); }
    if (facts.agentId) { try { gatewayStore.noteHook(facts.agentId, facts.event, Date.now()); } catch (e) { noteFailure('gateway.noteHook', e); } }
  });
  switchClear.noteHook(facts);
});
// Rewind (main/checkpoints.ts): a shadow git store per agent under <harnessHome>/.checkpoints. A
// snapshot as each turn begins, the files each tool wrote, the Changes pane's diff.
const checkpoints = new CheckpointStore({
  home: () => readConfig().harnessHome ?? null,
  cwdOf: (agentId) => hive.registry().agents[agentId]?.cwd ?? null,
  baseBranchOf: (agentId) => {
    const temp = liveWorkers.get(agentId)?.baseBranch;
    if (temp) return temp;
    for (const [ptyId, a] of ptyToAgent) if (a === agentId && worktreeBases.has(ptyId)) return worktreeBases.get(ptyId) ?? null;
    return null;
  },
  resolveRepoBase: (cwd, base) => repoBaseFor(cwd, base),
  log: (event) => { try { hive.appendLog(event); } catch { /* best-effort */ } }
});
// Full Build per agent: the files each agent writes while its switch is on, its own progress in a working folder
// another agent shares (agentBuildFiles.ts).
const agentBuildFiles = new AgentBuildFiles({
  root: () => hive.root(),
  cwdOf: (agentId) => hive.registry().agents[agentId]?.cwd ?? null
});
hookServer.setCheckpointObserver(({ agentId, event, prompt, tool, toolInput, subAgent }) => {
  if (event === 'UserPromptSubmit' && !subAgent) void checkpoints.snapshot(agentId, { prompt: promptHead(prompt) });
  else if (event === 'PostToolUse') {
    checkpoints.noteTool(agentId, tool, toolInput);
    agentBuildFiles.note(agentId, tool, toolInput);
  }
});
hookServer.setUsageObserver(({ agentId, transcriptPath, sessionId, model }) => {
  codexUsage.schedule(agentId, transcriptPath, sessionId, model);
  agyUsage.schedule(agentId, sessionId, model);
});
hookServer.setRateLimitsObserver((agentId, raw) => { usageLimits.noteClaudeStatus(agentId, raw); limitWatch.poke(); });
hookServer.setTurnErrorObserver((agentId, errors) => limitWatch.noteTurnError(agentId, ...errors));
// Plan 2026-12-09: an agent with a compact waiting is asked to checkpoint its handoff.md first.
hookServer.setCompactPendingCheck((agentId) => askedCompact.waiting().includes(agentId));
// Full Build (shared/fullBuild.ts): the manager goes on while checklist items are open. Claude continues
// in the same turn through its Stop hook; another engine gets the same text as mail.
// Full Build per agent (shared/agentBuild.ts): any other agent whose switch is on goes on the same way. The manager's
// project build is asked first and keeps the manager; an agent with its switch off gets null from both.
hookServer.setStopContinuation((agentId) => {
  const provider = hive.registry().agents[agentId]?.provider;
  const viaMail = !!provider && provider !== 'claude';
  return fullBuildOnStop(hive, agentId, {
    // Done and paused reach the owner (desktop and phone) through the log line it writes
    // (fullbuild-done / fullbuild-paused, attentionSources.ts).
    viaMail
  }) ?? agentBuildOnStop(hive, agentId, {
    // The same for an agent's build (agentbuild-done / agentbuild-paused). A message the owner has queued for it in a
    // window wins this Stop (ownerQueue.ts); mail a wake already showed it is not counted as waiting again.
    ownerQueued,
    wasShown: (a, id) => wakeFiling.wasShown(a, id),
    // A compact or an accepted clear waiting for this agent is typed at its idle prompt: the build leaves this Stop
    // to it (Ruling 22).
    controlPromptWaiting: (a) => askedCompact.waiting().includes(a) || askedClear.waiting().includes(a),
    // In a working folder another live agent shares, its own written files are its progress, not git status.
    touchedFiles: (a) => agentBuildFiles.files(a),
    viaMail
  });
});
// God's live roster carries them in one line; `md-limits` reads them through the broker (below).
hive.setUsageLimits(() => usageLimits.read());
let codexSizeTimer: ReturnType<typeof setInterval> | null = null;
/** A Codex agent whose own switch is on. Its engine is asked now, so an agent moved off Codex stops being
 *  copied (and its copy is removed) even though the switch for it is no longer drawn. */
function codexMemoryOn(agentId: string): boolean {
  if (!codexMemoryOnFor(readConfig().agentCodexMemoryOn, agentId)) return false;
  try { return hive.registry().agents[agentId]?.provider === 'codex'; } catch { return false; }
}
const memory = new MemoryManager(
  () => readConfig().harnessHome,
  () => { const c = readConfig(); return { enabled: c.semanticMemory !== false, model: c.embeddingModel ?? 'minilm' }; },
  // A private copy of Codex's database is opened (main/codexMemory.ts), never the file Codex writes.
  { on: codexMemoryOn, open: (path) => new Database(path, { fileMustExist: true }) }
);
// The hive's own search index (memorySearchService.ts): memory, handoffs, board,
// cards, briefs, decisions and archived mail, kept current in seconds and asked
// by `md-memory search|ask` over the hive socket. MemPalace stays the fallback.
// On a new hive root the md-memory shim is (re)written so the command exists
// even without MemPalace; later, so memory.bin()'s lookup never runs at launch.
const memorySearch = new MemorySearchService({
  root: () => hive.root(),
  cacheDir: () => { const h = readConfig().harnessHome; return h ? join(h, '.md-search') : null; },
  log: (event) => { try { hive.appendLog(event); } catch { /* best-effort */ } },
  onRoot: () => {
    setTimeout(() => {
      const dir = hive.runtimeBinDir();
      if (!dir) return;
      try { writeMemoryGate(dir, memory.enabled() ? memory.bin() : null); } catch (e) { console.error('[memory-search] md-memory shim:', e); }
    }, 20_000).unref?.();
  }
});
hookServer.setMemoryQuery((q) => memorySearch.handleQuery(q));
// Enterprise Knowledge Graph — file-backed store + agent CLI (default OFF).
const knowledge = new KnowledgeManager();
/** Reads the reflect tunables from config each tick (defaults baked in here so a
 *  pre-existing config.json without the keys still gets sane values). */
function reflectSettings(): ReflectSettings {
  const c = readConfig();
  return {
    enabled: c.reflectEnabled !== false,
    intervalMs: c.reflectIntervalMs ?? 1_800_000,
    byteTriggerPct: c.reflectByteTriggerPct ?? 50,
    sectionTrigger: c.reflectSectionTrigger ?? 50,
    recentKeep: c.reflectRecentKeep ?? 12,
    minBytes: c.reflectMinBytes ?? 16_384
  };
}
// Bounds each agent's memory.md so it never grows unbounded. 0.5.6: plain file
// work, no model. The oldest text moves word for word to the raw archive
// (backup, read back, verify, atomic swap) and memory-archive.md indexes it.
const reflector = new MemoryReflector(
  () => readConfig().harnessHome,
  reflectSettings,
  (event) => { try { hive.appendLog(event); } catch { /* best-effort */ } }
);
// 0.5.6: keeps each agent's handoff.md to its newest 12 sections and 200,000
// bytes; older sections move word for word to the raw archive. No AI call.
const handoffJob = new HandoffJob(
  () => readConfig().harnessHome,
  (event) => { try { hive.appendLog(event); } catch { /* best-effort */ } }
);
// Durable harness state (SQLite, main process). Phase A: window bounds (kv) +
// net-new command history. Opened in whenReady, closed in the teardown blocks.
const persist = new PersistStore();
/** The PRIMARY window — the one running the hive/god orchestration and the sink
 *  for process-global timer events (missions, breaker). It is
 *  the most-recently-focused live window, so global events follow the user.
 *  Additional "floor" windows are tracked in `allWindows` below. */
let mainWindow: BrowserWindow | null = null;
/** Every open window (primary + floors). A registry, not a single handle, so
 *  multi-window lifecycle (focus tracking, quit fan-out) is correct. */
const allWindows = new Set<BrowserWindow>();
/** Is each window on screen (the floor pause, 0.5.5)? Kept per window from its
 *  own events, because document.hidden never turns true with
 *  backgroundThrottling false. See windowVisibility.ts. */
const windowVisibility = new WeakMap<BrowserWindow, WindowVisibility>();
/** Monotonic floor counter → a stable, unique session partition per floor so
 *  each floor's renderer state (localStorage: agents, queues, selection) is
 *  isolated from every other window's. */
let floorSeq = 0;
/**
 * MD_RESTORE_SLOW_MS, DEV BUILDS ONLY (0.5.2, card
 * v052-restore-loading-test-command): how many agent spawns this run has
 * made, so each one waits longer than the last and the boot restore can be
 * watched slowly on purpose. Counts every spawn, not only restores, because
 * the gate has no way to tell them apart and neither does a person watching
 * it. Dead in a packaged app, like MD_NO_GOD: `slowSpawnDelayMs` answers 0
 * there whatever the environment says.
 */
let restoreSlowSeq = 0;

/** When true, skip the quit interceptor (user already confirmed). */
let allowQuit = false;
/** Unsaved IDE files per window, told to us by the renderer as a COUNT, never
 *  the text (review finding 15). The quit warning used to fire only for live
 *  terminals, so Command Q with a dirty IDE and no agents simply quit, and the
 *  red button on macOS closed the window, unmounted the panel and dropped every
 *  unsaved edit without a word. */
const ideDirtyByWindow = new IdeDirtyLedger();
/** When a person last said "lose them", so one quit asks once: before-quit is
 *  followed by each window's own close, and both come through here. */
let ideLossAcceptedAt = 0;
ipcMain.on('ide:dirty', (evt, n: unknown) => {
  // The edits changed, so an earlier answer no longer covers them.
  if (ideDirtyByWindow.report(evt.sender.id, n)) ideLossAcceptedAt = 0;
});
/** True when it is fine to go on: nothing unsaved, or the person said so. */
function confirmLosingIdeEdits(win: BrowserWindow | null, unsaved: number): boolean {
  if (unsaved <= 0) return true;
  if (Date.now() - ideLossAcceptedAt < 10_000) return true;
  const text = ideQuitWarning(unsaved);
  const opts = { type: 'warning' as const, buttons: text.buttons, defaultId: 0, cancelId: 0, message: text.message, detail: text.detail };
  const choice = win && !win.isDestroyed() ? dialog.showMessageBoxSync(win, opts) : dialog.showMessageBoxSync(opts);
  if (choice !== 1) return false;
  ideLossAcceptedAt = Date.now();
  return true;
}

/** Agents spawned with `isolate: true` get a dedicated git worktree; this maps
 *  the agent/pty id → the worktree path so we can tear it down on kill. */
const worktreePaths = new Map<string, string>();
/** id → the original repo cwd the worktree was created from (needed to run
 *  `git worktree remove` from the parent tree, not the worktree itself). */
const worktreeOrigins = new Map<string, string>();
/** 0.5.6: temp id → the empty folder a clone was given because its source's
 *  folder is not a git repository (no worktree can be cut from it). Removed at
 *  teardown when it is still empty, kept when the temp left files in it. */
const plainCloneFolders = new Map<string, string>();

/** A live god-triggered ephemeral worker, tracked from spawn to teardown. */
export interface WorkerRec {
  workerId: string;       // == the PTY id == hive agent id (`worker-<reqId>`)
  reqId: string;          // the spawn-request id
  name?: string;          // display name (for the worker tab)
  baseBranch: string;     // the branch its worktree was cut from (for ahead-of-base)
  spawnedAt: number;      // epoch ms
  releasing?: boolean;    // kill issued; awaiting teardownPty (skip re-processing)
  /** Per-worker TOTAL-token cap from the spawn-request (overrides the config
   *  default). 0/undefined = no per-request cap. P4 plumbing — unlimited today. */
  tokenCap?: number;
  /** The objective as dispatched, kept for the ledger row teardownPty writes. */
  job: string;
  model?: string;
  provider?: string;
  effort?: string;
  /** Why this worker is being torn down, set by the kill site right before it
   *  calls teardownPty. Unset means the PTY ended on its own (`exited`). */
  result?: WorkerResult;
  /** Who asked for this temp (0.5.6), taken from the folder its request was in
   *  and never from the file: ORCHESTRATOR_ASKER for the orchestrator's queue,
   *  where inbound requests also land, else the id of the agent whose
   *  own folder held it. Every report about the temp goes here. */
  from: string;
  /** The lasting agent this temp was cloned from, if any (0.5.6). */
  cloneOf?: string;
  /** The temp's own done summary, kept for the note to a clone's source. */
  summary?: string;
  /** The request it was started from (0.5.6), kept for a temp that ends by
   *  itself: an inbound one's message then goes on to the orchestrator. */
  request?: SpawnRequest;
}
/** `from` of a temp the orchestrator's queue started. The hive router reads
 *  this address as the orchestrator, whatever its real id is. */
const ORCHESTRATOR_ASKER = 'god';
/** Live ephemeral workers by id. Populated by the spawn-request watcher; consulted
 *  by teardownPty so a finished/crashed/reaped worker's worktree is PRESERVED (not
 *  force-removed) when it holds unintegrated work — god is the sole integrator. */
const liveWorkers = new Map<string, WorkerRec>();
/** 0.5.6: temps started for a person's message (`origin: 'inbound'` in the
 *  orchestrator's queue). Their `done` reaches god as a note (hive.ts
 *  setQuietDone). Kept after teardown: the done is often routed after it. */
const inboundTemps = new Set<string>();
hive.setQuietDone((from) => inboundTemps.has(from));

/** 26 Oct 2026 (founder): a note an agent sends in a turn that began with a
 *  person's words is delivered as an inform (founderTurn.ts). The submit door
 *  notes what it types; the hook proof keeps the prompt each turn began with. */
const founderTurns = new FounderTurns();
hive.setTerminalUp((agentId) => !!ptyForAgent(agentId));
hive.setFounderTurn((agentId) => founderTurns.isFounderTurn(agentId, hookServer.proof.lastPrompt(agentId)));
/** The chat view (chatLogStore.ts, chatRecorder.ts): each seat's turns as messages in <userData>/chat. The
 *  submitter notes what every door types (ptySubmitter's noteTyped below), the hook observer above tells it each
 *  turn's start and Stop, and a torn down terminal ends its open turn (workerTeardown.ts). */
const chatLog = new ChatLogStore(() => join(app.getPath('userData'), 'chat'));
const chatRecorder = new ChatRecorder({
  store: chatLog,
  readTail: (id) => historyService.page({ agentId: id, limit: 150 }),
  readOlder: (id, before) => historyService.page({ agentId: id, before, limit: 400 }),
  emit: (id) => { for (const wc of allLiveWebContents()) { try { wc.send('chat:changed', id); } catch { /* window gone */ } } },
  now: Date.now,
  // A failure in a timer has no caller to reach: it is written down here.
  later: (fn, ms) => { setTimeout(() => { try { fn(); } catch (e) { noteFailure('chat.later', e); } }, ms).unref?.(); },
  // The owner hears a message meant for him (choices, or the manager's status-line update or mail): desktop and phone.
  told: (id, entry) => {
    try {
      const reg = hive.registry();
      const a = attentionFromChat(id, entry, reg.godId ?? '', (x) => (x ? reg.agents[x]?.name || undefined : undefined));
      if (a) emitAttention(a);
    } catch (e) { noteFailure('chat.told', e); }
  }
});
/** General chat groups (chatGroupStore.ts): <userData>/chat/groups.json and each group's group-<id>.jsonl. A member
 *  is live while the registry has him and he is not archived; the renderer sends (chatGroupIpc.ts). */
const chatGroups = new ChatGroupStore(() => join(app.getPath('userData'), 'chat'), {
  // The registry is read once per list or change, not once per member.
  liveCheck: () => { const agents = hive.registry().agents; return (id) => { const a = agents[id]; return !!a && !a.archived; }; },
  emit: (id) => { for (const wc of allLiveWebContents()) { try { wc.send('group:changed', id); } catch { /* window gone */ } } }
});
/** Mail to the owner ("human") from an agent is a `mail` entry in that agent's chat (still routed to god as before):
 *  the answer of an engine whose screen cannot be read, or an old habit. Once per routed message. */
hive.onRouted = (msg) => {
  if (msg.to !== 'human') return;
  try {
    const from = mailSender(msg.from, hive.registry());
    if (from) chatRecorder.noteMail(from, msg);
  } catch (e) { noteFailure('chat.noteMail', e); }
};
/** The secretary's follow-up runs (secretaryRuns.ts): one headless `claude -p` per member's question, at most four at
 *  once, the secretary's own program and model from its roster card. The prompt goes on stdin, never in argv. Its
 *  clock is Date.now (deps.now left out), the same clock the meeting store stamps each job's `now` with. */
const secretaryRuns = new SecretaryRuns({
  // The environment an agent's terminal gets (Claude Code on Windows finds its Git Bash and its sign-in through it,
  // as the secretary's own session does), without any hive identity (AGENT_*, HIVE_*; Ruling 11).
  start: (bin, args, stdin, cwd) => spawnEngineRun(bin, args, stdin, cwd, runEnv(ptyManager.childEnv())),
  // Each run waits its turn on its Claude account folder like an agent start (accountStartGate.ts): several runs
  // refreshing one account's token at once can revoke its login. Released when the run ends, or after 15 s.
  turn: (runId, bin, args) => accountStartTurn(runId, [`"${bin}"`, ...args].join(' '), runEnv(ptyManager.childEnv()), 'claude'),
  // Only a live secretary (its registry row flagged, neither archived nor stopped) with its card on the floor: never a
  // restorable or archived card (meetingSecretary.ts secretaryCard).
  engine: () => {
    const card = secretaryCard(hive, roster.read());
    if (!card) return null;
    const first = tokenizeCommand(typeof card.command === 'string' && card.command.trim() ? card.command : 'claude')[0];
    const bin = first ? ptyManager.commandPath(first) : null;
    if (!bin) return null;
    return { bin, ...(typeof card.model === 'string' && card.model ? { model: card.model } : {}) };
  },
  setTimer: (fn, ms) => {
    const h = setTimeout(() => { try { fn(); } catch (e) { noteFailure('secretary.timer', e); } }, ms);
    h.unref?.();
    return h;
  },
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
});
// The secretary's research papers (router takeResearch) go into the knowledge store when it is on.
hive.setResearchKnowledge(knowledge);
/** The opinion meeting (meetingStore.ts): its records in <userData>/meetings. The store runs each meeting: the
 *  router hands it the members' replies before normal routing, so an opinion or a vote never wakes god, and one
 *  timer drives the deadlines. Resumed once the hive is bootstrapped (below). */
const meetingStore = new MeetingStore({
  dir: () => join(app.getPath('userData'), 'meetings'),
  hive,
  now: Date.now,
  // A failure in the deadline timer has no caller to reach: it is written down here.
  setTimer: (fn, ms) => {
    const h = setTimeout(() => { try { fn(); } catch (e) { noteFailure('meeting.timer', e); } }, ms);
    h.unref?.();
    return h;
  },
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  emit: (id) => { for (const wc of allLiveWebContents()) { try { wc.send('meeting:changed', id); } catch { /* window gone */ } } },
  runs: secretaryRuns,
  // The meeting's paper, saved beside the minutes and into the knowledge store when it is on.
  saveResearch: (i) => saveResearchPaper({ root: hive.root(), knowledge }, i),
  // An employee ticked for a meeting who has never started here has no registry row yet: their roster card seats them.
  rosterRow: (id) => meetingRosterRow(roster.read(), id)
});
hive.setMeetingIntercept((m) => meetingStore.accept(m));
// Mail to a roster employee who has never started here (no registry row yet) gives them a sleeping employee's row
// first, so it is filed and wakes them instead of bouncing to the manager as undeliverable (router routeMessage).
hive.setRosterEnroll((id) => rosterEnrollMeta(roster.read(), id));
/** Before a meeting starts (meeting:health): which members may not answer, and why (meetingHealth.ts). Each member is
 *  checked as its start would run: its card's command and model, its account's environment, its own CODEX_HOME.
 *  The roster, the registry and the config are read once per check. */
const memberHealth = createMemberHealth({
  launches: (ids) => {
    const snap = roster.read();
    const cards = [...(snap?.agents ?? []), ...(snap?.restorable ?? [])] as Array<{ id?: unknown; command?: unknown; model?: unknown } | null>;
    const agents = hive.registry().agents;
    const root = hive.root();
    const config = readConfig();
    const accounts = limitAccountsOf(config.limitAccounts);
    const out: Record<string, ReturnType<typeof memberLaunchOf>> = {};
    for (const id of ids) {
      const card = cards.find((r) => !!r && typeof r === 'object' && r.id === id) ?? undefined;
      const codexHome = root ? join(root, 'agents', id, '.codex') : null;
      out[id] = memberLaunchOf(id, {
        agent: agents[id], card, accounts, defaultCommand: config.defaultCommand,
        codexHome: codexHome && existsSync(codexHome) ? codexHome : null
      });
    }
    return out;
  },
  resolve: (bin) => ptyManager.commandPath(bin),
  childEnv: (extra) => ptyManager.childEnv(extra),
  cwd: () => homedir()
});
// A member's plain mail to the secretary goes to god; its note names --ask-secretary while it may ask (router.ts).
hive.setMeetingAskOf((id) => meetingStore.askSecretaryIn(id));
/** `md-models` (hire-defaults-058, core/engineModels.ts): the engines and their models on this computer. An engine
 *  is installed when its command resolves as a start's does; signed in is its own status command, run with the
 *  environment a start gets and no agent's own home, at most once in five minutes. */
const engineModels = createEngineModels({
  where: 'this computer',
  appVersion: app.getVersion(),
  command: (provider) => commandForExplicitProvider(provider, readConfig().defaultCommand),
  installed: (program) => ptyManager.commandPath(program) !== null,
  signedIn: (provider, program) => (hasSignInCheck(provider)
    ? checkSignedIn(provider, ptyManager.commandPath(program) ?? program, ptyManager.childEnv(), homedir())
    : Promise.resolve('unknown'))
});
// Owner, 2026-12-08: <hive>/MODELS.md, every model on the floor and installed here, for god's routing.
startModelGuide(hive, () => engineModels.read());
const integrationBroker = new IntegrationBroker({
  getRecord: integrations.getRecord,
  getSecret: (ref, baseUrl) => integrations.getSecret(ref, { kind: 'http', url: baseUrl }),
  // 0.5.6: md-secret.cjs. A key saved in Settings reaches a running agent.
  secrets: (workerId, route, body) => agentSecretsRequest(workerId, route, body),
  // 0.5.9 (limits-bar): md-limits. Each engine's usage limits as last read here; no engine is asked for it.
  limits: async () => limitsAnswer(await usageLimits.read(), 'this computer', (id) => hive.registry().agents[id]?.name),
  // 0.5.8 (hire-defaults-058): md-models. The engines, which are installed and signed in here, and their models.
  models: () => engineModels.read(),
  // G4: md-estimate. A plan's expected turns and cost from the floor's own last 30 days (main/modelCostStore.ts).
  estimate: (plan) => estimateAnswer(plan),
  // The office gateway: Claude Code sessions outside the office (the `afandi` MCP server).
  gateway: createGatewayRoutes({
    hive,
    store: gatewayStore,
    token: () => gatewayToken,
    on: () => readConfig().gatewayOn !== false,
    // The team is the roster: employees who never started here have a card and no registry row (2026-12-12).
    roster: () => roster.read(),
    fullAccess: () => readConfig().agentFullAccess === true,
    deliveryPaused: (id) => control.isAutoDeliveryPaused(id),
    // The office's own folders: the hive, harnessHome above it (roster.json, the manager's folder) and the app's data.
    // A request from inside one, or from a folder that holds one, is refused (gatewayService folderRefusal).
    officeRoots: () => [hive.root(), readConfig().harnessHome, app.getPath('userData')].filter((r): r is string => typeof r === 'string' && r.length > 0)
  }),
  // 0.5.6: one line per call to an integration, for the Integrations Activity tab.
  log: (event) => { try { hive.appendLog({ ...event, agentId: ptyToAgent.get(event.agentId) ?? event.agentId }); } catch { /* hive not bootstrapped yet */ } }
});
/** Every running agent may reach every enabled integration. */
const brokerGrants = new BrokerGrants(integrationBroker, () => integrations.enabledIds());
/** The broker listens (again): publish its URL and the gateway token for the `afandi` MCP server. A dev run with no
 *  AFANDI_GATEWAY_FILE publishes nothing; a live office's file is never taken over (gatewayDiscovery.ts). */
function gatewayPublish(url: string): void {
  if (!gatewayFile) return;
  const file = gatewayFile;
  void publishDiscovery(file, { url, token: gatewayToken, pid: process.pid, version: app.getVersion(), startedAt: new Date().toISOString() }, pidAlive).then((ok) => {
    try { hive.appendLog({ kind: 'gateway-published', ok }); } catch { /* hive not bootstrapped yet */ }
    if (ok) gatewaySetupOnce();
  }, (e) => noteFailure('gateway.publish', e));
}
/** The `afandi` MCP script beside the discovery file, and (packaged builds only) its user-scope entry in Claude
 *  Code, kept in step with the owner's switch (Settings → «Claude Code يقدر يستعين بالمكتب»). Never the token. */
let gatewaySetupDone = false;
let gatewayRegisteredOn: boolean | null = null;
function gatewaySetupOnce(): void {
  if (gatewaySetupDone || !gatewayFile) return;
  gatewaySetupDone = true;
  const script = join(dirnameGw(gatewayFile), 'gateway', 'afandi-mcp.cjs');
  try { writeMcpScript(script, GATEWAY_MCP_SCRIPT, app.getVersion()); } catch (e) { noteFailure('gateway.script', e); }
  if (!app.isPackaged) return;
  const entry = mcpEntryFor(process.execPath, script);
  const sync = (on: boolean): void => {
    if (gatewayRegisteredOn === on) return;
    gatewayRegisteredOn = on;
    void ensureRegistered({
      readClaudeJson: () => JSON.parse(readFileSyncGw(join(homedir(), '.claude.json'), 'utf8')),
      claudePath: async () => pickClaude(await resolveCommands(claudeCandidates(process.platform)), process.platform),
      run: (line) => new Promise((done) => {
        const child = spawnChild(line, { shell: true, windowsHide: true, stdio: 'ignore' });
        const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 30_000);
        child.on('error', () => { clearTimeout(timer); done({ code: -1 }); });
        child.on('exit', (code) => { clearTimeout(timer); done({ code: code ?? -1 }); });
      }),
      log: (e) => { try { hive.appendLog(e); } catch { /* hive not bootstrapped yet */ } }
    }, entry, on).catch((e) => { gatewayRegisteredOn = null; noteFailure('gateway.register', e); });
  };
  sync(readConfig().gatewayOn !== false);
  onConfigWritten((config) => sync(config.gatewayOn !== false));
}

/** BYOK backend model-providers whose API keys the non-Claude CLI engines
 *  (OpenCode/Crush/pi/qwen) read from standard env vars. Keys are stored
 *  WRITE-ONLY in the same encrypted secret broker as integrations, under
 *  `apikey:<backend>`, and materialized MAIN-ONLY at spawn (never over IPC). */
const BACKEND_KEY_ENV: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  groq: 'GROQ_API_KEY'
};
const providerKeyRef = (backend: string): string => `apikey:${backend}`;

/** 0.5.6 (founder, 16 Oct 2026): an agent's `md-secret.cjs`, through the
 *  integration broker. The token's pty id maps to the agent, as for a share;
 *  the store is read at this moment, so a key saved after the agent started
 *  is there and a removed one is gone. Each read goes to log.jsonl as the
 *  agent, the name and the outcome; never the value (./agentSecrets.ts). */
function agentSecretsRequest(workerId: string, route: 'list' | 'read', body: unknown): { status: number; body: unknown } {
  return agentSecretsRoute(ptyToAgent.get(workerId) ?? workerId, route, body, {
    providers: Object.entries(BACKEND_KEY_ENV).map(([backend, envVar]) => ({ envVar, ref: providerKeyRef(backend) })),
    listRefs: () => integrations.listSecretRefs(),
    // A late copy of the agent's environment, so only a key sealed for that use opens: one
    // sealed for a connection's address is never handed to an agent (core/sealedSecrets.ts).
    getSecret: (ref) => integrations.getSecret(ref, { kind: 'env' }),
    log: (event) => hive.appendLog({ ...event })
  });
}

/** A worker worktree that teardown PRESERVED because it held unintegrated work.
 *  Tracked so the GC sweep can reclaim it (+ its scratch dir) once the work lands
 *  in base or the worktree is removed by hand — see gcPreservedWorktrees(). */
interface PreservedWorktree {
  workerId: string;
  wtPath: string;
  origCwd: string;        // the parent repo to run `git worktree remove` from
  baseBranch: string;     // re-checked against this for "integrated yet?"
  scratchDir: string | null; // HIVE_ROOT/agents/<workerId> — removed alongside the worktree
  preservedAt: number;    // epoch ms
  from: string;           // who asked for the temp: the reclaim report goes there (0.5.6)
}
/** Preserved worker worktrees awaiting integration, keyed by worktree path. The GC
 *  sweep drains this: an entry is removed (worktree + scratch GC'd) only when the
 *  work is provably integrated, or when the worktree is already gone from disk. */
const preservedWorktrees = new Map<string, PreservedWorktree>();
/** pty id to the branch a NORMAL agent's worktree was cut from (0.5.3). */
const worktreeBases = new Map<string, string>();

/**
 * Tear down everything tied to a PTY id: archive its hive agent, remove its
 * isolated git worktree, and drop the bookkeeping-map entries. Runs on BOTH an
 * explicit `pty:kill` AND a natural PTY exit (the child finished, crashed, or
 * was killed externally) — without this the agent stays "active" (broadcasts
 * keep mailing a dead inbox), the worktree orphans (plus a dangling `git
 * worktree` registration in the user's real repo), and the maps leak an entry
 * per dead PTY.
 *
 * Idempotent: guarded on map presence and the already-idempotent
 * `hive.setArchived`, so a double call is a harmless no-op. NOTE: an explicit
 * `ptyManager.kill()` does NOT reach here via onExit — kill() deletes the
 * session synchronously, so node-pty's later async exit callback fails the
 * session-identity guard and is swallowed. Every kill site must therefore call
 * teardownPty itself right after the kill (all of them do). Best-effort — every
 * step is wrapped so a teardown error can never crash the caller (an IPC
 * handler or node-pty's onExit).
 */
/** wtPath to the teardown still deciding its fate. A Restart pressed in that
 *  window used to respawn the agent into a folder `git worktree remove` then
 *  took from under it; spawnAgentCore waits on this first. */
const worktreeFinalizing = new Map<string, Promise<unknown>>();

// What happens when an agent's process exits (ptyExit.ts).
installPtyExitHandler(mainContext);

/** The mission scheduler itself lives in automationArming.ts, so a test can run
 *  it without Electron (automations arm on save). What stays here is
 *  what one fire does, because that part talks to the hive and the renderer. */
const missionScheduler = createMissionScheduler({
  // Savings mode slows the heartbeat; the overlay changes the arming key, so a flip re-arms it.
  readMissions: () => { const c = readConfig(); return [...savingsMissions(c.missions ?? [], c.savingsMode)]; },
  fire: fireMission,
  armHeartbeat
});

/** Active scheduler timers keyed by mission id. The heartbeat registers into the
 *  same map, so clearMissionTimers() tears it down with the rest. */
const missionTimers = missionScheduler.timers;

const contextTriggerTimer = createContextTriggerTimer({
  rule: contextRule,
  readLastRun: () => persist.getKv<Record<string, number>>(CONTEXT_LAST_RUN_KV_KEY),
  writeLastRun: (map) => { persist.setKv(CONTEXT_LAST_RUN_KV_KEY, map); },
  fire: emitContextTrigger,
  onError: (action, e) => console.error('[triggers] context', action, e)
});

/** Lifetime spend, folded from cost-ledger.jsonl. `telemetry`'s usd counter is
 *  cumulative-since-process-start and restarts at ~0 on every app restart, so
 *  it cannot answer "what has this agent cost us". See costLifetime.ts. */
const costTotals = new CostLedgerTotals();

/** Whether the renderer has actually let the floor start (#595). Hive services,
 *  the scheduler and the fleet snapshot all run from boot, before the launch-time
 *  harness-config picker is dismissed — so a fresh fleet.json timestamp and a
 *  growing log.jsonl look exactly like a live floor while nothing can spawn. The
 *  renderer reports this, and it is published in fleet.json and log.jsonl so the
 *  dead-but-healthy state is visible from outside the window (e.g. headless). */
let floorState: FloorState | 'starting' = 'starting';

ipcMain.on('floor:state', (_evt, state: unknown) => {
  if (!isFloorState(state)) return;
  if (state === floorState) return;
  floorState = state;
  if (hive.enabled()) {
    hive.appendLog(state === 'open'
      ? { kind: 'floor-open' }
      : {
          kind: 'floor-waiting',
          reason: 'harness-config picker is showing; no agents will spawn until a config is opened '
            + '(set openLastHiveOnLaunch in config.json to skip it on unattended hosts)'
        });
  }
  writeFleetSnapshot();
});

/** 0.5.6: the bundled `md-secret.cjs` (a key or secret saved in Settings,
 *  used by a running agent through the integration broker). Packaged: under
 *  `process.resourcesPath` (electron-builder extraResources). Dev: the repo's
 *  `resources/` dir, resolved from the app path.
 *  The hive names it in every agent's CAPABILITIES line, after the bundled
 *  Node. */
function secretScriptPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'md-secret.cjs')
    : join(app.getAppPath(), 'resources', 'md-secret.cjs');
}

/** W3 — the bundled read-only `skills/` source dir copied into each agent's
 *  `.claude/skills/` at spawn. Same packaged/dev resolution as the helpers above.
 *  Tolerated-missing until lp-manifest (Kevin) populates it (the hive copy is a
 *  no-op on an absent dir). */
function skillsResourceDir(): string {
  return officePaths().bundled('skills');
}

let rendererReadyForHires = false;

// Register the protocol. In dev (electron .) Windows needs the explicit
// exe+args form or the registration points at electron.exe with no entry.
// A floor never registers: deep links belong to the main install (B23 part 2).
if (isFloorProcess()) {
  /* the main install owns munderdifflin:// */
} else if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('munderdifflin', process.execPath, [resolve(process.argv[1])]);
  }
} else {
  app.setAsDefaultProtocolClient('munderdifflin');
}

// Deep links on Windows/Linux arrive as the argv of a SECOND process — take the
// single-instance lock and forward them to the running instance. (macOS gets
// the 'open-url' event instead.) The lock also rules out two harnesses fighting
// over the same hive, which was previously possible but never useful.
const gotInstanceLock = app.requestSingleInstanceLock();
if (!gotInstanceLock) {
  allowQuit = true;
  app.quit();
  // app.quit() only REQUESTS teardown. If 'ready' still fires for this losing
  // process before that teardown completes, the unguarded whenReady() below
  // runs bootstrapHiveServices() a second time, and markStoppedAtBoot()
  // there marks stopped every agent this new process has no PTY for: every live
  // agent the real instance owns. This process owns nothing yet, so leave now
  // and give that race no window at all.
  process.exit(0);
} else {
  app.on('second-instance', (_evt, argv) => {
    if (process.platform === 'darwin' && primaryWindow === null) createWindow();
    else if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      // A second launch is the person asking for the window; show it even if it never appeared.
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
    const link = argv.find((a) => a.startsWith('munderdifflin://'));
    if (link) handleDeepLink(link);
  });
}

// A window of this app shows this app's own page and nothing else (navigationGuard.ts). Put on
// every contents as it is made, so no window can be added without it. The dev server's address
// counts as ours only in a run that is not packaged.
app.on('web-contents-created', (_evt, contents) => {
  guardNavigation(
    contents,
    { rendererUrl, rendererDir: join(__dirname, '../renderer') },
    (url) => { void shell.openExternal(url); }
  );
});

app.on('open-url', (evt, url) => {
  evt.preventDefault();
  handleDeepLink(url);
});

// IPC for the app and its windows: hires, menu, clipboard, dialogs, close/reset, GitHub, app info (ipc/appIpc.ts).
registerAppIpc(mainContext);

// Which office is which (0.5.3, founder 25 Sep): every floor is the same app,
// so the Dock shows one icon and one name per office. The main install is 1,
// a floor takes the lowest free number from 2; with more than one office open
// each gets "Munder Difflin N" as its window title and N as a Dock badge. One
// office alone keeps the plain name and no badge (floorNumber.ts).
let officeNumber = 1;
let officeTimer: ReturnType<typeof setInterval> | null = null;
if (gotInstanceLock) {
  app.whenReady().then(() => {
    officeNumber = claimFloorNumber(sharedDataDir(), { floor: isFloorProcess(), dataDir: app.getPath('userData'), pid: process.pid }, pidAlive);
    applyOfficeLabel();
    // Another office opening or closing changes this one's label too.
    officeTimer = setInterval(applyOfficeLabel, 4000);
  });
  app.on('browser-window-created', () => setImmediate(applyOfficeLabel));
  app.on('will-quit', () => { if (officeTimer) clearInterval(officeTimer); releaseFloorNumber(sharedDataDir(), process.pid); });
}

// IPC for agent terminals and the CLI setup / Codex folder cards (ipc/ptyIpc.ts).
registerPtyIpc(mainContext);

const agentDemand = new AgentDemand({
  running: (id) => !!ptyForAgent(id),
  exempt: (id) => id === hive.registry().godId || isOfficeStaff(hive.registry().agents[id]) || hive.registry().agents[id]?.role === 'temp' || liveWorkers.has(id),
  busy: (id) => {
    const pty = ptyForAgent(id);

    return workerWake.waitsOnPerson(id) || !!hive.inboxBacklog(id) || !!switchClear.background.open(id) || !!pendingCliSetup.has(pty ?? id)
      || workerWake.openTurn(id)
      || (pty ? Date.now() - (ptyManager.lastOutputAt(pty) ?? 0) < 15_000 : false);
  },
  minutes: () => readConfig().agentIdleMinutes,
  canSleep: async (id) => {
    const ptyId = ptyForAgent(id);
    const info = ptyId ? ptyManager.info(ptyId) : null;
    if (!ptyId || !info) return false;
    const probe = await terminalProbes.request((rid) => ptyManager.sendToOwner(ptyId, 'terminal:probe', { id: rid, ptyId, cols: info.cols, rows: info.rows }));
    return probe === undefined || probe?.safe === true;
  },
  start: async (id) => {
    // The spawn from its registry row and roster card (demandStart.ts; test/demand-start.test.cjs runs it).
    const cfg = readConfig();
    const { opts, provider, recipeCommand, row: a } = demandStartPlan(id, {
      reg: hive.registry(),
      roster: roster.read(),
      saved: [...agentRuns.values()].find((r) => r.opts.hive?.id === id)?.opts,
      config: { defaultCommand: cfg.defaultCommand, autoMode: cfg.autoMode, godCommand: cfg.godCommand, godModel: cfg.godModel },
      exists: existsSync
    });
    liveWebContents()?.send(`pty:relaunch:${opts.id}`);
    const result = await spawnAgentCore(opts, liveWebContents());
    if (!result.ok) throw new Error(result.error ?? `${id} could not start`);
    liveWebContents()?.send('hive:agentSpawned', spawnedCard({ ...a, id, ptyId: opts.id, command: recipeCommand, args: opts.args, provider }));
  },
  stop: (id) => {
    const pty = ptyForAgent(id);
    if (!pty) return;
    keepDemandScreen(pty);
    const ended = ptyManager.kill(pty);
    if (!ended.ok) throw new Error(ended.error);
    teardownPty(pty, 'sleep');
  },
  sleeping: (id, asleep) => {
    hive.setSleeping(id, asleep);
    // Registry polling also restores this state after a renderer reload.
    writeFleetSnapshot();
  }
});

// Autosend (0.5.5): every automated message goes through ONE submitter per
// terminal, in main (ptySubmit.ts). The renderer answers for the screen and a
// person's draft (terminal:probe), matched by id, with a 300 ms timeout.
const terminalProbes = new TerminalProbes();
const ptySubmitter = new PtySubmitter({
  messageText: (req) => fileBackedMessage(hive.root(), req.agentId, req.provider, req.text),
  write: (id, data) => {
    // As pty:write: a submitted line means the person is past any sign in.
    if (/[\r\n]|\x1b\[13u/.test(data)) loginWatcher.pastLogin(id);
    return ptyManager.write(id, data);
  },
  info: (id) => ptyManager.info(id),
  probe: (id, grid) => terminalProbes.request((rid) => ptyManager.sendToOwner(id, 'terminal:probe', { id: rid, ptyId: id, cols: grid.cols, rows: grid.rows })),
  proof: hookServer.proof,
  inputHeld: (agentId) => !!agentId && workerWake.holdsInput(agentId),
  claudeVersion: async (id) => {
    const bin = ptyManager.info(id)?.command;
    return bin ? claudeVersionOnce(bin, ptyManager.childEnv()) : null;
  },
  // The transcript the History tab reads (historyService.ts), by agent id only.
  sessionWrittenAt: (agentId) => {
    const r = agentId ? historyService.resolve(agentId) : null;
    return r && 'file' in r ? statSync(r.file).mtimeMs : null;
  },
  began: (req) => { ptyManager.sendToOwner(req.ptyId, 'pty:began', { ptyId: req.ptyId }); },
  // The chat view's «who gave the work» (chatRecorder.ts), for every door at once: what goes in (`typed`), classified
  // from the text as the door sent it, with the person and the mail it carries.
  noteTyped: (req, typed) => {
    try {
      if (req.agentId) chatRecorder.noteTyped(req.agentId, typed, classifyTyped(req.text, { person: req.person === true, mail: req.mail ?? [], groupId: req.groupId, sendId: req.sendId }));
    } catch (e) { noteFailure('chat.noteTyped', e); }
  },
  // Claude only: another engine's file has no turns of this shape.
  turnOpen: (agentId, since) => {
    const r = agentId ? historyService.resolve(agentId) : null;
    if (!r || !('file' in r) || r.provider !== 'claude') return false;
    const read = sessionTurnRead(r.file, since);
    return read === 'not-found' ? read : read === 'open';
  },
  // hive.ts starts every Codex agent with its launch prompt.
  codexLaunchTurn: true,
  log: (e) => { try { hive.appendLog(e); } catch { /* hive not bootstrapped yet */ } }
});

// IPC for integrations, provider keys and custom secrets (ipc/integrationsIpc.ts).
registerIntegrationsIpc(mainContext);
// IPC for settings: config, integrity, graphics, avatars, harness home (ipc/configIpc.ts).
registerConfigIpc(mainContext);

// `--no-god` / MD_NO_GOD=1, DEV BUILDS ONLY: the renderer skips booting the
// orchestrator. Every launch otherwise spawns a real, paid `claude` session
// (resolved by absolute path, so a stripped PATH does not stop it); a UI check
// on a throwaway home has no use for one. Ignored in a packaged app so the
// switch can never reach a user.
const DEV_NO_GOD = !app.isPackaged && (process.argv.includes('--no-god') || process.env.MD_NO_GOD === '1');
if (DEV_NO_GOD) console.log('[dev] --no-god: the orchestrator will not be spawned');

/** The skill folders each agent was STARTED with turned off, by agent id, for
 *  this run of the app. A running agent keeps the settings it started with, so
 *  the capabilities sheet compares this with the config to say which agent
 *  still needs a restart (founder, 15 Oct 2026: the untick looked broken). */
// Filled at each start by the spawn path (core/spawnAgent.ts, `startedWithSkillsOff`).
const skillsOffAtLaunch = new Map<string, string[]>();

// IPC for files, git, worktrees, attachments and drops (ipc/filesIpc.ts).
registerFilesIpc(mainContext);

// IPC for the hive: registry, board, tasks, messages, agent state and wakes (ipc/hiveIpc.ts).
registerHiveIpc(mainContext);

// IPC for skills, memory, the knowledge graph and prompt history (ipc/memoryIpc.ts).
registerMemoryIpc(mainContext);

// IPC for the chat view: contacts, pages, a turn's details, read marks (ipc/chatIpc.ts).
registerChatIpc(mainContext);

// IPC for general chat groups: list, make, rename, members, delete, sends, read marks (ipc/chatGroupIpc.ts).
registerChatGroupIpc(mainContext);

// IPC for the opinion meeting: start, list, read and the owner's actions (ipc/meetingIpc.ts).
registerMeetingIpc(mainContext);

// IPC for telemetry, agent control, missions, context triggers and the worker list (ipc/controlIpc.ts).
registerControlIpc(mainContext, { onStopAll: () => secretaryRuns.cancelAll() });

// IPC for Rewind (checkpoints) and the Changes pane (ipc/changesIpc.ts).
registerChangesIpc(mainContext, checkpoints);

// The owner's phone alerts, opt in and off by default (ipc/phoneAlertsIpc.ts, shared/phoneAlerts.ts),
// and pull requests with their CI watch (prWiring.ts, shared/prFlow.ts).
registerPhoneAlertsIpc(mainContext);
// Prayer times in the office (ipc/prayerIpc.ts, prayer/scheduler.ts): the adhan and the floor's prayer.
registerPrayerIpc();
// The phone hears the same events as the desktop notifier (notifier.ts emitAttention): a chat message
// meant for the owner (attentionFromChat), an approval waiting, a Full Build done, out of plan with no twin. The title names the sender only.
onAttention((e) => { const a = phoneAlertOf(e); if (a) alertOwner(a.kind, a.facts); });
initPrFlow(mainContext);

// ─── IPC: quit confirmation ─────────────────────────────────────────────────
/** Tear the harness down and quit. The "kill all & quit" path: every PTY dies
 *  at once (whatever an agent held in working memory and had not written to
 *  disk goes with it), everything already on disk stays, then the app exits. */
function teardownAndQuit(): void {
  allowQuit = true;
  for (const ptyId of ptyToAgent.keys()) keepDemandScreen(ptyId);
  // Each teardown step is best-effort: a throw here (e.g. a dying child or a
  // half-torn-down socket) must never abort the quit or pop a crash dialog.
  try { stopAutomationArming(); } catch (e) { console.error('[quit] stopAutomationArming:', e); }
  try { clearMissionTimers(); } catch (e) { console.error('[quit] clearMissionTimers:', e); }
  try { clearContextTimers(); } catch (e) { console.error('[quit] clearContextTimers:', e); }
  try { stopEphemeralWorkerWatcher(); } catch (e) { console.error('[quit] stopWorkerWatcher:', e); }
  try { integrationBroker.stop(); } catch (e) { console.error('[quit] broker.stop:', e); }
  try { if (gatewayFile) removeDiscovery(gatewayFile, process.pid); } catch (e) { console.error('[quit] gateway discovery:', e); }
  try { hive.stopRouter(); } catch (e) { console.error('[quit] stopRouter:', e); }
  try { stopTaskHygiene(); } catch (e) { console.error('[quit] stopTaskHygiene:', e); }
  try { hookServer.stop(); } catch (e) { console.error('[quit] hookServer.stop:', e); }
  try { hookServer.stopHttp(); } catch (e) { console.error('[quit] hookServer.stopHttp:', e); }
  try { telemetry.stop(); } catch (e) { console.error('[quit] telemetry.stop:', e); }
  try { memory.stop(); } catch (e) { console.error('[quit] memory.stop:', e); }
  try { memorySearch.stop(); } catch (e) { console.error('[quit] memorySearch.stop:', e); }
  try { reflector.stop(); } catch (e) { console.error('[quit] reflector.stop:', e); }
  try { handoffJob.stop(); } catch (e) { console.error('[quit] handoffJob.stop:', e); }
  try { stopCodexSessionPrune(); } catch (e) { console.error('[quit] stopCodexSessionPrune:', e); }
  try { persist.close(); } catch (e) { console.error('[quit] persist.close:', e); }
  try { hive.stopAllProxyBridges(); } catch (e) { console.error('[quit] stopAllProxyBridges:', e); }
  // The secretary's follow-up runs are headless children of their own: on Windows they outlive the app otherwise.
  try { secretaryRuns.cancelAll(); } catch (e) { console.error('[quit] secretaryRuns.cancelAll:', e); }
  // Before the ptys die: a start waiting its account turn is refused, not spawned into a quitting app.
  try { closeAccountGate(); } catch (e) { console.error('[quit] closeAccountGate:', e); }
  try { ptyManager.killAll(); } catch (e) { console.error('[quit] killAll:', e); }
  app.quit();
}

// The History tab's pages, read only, from each CLI's own
// transcript (historyService.ts). The renderer names an agent, never a path.
const historyService = new HistoryService({
  redact: redactSecrets,
  // Own keys only: 'constructor' or '__proto__' pass the id check.
  agent: (id) => {
    const agents = hive.enabled() ? hive.registry().agents : undefined;
    const a = agents && Object.hasOwn(agents, id) ? agents[id] : undefined;
    return a ? { provider: a.provider, cwd: a.cwd, sessionId: a.sessionId } : null;
  },
  transcriptPath: (id) => hookServer.transcriptPath(id),
  codexHomeFor: (id) => {
    const root = hive.root();
    const agents = hive.registry().agents;
    if (!root || !Object.hasOwn(agents, id) || agents[id]?.provider !== 'codex') return null;
    return join(root, 'agents', id, '.codex');
  },
  geminiHome: () => join(homedir(), '.gemini')
});

/** The one door every mission list is saved through: the Automations screen
 *  and an agent's mission request (connectionRequests.ts) alike. */
function storeMissions(incoming: ScheduledMission[]): void {
  // lastFiredAt is scheduler-owned; mergeSavedMissions keeps the newer stamp so a
  // stale array from the renderer can never erase it.
  writeConfig({ missions: mergeSavedMissions(incoming, readConfig().missions ?? []) });
  // The write above already re-armed through the arming watch, and this check
  // finds nothing left to do, so a save arms once. Without the watch (hive
  // off) nothing is listening, so arm directly.
  if (automationArming) automationArming.check(); else syncMissions();
}

// ─── Agents set up scheduled missions themselves (0.5.3 batch 3 #6) ─────────
// An agent writes a request into $AGENT_DIR/connections/requests; this applies
// it through the same door the Automations screen uses (storeMissions) and
// answers in $AGENT_DIR/connections/results. See connectionRequests.ts.
const connectionDeps: ConnDeps = {
  hiveRoot: () => hive.root(),
  snapshot: () => connectionSnapshot(),
  log: (e) => hive.appendLog(e),
  now: () => Date.now(),
  onChanged: () => { try { liveWebContents()?.send('missions:updated'); } catch { /* window gone */ } },
  listMissions: () => readConfig().missions ?? [],
  saveMissions: (list) => storeMissions(list),
  agentIds: () => [...new Set([...Object.keys(hive.registry().agents ?? {}), 'god'])]
};

/** state.json: what is set up, with no secret and no token in it. */
function connectionSnapshot(): Record<string, unknown> {
  const c = readConfig();
  return {
    note: 'Written by the app. Read only; to change anything, see README.md.',
    missions: (c.missions ?? []).map((m) => missionSummary(m))
  };
}

let connectionTimer: NodeJS.Timeout | null = null;
function startConnectionRequests(): void {
  if (connectionTimer) return;
  connectionTimer = setInterval(() => {
    try { processConnectionRequests(connectionDeps); } catch (e) { console.error('[connections]', e instanceof Error ? e.message : e); }
  }, 3000);
}

// 0.5.6: the last minute of token use, which the beat writes at most once a minute.
app.on('will-quit', () => { try { tokenUsage.flush(Date.now(), true); } catch { /* noop */ } });

// ─── IPC: Realtime Michael (voice orchestrator — ephemeral token mint, rt-1) ──
// MAIN owns the BYOK OpenAI key (encrypted broker, apikey:openai) and mints a
// short-lived EPHEMERAL client secret; the real key never crosses IPC. All wiring
// lives in ./realtime so this stays a single registration line.
registerRealtimeIpc();

// ─── IPC: Realtime Michael voice ACTIONS (rt-5, Phase 2) ─────────────────────
// Thin adapters over the SAME main fns the god PTY already uses. ALL of the safety
// spine — soft-vs-destructive tiering, the two-step verbal echo-back confirm, the
// distinct-token rule, the hard allowlist (kill-god / mass-ops forbidden), and the
// michael-voice attribution — lives in ./realtimeActions. This site only injects
// the existing functions; it adds NO new orchestration logic.
// ─── IPC: Realtime Michael completion watcher (rt-12, Phase 2) ───────────────
// Jim's net-new engine (realtimeCompletionWatcher.ts) detects a voice-dispatched
// task finishing (card→done OR a done-reply in michael-voice's inbox) and EMITS it;
// I own the seam — inject the hive read deps, push completions to the live session
// (so Michael speaks them unprompted), and bridge waitFor / queue-drain over IPC.
const completionWatcher = initCompletionWatcher({
  readTasks: () => { const t = hive.tasks() as { tasks?: TaskCard[] }; return Array.isArray(t?.tasks) ? t.tasks : []; },
  // Voice dispatches go out as from:michael-voice, so assignee done-replies land here.
  readInbox: () => {
    // Voice dispatches go out from:michael-voice, so done-replies normally land in its
    // inbox — but an assignee may address god out of habit. Merge both inboxes (de-dupe
    // by id) so a god-addressed completion isn't missed; the detector filters by sender.
    try {
      const mv = hive.inbox('michael-voice') as unknown as InboxMessage[];
      const godId = hive.registry().godId;
      const god = godId ? (hive.inbox(godId) as unknown as InboxMessage[]) : [];
      const seen = new Set<string>();
      return [...mv, ...god].filter((m) => !!m?.id && !seen.has(m.id) && seen.add(m.id) !== undefined);
    } catch {
      return [];
    }
  },
  onNotify: (evt) => {
    // A voice-dispatched task finished. Keyed like the card watch's card-done, so one card is one toast.
    emitAttention({
      kind: 'voice-done', agentId: evt.targetAgentId, name: hive.registry().agents[evt.targetAgentId]?.name, taskId: evt.taskId,
      text: evt.summary, key: evt.taskId ? `card-done|${evt.taskId}` : `voice|${evt.correlationId}`
    });
  }
});
// The realtime session's actions (ipc/realtimeWiring.ts).
registerRealtimeActions(mainContext);

// rt-12 seam: push detected completions to the live floor; bridge live-flag, queue
// drain (closed-session warm-start), and wait_for over IPC. Then start polling.
completionWatcher.onCompletion((evt) => { try { liveWebContents()?.send('realtime:completion', evt); } catch { /* window gone */ } });
// v0.3.4: the floor delta watcher shares the session-live flag — while a voice
// session is open it pushes coalesced floor updates the renderer injects as
// silent conversation items (snapshot-at-connect + append-only deltas).
const floorWatcher = new RealtimeFloorWatcher({
  enabled: () => hive.enabled(),
  registry: () => hive.registry(),
  tasks: () => hive.tasks(),
  ptys: () => ptyManager.list().map((p) => ({ id: p.id, lastOutputAt: p.lastOutputAt })),
  push: (text) => { try { liveWebContents()?.send('realtime:floorDelta', { text }); } catch { /* window gone */ } }
});
floorWatcher.start();
completionWatcher.start();

/** Start every hive-bound background service against the current harnessHome.
 *  Called on boot, and again to recover in place if a folder-change copy fails
 *  (config:changeHome tears these down before copying). No-op without a home. */
const floorGateDeps = (): FloorGateDeps => ({
  hiveRoot: () => hive.root(),
  currentHome: () => readConfig().harnessHome ?? null,
  hiveRootOf: (home) => join(home, 'hive'),
  ensureHome: ensureHarnessHome,
  writeHome: (home) => { writeConfig({ harnessHome: home }); }
});
registerFloorIpc(floorGateDeps());

// B23 part 2: the spawn behind the picker. The same binary, its own data
// folder under the main install's `floors/`, the main install's folder as the
// shared one (a floor spawning a floor still hands over the main folder, not
// its own), detached so closing this floor never takes the new one with it.
// Resolved on the child's `spawn` event, rejected on `error` (a missing
// executable), so the picker's "could not start" is real, not a guess.
setFloorSpawner(({ harnessHome }) => {
  const sharedDir = sharedDataDir();
  const dataDir = floorDataDirFor(sharedDir, harnessHome);
  const plan = floorSpawnPlan({ execPath: process.execPath, appPath: app.getAppPath(), packaged: app.isPackaged, dataDir, sharedDir, home: harnessHome });
  return new Promise((done) => {
    try {
      mkdirSync(dataDir, { recursive: true });
      const child = spawn(plan.command, plan.args, { detached: true, stdio: 'ignore', env: floorSpawnEnv(process.env) });
      child.once('spawn', () => { child.unref(); console.log(`[floor] spawned pid ${child.pid} on ${harnessHome} (data ${dataDir})`); done({ ok: true }); });
      child.once('error', (e) => done({ ok: false, error: e.message }));
    } catch (e) {
      done({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
});

/** Wall-clock instant we last observed the machine suspend or lock, so a resume
 *  can report how long we were out. Best-effort context for the renderer follow-on
 *  (auto-revive); null until the first suspend/lock of the session. */
let lastSuspendAt: number | null = null;

app.whenReady().then(() => {
  // GPU and utility deaths are recorded, not acted on: Chromium respawns them,
  // but when a renderer dies moments later the ORDER of the two is the
  // diagnosis, and a packaged launch has stdout on /dev/null.
  installProcessHealth();
  startMemorySamples(logHealthEvent);

  // Reap agents a previous run left behind (a SIGKILLed or crashed main
  // process never ran killAll). An orphan is not just idle: it keeps its
  // provider session file open, so this launch could not resume that agent.
  // The previous ledger is taken off disk NOW, before this run spawns anything
  // into the same file; the identity check and the kills run async (one ps).
  // Every kill is gated on process identity; see staleAgents.ts.
  try {
    const agentLedgerPath = join(app.getPath('userData'), 'agent-pids.json');
    const previousAgents = takePreviousLedger(agentLedgerPath);
    ptyManager.setLedger(new AgentLedger(agentLedgerPath));
    if (previousAgents.length) {
      void sweepStaleAgents(previousAgents, (m, d) => console.log(m, d))
        .catch((e) => console.error('[stale-agents] sweep failed:', e));
    }
  } catch (e) { console.error('[stale-agents] ledger setup failed:', e); }

  // Realtime Michael mic-gate hygiene (rt-8 / Pam rt-10 nit): the voice session
  // opens the mic permission gate by persisting realtimeVoiceEnabled=true and
  // closes it on disconnect — but a hard crash/reload mid-session skips that
  // teardown, leaving the flag stuck true so the gate would boot PRE-OPEN with no
  // live session. Force it closed at startup (a real session re-opens it via
  // setMicGate(true)); macOS TCC stays a second gate regardless.
  if (readConfig().realtimeVoiceEnabled) writeConfig({ realtimeVoiceEnabled: false });

  // 0.5.3, bug 12: a harness config whose folder somebody deleted is taken off
  // the remembered list before any window asks for it, so the launch picker
  // never offers a row that would quietly make the folder again.
  try {
    const gone = pruneRecentHivesOnDisk();
    if (gone.length) console.log(`[config] dropped ${gone.length} deleted harness config(s) from the recent list: ${gone.join(', ')}`);
  } catch (e) { console.error('[config] could not prune the recent list:', e); }

  // A cold-start deep link (Windows/Linux) rides in on OUR argv.
  const startupHireLink = process.argv.find((a) => a.startsWith('munderdifflin://'));
  if (startupHireLink) handleDeepLink(startupHireLink);

  // Open the durable store first — createWindow() reads the saved window bounds.
  // Guarded: a DB failure (e.g. a bad native build) must degrade to defaults,
  // never block app startup.
  try { persist.open(); } catch (e) { console.error('[db] open failed:', e); }
  // Bootstrap the hive (if harnessHome is configured) and start the message router.
  bootstrapHiveServices();
  // The opinion meetings pick up where they left off: overdue rounds close, the deadline timer is armed. Only
  // with a hive: a round closed with none could send no mail.
  if (hive.enabled()) meetingStore.resume();
  // Scratch folders of follow-up runs a crash (or a remove that never got through) left in the temp folder.
  sweepRunScratch();
  memorySearch.start();
  // The Graphics mode this run started with, and what Chromium made of it.
  logGraphicsWhenKnown(app, graphicsAtStartup, (row) => hive.appendLog(row));
  // Survive sleep/lock. macOS freezes libuv timers during true system sleep, so a
  // locked/idle/slept Mac stops firing schedules and can wedge PTYs. On wake we
  // re-arm the scheduler (catching up missed missions ONCE) + beats + keep-awake,
  // then health-check terminals. App-lifetime listeners — powerMonitor outlives
  // every window, so there is nothing to tear down on quit.
  powerMonitor.on('resume', () => onSystemResume('resume'));
  powerMonitor.on('resume', () => prayerRecheck());
  powerMonitor.on('suspend', () => prayerSuspend());
  powerMonitor.on('unlock-screen', () => onSystemResume('unlock-screen'));
  powerMonitor.on('suspend', () => { lastSuspendAt = Date.now(); console.log('[power] suspend — system sleeping'); });
  powerMonitor.on('lock-screen', () => { lastSuspendAt = Date.now(); console.log('[power] lock-screen'); });
  // Multi-window floors (opt-in): install the menu carrying "New Floor". When
  // off, the app keeps Electron's default menu — zero behavior change.
  if (readConfig().multiWindow) installAppMenu();
  createWindow();
  // 0.5.5, Plan G: read the mailboxes in the background now, so the first
  // screen that lists them does not wait for 6,000 files to be parsed.
  void hive.warmMailboxes();
  // The Dock click. Count the APP'S windows (primary + floors), not every
  // BrowserWindow. ONE CLICK ON THE DOCK ICON REACHES THE WINDOW (0.5.6): the
  // window the person last used is brought forward, the way a second launch
  // already does it. `focus` does nothing to a window that was never shown, so
  // a click during launch cannot show one early.
  app.on('activate', () => {
    if (allWindows.size === 0 || !primaryWindow) { createWindow(); return; }
    const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : [...allWindows].find((x) => !x.isDestroyed()) ?? null;
    if (!w) return;
    if (w.isMinimized()) w.restore();
    w.focus();
  });
});

// before-quit covers Cmd-Q / dock-quit; the per-window close handler covers
// the red close button. Both routes hit the same warning UX.
app.on('before-quit', (e) => {
  if (allowQuit) return;
  // Unsaved IDE text first: it is lost whichever way the terminal question below
  // is answered, and with no terminals running that question is never asked.
  const ideDirty = ideDirtyByWindow.total();
  if (!confirmLosingIdeEdits(mainWindow, ideDirty)) { e.preventDefault(); return; }
  const count = ptyManager.list().length;
  if (count === 0) return;
  // The confirmation is a RENDERER modal, so it can only be asked for when a
  // renderer is alive to draw it. Cancelling the quit without one wedges the
  // app for good: `app:closeRequested` goes nowhere, nothing ever sets
  // allowQuit, and every later quit (a SIGTERM included) is swallowed the same
  // way. With no one to ask, quit; the teardown path still stops the PTYs.
  if (!logQuitPromptDecision(mainWindow, 'before-quit')) return;
  e.preventDefault();
  mainWindow.focus();
  mainWindow.webContents.send('app:closeRequested', { ptyCount: count });
});

// Every window loads the config once at start-up, so tell them all when a
// setting is saved — a floor left out would keep showing what it opened with.
onConfigWritten(() => prayerRecheck());
onConfigWritten((config) => {
  for (const w of allWindows) {
    if (w.isDestroyed() || w.webContents.isDestroyed()) continue;
    w.webContents.send('config:changed', config);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // Full teardown, not a bare killAll: this path must also stop the proxy
    // sidecars and helper servers — on Windows a child is NOT killed when its
    // parent exits, so anything skipped here outlives the app.
    teardownAndQuit();
  }
});

// Electron needs app.exit() after preventDefault during quit. Wait for the
// local hive commit queue and managed agents to finish first.
let quitDraining = false;
app.on('will-quit', (e) => {
  if (quitDraining) return;
  quitDraining = true;
  e.preventDefault();
  // No start waiting its account turn (accountStartGate.ts) spawns into a quitting app, nor any later one.
  try { closeAccountGate(); } catch (e2) { console.error('[quit] closeAccountGate:', e2); }
  // Every quit path (a Cmd-Q too, which skips teardownAndQuit) ends the secretary's follow-up runs: each is a
  // headless `claude -p` that would outlive the app on Windows.
  try { secretaryRuns.cancelAll(); } catch (e2) { console.error('[quit] secretaryRuns.cancelAll:', e2); }
  const finish = (): void => app.exit(0);
  // The hive commit queue (0.5.5): a last whole scan, waiting at most 5 s,
  // then an app-quit line in log.jsonl so a clean quit can be told from a
  // crash. Anything the scan did not reach is on disk, and the scan at the
  // next start commits it.
  const quitStarted = Date.now();
  const hiveDrained = hive.drainCommitsForQuit().then(
    (drained) => { try { hive.appendLog({ kind: 'app-quit', commitsDrained: drained, ms: Date.now() - quitStarted }); } catch { /* best-effort */ } },
    () => { try { hive.appendLog({ kind: 'app-quit', commitsDrained: false, ms: Date.now() - quitStarted }); } catch { /* best-effort */ } }
  );
  Promise.all([
    hiveDrained,
    codexDaemons.stopAll(2_500)
  ]).then(finish, finish);
});
