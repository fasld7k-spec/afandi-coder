/**
 * The Hive — the on-disk multi-agent coordination layer.
 *
 * Lives under `<harnessHome>/hive/` as a single git repo that ONLY this main
 * process commits to (agents never call git — they just write files). See
 * HIVE.md for the full design. Responsibilities:
 *   - per-agent workspace (identity.md, memory.md, inbox/, outbox/, cursor.json)
 *   - hive identity (registry.json: id/role/cwd/session — what agents read),
 *     separate from the UI floor roster (`<harnessHome>/roster.json`)
 *   - shared blackboard (board.md), task ledger, and an append-only event log (log.jsonl)
 *   - a router that drains each agent's outbox into recipients' inboxes
 *
 * Human-in-the-loop is native to each agent's Claude Code session: permission
 * prompts surface in the agent's own terminal (and can be approved remotely via
 * `/remote-control`). The hive keeps no separate approval queue — a message aimed
 * at "human" is routed to the god/orchestrator, the human's proxy on the floor.
 *   - single-committer git with retry/backoff + stale-lock recovery
 *
 * Everything here runs in the Electron main process.
 */
import { PendingNotices, type DegradedNotice } from './degradedPending';
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, appendFileSync, watch, type FSWatcher } from 'node:fs';
import { join, basename } from 'node:path';
import { redactSecrets } from '../shared/redactSecrets';
import type { IntegrationListEntry } from '../shared/integrationList';
import { tailLines } from './tailLines';
import type { ChildProcess } from 'node:child_process';
import type { AgentUsageSample } from './usage';
import type { MemoryIndexRow } from './memoryIndex';
import { pushSessionHistory, resumableCandidates } from '../shared/resumeKey';
import type { AgentCustomMcpServer } from '../shared/agentMcp';
import { isTicketPrefix, readTicketMeta, type TicketMeta } from '../shared/ticketKeys';
import { DamagedFiles, type DamagedFile } from './damagedFile';
import { REPO_SIZE_WARN_BYTES, boundGcMemory, ignoreOversized, packedBytes, setUntrackedCache, untrackIgnored, type GitRun, type RepoFs } from '../shared/hiveRepo';
import { HiveCommitQueue, spawnHiveGit, type RootGit } from './hiveCommitQueue';
import { gitInitSync } from '../core/gitSafe';
import { noticeDue } from '../shared/memoryShape';
import type { UsageLimitsSnapshot } from '../shared/usageLimits';
import type { HookTransport } from './hookTransport';
import type { OfficeHost } from '../core/host';
import type { RestoreHold } from '../shared/agentLive';
import type { McpDefaultsMap, MessageAct, SettledInbox, HiveMessage, VoiceMessage, HumanQA, HumanQARef, HumanQAChange, HiveTask, AgentMeta, Registry, SpawnInjection } from './hive/types';
import { NO_SESSION_GRACE_MS, TASKS_REREAD_MS, isSafeMessageId, ensureMineIgnore, hookWrapperSafe, hookWrapperBody, hookWrapperTargets, shimBundleHash, type VoiceMessagesOptions, runToEnd, runInSlices, isoTimeOrNull } from './hive/helpers';
import { gitWorkTreeWritableDirs, inGitWorkTree } from './hive/sandbox';
import { HOOK_SHIM, AGY_HOOK_SHIM, PI_EXTENSION, PROXY_BRIDGE_SHIM, GEMINI_HOOK_SHIM, GROK_HOOK_SHIM } from './hive/shims';
// The class's larger method groups live in src/main/hive/*.ts as `this: HiveManager` functions; the
// methods below delegate to them, so the public API and `this` are what they were.
import * as runtimeShims from './hive/runtimeShims';
import * as agentSpawn from './hive/agentSpawn';
import * as agentRecords from './hive/agentRecords';
import * as hookSettings from './hive/hookSettings';
import * as proxyBridge from './hive/proxyBridge';
import * as agentPrompt from './hive/agentPrompt';
import type { RosterParts } from '../shared/rosterDelta';
import * as router from './hive/router';
import { recordMailDecisions } from './projectBriefStore';
import * as taskLedger from './hive/taskLedger';
import * as mailbox from './hive/mailbox';
import * as engineHooks from './hive/engineHooks';
import * as storage from './hive/storage';
import { GATEWAY_ID } from './gatewayStore';

export type { MessageAct, SettledInbox, HiveMessage, VoiceMessage, HumanQA, HumanQARef, HumanQAChange, HiveTask, AgentMeta, RegistryAgent, Registry, SpawnInjection } from './hive/types';
export { TASKS_REREAD_MS, isSafeMessageId, hookWrapperSafe, hookWrapperBody, hookWrapperTargets, shimBundleHash, MAX_CRASH_LOGS, MAIL_SLICE_MS, runInSlices, isoTimeOrNull } from './hive/helpers';
export type { VoiceMessagesOptions } from './hive/helpers';
export { gitWorkTreeWritableDirs, inGitWorkTree } from './hive/sandbox';
export { HOOK_SHIM, HOOK_FRAME_FIT, AGY_HOOK_SHIM, PI_EXTENSION, PROXY_BRIDGE_SHIM, GEMINI_HOOK_SHIM, GROK_HOOK_SHIM } from './hive/shims';

export { redactSecrets };

// ─── HiveManager ────────────────────────────────────────────────────────────

export class HiveManager {
  /** Lazily resolves harnessHome so the hive follows config changes. */
  private getHome: () => string | null;
  /** Optional sink for renderer-facing events (the host's `emit`: the
   *  window's `webContents.send` in the app). Used to animate routed messages
   *  on the office floor; a no-op in tests/headless. */
  emit?: (channel: string, payload: unknown) => boolean | void;
  /** Every routed message, after it is filed, once (main/index.ts: mail to "human" becomes a chat `mail` entry). */
  onRouted?: (msg: HiveMessage) => void;
  /** Needs a fix notices no floor has shown yet (0.5.8, degradedPending.ts). */
  private readonly pendingDegraded = new PendingNotices();

  /**
   * @param host  The office host (src/core/host.ts): the app passes its
   *              ElectronHost, the daemon its own. A bare home resolver and
   *              emit sink are still taken, as the tests pass them.
   * @param emit  The event sink when `host` is a bare resolver.
   */
  constructor(
    host: OfficeHost | (() => string | null),
    emit?: (channel: string, payload: unknown) => boolean | void
  ) {
    if (typeof host === 'function') {
      this.getHome = host;
      this.emit = emit;
    } else {
      this.getHome = () => host.harnessHome();
      this.emit = (channel, payload) => host.emit(channel, payload);
    }
  }

  /** This run's last good registry, for a read that fails just now. */
  private lastGoodRegistry: { path: string; value: Registry } | null = null;
  /** This run's last good tasks.json: the parse, the file's identity when it was read (damagedFile.fileIdentity), the
   *  stamp `tasksSince` hands out for it, and when it was last read in full. A file still at that identity is not read
   *  again until TASKS_REREAD_MS has passed. */
  lastGoodTasks: { path: string; value: unknown; id: string | null; stamp: string; readAt: number } | null = null;
  /** Stamps that are not a bare identity: a read with none, or a board that changed under the same identity. */
  tasksRestamped = 0;

  /** registry.json or tasks.json that exists but does not read: kept as it is,
   *  a copy beside it, our writes to it paused until it reads again. */
  readonly damage = new DamagedFiles((_p, issue) => {
    this.appendLog({ kind: 'hive-file-damaged', file: issue.file, copy: issue.copy, error: issue.error });
  });

  /** The damaged hive files, for the window's banner. Reads them again first. */
  integrityIssues(): DamagedFile[] {
    this.registry();
    this.tasks();
    return this.damage.list();
  }

  /** The path of a damaged hive file listed now, by its name; null otherwise. */
  damagedPath(name: string): string | null {
    this.integrityIssues();
    return this.damage.pathOf(name);
  }

  private routerTimer: NodeJS.Timeout | null = null;

