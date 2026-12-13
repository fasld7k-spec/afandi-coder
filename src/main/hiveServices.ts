/** Bringing the hive's services up and keeping them beating: bootstrap, worker wake nudges, always-on beats and the resume health check (split out of main/index.ts). */
import { app } from 'electron';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { resolveCommand as resolveCliCommand, shellPathReady } from './shellEnv';
import { readConfig } from './config';
import type { HiveMessage } from './hive';
import { nextNudgeAction, type NudgeState } from './ptySubmit';
import { acquireFloorAtBoot } from './floorGate';
import { startTaskHygiene } from './taskHygiene';
import { startRetention } from './retention';
import { registryKeep, startCodexSessionPrune } from './codexSessionPrune';
import { adoptArchiveSide } from '../core/archiveSide';
import { integrationList } from '../shared/integrationList';
import * as integrations from './integrations';
import { WORKER_WAKE_REPORT_MS, activityEvidenceAt, type WorkerWakeFacts } from './workerWake';
import { isLive } from '../shared/agentLive';
import { inboxNudgeText, wakesReceiver } from '../shared/hiveNudge';
import { wakeOptionsFor } from '../shared/providerAutomation';
import { PERSON_SENDERS } from './founderTurn';
import { oldestWakingWork } from '../shared/switchClear';
import { inferAgentProvider } from '../shared/agentProvider';
import { switchClear, switchLeftToWindow, runCodexSizeBeat, runClearRequests, runCompactRequests, runControlRequests, CODEX_SIZE_BEAT_MS, clearRequestsDir, compactRequestsDir, controlRequestsDir } from './contextRequests';
import { syncKeepAwake, syncMissions, syncContextTriggers, captureBootGate, markStoppedAtBoot, ensureDefaultMissions, startAutomationArming } from './missions';
import { ptyForAgent, breakerToast, writeFleetSnapshot, runBreakerBeat } from './floorBeats';
import { liveWebContents } from './windows';
import { wakeDemand, demandBeat } from './agentStart';
import { startEphemeralWorkerWatcher } from './spawnRequests';
import { agentBuildIdleSweep, agentBuildRestartPause } from './agentBuildStore';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type HiveServicesDeps = Pick<MainContext, 'breakerBeatTimer' | 'brokerGrants' | 'codexDaemons' | 'codexSizeTimer' | 'control' | 'fleetTimer' | 'floorGateDeps' | 'founderTurns' | 'handoffJob' | 'hive' | 'hookServer' | 'integrationBroker' | 'gatewayPublish' | 'lastSuspendAt' | 'launchEnvReady' | 'memory' | 'ptyManager' | 'ptySubmitter' | 'ptyToAgent' | 'reflector' | 'secretScriptPath' | 'startConnectionRequests' | 'telemetry' | 'usageProvider' | 'wakeFiling' | 'workerWake'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: HiveServicesDeps;
export function initHiveServices(main: HiveServicesDeps): void {
  deps = main;
}

let agentBuildsPausedAtStart = false;

