/** A missing or signed-out engine CLI: the install card, the setup panel, sign-in, and Codex folder holds (split out of main/index.ts). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { AgentRun, AgentSpawnOptions } from '../core/spawnAgent';
import { allowCodexLayerFolders, readConfig } from './config';
import { codexFolderListing, codexFoldersNeedingOk, codexLayerLoads, codexLayers, setsProjectRootMarkers, type CodexLayer } from './codexLayers';
import { autoAllowedCodexFolders } from './codexFolderTrust';
import { hiveProjectsDir } from '../core/hiveProjects';
import { readProjects } from './projectsStore';
import type { CodexHeldState, CodexWaitingFolder } from '../shared/codexFolders';
import type { AgentProvider } from '../shared/agentProvider';
import { buildLoginScript, buildManualSetupScript } from './cliInstall';
import type { CliMissingState } from '../shared/cliMissing';
import { providerLoginArgs, setupCanGoManual, type CliSetupState } from '../shared/cliSetup';
import { checkSignedIn, hasSignInCheck } from './cliReadiness';
import type { LoginEvent } from '../shared/cliLogin';
import { liveWebContents } from './windows';
import { spawnAgentCore } from './agentStart';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type CliSetupFlowDeps = Pick<MainContext, 'hive' | 'loginWatcher' | 'ptyManager'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: CliSetupFlowDeps;
export function initCliSetupFlow(main: CliSetupFlowDeps): void {
  deps = main;
}

/** PTY id → the spawn it should auto restart-and-continue into once a first-time
 *  CLI install finishes. The missing-CLI short-circuit runs the engine's installer
 *  in this PTY; when it exits cleanly the exit handler re-runs the SAME spawn (with
 *  install disabled) so the freshly-installed CLI launches in the SAME pty/window —
 *  no user click. Cleared the moment it's consumed, so it can never loop installs. */
export const pendingInstallRelaunch = new Map<string, { opts: AgentSpawnOptions; owner: Electron.WebContents | null; bin: string }>();
/** I2 (0.5.3): a spawn that found no binary and stopped at the card. The
 *  Install button (pty:installCli) re-runs the same spawn with `installNow`,
 *  which is the only way the installer starts. Kept after a failed install so
 *  Try again works; dropped once the CLI is running. */
export const pendingCliMissing = new Map<string, { opts: AgentSpawnOptions; owner: Electron.WebContents | null; state: CliMissingState }>();
/** Tell the terminal that owns this pty to draw the card (or to draw it again
 *  with the failure). */
export function sendCliMissing(id: string, owner: Electron.WebContents | null, state: CliMissingState): void {
  const wc = (owner && !owner.isDestroyed()) ? owner : liveWebContents();
  try { wc?.send(`pty:cli-missing:${id}`, state); } catch { /* window gone */ }
}
/** Batch 2 (0.5.3): an agent between "Install pressed" and "started". While
 *  installing, and while the provider's login runs after a clean install, the
 *  terminal belongs to that program: the composer and the queue hold, and the
 *  panel above the composer says why. "Setup complete, start agent"
 *  (pty:cliSetupStart) discards the terminal and starts the agent fresh. */
export const pendingCliSetup = new Map<string, { opts: AgentSpawnOptions; owner: Electron.WebContents | null; state: CliSetupState; poll?: ReturnType<typeof setInterval> }>();
/** Batch 2 (founder, 24 Sep 2026: an installed Copilot that was not signed in
 *  got no setup panel). Each agent run that started, with the spawn as it was
 *  asked for, so the exit handler can offer the sign in panel for a run that
 *  ended the way a signed out CLI ends, and "Setup complete, start agent" can
 *  start the same agent again. `printMode` marks a run that answers once and
 *  exits (Copilot -p), whose clean exit is a finished task. */
export const agentRuns = new Map<string, AgentRun<Electron.WebContents>>();
/** A hive Codex start held because the project's own `.codex`
 *  folders are not allowed yet (codexLayers.ts), with the spawn to run and the
 *  folders main found. `codex:allowFolder` records them and runs it; a Stop
 *  drops it. */