  /** The embedded OTLP collector's loopback URL, set by the main process once the
   *  collector is bound (telemetry.ts). null = telemetry off → no OTel env is
   *  injected at spawn (the transcript reconciler remains the cost source). */
  _otelEndpoint: string | null = null;
  /** Point newly-spawned agents at the live telemetry collector. Call after the
   *  collector starts; only affects spawns made afterwards. */
  setOtelEndpoint(url: string | null): void {
    this._otelEndpoint = url;
  }
  /** The collector URL agents are pointed at, or null when telemetry is off. */
  /** Tell the windows an agent needs a fix (the needs-a-fix notice). `reason` picks the renderer's words where it has
   *  them (`telemetry-off`, 0.5.8); `message` is the English fallback. */
  emitDegraded(agentId: string, name: string, reason: string, message: string): void {
    this.degraded({ agentId, name, reason, message });
  }

  /** Every needs a fix notice: kept until a floor takes it (degradedPending.ts), then pushed to the window. */
  degraded(n: DegradedNotice): void {
    this.pendingDegraded.add(n);
    // Plan 9 Dec, Phase 3: the last notice per agent, for its fleet.json `problems` (shared/agentProblems.ts).
    // A limit hit has its own entry there (main/limitWatch.ts).
    if (n.reason !== 'limit-hit') this.lastDegraded.set(n.agentId, { reason: n.reason, at: Date.now() });
    this.emit?.('hive:degraded', n);
  }

  /** The last needs a fix notice per agent (Phase 3), read by the fleet snapshot. */
  private readonly lastDegraded = new Map<string, { reason: string; at: number }>();
  degradedFor(agentId: string): { reason: string; at: number } | null {
    return this.lastDegraded.get(agentId) ?? null;
  }

  /** The notices no floor has shown yet; none wait after (`hive:takeDegraded`). */
  takeDegraded(): DegradedNotice[] {
    return this.pendingDegraded.take();
  }

  otelEndpoint(): string | null {
    return this._otelEndpoint;
  }

  /** What the app running this hive actually IS: its version, and whether it is a
   *  packaged build or a local dev run.
   *
   *  Agents could not see this before, and it cost real time. A multi-agent
   *  investigation into anomalous file modes ran for hours before the explanation
   *  turned out to be that the operator had quit a downloaded build and started a
   *  local one, which inherits the launching shell's umask instead of Finder's
   *  022. No agent could observe that, several published conclusions had to be
   *  withdrawn, and log.jsonl carried no app-start marker to notice the switch
   *  from either. */
  private _runtime: { version: string; packaged: boolean; appPath?: string } | null = null;
  setRuntimeInfo(info: { version: string; packaged: boolean; appPath?: string } | null): void {
    this._runtime = info;
  }
  runtimeInfo(): { version: string; packaged: boolean; appPath?: string } | null {
    return this._runtime;
  }

  /** A copy of config.orchestratorMaySpawn, set by the app at bootstrap and on
   *  every config write. NOTHING READS IT: the prompt builder does not, and the
   *  rule itself is applied where the app handles a request to add an agent,
   *  from the config. An office does not set it. hive.ts deliberately does not
   *  import the config module. */
  private _maySpawn = true;
  setOrchestratorMaySpawn(on: boolean): void {
    this._maySpawn = on;
  }
  orchestratorMaySpawn(): boolean {
    return this._maySpawn;
  }
  /** config.godRemoteControl, set by main like the switch above: the manager's
   *  brief promises phone approvals only when it is on. */
  private _godRemote = false;
  setGodRemoteControl(on: boolean): void { this._godRemote = on; }
  godRemoteControl(): boolean { return this._godRemote; }

  /**
   * 0.5.8 (founder, 9 Nov 2026): what one agent can reach now, in words
   * (shared/integrationList.ts): its own broker grants. Set once by main at start; the prompt builder names it
   * in the agent's start brief. Unset: no line.
   */
  _integrationsNow: ((agentId: string) => IntegrationListEntry[]) | null = null;
  setIntegrationsNow(fn: ((agentId: string) => IntegrationListEntry[]) | null): void {
    this._integrationsNow = fn;
  }
  /** Usage limits (limits-bar): how to read each engine's limits as the host keeps them (main/usageLimits.ts),
   *  for the one line god's live roster carries. The roster is built synchronously, so it shows the last
   *  snapshot and asks for a new one when that is older than LIMITS_ROSTER_MAX_AGE_MS. Unset: no line. */
  _limitsRead: (() => Promise<UsageLimitsSnapshot>) | null = null;
  _limitsSnap: UsageLimitsSnapshot | null = null;
  _limitsAsked = 0;
  setUsageLimits(read: (() => Promise<UsageLimitsSnapshot>) | null): void {
    this._limitsRead = read;
    this._limitsSnap = null;
    if (read) this.limitsLine();
  }
  limitsLine(): string | null { return agentPrompt.limitsLine.call(this); }
  /** Settings > Tasks: the ticket key prefix the person chose, mirrored here
   *  from config like orchestratorMaySpawn. null = the one in tasks.json, else
   *  derived from the workspace folder name. */
  private _ticketPrefix: string | null = null;
  setTicketPrefix(prefix: string | null | undefined): void {
    this._ticketPrefix = isTicketPrefix(prefix) ? prefix : null;
  }
  /** The ticket meta for a tasks.json object: its own, the chosen prefix over it. */
  ticketMeta(file: unknown): TicketMeta {
    const meta = readTicketMeta(file, basename(this.getHome() ?? ''));
    return this._ticketPrefix ? { ...meta, prefix: this._ticketPrefix } : meta;
  }
  /** The archived cards, so a key number is never handed out twice. */
  archivedTasks(): unknown[] {
    const root = this.root();
    if (!root) return [];
    const a = this.readJson<{ tasks?: unknown }>(join(root, 'tasks-archive.json'), { tasks: [] });
    return Array.isArray(a?.tasks) ? a.tasks : [];
  }
  writeLedger(path: string, current: unknown, cards: unknown[]): unknown[] { return taskLedger.writeLedger.call(this, path, current, cards); }
  livePath(): string | null {
    const root = this.root();
    return root ? join(root, 'tasks.json') : null;
  }

  /** Agents edit tasks.json by hand. On each router tick, when the file has
   *  changed since we last saw it, key any card an agent wrote without one
   *  (0.5.3 ticket keys), and stamp the status changes the agent made against
   *  the board as we last saw it (0.5.3 task times). The first look after a
   *  start only remembers the board: with nothing to compare against, a stamp
   *  would put every card in Today. Returns how many cards were keyed. */
  tasksSeenMtime = 0;
  tasksSeen: unknown[] | undefined;
  keyAgentTasks(): number { return taskLedger.keyAgentTasks.call(this); }

  // — paths —
  root(): string | null {
    const home = this.getHome();
    return home ? join(home, 'hive') : null;
  }
  enabled(): boolean {
    return this.root() !== null;
  }
  agentDir(id: string): string {
    return join(this.root()!, 'agents', id);
  }
  /** Absolute, native separator inbox path, for agent facing text such as the
   *  wake nudge (public #559). Null with no hive, or for an id that is not a
   *  plain name. */
  inboxPath(id: string): string | null {
    const root = this.root();
    if (!root || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(id)) return null;
    return join(root, 'agents', id, 'inbox');
  }
  sockPath(): string | null { return runtimeShims.sockPath.call(this); }
  private hookBinDir(root: string): string {
    return join(root, 'bin');
  }
  shimPath(): string | null {
    const root = this.root();
    return root ? join(this.hookBinDir(root), 'cth-hook.cjs') : null;
  }
  /** The proxy-bridge sidecar (qwen). Pure-Node loopback reverse-proxy that
   *  observes a hookless CLI's LLM traffic and synthesizes the same HIVE_SOCK
   *  payloads the hook shims emit. Written in ensureHive alongside cth-hook.cjs. */
  proxyShimPath(): string | null {
    const root = this.root();
    return root ? join(this.hookBinDir(root), 'hive-proxy.cjs') : null;
  }