export function bootstrapHiveServices(): void {
  if (!deps.hive.enabled()) return;
  // 0.5.3, B23: one floor per hive. A hive another live floor holds is refused
  // here with a dialog, and the process relaunches on another folder or quits;
  // nothing below may start against it (the hook server would steal that
  // floor's agents, see floorLock.ts).
  if (!acquireFloorAtBoot(deps.floorGateDeps())) return;
  deps.hive.ensureHive();
  // Full Build per agent: every switch that was on comes back paused ('restart'), once per app start, before anything
  // spawns. Not again in this process: a second bootstrap (a hive move that failed and recovered in place) runs with
  // the agents still live, and their builds go on.
  if (!agentBuildsPausedAtStart) {
    agentBuildsPausedAtStart = true;
    agentBuildRestartPause(deps.hive);
  }
  // PROTOCOL.md and COMMANDS.md are refreshed here, once per start (#474);
  // ensureHive on its own only creates them when missing.
  deps.hive.refreshGeneratedDocs();
  // Windows hook wrappers whose launcher or script is gone (plan F, gate of #190).
  deps.hive.sweepHookWrappers();
  // Tell the hive what it is running inside, BEFORE anything spawns: the prompt
  // builder reads this, so an agent spawned earlier would never learn it.
  deps.hive.setRuntimeInfo({ version: app.getVersion(), packaged: app.isPackaged, appPath: app.getAppPath() });
  // Hook shims named by the user's GLOBAL CLI configs (agy, Grok) live here,
  // outside any floor's hive, so a second floor, a moved hive or an older app
  // version cannot pull the file out from under a running agent (B23 point 5).
  deps.hive.setSharedBinDir(join(app.getPath('appData'), 'munder-difflin', 'shared', 'bin'));
  // An agy hooks file 0.5.7 wrote in a shape agy rejects is written again.
  try { deps.hive.repairAgyHooks(); } catch { /* best-effort */ }
  // 0.5.6: every agent's prompt names md-secret.cjs, so a key saved later is used with no restart.
  deps.hive.setSecretHelperPath(deps.secretScriptPath());
  // 0.5.8 (founder, 9 Nov 2026): every agent's start brief names what it can reach now,
  // in words (shared/integrationList.ts): its own grants.
  deps.hive.setIntegrationsNow((agentId) => integrationList(integrations.enabledIds().map((id) => integrations.getRecord(id))));
  deps.hive.setOrchestratorMaySpawn(readConfig().orchestratorMaySpawn !== false);
  deps.hive.setGodRemoteControl(readConfig().godRemoteControl === true);
  deps.hive.setTicketPrefix(readConfig().ticketPrefix);
  // An app-start marker in the event log. log.jsonl had twelve event kinds and
  // none of them meant "the app restarted", so a relaunch, and more importantly a
  // switch between a packaged build and a local one, was invisible to every agent
  // reading the feed. That gap cost a multi-hour investigation whose answer was
  // exactly this: a local build inherits the launching shell's umask, a
  // Finder-launched app does not.
  deps.hive.appendLog({
    kind: 'app-start',
    version: app.getVersion(),
    packaged: app.isPackaged,
    // WHICH bundle, not just which version. Version plus packaged is not enough
    // to tell two builds apart: a stale copy in /Applications and a fresh one in
    // dist/ can report the same version and both be packaged, and picking the
    // wrong one by habit looks exactly like the new build being broken. Cost us
    // twice before this line existed.
    appPath: app.getAppPath(),
    exePath: process.execPath,
    electron: process.versions.electron,
    platform: process.platform
  });
  deps.control.replaceAutoDeliveryPauses(readConfig().autoDeliveryPausedAgents ?? []);
  // The restore's main-side half, read BEFORE the step below marks every entry
  // with no live PTY stopped. See src/shared/agentLive.ts.
  captureBootGate();
  markStoppedAtBoot(); // #57/#58: no live PTY means stopped, never archived (0.5.8)
  // Codex daemons a crash, a force quit or an older build left for this
  // hive's agents. This floor holds the hive (acquireFloorAtBoot), so no other
  // app runs them; a live agent is skipped. In the background.
  try {
    const root = deps.hive.root();
    if (root) {
      const cli = async (): Promise<{ executable: string; env: NodeJS.ProcessEnv }> => {
        const PATH = await shellPathReady();
        return { executable: resolveCliCommand('codex'), env: { ...process.env, PATH } };
      };
      void deps.codexDaemons.sweep({ hiveRoot: root, live: new Set(deps.ptyToAgent.values()), cli })
        .catch((e) => console.error('[codex-daemon] launch sweep failed:', e));
    }
  } catch (e) { console.error('[codex-daemon] launch sweep failed:', e); }
  // One whole scan of the hive, with the untracked cache off (0.5.5 commit
  // queue): it commits whatever changed while the app was closed or after a
  // crash, and the launch writes above with it. In the background; the start
  // does not wait. Before the router, whose first beats would otherwise be the
  // first commit.
  deps.hive.scanCommitsAtStart();
  deps.hive.setDemandWake(wakeDemand);
  deps.hive.startRouter();
  deps.startConnectionRequests();
  // W-A (0.4.9): archive old cards and cap the board, once now and then hourly.
  // After the router so the board ask has a live door to god's inbox.
  startTaskHygiene(deps.hive);
  // 0.4.10: bound the stores that never had a cap — the cost ledger, the event
  // log, the roster backups, the handled-message archives, the spawn queue's
  // done/failed folders, the two files hygiene moves its bloat INTO, and the
  // memory condense backups. Delayed then hourly, and deliberately after
  // startTaskHygiene so a boot sweep never trims the archive in the same tick
  // hygiene is appending to it. See src/shared/retention.ts for every bound and
  // the one sentence that defends it.
  startRetention(() => ({ hiveRoot: deps.hive.root(), harnessHome: readConfig().harnessHome ?? null }));
  // 0.5.6: the agents' finished Codex conversations, which nothing removed (one
  // person had 2.8 GB). A few minutes after start, then daily, async and one
  // run at a time. Keeps every registry session and every hook reported
  // transcript; see codexSessionPrune.ts for each rule.
  startCodexSessionPrune({
    input: () => {
      const root = deps.hive.root();
      if (!root) return null;
      const registryPath = join(root, 'registry.json');
      return {
        codexHome: join(homedir(), '.codex'),
        hiveRoot: root,
        keep: () => {
          // Read strictly: a registry that cannot be read throws, and the
          // folder is skipped rather than walked with nothing to keep.
          const { chains, agentIds } = registryKeep(readFileSync(registryPath, 'utf8'));
          return { chains, paths: agentIds.map((id) => deps.hookServer.transcriptPath(id)) };
        }
      };
    },
    onResult: (r) => {
      if (r.files > 0) {
        deps.hive.appendLog({ kind: 'codex-sessions-pruned', files: r.files, bytes: r.bytes });
        console.log(`[codex-prune] removed ${r.files} old Codex conversation file(s), ${r.bytes} bytes, ${r.dirs} empty folder(s)`);
      }
      if (r.refused.length) console.warn('[codex-prune]', r.refused.join('; '));
    }
  });
  startEphemeralWorkerWatcher(); // poll HIVE_ROOT/spawn-requests → ephemeral workers
  // Phase 2: the loopback secret broker. Bind it BEFORE workers spawn so each spawn can
  // be granted a capability token + the broker URL in its env. Loopback-only, idempotent.
  void deps.integrationBroker.start().then((r) => {
    if (r.ok) {
      console.log('[broker] integration broker listening on', deps.integrationBroker.url());
      // The office gateway's discovery file (gatewayDiscovery.ts): the new port for the `afandi` MCP server.
      try { deps.gatewayPublish(deps.integrationBroker.url()); } catch (e) { console.error('[gateway] publish failed:', e); }
      // New port, no tokens: re-grant every agent already running (one restored
      // before the port was bound, or one that outlived a home change) through
      // its .broker file, since its env still holds the old URL or none.
      const n = deps.brokerGrants.onBrokerStart();
      if (n > 0) console.log(`[broker] re-granted ${n} running agent(s) via .broker`);
    }
    else console.error('[broker] failed to start:', r.error);
  });
  ensureDefaultMissions(); // one-time: seed the built-in heartbeat, retire old missions
  syncMissions(); // arm recurring auto-dispatch missions now the router is live
  startAutomationArming(); // …and keep them armed whichever door saves them next
  syncContextTriggers(); // …and the context trigger's own compact/clear cadences
  deps.hookServer.start();
  // Claude's native http hooks (0.5.5 perf, item 6). Bound once for the whole
  // app run; a spawn that beats it gets the command hooks and a log line.
  void deps.hookServer.startHttp().then((ep) => {
    if (!ep) console.error('[hive] hook http listener did not bind; Claude agents keep command hooks');
  });
  // Bind the telemetry collector BEFORE the renderer spawns any agent, then point
  // the hive at it so every subsequent spawn is instrumented. Best-effort — a bind
  // failure just leaves telemetry off (transcript reconciler stays). No breaker.start():
  // the breaker is POLICY-only, ticked by the heartbeat beat (#1, ships disabled).
  void deps.telemetry.start().then((r) => {
    if (r.ok && r.endpoint) { deps.hive.setOtelEndpoint(r.endpoint); console.log('[telemetry] collector listening', r.endpoint); }
    else console.error('[telemetry] collector failed to start:', r.error);
  });
  // After the login shell's PATH has landed: mempalace is looked for on it.
  void deps.launchEnvReady().then(() => deps.memory.refresh()); // init shared palace + mine loop (no-op without mempalace)
  // A laptop that has synced names its archives -laptop from the first condense (PR 20b).
  { const home = readConfig().harnessHome; if (home) adoptArchiveSide('laptop', join(home, 'sync.git')); }
  deps.reflector.start(); // bound oversized memory.md files on a timer (no-op until threshold)
  deps.handoffJob.start(); // trim each handoff.md past its limits on a timer (0.5.6)

  armAlwaysOnBeats();
}
/** Cadence of the worker inbox-wake watchdog (#151). Well under the renderer's
 *  own nudge cooldown so a throttled window is caught within ~15s of a stall. */