export const pendingCodexFolders = new Map<string, { opts: AgentSpawnOptions; owner: Electron.WebContents | null; folders: string[]; state: CodexHeldState }>();
/** The folders allowed in this run, kept here as well as in config: a damaged
 *  config.json skips writes (R2), and the OK must still hold until a restart. */
export const codexFoldersAllowedThisRun = new Set<string>();
/** Every folder allowed: config's codexLayerOptIns, then this run's. */
export function codexAllowedFolders(): string[] {
  const saved = readConfig().codexLayerOptIns;
  const kept = (Array.isArray(saved) ? saved : []).filter((f): f is string => typeof f === 'string');
  return [...kept, ...[...codexFoldersAllowedThisRun].filter((f) => !kept.includes(f))];
}
/** Tell the terminal that owns this pty to draw the folder card, or (null) to drop it. */
function sendCodexHeld(id: string, owner: Electron.WebContents | null, state: CodexHeldState | null): void {
  const wc = (owner && !owner.isDestroyed()) ? owner : liveWebContents();
  try { wc?.send(`pty:codex-folders:${id}`, state); } catch { /* window gone */ }
}
/** Drop a held start (allowed, stopped, or no longer needed) and its card. */
export function endCodexHold(id: string): { opts: AgentSpawnOptions; owner: Electron.WebContents | null; folders: string[]; state: CodexHeldState } | undefined {
  const held = pendingCodexFolders.get(id);
  if (!held) return undefined;
  pendingCodexFolders.delete(id);
  sendCodexHeld(id, held.owner, null);
  return held;
}
/** Folders a start with no card was held on (a
 *  temp, a voice hire), keyed by the OK key, for Settings to allow. Allowing
 *  one starts nothing: whoever asked starts the agent again. */
export const codexWaitingFolders = new Map<string, CodexWaitingFolder>();
/** The waiting folders still not allowed. */
export function codexWaitingList(): CodexWaitingFolder[] {
  const open = new Set(codexFoldersNeedingOk([...codexWaitingFolders.keys()], codexAllowedFolders()));
  for (const k of [...codexWaitingFolders.keys()]) if (!open.has(k)) codexWaitingFolders.delete(k);
  return [...codexWaitingFolders.values()];
}
/** Hold this hive Codex start when a `.codex` folder it would load is not
 *  allowed: null to go on, else the refusal to return. `held` is the spawn
 *  `codex:allowFolder` runs. With no card to draw (`card` false) nothing is
 *  kept to run: the folders wait in Settings and the refusal says so. */
export function holdForCodexFolders(opts: AgentSpawnOptions, held: AgentSpawnOptions, owner: Electron.WebContents | null, card: boolean): { ok: false; error: string; codexFolders: string[] } | null {
  const probe = probeCodexFolders(opts);
  if (!probe) { endCodexHold(opts.id); return null; }
  return commitCodexHold(opts.id, probe, held, owner, card);
}
/** The folders this start would load that are not allowed yet, each with what
 *  the card shows, read now (a worktree about to be taken back is still there);
 *  null when none. Logs the hold. Nothing is shown or kept to run. */
export function probeCodexFolders(opts: AgentSpawnOptions): CodexWaitingFolder[] | null {
  const root = deps.hive.root();
  let userConfig: string | null = null;
  try { userConfig = readFileSync(join(homedir(), '.codex', 'config.toml'), 'utf8'); } catch { /* none */ }
  const layers = codexLayers(opts.cwd, {
    exclude: root && opts.hive ? [join(root, 'agents', opts.hive.id, '.codex')] : [],
    walkToTop: setsProjectRootMarkers(userConfig)
  });
  let folders = codexFoldersNeedingOk(layers.map((l) => l.key), codexAllowedFolders());
  if (folders.length === 0) return null;
  const auto = autoAllowCodexFolders(folders, layers, root, opts.hive?.id ?? null);
  if (auto.length > 0) folders = folders.filter((f) => !auto.includes(f));
  if (folders.length === 0) return null;
  deps.hive.appendLog({ kind: 'codex-folders-held', agent: opts.hive?.id ?? null, folders });
  return folders.map((folder) => {
    const layer = layers.find((l) => l.key === folder);
    return { folder, loads: layer ? codexLayerLoads(layer) : [{ folder, ...codexFolderListing(folder) }] };
  });
}
/** Settings switch `autoAllowCodexFolders` (owner, 2026-12-09): the folders
 *  inside the office's own project folders or the person's registered repos
 *  (codexFolderTrust.ts) are allowed as an Allow click would (kept in config
 *  and this run's memory), logged as auto-allowed. The folders allowed. */