  /**
   * The BUNDLED-NODE launcher: `<root>/bin/hive-node` (POSIX) / `hive-node.cmd`
   * (Windows). Every `.cjs` shim in the hive is executed through it.
   *
   * Why it exists: hooks are run by the agent CLI through a plain
   * `/bin/sh -c` with a bare `PATH=/usr/bin:/bin:/usr/sbin:/sbin`. A user whose
   * node comes from nvm (PATH set only by an interactive login shell) has NO node
   * there, so a hook written as `node "<shim>"` exits **127 — command not found**
   * and every payload is silently lost: no live status, no Stop→inbox drain, no
   * session ids. Electron's own binary IS a full Node runtime under
   * `ELECTRON_RUN_AS_NODE=1`, and it is guaranteed present (it is us).
   *
   * A wrapper SCRIPT rather than an inline `ELECTRON_RUN_AS_NODE=1 "<exe>" …`
   * prefix because that prefix is POSIX-sh syntax — it is a hard error under
   * cmd.exe and PowerShell, which host the codex/agy/pi/gemini hooks on Windows.
   * (Claude Code is the exception: it hosts hooks in Git Bash on every platform,
   * so its Windows hook takes the POSIX launcher; see nodeRunSh.) The wrapper
   * also gives agents a `$HIVE_NODE` they can invoke directly (running the
   * Electron binary WITHOUT the env var would launch a second app window, not a
   * script).
   *
   * A real system node is PREFERRED when one is installed and new enough (see
   * systemNode, #493): it starts far faster than the Electron binary, and this
   * launcher runs once per hook and once per hive CLI call. The script checks
   * that node is still there on every run and falls back to Electron as node
   * when it is not, so removing or switching node never breaks a hook.
   *
   * Rewritten on every bootstrap, so an app update/move re-bakes execPath.
   */
  nodeLauncherPath(): string | null {
    const root = this.root();
    if (!root) return null;
    return join(this.hookBinDir(root), process.platform === 'win32' ? 'hive-node.cmd' : 'hive-node');
  }

  /** The POSIX launcher's path, on every platform. On POSIX it IS
   *  nodeLauncherPath(); on Windows it is written ALONGSIDE the .cmd, for the
   *  one hook host there that is a POSIX shell (Claude Code's Git Bash, see
   *  nodeRunSh). */
  posixLauncherPath(): string | null {
    const root = this.root();
    return root ? join(this.hookBinDir(root), 'hive-node') : null;
  }

  /** Memoised systemNode(): null means probed and found nothing, undefined
   *  means not probed yet. The probe runs `node --version` and bootstrap runs
   *  every time a hive opens. */
  systemNodeCache: string | null | undefined;
  /** The shell PATH generation systemNodeCache was probed on, and the node
   *  that PATH held (usable or not), so the same node is not probed twice. */
  systemNodeGen = -1;
  systemNodeSeen: string | null = null;
  systemNode(): string | null { return runtimeShims.systemNode.call(this); }

  /** Write the node launcher again for the PATH in use now. The launch writes
   *  it before the login shell has answered (0.5.5, Plan G: the PATH is read
   *  in the background), so index.ts calls this when the PATH lands and lets
   *  no agent start before it. Same path, same content rules. */
  refreshNodeLauncher(): void {
    if (!this.root()) return;
    this.writeNodeLauncher();
  }
  writeNodeLauncher(): void { return runtimeShims.writeNodeLauncher.call(this); }

  /** The launcher path if it is actually on disk, else null (→ callers fall back
   *  to bare `node`, i.e. exactly the pre-fix behavior — never worse than before). */
  private nodeLauncher(): string | null {
    const p = this.nodeLauncherPath();
    return p && existsSync(p) ? p : null;
  }

  /** The ABSOLUTE bundled-node command to BAKE into any text an agent is expected
   *  to run (`<launcher> <script> …`), falling back to bare `node`.
   *
   *  Exactly the value of the agent's `HIVE_NODE` env var — but agent-facing text
   *  must never spell it as `$HIVE_NODE`: that is POSIX shell syntax. A Windows
   *  agent runs its commands through cmd.exe/PowerShell, where `$HIVE_NODE`
   *  expands to NOTHING (cmd) or to an undefined variable (PowerShell), so every
   *  such instruction is dead on arrival there. The absolute path is correct on
   *  every platform and needs no expansion at all. */
  nodeCommand(): string {
    return this.nodeLauncher() ?? 'node';
  }
  writeBrokerTools(root: string): void { return runtimeShims.writeBrokerTools.call(this, root); }

  runtimeBinDir(): string | null {
    const root = this.root();
    return root ? join(root, 'bin', 'runtime') : null;
  }
  writeRuntimeShims(): void { return runtimeShims.writeRuntimeShims.call(this); }
  writeMempalaceShim(bin: string | null | undefined): void { return runtimeShims.writeMempalaceShim.call(this, bin); }
  writeMemoryGateShim(bin: string | null | undefined): void { return runtimeShims.writeMemoryGateShim.call(this, bin); }

  /** Build a hook command string that runs `script` under the guaranteed node,
   *  DOUBLE-QUOTED (safe for paths with spaces). */
  nodeRun(script: string, ...args: string[]): string {
    const launcher = this.nodeLauncher();
    return [launcher ? `"${launcher}"` : 'node', `"${script}"`, ...args].join(' ');
  }
  nodeRunSh(script: string, ...args: string[]): string { return runtimeShims.nodeRunSh.call(this, script, ...args); }

  /** A provider's hook line on Windows: UNQUOTED, for shells that cannot keep
   *  embedded quotes (cmd and PowerShell as the providers drive them). POSIX
   *  JSON hook configs must use nodeRun(), because the user chosen hive path may
   *  legitimately contain spaces.
   *
   *  On Windows the paths are first reduced to their 8.3 SHORT form, because
   *  unquoted is only safe while nothing contains a space, and the DEFAULT
   *  harness home does: `Documents\Munder Difflin`. Codex/agy/grok therefore
   *  shipped a hook line that the shell split at the space, so every hook of every
   *  non-Claude agent died with `'C:\Users\...\Documents\Munder' is not
   *  recognized` (exit 1) and took live status, cost and the Stop-driven inbox
   *  drain with it. A short path has no space, so it needs no quotes and keeps
   *  the .cmd shape #350 asked for. With no short name, windowsHookLine picks
   *  the PATH wrapper or reports the line (plan F). */
  nodeRunWindowsHook(provider: string, pathProven: boolean, script: string, ...args: string[]): string {
    return this.windowsHookLine(provider, this.nodeLauncher() ?? 'node', script, args, pathProven);
  }

  /** Windows 8.3 short form of `p`, or `p` unchanged when it needs no shortening
   *  (no space), is not Windows, or the volume has 8.3 names disabled. Memoized:
   *  every resolution costs a `cmd` spawn and the same handful of paths are asked
   *  for on each agent spawn.
   *
   *  THE QUOTES COME FROM THE ENVIRONMENT, not from the command line, and that is
   *  the whole trick. `for %I in (<set>)` splits its set on spaces, so the path
   *  has to be quoted — but a `"` inside a spawn argument never reaches cmd.exe
   *  intact: Node escapes it as `\"` (MSVCRT convention) and cmd, which has no
   *  backslash escape, reads the line as garbage. Measured on the default hive
   *  home, the as-written call returned
   *    C:\"C:\Users\fardi\Documents\Munder Difflin\hive\bin\hive-node.cmd\"
   *  which has a space, fails the guard below, and falls back to the long path —
   *  so the lookup could NEVER succeed in the only case it is called for (a path
   *  with a space). Expanding `%HIVE_SHORT_SRC%` inside cmd sidesteps Node's
   *  argument escaping entirely: the command line we pass contains no quote at
   *  all, and cmd substitutes one already-quoted token before `for` parses it. */
  shortPathCache = new Map<string, string>();
  /** Test seam: stands in for the cmd lookup below (tests have no cmd.exe). */
  shortNameLookup?: (p: string) => string | null;
  shortenForShell(p: string): string { return runtimeShims.shortenForShell.call(this, p); }
  windowsHookLine(provider: string, launcher: string, script: string, args: string[], pathProven: boolean): string { return runtimeShims.windowsHookLine.call(this, provider, launcher, script, args, pathProven); }
  writeHookWrapper(launcher: string, script: string): string | null { return runtimeShims.writeHookWrapper.call(this, launcher, script); }