const WORKER_WAKE_POLL_MS = 15_000;
let workerWakeTimer: ReturnType<typeof setInterval> | null = null;
/** How often the beat verifies the hook socket is bound AND still ours. */
const HOOK_HEALTH_MS = 15_000;
let hookHealthTimer: ReturnType<typeof setInterval> | null = null;
/** Deliver the renderer's guarded nudge to one worker, through the one
 *  submit door (ptySubmit.ts): same bytes, same proof, same serial chain as the
 *  queue, so the two can never interleave. A nudge that ended stuck is followed
 *  by the key alone, never the text again (nextNudgeAction). Best effort, never
 *  throws. */
const nudgeStates = new Map<string, NudgeState>();
/** A nudge still in the submitter (up to about 32 s without proof, longer than
 *  a beat): the next beat skips that terminal rather than queue behind it. */
const nudgesInFlight = new Set<string>();
function nudgeWorker(ptyId: string, mail: HiveMessage[] = [], agentId = deps.ptyToAgent.get(ptyId)): void {
  if (nudgesInFlight.has(ptyId)) return;
  const state = nudgeStates.get(ptyId);
  const action = nextNudgeAction(state, (ms) => deps.hookServer.proof.activitySeen(agentId, ms));
  if (action === 'wait') { console.log(`[worker-wake] ${ptyId}: last nudge is stuck in the input box, waiting for the person`); return; }
  const provider = inferAgentProvider(undefined, agentId ? deps.hive.registry().agents[agentId]?.provider : undefined);
  // Same text the renderer's drain types (inboxNudgeText), so the two wake
  // paths read the same and the queue's one pending rule recognises either via
  // isInboxNudge. 0.5.6: it carries the messages themselves, and wakeFiling is
  // told what was typed so that mail is filed when the turn ends.
  // The absolute inbox path rides along (public #559) for a body too long to type.
  const inboxPath = agentId ? deps.hive.inboxPath(agentId) : null;
  const text = inboxNudgeText(mail, inboxPath, wakeOptionsFor(provider));
  // A press submits the older wake in the box, not this text: the mail it did
  // not carry is announced again by a later beat.
  if (action === 'press' && agentId) deps.workerWake.unannounce(agentId);
  // 0.5.6: this path types a plain wake and never starts a clear on a switch
  // of work. If the window has one under way for this agent it ends here,
  // before the text goes in: a clear must never land after a wake.
  if (agentId) switchClear.abandon(agentId);
  const person = mail.some((m) => PERSON_SENDERS.has(m.from));
  if (action !== 'press') deps.founderTurns.noteTyped(agentId, text, person, Date.now());
  // The chat view's «who gave the work» (chatRecorder.ts): the submitter notes this wake and the mail it carries.
  void deps.ptySubmitter.submit({ ptyId, agentId, provider, text, source: 'nudge', pressOnly: action === 'press', idle: true, person, mail })
    .then((r) => {
      deps.wakeFiling.noteTyped(agentId, text, r, action === 'press');
      switchClear.noteTyped(agentId, 'wake', r.outcome, action === 'press', oldestWakingWork(mail));
      if (r.outcome === 'held') return;
      // The process the stuck nudge sat in is gone: the next beat types afresh.
      if (r.outcome === 'gone') { nudgeStates.delete(ptyId); return; }
      if (action === 'press' && state) nudgeStates.set(ptyId, { ...state, outcome: r.outcome, pressOnlyPasses: state.pressOnlyPasses + 1 });
      else nudgeStates.set(ptyId, { typedAt: Date.now() - r.ms, outcome: r.outcome, pressOnlyPasses: 0 });
    })
    .catch((e) => console.warn(`[worker-wake] nudge failed for ${ptyId}: ${e instanceof Error ? e.message : String(e)}`))
    .finally(() => nudgesInFlight.delete(ptyId));
  nudgesInFlight.add(ptyId);
}
/** Main-process inbox-wake beat (issue #151, fix A): the renderer's idle nudge
 *  (useHive.ts) is the only path that wakes a worker parked on an undrained
 *  inbox — and it lives on a setInterval in the renderer, which a throttled or
 *  occluded window stops honoring. This beat is the renderer-INDEPENDENT fallback:
 *  it gathers live-worker facts (PTY quiescence, inbox depth, control flags) and
 *  lets WorkerWakeWatchdog.decide apply the exact renderer guards (idle-only,
 *  post-boot-grace, not paused/halted, no pending HITL, cooldown), then types the
 *  same nudge the renderer would have. God is never a candidate (its heartbeat
 *  path already re-engages it). */