function autoAllowCodexFolders(folders: string[], layers: CodexLayer[], root: string | null, agent: string | null): string[] {
  const cfg = readConfig();
  if (cfg.autoAllowCodexFolders !== true) return [];
  const roots = [
    ...(root ? [hiveProjectsDir(root)] : []),
    // The manager's git copies of projects: <harnessHome>/playground.
    ...[root, cfg.harnessHome].filter((r): r is string => typeof r === 'string' && !!r).map((r) => join(r, 'playground')),
    ...readProjects(deps.hive).map((p) => p.cwd).filter((c): c is string => typeof c === 'string'),
    ...(Array.isArray(cfg.registeredRepos) ? cfg.registeredRepos : [])
  ];
  const worktreeRoots = [root, cfg.harnessHome].filter((r): r is string => typeof r === 'string' && !!r).map((r) => join(r, 'worktrees'));
  let auto: string[];
  try { auto = autoAllowedCodexFolders(folders, layers, { enabled: true, roots, worktreeRoots }); } catch { return []; }
  if (auto.length === 0) return [];
  for (const f of auto) { codexFoldersAllowedThisRun.add(f); codexWaitingFolders.delete(f); }
  try { allowCodexLayerFolders(auto); } catch { /* R2: this run's memory keeps the OK */ }
  for (const folder of auto) deps.hive.appendLog({ kind: 'codex-folders-auto-allowed', agent, folder, folders: [folder] });
  return auto;
}
/** Put a probed hold up: the card with `held` to run on an Allow, or with no
 *  card the waiting list in Settings. The refusal to return. */
export function commitCodexHold(id: string, probe: CodexWaitingFolder[], held: AgentSpawnOptions, owner: Electron.WebContents | null, card: boolean): { ok: false; error: string; codexFolders: string[] } {
  const folders = probe.map((p) => p.folder);
  if (!card) {
    endCodexHold(id);
    for (const p of probe) codexWaitingFolders.set(p.folder, p);
    return {
      ok: false,
      error: `Codex would load this project's own settings (hooks, MCP servers or command rules) from ${folders.join(', ')}. `
        + `${folders.length === 1 ? 'It waits' : 'They wait'} for the person's OK in Settings, Codex folders; start the agent again after that.`,
      codexFolders: folders
    };
  }
  const state: CodexHeldState = { folders: probe.flatMap((p) => p.loads) };
  pendingCodexFolders.set(id, { opts: held, owner, folders, state });
  sendCodexHeld(id, owner, state);
  const which = folders.length === 1 ? 'this folder' : 'these folders';
  return {
    ok: false,
    error: `Codex would load this project's own settings (hooks, MCP servers or command rules) from ${folders.join(', ')}. Allow ${which} to start the agent.`,
    codexFolders: folders
  };
}
/** Batch 2 (e): while the sign in panel is up, ask the CLI's own status
 *  command every few seconds (claude, codex, cursor only), with the agent's
 *  spawn environment, one check at a time. A yes lights the panel; nothing
 *  else changes it. Stops the moment the setup ends. */