  /** Hook command problems already reported this launch (kind|provider|path). */
  hookLineReported = new Set<string>();
  /** provider → path → the notice that provider's next spawn carries
   *  (ensureAgent `degraded`). By path too, so a second path is not lost. */
  hookLineNotices = new Map<string, Map<string, string>>();
  /** When each memory.md notice (`<id>:rules`, `<id>:sort`) last rode in a
   *  spawn prompt: each at most once a day per agent. In memory only, so an
   *  app restart may give one again sooner. */
  private memoryNoticeAt = new Map<string, number>();
  reportHookLine(kind: 'hook-command-wrapper' | 'hook-command-unrunnable', provider: string, path: string): void { return runtimeShims.reportHookLine.call(this, kind, provider, path); }
  takeHookLineNotice(provider: string): string | undefined { return runtimeShims.takeHookLineNotice.call(this, provider); }
  sweepHookWrappers(): void { return runtimeShims.sweepHookWrappers.call(this); }

  /**
   * The FLOOR INDEPENDENT home of the hook shims that live in a user's GLOBAL
   * CLI config (agy's `~/.gemini/…/hooks.json`, Grok's `~/.grok/hooks/`). Set by
   * the main process to `app.getPath('appData')/munder-difflin/shared/bin`;
   * hive.ts deliberately does not import electron. null (tests, headless) keeps
   * the legacy per floor path.
   *
   * Why: those hook files are one per USER, but the shim they named lived under
   * `<hive root>/bin/`, one per FLOOR. Two floors wrote the same text to two
   * paths and the last writer won the hook file; the hook then broke the moment
   * that floor's hive was moved or deleted, or when the two floors ran different
   * app versions (B23 point 5). The shim reads the socket from the agent's own
   * HIVE_SOCK env, never from the file, so one shared copy serves every floor.
   */
  _sharedBinDir: string | null = null;
  setSharedBinDir(dir: string | null): void {
    this._sharedBinDir = dir;
  }

  /** 0.5.6: the bundled `md-secret.cjs`, absolute, set by main at boot. The
   *  CAPABILITIES line names it after the bundled Node, so an agent uses a key
   *  saved after it started, with no restart. Unset: that sentence is left out. */
  _secretHelperPath: string | null = null;
  setSecretHelperPath(p: string | null): void {
    this._secretHelperPath = p;
  }
  nodeLauncherText(): string { return runtimeShims.nodeLauncherText.call(this); }
  installSharedShim(name: 'agy-hook.cjs' | 'grok-hook.cjs'): { shim: string; launcher: string } | null { return runtimeShims.installSharedShim.call(this, name); }

  /** One proxy sidecar per live proxy-tier agent, keyed by agentId. Spawned in
   *  ensureAgent, killed on PTY exit / removeAgent / app quit (index.ts) — so a
   *  dead agent never leaks an orphan loopback listener. */
  proxyChildren = new Map<string, ChildProcess>();
  refreshGeneratedDocs(): void { return agentSpawn.refreshGeneratedDocs.call(this); }
  ensureHive(): void { return agentSpawn.ensureHive.call(this); }
  cwdValidity(cwd: string | undefined): { valid: boolean; issue: string | null } { return agentSpawn.cwdValidity.call(this, cwd); }
  ensureAgent(meta: AgentMeta, opts?: {
      semanticMemory?: boolean;
      /** The resolved mempalace CLI (memory.bin()); shimmed onto the agent's PATH. */
      mempalaceBin?: string | null;
      knowledgeGraph?: boolean;
      /** ABSOLUTE path to the Knowledge-Graph CLI (`knowledge.env().KG_CLI`), baked
       *  into the agent's prompt instead of a `$KG_CLI` shell reference — `$VAR` is
       *  POSIX-only and expands to nothing under cmd.exe/PowerShell, so the KG
       *  instructions were unusable on Windows. Optional: undefined degrades to the
       *  old env-var spelling. */
      kgCliPath?: string;
      theme?: 'light' | 'dark';
      /** Claude Code's own output style for this agent (0.5.3 feature 19), from
       *  config.claudeOutputStyle. Undefined falls back to Concise. */
      outputStyle?: string;
      /** Consent state for the default-MCP bundle (W3). Threaded from the live
       *  HarnessConfig by the caller; undefined → catalog defaults apply. */
      mcpDefaults?: { [id: string]: { enabled: boolean } };
      /** This agent's custom MCP servers (0.5.6, the agent file), from
       *  config.agentCustomMcp. Only one a person switched on is written. */
      customMcp?: AgentCustomMcpServer[];
      /** The skill names turned off for this agent (0.5.6, config.agentSkillsOff
       *  through shared/agentSkills.ts skillOffNames). Claude Code only: written
       *  into this agent's own settings file as deny rules and overrides. */
      skillsOff?: string[];
      /** App-resources `skills/` source dir (W3). The bundled read-only skills are
       *  copied into the agent's `.claude/skills/` per spawn; undefined or missing
       *  is a no-op (tolerated until Kevin populates the resource dir). */
      skillsDir?: string;
      /** Extra directories the agent's sandbox may write (e.g. the shared
       *  MemPalace dir, which `mempalace` mutates). Absolute paths; ignored
       *  for providers without a sandbox. */
      extraWritableDirs?: string[];
      /** 0.5.5 perf, item 6: how this Claude agent's hooks reach the HookServer,
       *  decided by the caller (hookTransport.ts chooseHookTransport). Undefined
       *  means nobody decided, so the command hooks are written as before. */
      hookTransport?: HookTransport;
      /** Wider access (config.agentFullAccess): folders outside the agent's own and
       *  the network, without asking. See agentSpawn.ensureAgent. */
      fullAccess?: boolean;
      /** Codex computer use for this agent (config.agentComputerUse). */
      computerUse?: boolean;
      /** Claude in Chrome for this agent (config.agentChrome). */
      chrome?: boolean;
    }): Promise<SpawnInjection> {
    // The office gateway's sender and recipient (gatewayStore.ts): no agent may take the name.
    if (meta.id === GATEWAY_ID) return Promise.reject(new Error('"gateway" is a reserved id'));
    return agentSpawn.ensureAgent.call(this, meta, opts);
  }
  patchAgentRole(id: string, role: string): { ok: boolean; error?: string } { return agentRecords.patchAgentRole.call(this, id, role); }
  setSleeping(id: string, sleeping: boolean): void { return agentRecords.setSleeping.call(this, id, sleeping); }
  enrollSleeping(meta: AgentMeta): boolean { return agentRecords.enrollSleeping.call(this, meta); }
  /** The registry row to write for mail to an id that has none (main: a roster employee who has never started here,
   *  main/roster.ts rosterEnrollMeta), or null. routeMessage enrolls it asleep before delivering. None set: as before. */
  rosterEnroll: ((id: string) => AgentMeta | null) | null = null;
  setRosterEnroll(fn: ((id: string) => AgentMeta | null) | null): void { this.rosterEnroll = fn; }
  demandWake: ((id: string) => void) | null = null;
  setDemandWake(wake: (id: string) => void): void { this.demandWake = wake; }
  /** Mid-turn delivery of urgent mail (main/midTurnMail.ts), called by deliver() after each inbox write. */
  midTurnMail: ((msg: HiveMessage, toId: string) => void) | null = null;
  setMidTurnMail(fn: ((msg: HiveMessage, toId: string) => void) | null): void { this.midTurnMail = fn; }
  /** The opinion meeting's catch (main/meetingStore.ts accept), asked by routeOnce before normal routing: true = consumed, never delivered. */
  meetingIntercept: ((msg: HiveMessage) => boolean) | null = null;
  setMeetingIntercept(fn: ((msg: HiveMessage) => boolean) | null): void { this.meetingIntercept = fn; }
  /** The office gateway's catch (main/gatewayStore.ts accept), asked by routeMessage for mail to `gateway`: true = filed. Mail to `gateway` is never delivered. */
  gatewayIntercept: ((msg: HiveMessage) => boolean) | null = null;
  setGatewayIntercept(fn: ((msg: HiveMessage) => boolean) | null): void { this.gatewayIntercept = fn; }
  /** The open meeting an agent may ask the secretary in (main/meetingStore.ts askSecretaryIn), or null. The router's
   *  note to a member whose plain mail to the secretary went to god names `--ask-secretary` with it. */
  meetingAskOf: ((agentId: string) => string | null) | null = null;
  setMeetingAskOf(fn: ((agentId: string) => string | null) | null): void { this.meetingAskOf = fn; }
  /** The knowledge store the secretary's research papers are ingested into when it is on (router takeResearch,
   *  main/researchSave.ts). None set: papers are only written to the research folder. */
  researchKnowledge: { active(): boolean; ingestText(text: string, o: { title?: string; tags?: string[] }): unknown } | null = null;
  setResearchKnowledge(k: HiveManager['researchKnowledge']): void { this.researchKnowledge = k; }
  setArchived(id: string, archived: boolean): void { return agentRecords.setArchived.call(this, id, archived); }
  setStopped(id: string, stopped: boolean, hold?: RestoreHold): void { return agentRecords.setStopped.call(this, id, stopped, hold); }
  noteEndedOnItsOwn(id: string, ranMs: number | null): boolean { return agentRecords.noteEndedOnItsOwn.call(this, id, ranMs); }
  migrateArchivedMeaning(endedIn057: readonly string[], onFloor?: readonly string[]): number { return agentRecords.migrateArchivedMeaning.call(this, endedIn057, onFloor); }
  settleInbox(id: string, before?: Parameters<typeof agentRecords.settleInbox>[1], only?: ReadonlySet<string>): SettledInbox { return agentRecords.settleInbox.call(this, id, before, only); }
  setAgentHold(id: string, hold: boolean): { ok: boolean; onHold?: boolean; error?: string } { return agentRecords.setAgentHold.call(this, id, hold); }
  renameAgent(id: string, name: string): { ok: boolean; name?: string; error?: string } { return agentRecords.renameAgent.call(this, id, name); }
  recordSession(agentId: string, sessionId: string): void { return agentRecords.recordSession.call(this, agentId, sessionId); }