function runWorkerWakeBeat(): void {
  if (!deps.hive.enabled()) return;
  demandBeat();
  // Full Build per agent (Ruling 19): an idle agent whose task the manager finished gets its report request here; one
  // mid-turn (its hooks show an open turn) is left to its own Stop.
  try { agentBuildIdleSweep(deps.hive, (id) => deps.workerWake.openTurn(id)); } catch (e) { console.error('[agent-build sweep]', e); }
  // 0.5.6: a turn that ended with no Stop hook (a person interrupted it, or a
  // bridge with no turn end event) still gets its wake's mail filed, on the
  // evidence the idle status rests on: a quiet terminal (wakeFiling.noteQuiet).
  // Every agent, the orchestrator included.
  for (const agentId of deps.wakeFiling.waiting()) {
    const ptyId = ptyForAgent(agentId);
    if (ptyId) deps.wakeFiling.noteQuiet(agentId, deps.ptyManager.lastOutputAt(ptyId) ?? 0);
  }
  const reg = deps.hive.registry();
  if (!reg?.agents || !reg.godId) return;
  const now = Date.now();
  const facts: WorkerWakeFacts[] = [];
  for (const [agentId, a] of Object.entries(reg.agents)) {
    if (agentId === reg.godId || !isLive(a)) continue;
    const ptyId = ptyForAgent(agentId);
    if (!ptyId) continue;
    // Meeting MT-C5DK: an OpenCode agent that opened its question box waits for nobody. Dismissed, and told to decide;
    // never on an agent the person or the manager paused or halted (the submitter skips a person typing there).
    const held = deps.control.snapshot(agentId);
    if (inferAgentProvider(undefined, a.provider) === 'opencode' && !held.paused && !held.halted) {
      void deps.ptySubmitter.dismissOpencodeQuestion(agentId, ptyId).catch((e) => console.warn('[opencode-question]', agentId, String(e)));
    }
    const snap = deps.control.snapshot(agentId);
    // 0.5.6: the mail that wakes. Not what an earlier wake already carried
    // (the turn end files it), and not one of the app's notes about a temp
    // still inside its 30 minutes: that rides the next wake (wakesReceiver).
    const mail = deps.wakeFiling.pending(agentId, deps.hive.inbox(agentId)).filter((m) => wakesReceiver(m, now));
    // Oldest pending message: the stall rule (#455) measures how long the
    // worker has ignored its mail, and telemetry says whether it has done ANY
    // turn since.
    let oldestMailAt = 0;
    for (const m of mail) {
      const t = Date.parse(m.created_at ?? '');
      if (Number.isFinite(t) && (oldestMailAt === 0 || t < oldestMailAt)) oldestMailAt = t;
    }
    // Read only while mail waits: the transcript fallback is a file read.
    const usage = mail.length ? deps.usageProvider.getAgentUsage(agentId) : null;
    facts.push({
      agentId,
      isGod: agentId === reg.godId,
      ptyId,
      lastOutputAt: deps.ptyManager.lastOutputAt(ptyId) ?? 0,
      inboxIds: mail.map((message) => message.id).filter(Boolean),
      autoDeliveryPaused: snap.autoDeliveryPaused,
      paused: snap.paused,
      halted: snap.halted,
      // Hold is registry state (setAgentHold), not ControlRegistry state — the
      // two stores are disjoint, so it must be read from the registry here.
      onHold: !!a.onHold,
      // A turn the CLI demonstrably took: a tool span, or a usage sample WITH
      // tokens. The zero token sample stamped at session start is not one, but
      // it does prove the CLI exports telemetry. Other engines show their
      // turns through hook events, which the watchdog hears itself.
      lastActivityAt: usage ? activityEvidenceAt({ usage, spans: deps.telemetry.getSpans(agentId) }) : 0,
      hasTelemetry: usage !== null,
      oldestMailAt
    });
  }
  const nudged = new Set(deps.workerWake.decide(facts, now));
  for (const agentId of nudged) {
    const ptyId = ptyForAgent(agentId);
    if (!ptyId) continue;
    // Re-read at delivery time, not from the facts snapshot: the agent may have
    // drained the mail during the beat, and a nudge naming ids it already filed
    // is the exact staleness #187 exists to stop. 0.5.6: the wake carries every
    // pending message no earlier wake has, waiting notes included.
    const pending = deps.wakeFiling.pending(agentId, deps.hive.inbox(agentId)).filter((m) => m.id);
    if (!pending.length) { console.log(`[worker-wake] ${agentId} drained before delivery, skipping`); continue; }
    // 0.5.6: a wake that starts a clear on a switch of work, or one that would
    // cut a held clear short, is the window's (switchLeftToWindow).
    if (switchLeftToWindow(agentId, pending)) { deps.workerWake.unannounce(agentId); continue; }
    console.log(`[worker-wake] nudging ${agentId} on ${ptyId} (${pending.length} pending)`);
    nudgeWorker(ptyId, pending, agentId);
  }
  // A worker sitting on old mail without a nudge is the failure this watchdog
  // exists for: say WHY it is held, once per cooldown, so the log can never
  // again read "nothing happened" while a worker starves on its inbox (#455).
  for (const f of facts) {
    if (nudged.has(f.agentId) || f.inboxIds.length === 0) continue;
    const mailAge = f.oldestMailAt && f.oldestMailAt > 0 ? now - f.oldestMailAt : 0;
    if (mailAge < WORKER_WAKE_REPORT_MS) continue;
    const hold = deps.workerWake.explain(f, now);
    if (!hold || !deps.workerWake.shouldReportHold(f.agentId, now)) continue;
    const quiet = f.lastOutputAt > 0 ? `${Math.round((now - f.lastOutputAt) / 1000)}s` : 'never';
    const activeAt = Math.max(f.lastActivityAt ?? 0, deps.workerWake.turnHookAt(f.agentId));
    const active = activeAt > 0 ? `${Math.round((now - activeAt) / 1000)}s ago` : 'never';
    const turn = deps.workerWake.openTurn(f.agentId, now) ? ', open-turn' : '';
    console.warn(`[worker-wake] holding ${f.agentId}: ${hold} (mail pending ${Math.round(mailAge / 1000)}s, pty quiet ${quiet}, last activity ${active}${turn})`);
  }
}
/** (Re)arm the always-on beats (decoupled from the optional heartbeat): the live
 *  fleet snapshot Michael reads (~8s) + the breaker/cost-ledger beat (~30s).
 *  Guarded (clear-then-set) so a re-bootstrap (changeHome recovery) OR a
 *  powerMonitor resume can't stack duplicate timers — these are setInterval
 *  handles that freeze during true system sleep and must be re-armed on wake. */