const SIGNIN_POLL_MS = 3000;
export function watchSignIn(id: string, provider: AgentProvider, binPath: string, env: Record<string, string>, cwd: string): void {
  const entry = pendingCliSetup.get(id);
  if (!entry || !hasSignInCheck(provider)) return;
  let running = false;
  entry.poll = setInterval(() => {
    const cur = pendingCliSetup.get(id);
    if (cur !== entry || cur.state.phase !== 'signin' || cur.state.signedIn) { clearInterval(entry.poll); return; }
    if (running) return;
    running = true;
    void checkSignedIn(provider, binPath, env, cwd).then((st) => {
      running = false;
      if (st !== 'signed-in' || pendingCliSetup.get(id) !== entry) return;
      entry.state = { ...entry.state, signedIn: true };
      sendCliSetup(id, entry.owner, entry.state);
      clearInterval(entry.poll);
    });
  }, SIGNIN_POLL_MS);
}
export function endCliSetup(id: string): { opts: AgentSpawnOptions; owner: Electron.WebContents | null; state: CliSetupState } | undefined {
  const entry = pendingCliSetup.get(id);
  if (!entry) return undefined;
  if (entry.poll) clearInterval(entry.poll);
  pendingCliSetup.delete(id);
  return entry;
}
/** Run the provider's login in the agent's pty, through spawnAgentCore so it
 *  gets the agent's own env. A CLI with no login command still gets the (e)
 *  check there; one that turns out to be signed in already starts at once. */
export function runLoginStep(id: string): void {
  const entry = pendingCliSetup.get(id);
  if (!entry) return;
  const bin = entry.opts.command.trim().split(/\s+/)[0] || entry.opts.command;
  const binPath = deps.ptyManager.commandPath(bin) ?? bin;
  const loginArgs = providerLoginArgs(entry.state.provider);
  // Marked running BEFORE the spawn: a login that exits at once must still
  // land in the exit handler's sign in branch, not in the agent teardown.
  if (loginArgs) {
    entry.state = { ...entry.state, login: 'running' };
    sendCliSetup(id, entry.owner, entry.state);
  }
  void spawnAgentCore({
    ...entry.opts,
    noAutoInstall: true,
    isolate: false,
    resume: false,
    loginScript: loginArgs ? buildLoginScript(binPath, loginArgs, entry.state.label, process.platform) : ''
  }, entry.owner).then((r) => {
    if (r.signedIn) { void startAgentAfterSetup(id); return; }
    const cur = pendingCliSetup.get(id);
    if (cur !== entry || !loginArgs || r.ok) return;
    cur.state = { ...cur.state, login: 'failed' };
    sendCliSetup(id, cur.owner, cur.state);
  });
}
/** Discard the setup terminal and start the agent fresh into the same pty:
 *  the button, and a CLI that turned out to be signed in already. */
export function startAgentAfterSetup(id: string): Promise<Awaited<ReturnType<typeof spawnAgentCore>>> | { ok: false; error: string } {
  const setup = endCliSetup(id);
  if (!setup) return { ok: false, error: 'nothing-to-start' };
  deps.loginWatcher.forget(id);
  deps.ptyManager.kill(id); // a login that already ended answers not-found; harmless
  if (setup.state.login === 'running') closeLoginModal(id, setup.owner, 'failure');
  sendCliSetup(id, setup.owner, null);
  const wc = (setup.owner && !setup.owner.isDestroyed()) ? setup.owner : liveWebContents();
  try { wc?.send(`pty:relaunch:${id}`); } catch { /* window gone */ }
  const { installNow: _i, guidedSetup: _g, loginScript: _l, manualSetup: _m, ...opts } = setup.opts;
  if (setup.state.phase === 'manual') {
    // Batch 4: the person installed or signed in by hand, so the CLI may be
    // somewhere the startup lookup never saw (a native installer's own bin
    // folder, a PATH line it added to the rc files). Look again from scratch,
    // and let a CLI that is still missing bring the card back rather than
    // die as "process exited (code 1)".
    deps.ptyManager.forgetLookups();
    return spawnAgentCore({ ...opts, noAutoInstall: false }, setup.owner);
  }
  return spawnAgentCore({ ...opts, noAutoInstall: true }, setup.owner);
}
/** Batch 4 (founder, 24 Sep 2026): "Set up manually". The install failed, or
 *  the sign in failed or cannot be seen, so the app hands the person a
 *  terminal: the agent's own pty and environment, with the install command
 *  (install failed) or the CLI itself (sign in) running in it, then their own
 *  shell. "Setup complete, start agent" is live from the start; it discards
 *  this terminal and starts the agent. */