  /** The last known session_id for an agent, or undefined. Used to build a
   *  `claude --resume <id>` spawn so a restarted agent resumes its thread. */
  lastSession(agentId: string): string | undefined {
    return this.registry().agents[agentId]?.sessionId;
  }

  /** Every session a restart may try, the current key first and then the keys
   *  it displaced. The caller resumes the first one whose transcript exists. */
  resumeCandidates(agentId: string): string[] {
    const agent = this.registry().agents[agentId];
    if (!agent) return [];
    return resumableCandidates(pushSessionHistory(agent.sessionHistory, agent.sessionId), agent.refusedSessions);
  }

  /** Whether the CLI already refused to reopen this session for this agent. */
  isRefusedSession(agentId: string, sessionId: string): boolean {
    return !!sessionId && (this.registry().agents[agentId]?.refusedSessions ?? []).includes(sessionId);
  }
  refuseSession(agentId: string, sessionId: string): void { return agentRecords.refuseSession.call(this, agentId, sessionId); }
  sandboxWritableDirs(meta: AgentMeta, dir: string, root: string, extra?: string[]): string[] { return hookSettings.sandboxWritableDirs.call(this, meta, dir, root, extra); }
  hookSettings(shim: string, cwd: string, cfg: McpDefaultsMap, theme?: 'light' | 'dark', writableDirs?: string[], outputStyle?: string, httpHook?: Record<string, unknown>, customMcp?: AgentCustomMcpServer[], skillsOff?: string[], fullAccessDirs?: string[]): unknown { return hookSettings.hookSettings.call(this, shim, cwd, cfg, theme, writableDirs, outputStyle, httpHook, customMcp, skillsOff, fullAccessDirs); }
  buildDefaultMcpServers(cwd: string, cfg: McpDefaultsMap, custom?: AgentCustomMcpServer[]): Record<string, { command: string; args: string[]; env?: Record<string, string> }> { return hookSettings.buildDefaultMcpServers.call(this, cwd, cfg, custom); }
  copyBundledSkills(srcDir: string, destDir: string): void { return hookSettings.copyBundledSkills.call(this, srcDir, destDir); }
  startProxyBridgeWithRetry(agentId: string, cfg: { sock: string; sessionId: string; api: 'openai' | 'anthropic'; upstream: string }): Promise<number> { return proxyBridge.startProxyBridgeWithRetry.call(this, agentId, cfg); }
  startProxyBridge(agentId: string, cfg: { sock: string; sessionId: string; api: 'openai' | 'anthropic'; upstream: string }): Promise<number> { return proxyBridge.startProxyBridge.call(this, agentId, cfg); }
  stopProxyBridge(agentId: string): void { return proxyBridge.stopProxyBridge.call(this, agentId); }

  /** Kill every live proxy sidecar (app quit). Best-effort. */
  stopAllProxyBridges(): void {
    for (const id of [...this.proxyChildren.keys()]) this.stopProxyBridge(id);
  }

  // — agent-facing text —

  /** True, and stamped, when this memory.md notice has not been given in the
   *  last day. */
  memoryNoticeDue(key: string): boolean {
    const now = Date.now();
    if (!noticeDue(this.memoryNoticeAt.get(key), now)) return false;
    this.memoryNoticeAt.set(key, now);
    return true;
  }
  identityText(meta: AgentMeta): string { return agentPrompt.identityText.call(this, meta); }
  sessionIdentity(agentId: string): string | null { return agentPrompt.sessionIdentity.call(this, agentId); }
  injectedPrompt(meta: AgentMeta, dir: string, root: string, semanticMemory: boolean, knowledgeGraph: boolean, kgCliPath?: string): string { return agentPrompt.injectedPrompt.call(this, meta, dir, root, semanticMemory, knowledgeGraph, kgCliPath); }
  normalize(partial: Partial<HiveMessage>, from: string, opts?: { harnessId?: boolean }): HiveMessage { return router.normalize.call(this, partial, from, opts); }
  deliver(msg: HiveMessage, toId: string): boolean { return router.deliver.call(this, msg, toId); }
  bounceToGod(msg: HiveMessage, godId: string, subject: string): void { return router.bounceToGod.call(this, msg, godId, subject); }

  /** Inject a message directly (used by the orchestrator / UI / tests). */
  send(partial: Partial<HiveMessage>, from = 'system'): HiveMessage {
    const msg = this.normalize(partial, from);
    this.routeMessage(msg);
    this.commit(`hive: msg ${msg.from}→${msg.to} (${msg.act})`);
    return msg;
  }
  // Plan 2026-12-09: a mail's "decision" (and the manager's DECISION: lines) go to the project's decisions.md first.
  routeMessage(msg: HiveMessage): void { recordMailDecisions(this, msg); return router.routeMessage.call(this, msg); }

  /** 0.5.6 (founder, 16 Oct 2026: "a note would have been fine"). A temp the
   *  app started for a person's message (a mission) sends
   *  its `done` to god, whose name is on its dispatch, and
   *  that woke god for nothing. For a sender this answers true for, a `done`
   *  to god is filed as a note: read at god's next wake, no wake of its own.
   *  Set by the main process; nothing is quiet without it. */
  private quietDone: ((from: string) => boolean) | null = null;
  setQuietDone(cb: ((from: string) => boolean) | null): void {
    this.quietDone = cb;
  }
  isQuietDone(from: string): boolean {
    try { return this.quietDone?.(from) === true; } catch { return false; }
  }

  /** Did this agent's current turn begin with a person's words (26 Oct 2026)?
   *  Its notes are then delivered as informs, as a temp's are. Set by the main
   *  process (founderTurn.ts); without it no turn is the person's. */
  private founderTurn: ((agentId: string) => boolean) | null = null;
  setFounderTurn(cb: ((agentId: string) => boolean) | null): void {
    this.founderTurn = cb;
  }
  isFounderTurn(agentId: string): boolean {
    try { return this.founderTurn?.(agentId) === true; } catch { return false; }
  }

  /** F27. Has this agent a terminal right now? Set by the app, which holds the
   *  terminals; without it no row counts as having no session. */
  private terminalUp: ((agentId: string) => boolean) | null = null;
  setTerminalUp(cb: ((agentId: string) => boolean) | null): void {
    this.terminalUp = cb;
  }
  /** A row written moments ago is a start under way (ensureAgent runs before its terminal is up). */
  hasNoSession(agentId: string, row: { lastSeen?: number }): boolean {
    if (!this.terminalUp || Date.now() - (row.lastSeen ?? 0) < NO_SESSION_GRACE_MS) return false;
    try { return !this.terminalUp(agentId); } catch { return false; }
  }
  emitMessage(msg: HiveMessage, targets: string[]): void { return router.emitMessage.call(this, msg, targets); }
  emitTerminalHandoff(msg: HiveMessage, targetId: string): boolean { return router.emitTerminalHandoff.call(this, msg, targetId); }