function armAlwaysOnBeats(): void {
  if (deps.fleetTimer) clearInterval(deps.fleetTimer);
  writeFleetSnapshot();
  deps.fleetTimer = setInterval(writeFleetSnapshot, 8_000);
  if (deps.breakerBeatTimer) clearInterval(deps.breakerBeatTimer);
  deps.breakerBeatTimer = setInterval(() => { try { runBreakerBeat(300_000); } catch (e) { console.error('[breaker beat]', e); } }, 30_000);
  if (workerWakeTimer) clearInterval(workerWakeTimer);
  workerWakeTimer = setInterval(() => { try { runWorkerWakeBeat(); } catch (e) { console.error('[worker-wake beat]', e); } }, WORKER_WAKE_POLL_MS);
  runWorkerWakeBeat(); // catch-up on arm — power-resume re-arms and drains the backlog
  // A silently unbound hook socket looks exactly like "no workers have spawned
  // yet". Verify it (bound, and the path still ours) and re-bind when it is
  // not. Socket only: the http hook listener is never touched by this.
  if (hookHealthTimer) clearInterval(hookHealthTimer);
  hookHealthTimer = setInterval(() => { deps.hookServer.ensureListening().catch((e) => console.error('[hooks beat]', e)); }, HOOK_HEALTH_MS);
  // A Codex conversation file too large (0.5.6): stat only, a minute per agent at most.
  if (deps.codexSizeTimer) clearInterval(deps.codexSizeTimer);
  deps.codexSizeTimer = setInterval(() => { try { runCodexSizeBeat(); } catch (e) { console.error('[codex-size beat]', e); } try { runClearRequests(); } catch (e) { console.error('[clear-requests beat]', e); } try { runCompactRequests(); } catch (e) { console.error('[compact-requests beat]', e); } try { runControlRequests(); } catch (e) { console.error('[control-requests beat]', e); } }, CODEX_SIZE_BEAT_MS);
  // And the orchestrator's clear requests (0.5.6) and any agent's compact
  // requests ride the same beat.
  { const dir = clearRequestsDir(); if (dir) { try { mkdirSync(dir, { recursive: true }); } catch { /* noop */ } } }
  { const dir = compactRequestsDir(); if (dir) { try { mkdirSync(dir, { recursive: true }); } catch { /* noop */ } } }
  { const dir = controlRequestsDir(); if (dir) { try { mkdirSync(dir, { recursive: true }); } catch { /* noop */ } } }
}
/** Single pending post-resume PTY health check, so overlapping resume+unlock
 *  events collapse to ONE check (the latest) instead of stacking. */