export function openManualSetup(id: string): { ok: boolean; error?: string } {
  const setup = pendingCliSetup.get(id);
  const missing = pendingCliMissing.get(id);
  let opts: AgentSpawnOptions;
  let owner: Electron.WebContents | null;
  let state: CliSetupState;
  if (setup && setupCanGoManual(setup.state)) {
    const bin = setup.opts.command.trim().split(/\s+/)[0] || setup.opts.command;
    const binPath = deps.ptyManager.commandPath(bin) ?? bin;
    const binName = bin.split('/').pop() || bin;
    endCliSetup(id);
    ({ opts, owner } = setup);
    state = { phase: 'manual', provider: setup.state.provider, label: setup.state.label, loginCommand: null, manual: { reason: 'signin', command: binName } };
    opts = { ...opts, loginScript: buildManualSetupScript({ reason: 'signin', label: state.label, binName, shown: binName, exec: binPath }, process.platform) };
  } else if (missing && !pendingCliSetup.has(id) && missing.state.provider !== 'custom' && (missing.state.command ?? missing.state.manualCommand)) {
    const command = (missing.state.command ?? missing.state.manualCommand) as string;
    pendingCliMissing.delete(id);
    ({ opts, owner } = missing);
    state = { phase: 'manual', provider: missing.state.provider, label: missing.state.label, loginCommand: null, manual: { reason: 'install', command } };
    opts = { ...opts, loginScript: buildManualSetupScript({ reason: 'install', label: state.label, binName: missing.state.bin, shown: command, exec: command }, process.platform) };
  } else {
    return { ok: false, error: 'nothing-to-set-up' };
  }
  deps.loginWatcher.forget(id);
  deps.ptyManager.kill(id); // a login still running; an ended one answers not-found
  pendingInstallRelaunch.delete(id);
  // The killed login's modal goes with it (founder drill, 24 Sep: its dead
  // code sat over the manual terminal).
  if (setup?.state.login === 'running') closeLoginModal(id, owner, 'failure');
  const wc = (owner && !owner.isDestroyed()) ? owner : liveWebContents();
  // A clean grid for the manual terminal, then the panel (the reset clears
  // any panel, so the order matters; one channel keeps it).
  try { wc?.send(`pty:relaunch:${id}`); } catch { /* window gone */ }
  pendingCliSetup.set(id, { opts: { ...opts, manualSetup: true }, owner, state });
  sendCliSetup(id, owner, state);
  void spawnAgentCore({ ...opts, manualSetup: true, noAutoInstall: true, isolate: false, resume: false }, owner).then((r) => {
    if (!r.ok) console.error('[cli-setup] manual terminal did not start:', r.error);
  });
  return { ok: true };
}
/** Close the sign in modal a login step raised: the same "done" event the
 *  watcher sends. A killed login never reaches the exit handler (its exit is
 *  stale once the id is reused), so the paths that kill it close it here. */
export function closeLoginModal(id: string, owner: Electron.WebContents | null, outcome: 'success' | 'failure'): void {
  const wc = (owner && !owner.isDestroyed()) ? owner : liveWebContents();
  const done: LoginEvent = { done: { outcome, line: '' } };
  try { wc?.send(`pty:login:${id}`, done); } catch { /* window gone */ }
}
export function sendCliSetup(id: string, owner: Electron.WebContents | null, state: CliSetupState | null): void {
  const wc = (owner && !owner.isDestroyed()) ? owner : liveWebContents();
  try { wc?.send(`pty:cli-setup:${id}`, state); } catch { /* window gone */ }
}