  // — router: drain outboxes → inboxes —

  /** Router: event driven with a poll fallback (9 Dec 2026). A recursive
   *  fs.watch on agents/ runs routeOnce ~50 ms after a draft lands in any
   *  outbox (was up to 1.5 s); the poll keeps running for missed events,
   *  platforms without recursive watch, and tasks.json keying (stat gated, so
   *  it only works when the ledger changed). */
  startRouter(intervalMs = 1500): void {
    if (this.routerTimer || !this.enabled()) return;
    this.routerTimer = setInterval(() => {
      this.ensureRouterWatch();
      try { this.routeOnce({ waitYoung: true }); } catch { /* keep the loop alive */ }
    }, intervalMs);
    this.ensureRouterWatch();
  }
  stopRouter(): void {
    if (this.routerTimer) { clearInterval(this.routerTimer); this.routerTimer = null; }
    if (this.routerWatchDebounce) { clearTimeout(this.routerWatchDebounce); this.routerWatchDebounce = null; }
    if (this.routerWatch) { try { this.routerWatch.watcher.close(); } catch { /* gone */ } this.routerWatch = null; }
  }
  routeOnce(opts?: { keyTasks?: boolean; waitYoung?: boolean }): number { return router.routeOnce.call(this, opts); }

  private routerWatch: { dir: string; watcher: FSWatcher } | null = null;
  private routerWatchDebounce: NodeJS.Timeout | null = null;
  /** (Re)attach the agents/ watcher: the folder may not exist yet at start, or
   *  the home may have moved. Failures leave the poll alone in charge. */
  private ensureRouterWatch(): void {
    const root = this.root();
    const dir = root ? join(root, 'agents') : null;
    if (this.routerWatch && this.routerWatch.dir === dir) return;
    if (this.routerWatch) { try { this.routerWatch.watcher.close(); } catch { /* gone */ } this.routerWatch = null; }
    if (!dir || !existsSync(dir)) return;
    try {
      const watcher = watch(dir, { recursive: true, persistent: false }, (_ev, file) => {
        if (!router.isOutboxDraftEvent(file)) return;
        if (this.routerWatchDebounce) return;
        this.routerWatchDebounce = setTimeout(() => {
          this.routerWatchDebounce = null;
          if (!this.routerTimer) return;
          try { this.routeOnce({ keyTasks: false, waitYoung: true }); } catch { /* the poll retries */ }
        }, 50);
      });
      watcher.on('error', () => {
        try { watcher.close(); } catch { /* gone */ }
        if (this.routerWatch?.watcher === watcher) this.routerWatch = null; // next tick re-attaches
      });
      this.routerWatch = { dir, watcher };
    } catch { /* no recursive watch here: poll only */ }
  }

  // — read helpers (for IPC / UI) —

  registry(): Registry {
    const root = this.root();
    if (!root) return { godId: null, agents: {} };
    // A damaged list reads as empty here, as before, but is never written over
    // from that empty read: atomicWriteJson refuses while it is damaged. One
    // that cannot be read just now keeps this run's last good list,
    // or with none yet is read a few more times first. The list kept is a copy:
    // callers change what they get before writing it, and an unsaved change
    // must not become the last good list.
    const p = join(root, 'registry.json');
    const r = this.lastGoodRegistry?.path === p ? this.damage.read(p, 'registry') : this.damage.readPatiently(p, 'registry');
    if (r.ok) { this.lastGoodRegistry = { path: p, value: structuredClone(r.value as Registry) }; return r.value as Registry; }
    if (r.why === 'unreadable' && this.lastGoodRegistry?.path === p) return structuredClone(this.lastGoodRegistry.value);
    return { godId: null, agents: {} };
  }
  board(): string {
    const root = this.root();
    return root && existsSync(join(root, 'board.md')) ? readFileSync(join(root, 'board.md'), 'utf8') : '';
  }
  /** The board. One that cannot be read just now keeps this run's last good
   *  board, as registry() does, so a passing error does not show it empty.
   *
   *  Read and parsed only when the file changed (a board can be 764 KB, and the window asked for it every
   *  15 s), and in full at least every TASKS_REREAD_MS: a file at the identity it was last read at answers that read,
   *  the same object, frozen all the way down.
   *  Every writer here copies before it changes a card (writeTasks, patchTask, patchTasks, the answers, the sweep); a
   *  reader that changed it in place would change every reader's board, so it throws instead. */
  tasks(): unknown {
    return this.ledgerNow().value;
  }

  /** The board for a reader that holds a copy already: `since` is the stamp that copy came with. The same stamp means
   *  the same board, and the answer leaves the board out; anything else answers it whole, with its stamp. The window's
   *  shared ledger (renderer store/taskLedger.ts) asks this, so an unchanged board neither crosses nor is compared. */
  tasksSince(since: string): { stamp: string; tasks?: unknown } {
    const now = this.ledgerNow();
    return since !== '' && since === now.stamp ? { stamp: now.stamp } : { stamp: now.stamp, tasks: now.value };
  }
  private ledgerNow(): { stamp: string; value: unknown } { return taskLedger.ledgerNow.call(this); }

  // — hygiene (v0.4.9 W-A): the archive ledger, the board archive, the latch —

  /** The archive ledger beside the live one: `<root>/tasks-archive.json`, the
   *  same shape plus `archivedAt`, `archiveReason` and `archiveNote` on each
   *  card, newest first. Read by `hive:tasksArchive` for the Archived chip. */
  tasksArchive(): unknown {
    const root = this.root();
    return root ? this.readJson(join(root, 'tasks-archive.json'), { tasks: [] }) : { tasks: [] };
  }
  applyTaskHygiene(live: unknown[], apply: (archive: unknown[]) => { live: unknown[]; archive: unknown[]; archived: number; stamped: number }): { archived: number; stamped: number } { return taskLedger.applyTaskHygiene.call(this, live, apply); }
  appendBoardArchive(entry: string): string { return taskLedger.appendBoardArchive.call(this, entry); }

  /** The board latch, in `<root>/hygiene.json`: when the outstanding "condense
   *  the board" ask was sent, or null when none is outstanding. On disk so a
   *  restart does not ask again while the same crossing is still open. */
  hygieneState(): { boardAskedAt: number | null } {
    const root = this.root();
    if (!root) return { boardAskedAt: null };
    const s = this.readJson<{ boardAskedAt?: unknown }>(join(root, 'hygiene.json'), {});
    return { boardAskedAt: typeof s?.boardAskedAt === 'number' ? s.boardAskedAt : null };
  }
  setHygieneState(state: { boardAskedAt: number | null }): void {
    const root = this.root();
    if (!root) return;
    this.writeJson(join(root, 'hygiene.json'), state);
    this.commit('hive: hygiene state');
  }
  writeTasks(tasks: HiveTask[]): void { return taskLedger.writeTasks.call(this, tasks); }
  readLedgerForWrite(path: string): unknown { return taskLedger.readLedgerForWrite.call(this, path); }
  addTask(task: HiveTask): boolean { return taskLedger.addTask.call(this, task); }
  patchTask(id: string, patch: Partial<Omit<HiveTask, 'id'>>): boolean { return taskLedger.patchTask.call(this, id, patch); }
  patchTasks(patches: ReadonlyArray<{ id: string; patch: Partial<Omit<HiveTask, 'id'>> }>): string[] { return taskLedger.patchTasks.call(this, patches); }
  answerQuestions(items: ReadonlyArray<{ taskId: string; ref: HumanQARef; change: HumanQAChange }>): Array<{ taskId: string; ok: boolean; error?: 'gone' | 'invalid' }> { return taskLedger.answerQuestions.call(this, items); }
  deleteTask(id: string): boolean { return taskLedger.deleteTask.call(this, id); }
  memory(id: string): string {
    const p = join(this.agentDir(id), 'memory.md');
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  }
  hasMemory(id: string): boolean { return mailbox.hasMemory.call(this, id); }
  memoryIndexRows(): MemoryIndexRow[] { return mailbox.memoryIndexRows.call(this); }
  inbox(id: string): HiveMessage[] {
    return this.listMessages(join(this.agentDir(id), 'inbox'));
  }
  /**
   * Voice read-layer: recent message CONTENT (inbox + outbox bodies) for the
   * operator briefing, REDACTED main-side. This is the message-content half of
   * the voice query surface (the activity half is logTail()).
   *
   * Modes:
   *   - { id }                → the single message with that id, wherever it lives.
   *   - { agentId }           → recent messages in that agent's mailbox only.
   *   - {}                    → recent messages across the whole floor, newest first.
   * `limit` caps the list (default 12, max 200; the voice layer asks for 12, the Inbox for the full 200); `includeArchived` (default true)
   * also reads the handled subfolders (inbox/.done, outbox/.sent).
   *
   * SECURITY: every subject + body is passed through redactSecrets() here, in
   * main, so no secret and no raw body ever crosses IPC. Delivered messages exist
   * in both the sender's outbox/.sent and the recipient's inbox/.done; we dedup
   * by message id so each appears once.
   */
  voiceMessages(opts: VoiceMessagesOptions = {}): VoiceMessage[] {
    return runToEnd(this.voiceMessagesSteps(opts));
  }