let resumeHealthTimer: NodeJS.Timeout | null = null;
/** After the machine wakes, probe each live PTY for liveness and surface any that
 *  didn't survive. macOS can wedge a child `claude` process/socket across a long
 *  sleep while node-pty still holds the fd (its exit event never fired) — so a
 *  dead PTY can linger in our list. `process.kill(pid, 0)` is a pure existence
 *  probe (signal 0 never touches the process); ESRCH means the process is gone.
 *  We only LOG + NOTIFY here (no auto-kill/respawn — true revive is renderer-owned
 *  via pty:spawn) and emit `power:resume` as the integration point for the
 *  follow-on renderer auto-revive card. */
function healthCheckPtys(reason: string, awayMs: number | null): void {
  const ptys = deps.ptyManager.list();
  const dead: string[] = [];
  for (const p of ptys) {
    if (typeof p.pid === 'number' && p.pid > 0) {
      try { process.kill(p.pid, 0); }   // liveness probe only — never kills
      catch (e) {
        // ONLY ESRCH MEANS GONE. EPERM means the process is ALIVE and not ours
        // to signal, and a bare catch used to call that dead too. "Dead" is the
        // dangerous direction here: the revive that follows KILLS the agent. So
        // it needs proof, and anything that is not ESRCH is treated as alive.
        if ((e as NodeJS.ErrnoException)?.code === 'ESRCH') dead.push(p.id);
      }
    }
  }
  const away = awayMs != null ? ` (away ~${Math.round(awayMs / 1000)}s)` : '';
  if (dead.length) {
    console.warn(`[power] ${reason}${away}: ${dead.length}/${ptys.length} PTY(s) look wedged (process gone):`, dead.join(', '));
    breakerToast('Agents need a restart', '', { kind: 'restart-needed', count: dead.length, key: 'restart-needed' });
  } else {
    console.log(`[power] ${reason}${away}: ${ptys.length} PTY(s) healthy`);
  }
  // Single integration point for the (separate) renderer auto-revive card: it can
  // listen for 'power:resume' and respawn the `dead` PTYs with --resume.
  try { liveWebContents()?.send('power:resume', { reason, awayMs, dead, total: ptys.length }); } catch { /* window gone */ }
}
/** Re-arm everything that runs on a frozen libuv timer after the machine slept,
 *  and surface any PTY that didn't survive. macOS pauses setTimeout/setInterval
 *  during true system sleep (the monotonic clock halts) — on wake they resume
 *  where they paused, shifted by the whole sleep, so missions due during sleep
 *  never fired and never replay. We rebuild the scheduler (syncMissions reuses its
 *  remaining=max(0,…) semantics → each overdue mission fires exactly ONCE then
 *  re-settles, never N replays), re-arm the always-on beats, re-evaluate the
 *  power blocker, then — after a short grace for PTYs to wake their pipes —
 *  health-check the terminals. Idempotent: overlapping resume+unlock events
 *  collapse safely (clear-then-arm everywhere; at most one catch-up fire). */