  /** Read every mailbox once, in the background, so the first screen that
   *  asks finds the parsed files ready. Started right after the window. */
  warmMailboxes(): Promise<void> {
    return this.mailScan('warm', () => this.voiceMessagesSteps({ limit: 1 })).then(() => undefined, () => undefined);
  }
  private voiceMessagesSteps(opts: VoiceMessagesOptions): Generator<void, VoiceMessage[]> { return mailbox.voiceMessagesSteps.call(this, opts); }
  /** Count undrained inbox messages for an agent (cheap — for the fleet snapshot). */
  inboxBacklog(id: string): number {
    const dir = join(this.agentDir(id), 'inbox');
    if (!existsSync(dir)) return 0;
    try { return readdirSync(dir).filter((f) => f.endsWith('.json')).length; } catch { return 0; }
  }
  installAgyHooks(): void { return engineHooks.installAgyHooks.call(this); }
  repairAgyHooks(): void { return engineHooks.repairAgyHooks.call(this); }
  installGeminiHooks(dir: string): string { return engineHooks.installGeminiHooks.call(this, dir); }
  installCodexHooks(dir: string, agentId: string, cwd?: string, writableRoots?: string[], computerUse?: boolean): { home: string; rootsInConfig: boolean; computerUse?: 'on' | 'unavailable' } { return engineHooks.installCodexHooks.call(this, dir, agentId, cwd, writableRoots, computerUse); }
  exposeCodexDataDirs(home: string, userHome: string, agentId: string): void { return engineHooks.exposeCodexDataDirs.call(this, home, userHome, agentId); }
  moveCodexDataDir(from: string, to: string): void { return engineHooks.moveCodexDataDir.call(this, from, to); }
  exposeCodexDataDir(home: string, userHome: string, agentId: string, kind: 'sessions' | 'archived_sessions'): void { return engineHooks.exposeCodexDataDir.call(this, home, userHome, agentId, kind); }
  removeExposedCodexData(): void { return engineHooks.removeExposedCodexData.call(this); }
  installPiHooks(dir: string): string { return engineHooks.installPiHooks.call(this, dir); }
  installOpenCodePlugin(dir: string, theme?: 'light' | 'dark'): string { return engineHooks.installOpenCodePlugin.call(this, dir, theme); }
  installCrushConfig(dir: string, loopbackUrl: string, api: 'openai' | 'anthropic', theme?: 'light' | 'dark'): { config: string; data: string } { return engineHooks.installCrushConfig.call(this, dir, loopbackUrl, api, theme); }
  installGrokHooks(): void { return engineHooks.installGrokHooks.call(this); }

  /** Write the live fleet snapshot Michael reads (`fleet.json`, gitignored).
   *  Best-effort — called from a timer, must never throw. */
  writeFleetSnapshot(snapshot: unknown): void {
    const root = this.root();
    if (!root) return;
    try { writeFileSync(join(root, 'fleet.json'), JSON.stringify(snapshot, null, 2), 'utf8'); } catch { /* noop */ }
  }