export function onSystemResume(reason: string): void {
  console.log(`[power] ${reason} — re-arming scheduler, beats, router, keep-awake`);
  try { syncMissions(); } catch (e) { console.error('[power] syncMissions on resume', e); }
  // Same freeze, same catch-up: the context timers honour elapsed-time-since-last-
  // run, so a compact/clear that came due while the machine slept fires ONCE here
  // rather than being lost or replayed N times.
  try { syncContextTriggers(); } catch (e) { console.error('[power] syncContextTriggers on resume', e); }
  try { armAlwaysOnBeats(); } catch (e) { console.error('[power] armAlwaysOnBeats on resume', e); }
  // The hive message router (outbox→inbox drain) is a setInterval that freezes
  // during true system sleep exactly like the beats above — but it was the one
  // always-on timer never re-armed on wake. Symptom: after a long sleep the
  // scheduler→god path recovered (it injects straight into god's inbox), while
  // every agent's outbox silently stopped draining, so god→worker and
  // worker↔worker mail piled up undelivered. Re-arm the poll loop (clear-then-set,
  // idempotent) and immediately drain the backlog that accrued while we were out
  // instead of waiting for the first post-wake tick. The renderer's idle inbox-wake
  // nudge (useHive.ts) then wakes each parked recipient once its mail lands.
  try {
    deps.hive.stopRouter();
    deps.hive.startRouter();
    const drained = deps.hive.routeOnce();
    if (drained > 0) console.log(`[power] ${reason} — flushed ${drained} queued hive message(s)`);
  } catch (e) { console.error('[power] router re-arm on resume', e); }
  try { syncKeepAwake(); } catch (e) { console.error('[power] syncKeepAwake on resume', e); }
  const awayMs = deps.lastSuspendAt != null ? Date.now() - deps.lastSuspendAt : null;
  // Give PTYs a beat to resume their pipes before judging them wedged; reset any
  // pending check so a resume quickly followed by unlock runs the probe just once.
  if (resumeHealthTimer) clearTimeout(resumeHealthTimer);
  resumeHealthTimer = setTimeout(() => {
    resumeHealthTimer = null;
    healthCheckPtys(reason, awayMs);
  }, 15_000);
}