  /** Is this agent the hive's god/orchestrator? */
  isGod(agentId: string): boolean {
    try {
      const reg = this.registry();
      // godId decides once it is set, so a stale flag never makes a second god.
      if (reg.godId) return reg.godId === agentId;
      return !!reg.agents[agentId]?.isGod;
    } catch { return false; }
  }
  rosterContext(ctxOf?: (agentId: string) => { tokens: number; limit: number } | undefined): string | null { return agentPrompt.rosterContext.call(this, ctxOf); }
  /** The roster in parts, so the hook can send only the rows that changed (shared/rosterDelta.ts). */
  rosterParts(ctxOf?: (agentId: string) => { tokens: number; limit: number } | undefined): RosterParts | null { return agentPrompt.rosterParts.call(this, ctxOf); }
  logTail(n = 200): unknown[] {
    const root = this.root();
    if (!root || !existsSync(join(root, 'log.jsonl'))) return [];
    // From the end of the file (tailLines): the log only grows, the ask is 200.
    return tailLines(join(root, 'log.jsonl'), n).map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } });
  }

  /** Parsed message files per mailbox dir, keyed by file name and checked by
   *  size + mtime. The floor scan (voiceMessages, every 10 s from the Inbox,
   *  God and Memory screens) walks every inbox, outbox, .done and .sent folder: 5,790 files and
   *  15.7 MB on the founder's floor, re-read and re-parsed on every call.
   *  Archived messages never change, so a repeat call is readdir + stat. */
  messageCache = new Map<string, Map<string, { size: number; mtimeMs: number; msg: HiveMessage | null }>>();

  private listMessages(dir: string): HiveMessage[] {
    return runToEnd(this.listMessagesSteps(dir));
  }

  /** The scans in flight, by what was asked: callers at the same time that
   *  ask the same thing share one scan. */
  private mailScans = new Map<string, Promise<unknown>>();
  /** One background scan at a time: the second finds the first one's files
   *  already parsed instead of reading them beside it. */
  private mailScanTail: Promise<unknown> = Promise.resolve();
  /** The last background scan: how many slices it ran in and the longest one. */
  private mailScanLast = { slices: 0, longestMs: 0 };

  private mailScan<T>(key: string, steps: () => Generator<void, T>): Promise<T> {
    const running = this.mailScans.get(key) as Promise<T> | undefined;
    if (running) return running;
    const run = this.mailScanTail.then(() => runInSlices(steps(), this.mailScanLast));
    this.mailScanTail = run.catch(() => undefined);
    this.mailScans.set(key, run);
    const done = (): void => { if (this.mailScans.get(key) === run) this.mailScans.delete(key); };
    run.then(done, done);
    return run;
  }
  listMessagesSteps(dir: string): Generator<void, HiveMessage[]> { return mailbox.listMessagesSteps.call(this, dir); }
  recordAgentExit(agentId: string, info: { exitCode?: number; signal?: number; tail?: string; command?: string }): void { return agentRecords.recordAgentExit.call(this, agentId, info); }

  // — log —
  appendLog(event: Record<string, unknown>): void {
    const root = this.root();
    if (!root) return;
    const line = JSON.stringify({ ts: Date.now(), ...event }) + '\n';
    try { appendFileSync(join(root, 'log.jsonl'), line, 'utf8'); } catch { /* noop */ }
  }
  appendCostLedger(sample: AgentUsageSample): void { return storage.appendCostLedger.call(this, sample); }

  // — json + atomic io —
  readJson<T>(p: string, fallback: T): T {
    try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fallback; }
  }
  // Every JSON write is temp file then rename (public #529, UsryAce): a crash
  // mid write left registry.json or tasks.json torn, and readJson reads a torn
  // file as empty, so the roster or the board vanished without an error.
  writeJson(p: string, data: unknown): void {
    this.atomicWriteJson(p, data);
  }
  authorityShape(p: string): 'registry' | 'tasks' | null { return storage.authorityShape.call(this, p); }
  atomicWriteJson(p: string, data: unknown): void { return storage.atomicWriteJson.call(this, p, data); }

  // — git (single committer, in a background queue, 0.5.5) —
  //
  // `commit()` only marks the hive as changed. The git work runs in
  // HiveCommitQueue (hiveCommitQueue.ts): one job at a time, with `spawn`, at
  // most one scan per 5 minute window, so the main thread never waits for git.
  //
  // `gc.autoDetach=false` stays in every call. A commit runs `gc --auto`, and
  // git detaches that into a BACKGROUND process by default, which outlives the
  // job that started it and races anything that touches the hive next
  // (removing a hive home threw ENOTEMPTY in ~3.5% of runs, the leftover always
  // `.git/objects/`). The queue now runs the commit with gc.auto=0 and the
  // clean up as its own step with a long limit, and this flag keeps that step
  // in the foreground, so a finished job means git is done. (A flush, a drop
  // or quit that runs out of time stops the whole git tree and waits for it.)
  private static readonly GIT_BASE_ARGS = ['-c', 'commit.gpgsign=false', '-c', 'gc.autoDetach=false', '-c', 'user.name=Hive', '-c', 'user.email=hive@local'];

  /** Synchronous git, for `git init` of a new hive only (once in its life,
   *  before anything else can use the repo). Everything else goes through
   *  the queue. */
  gitInitSync(cwd: string): void {
    gitInitSync(cwd, HiveManager.GIT_BASE_ARGS);
  }

  readonly commits = new HiveCommitQueue({
    git: spawnHiveGit(HiveManager.GIT_BASE_ARGS),
    hasRepo: (root) => existsSync(join(root, '.git')),
    clearStaleLock: (root) => this.clearStaleLock(root),
    prepare: (root, git) => this.prepareRepo(root, git),
    afterFirstScan: async (_root, git) => {
      // Plan E rule 6: on for this repo only when git's own disk test passes,
      // off when it fails. Never the person's global settings.
      const cache = await setUntrackedCache(git);
      if (cache === null) console.warn('[hive] could not set core.untrackedCache for the hive repo');
    },
    sizeGuard: async (root, git) => {
      // Before `add -A` can take it. A name list always lags the next tool that
      // writes something enormous into the hive, so anything UNTRACKED over the
      // cap gets its own anchored ignore line instead of a place in history.
      // Untracked only: a file already in the repo keeps its history, so a long
      // board.md is never dropped by the size rule.
      const oversized = await ignoreOversized(git, HiveManager.repoFs, root, join);
      if (oversized.length) {
        console.warn(`[hive] too big for the hive repo, ignored (left on disk): ${oversized.join(', ')}`);
      }
    }
  });

  /** Real filesystem for the hygiene pass. Every call swallows its error: a
   *  hygiene pass must never be the reason a hive commit fails. */
  private static readonly repoFs: RepoFs = {
    read(p: string): string | null {
      try { return existsSync(p) ? readFileSync(p, 'utf8') : ''; } catch { return null; }
    },
    write(p: string, body: string): void {
      try { writeFileSync(p, body, 'utf8'); } catch { /* best-effort */ }
    },
    sizeOf(p: string): number | null {
      try { const st = statSync(p); return st.isFile() ? st.size : null; } catch { return null; }
    }
  };

  /**
   * Once per launch, in the queue before the first scan of a root.
   *
   * The hygiene stops the hive repo versioning what it should never have
   * taken. Two halves:
   *
   *   1. Refresh every agent's .gitignore. An agent that is not running never
   *      passes through spawn, and the mine loop only reaches it when mempalace
   *      is installed, so without this pass a dormant agent's Codex home keeps
   *      its ignore file from whenever it was last awake.
   *   2. Drop from the index every tracked file the ignore rules now cover.
   *      git goes on recording a file it already tracks however many .gitignore
   *      lines name it, so the ignore line alone reads as a fix while the repo
   *      keeps growing. That is not hypothetical: on the hive this was written
   *      from, `log.jsonl` had been ignored since 0.4.10 and was still tracked,
   *      190MB of packed history and counting, and the Codex homes an earlier
   *      pass claimed to have untracked were all still in the index.
   *
   * The question asked in step 2 is "what does git track that git ignores",
   * not a list of paths, so it cannot drift out of step with the rules and
   * there is no pathspec to get wrong. Nothing leaves the disk: `rm --cached`
   * only touches the index, so `codex --resume`, the cost history and the logs
   * are all unaffected.
   */
  private async prepareRepo(root: string, git: RootGit): Promise<void> {
    const run: GitRun = git;
    // git's untracked cache disk test works in a `mtime-test-XXXXXX` folder in
    // the hive root; one it was stopped in the middle of is left behind.
    try {
      for (const name of readdirSync(root)) {
        if (/^mtime-test-[A-Za-z0-9]{6}$/.test(name)) rmSync(join(root, name), { recursive: true, force: true });
      }
    } catch { /* best-effort; the ignore line keeps it out of history anyway */ }
    await boundGcMemory(run);
    const agentsDir = join(root, 'agents');
    if (existsSync(agentsDir)) {
      try {
        for (const id of readdirSync(agentsDir)) ensureMineIgnore(join(agentsDir, id));
      } catch { /* best-effort */ }
    }
    const { paths, ok } = await untrackIgnored(run);
    if (!ok) {
      console.warn('[hive] could not untrack ignored files from the index');
    } else if (paths.length > 0) {
      console.warn(`[hive] untracked ${paths.length} ignored file(s) from the hive repo; they stay on disk`);
      this.appendLog({ kind: 'hive-repo-untracked', count: paths.length, sample: paths.slice(0, 10) });
    }
    // Keeping files OUT cannot shrink what is already in. Say so, once, with
    // the command that can, rather than leaving a person to find a 200GB .git
    // on their own.
    const bytes = await packedBytes(run);
    if (bytes !== null && bytes > REPO_SIZE_WARN_BYTES) {
      const gb = (bytes / (1024 * 1024 * 1024)).toFixed(1);
      const tool = join(root, 'bin', 'hive-compact.cjs');
      console.warn(`[hive] the hive repo is ${gb}GB of history. With the app closed: node "${tool}"`);
      this.appendLog({ kind: 'hive-repo-large', bytes, compact: tool });
    }
  }

  /** Mark the hive as changed. Returns at once; the commit queue commits
   *  within the batching window (at once after a quiet time). Callers that
   *  need the commit finished await `flushCommits()`. */
  commit(message: string): void {
    const root = this.root();
    if (!root || !existsSync(join(root, '.git'))) return;
    this.commits.mark(root, message);
  }

  /** Commit what is marked now and wait for the queue's git, at most `ms`
   *  (gc is stopped, not waited for). When the time runs out the running git
   *  is stopped as a tree and waited for, so either way no git of ours is
   *  writing into the hive when this resolves. True when it finished on its
   *  own. */
  flushCommits(ms?: number): Promise<boolean> {
    return this.commits.flush(ms);
  }

  /** Wait for the jobs on the commit queue, at most `ms`; true when they ended.
   *  After a flush that ran out of time, a caller about to copy the hive waits for it. */
  async waitCommitQueue(ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = await Promise.race([
      this.commits.whenIdle().then(() => true),
      new Promise<boolean>((r) => { timer = setTimeout(() => r(false), ms); })
    ]);
    clearTimeout(timer);
    return done;
  }

  /** The whole scan at app start (untracked cache off). Does not wait. */
  scanCommitsAtStart(): void {
    const root = this.root();
    if (!root || !existsSync(join(root, '.git'))) return;
    void this.commits.scanAtStart(root);
  }

  /** Quit: a last whole scan (untracked cache off), waiting at most `ms`.
   *  True when the queue drained in time. */
  drainCommitsForQuit(ms?: number): Promise<boolean> {
    const root = this.root();
    return this.commits.drainForQuit(root && existsSync(join(root, '.git')) ? root : null, ms);
  }

  /** The hive is about to be erased (reset): forget the queue and wait for a
   *  running job, briefly. */
  dropCommits(ms?: number): Promise<void> {
    return this.commits.drop(ms);
  }
  private clearStaleLock(root: string): void { return storage.clearStaleLock.call(this, root); }
}

