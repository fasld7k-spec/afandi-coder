/**
 * Node launchers, runtime shims (md-* tools, mempalace, memory gate) and the Windows hook wrappers.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { hookSockTooLong, shortHookSockPath } from '../../core/hookSockPlace';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, chmodSync } from 'node:fs';
import { dirname, join, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { joinCommandLine } from '../../shared/commandLine';
import { findNodeOnPath, nodeLauncherBodies } from '../nodeLauncher';
import { writeMemoryGate } from '../memoryGate';
import { shellPathGeneration, userShellPath } from '../shellEnv';
import { detectNodeVersion, nodeIsUsable } from '../nodeInstall';
import { createHash } from 'node:crypto';
import { MD_ESTIMATE_SCRIPT, MD_LIMITS_SCRIPT, MD_MODELS_SCRIPT } from '../../shared/mdLimitsScript';
import { MD_SEND_SCRIPT } from '../../shared/mdSendScript';
import { hookWrapperSafe, hookWrapperBody, hookWrapperTargets, shimBundleHash } from './helpers';
import { AGY_HOOK_SHIM, GROK_HOOK_SHIM } from './shims';
import type { HiveManager } from '../hive';

/** IPC endpoint the cth-hook shim talks to (Phase 1 autonomy).
 *  On POSIX this is a Unix-domain socket file under the hive root. On Windows,
 *  Node's `net` IPC uses named pipes (a flat `\\.\pipe\` namespace, not the
 *  filesystem), so a raw file path fails to bind with EACCES — derive a stable,
 *  per-root pipe name instead. Both the server (`listen`) and the shim
 *  (`createConnection`) read this same value, so they stay in sync. */
export function sockPath(this: HiveManager): string | null {
  const root = this.root();
  if (!root) return null;
  if (process.platform === 'win32') {
    const id = createHash('sha1').update(root).digest('hex').slice(0, 12);
    return `\\\\.\\pipe\\munder-difflin-${id}`;
  }
  // Too deep for a socket (F13): every bind would fail and every hook be allowed.
  const own = join(root, 'hooks.sock');
  return hookSockTooLong(own) ? shortHookSockPath(root) : own;
}

/** An absolute path to a real, new enough system node, or null (then the
 *  launcher is Electron only, as before). The PATH is the user's shell PATH
 *  that every agent spawn already resolves and caches, scanned as plain
 *  directories: no extra login shell on the main thread. */
export function systemNode(this: HiveManager): string | null {
  const gen = shellPathGeneration();
  if (this.systemNodeCache !== undefined && this.systemNodeGen === gen) return this.systemNodeCache;
  let found: string | null = null;
  try {
    // Never a blocking shell: before the login shell has answered this is
    // the fallback PATH, and refreshNodeLauncher() looks again once it has.
    const pathValue = process.platform === 'win32' ? (process.env.PATH || '') : userShellPath();
    const node = findNodeOnPath(pathValue);
    if (this.systemNodeCache !== undefined && node === this.systemNodeSeen) {
      this.systemNodeGen = gen;
      return this.systemNodeCache;
    }
    this.systemNodeSeen = node;
    if (node && nodeIsUsable(detectNodeVersion(node))) found = node;
  } catch { /* any probe failure means we cannot vouch for it: Electron */ }
  this.systemNodeCache = found;
  this.systemNodeGen = gen;
  return found;
}

/** Write the launcher described above. Best-effort: on failure callers fall
 *  back to bare `node`, i.e. exactly the pre-fix behavior. */
export function writeNodeLauncher(this: HiveManager): void {
  const p = this.nodeLauncherPath();
  if (!p) return;
  try {
    // 9 Dec 2026: the start-up refresh (index.ts launchEnvReady) can run before the first agent
    // start has made <root>/bin, and logged ENOENT on every new office.
    mkdirSync(dirname(p), { recursive: true });
    const bodies = nodeLauncherBodies(process.execPath, this.systemNode());
    const posixBody = bodies.posix;
    if (process.platform === 'win32') {
      writeFileSync(p, bodies.main, 'utf8');
      // No chmod: Git Bash runs a shebang script off NTFS regardless of mode
      // bits, and chmodSync is a no-op there anyway.
      const posix = this.posixLauncherPath();
      if (posix) writeFileSync(posix, posixBody, 'utf8');
    } else {
      writeFileSync(p, posixBody, 'utf8');
      chmodSync(p, 0o755);
    }
  } catch (e) {
    console.error('[hive] writeNodeLauncher failed:', e);
  }
}

/**
 * `<root>/bin/runtime` — the same bundled-node trick as `hive-node`, but the
 * wrapper is NAMED `node`, so anything that resolves `node` off PATH finds one.
 *
 * `hive-node` only covers commands WE generate. It does nothing for node that
 * the agent's own work needs at runtime: an MCP server declared as
 * `node ./server.js`, a provider CLI that shells out to node, a `.cjs` helper an
 * agent wrote itself. On a machine with no system node those all die with 127
 * exactly like the hooks did.
 *
 * This dir is APPENDED to the agent's PATH (see pty.spawn), never prepended: a
 * user who has their own node keeps their own version — we are strictly the
 * fallback. Prepending would silently swap every agent's node for Electron's
 * (20.18.1 as of Electron 32.3.3) underneath the user's own projects.
 *
 * NOTE: `node` only — deliberately no `npm`/`npx`. Electron bundles the Node
 * RUNTIME, not the npm CLI (which is ~12MB of JS we do not ship), so an `npm`
 * wrapper here could only be a stub that fails confusingly. A missing `npm` is
 * the honest signal; the install ladder (main/cliInstall.ts) detects it and
 * installs a REAL system Node — which brings npm with it. This shim is only the
 * last resort for when that install could not run (offline, or a platform with
 * no official installer).
 */
/**
 * `md-limits`, `md-models` and `md-estimate` (shared/mdLimitsScript.ts): each a script in
 * `<hive>/bin` and a launcher of that name in the runtime folder, which is on
 * every agent's PATH (pty.ts withHiveRuntimeFallback), run with this
 * process's node as the `node` shim beside it is. Each file is rewritten only
 * when it changes. Both ask the broker the agent already has.
 */
export function writeBrokerTools(this: HiveManager, root: string): void {
  const dir = this.runtimeBinDir();
  if (!dir) return;
  const win = process.platform === 'win32';
  const put = (p: string, text: string): void => {
    if (existsSync(p) && readFileSync(p, 'utf8') === text) return;
    writeFileSync(p, text, 'utf8');
    if (!win) chmodSync(p, 0o755);
  };
  // `md-send` (9 Dec 2026, shared/mdSendScript.ts) rides the same launcher; it writes the caller's own
  // outbox and asks no broker.
  for (const [name, text] of [['md-limits', MD_LIMITS_SCRIPT], ['md-models', MD_MODELS_SCRIPT], ['md-estimate', MD_ESTIMATE_SCRIPT], ['md-send', MD_SEND_SCRIPT]] as const) {
    const script = join(root, 'bin', `${name}.cjs`);
    const launcher = join(dir, win ? `${name}.cmd` : name);
    const body = win
      ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${script}" "$@"\n`;
    try {
      mkdirSync(dir, { recursive: true });
      put(script, text);
      put(launcher, body);
    } catch (e) {
      console.error(`[hive] writing ${name} failed:`, e);
    }
  }
}

/** Write the `node` shim described above. Best-effort: on failure the dir is
 *  simply absent from PATH and behavior is exactly as before. */
export function writeRuntimeShims(this: HiveManager): void {
  const dir = this.runtimeBinDir();
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    if (process.platform === 'win32') {
      writeFileSync(
        join(dir, 'node.cmd'),
        `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\n`,
        'utf8'
      );
    } else {
      const p = join(dir, 'node');
      writeFileSync(p, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "$@"\n`, 'utf8');
      chmodSync(p, 0o755);
    }
  } catch (e) {
    console.error('[hive] writeRuntimeShims failed:', e);
  }
}

/**
 * 0.5.5: a `mempalace` shim beside the `node` one. The memory
 * subsystem finds the CLI through a login shell or the usual uv/pip spots
 * (memory.ts bin()), but an agent's PATH is the app's, which on a packaged
 * launch has none of those (~/.local/bin above all). Every agent was told to
 * run `mempalace wake-up` and got "command not found". This dir is already
 * on every agent's PATH (pty.ts withHiveRuntimeFallback), so a shim that
 * execs the resolved binary is enough. Rewritten only when the target moves.
 */
export function writeMempalaceShim(this: HiveManager, bin: string | null | undefined): void {
  const dir = this.runtimeBinDir();
  if (!dir || !bin || !isAbsolute(bin) || !existsSync(bin)) return;
  const win = process.platform === 'win32';
  const p = join(dir, win ? 'mempalace.cmd' : 'mempalace');
  const body = win ? `@echo off\r\n"${bin}" %*\r\n` : `#!/bin/sh\nexec "${bin}" "$@"\n`;
  try {
    if (existsSync(p) && readFileSync(p, 'utf8') === body) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(p, body, 'utf8');
    if (!win) chmodSync(p, 0o755);
  } catch (e) {
    console.error('[hive] writeMempalaceShim failed:', e);
  }
}

/**
 * 0.5.6: `md-memory`, the command agents are taught for search, beside the
 * `mempalace` shim. It runs the real mempalace under a machine wide lock so
 * only one MemPalace process loads at a time (memoryGate.ts). A new name,
 * because this dir is LAST on an agent's PATH and a user's ~/.local/bin
 * comes first, so `mempalace` itself never reaches a shim here. Each file is
 * rewritten only when its content changes.
 */
export function writeMemoryGateShim(this: HiveManager, bin: string | null | undefined): void {
  const dir = this.runtimeBinDir();
  if (!dir || !bin || !isAbsolute(bin) || !existsSync(bin)) return;
  try {
    writeMemoryGate(dir, bin);
  } catch (e) {
    console.error('[hive] writeMemoryGateShim failed:', e);
  }
}

/** nodeRun for a hook that a POSIX shell runs ON WINDOWS — Claude Code hosts
 *  its hooks in Git Bash there. Same shape as POSIX nodeRun (the sh launcher,
 *  double-quoted, so a space stays inside one argument) with two Windows
 *  adjustments: forward slashes, because bash treats a backslash outside
 *  quotes as an escape and Windows accepts either separator; and the POSIX
 *  launcher rather than the .cmd one, because bash runs a .cmd by handing the
 *  whole line to cmd.exe, whose `/c "A" "B"` quote stripping is exactly the
 *  failure this avoids. Wrong for cmd.exe or PowerShell-hosted hooks — those
 *  keep nodeRunWindowsHook below. Falls back to the launcher's own body inline
 *  (also bash-correct) if the script is somehow missing. */
export function nodeRunSh(this: HiveManager, script: string, ...args: string[]): string {
  const fwd = (p: string) => p.replace(/\\/g, '/');
  const posix = this.posixLauncherPath();
  const launcher = posix && existsSync(posix)
    ? `"${fwd(posix)}"`
    : `ELECTRON_RUN_AS_NODE=1 "${fwd(process.execPath)}"`;
  return [launcher, `"${fwd(script)}"`, ...args].join(' ');
}

export function shortenForShell(this: HiveManager, p: string): string {
  if (process.platform !== 'win32' || !p.includes(' ')) return p;
  const hit = this.shortPathCache.get(p);
  if (hit !== undefined) return hit;
  let out = p;
  try {
    const res = this.shortNameLookup ? { stdout: this.shortNameLookup(p) ?? '' } : spawnSync('cmd', ['/d', '/c', 'for %I in (%HIVE_SHORT_SRC%) do @echo %~sI'], {
      encoding: 'utf8',
      env: { ...process.env, HIVE_SHORT_SRC: `"${p}"` }
    });
    const short = (res.stdout ?? '').trim();
    if (short && !short.includes(' ') && (this.shortNameLookup || existsSync(short))) out = short;
  } catch { /* fall through to the original path */ }
  // No short name (8.3 is off on this volume): windowsHookLine decides what to
  // do instead and reports it once.
  this.shortPathCache.set(p, out);
  return out;
}

/** The hook command line for a provider whose hooks run under cmd or
 *  PowerShell on Windows (plan F, T1 to T3). The line must have no quote and
 *  no space: PowerShell `-Command` parses a line that starts with a quoted
 *  string as an expression, and fails every hook with exit 1.
 *   1. Short (8.3) names for both paths: the tested shape, used whenever it works.
 *   2. No short name, and the provider's hooks provably see the agent's PATH:
 *      a small `md-hook-<hash>.cmd` in `<hive root>\bin\runtime` (already on
 *      every agent's PATH, pty.ts withHiveRuntimeFallback) that runs the quoted
 *      paths itself. The hook line is then its bare name.
 *      Proven for codex (hooks get the process environment captured at session
 *      start, codex-rs/hooks/src/registry.rs Hooks::new, replayed in
 *      engine/command_runner.rs build_command; PATH is not scrubbed) and gemini
 *      (packages/core/src/hooks/hookRunner.ts, PATH and PATHEXT always kept by
 *      services/environmentSanitization.ts). Not for agy: its hook
 *      environment cannot be read, and is known to strip PATH.
 *   3. Otherwise the quoted line stays and the person is told once per launch,
 *      with the path and the fix. It is not a working line: PowerShell rejects
 *      it, and `cmd /c` strips its outer quotes (windows-hook-shortpath). It is
 *      only the least wrong thing to write. */
export function windowsHookLine(this: HiveManager, provider: string, launcher: string, script: string, args: string[], pathProven: boolean): string {
  const l = this.shortenForShell(launcher);
  const s = this.shortenForShell(script);
  if (!/\s/.test(l) && !/\s/.test(s)) return joinCommandLine([l, s, ...args]);
  const spaced = /\s/.test(l) ? launcher : script;
  const wrapper = pathProven && hookWrapperSafe(launcher) && hookWrapperSafe(script)
    ? this.writeHookWrapper(launcher, script) : null;
  if (wrapper) {
    this.reportHookLine('hook-command-wrapper', provider, spaced);
    return joinCommandLine([wrapper, ...args]);
  }
  this.reportHookLine('hook-command-unrunnable', provider, spaced);
  return joinCommandLine([l, s, ...args]);
}

/** Write `<runtime>\md-hook-<hash>.cmd`, which runs `launcher script %*`.
 *  Quotes are safe INSIDE a .cmd file: cmd parses its own file, no shell stack
 *  in between. `%` is doubled, or cmd would expand `100% done` as a variable.
 *  Only called for paths hookWrapperSafe accepts. Named by a hash of both
 *  paths, so each target gets one stable file and nothing another floor wrote
 *  is overwritten. Returns the bare name, or null when it cannot be written
 *  (the caller then reports). */
export function writeHookWrapper(this: HiveManager, launcher: string, script: string): string | null {
  const dir = this.runtimeBinDir();
  if (!dir) return null;
  try {
    const name = `md-hook-${createHash('sha256').update(`${launcher}\0${script}`).digest('hex').slice(0, 8)}`;
    const file = join(dir, `${name}.cmd`);
    const body = hookWrapperBody(launcher, script);
    mkdirSync(dir, { recursive: true });
    if (!existsSync(file) || readFileSync(file, 'utf8') !== body) writeFileSync(file, body, 'utf8');
    return name;
  } catch (e) {
    console.error('[hive] writeHookWrapper failed:', e);
    return null;
  }
}

export function reportHookLine(this: HiveManager, kind: 'hook-command-wrapper' | 'hook-command-unrunnable', provider: string, path: string): void {
  const key = `${kind}|${provider}|${path}`;
  if (this.hookLineReported.has(key)) return;
  this.hookLineReported.add(key);
  this.appendLog({ kind, provider, path });
  if (kind === 'hook-command-wrapper') {
    console.warn(`[hive] no 8.3 short name for ${path}; ${provider} hooks run through a PATH wrapper`);
    return;
  }
  console.error(`[hive] no 8.3 short name for ${path}; ${provider} hooks cannot run`);
  if (!this.hookLineNotices.has(provider)) this.hookLineNotices.set(provider, new Map());
  this.hookLineNotices.get(provider)!.set(path, `${provider} hooks cannot run on this computer: the path ${path} has a space and Windows has no short name for it. `
    + `Live status, cost and the inbox wake will not work for ${provider} agents. `
    + (/[^\x20-\x7e]/.test(path)
      ? 'Fix: move the hive home to a folder whose path has only plain English letters and no space, in Settings.'
      : 'Fix: move the hive home to a folder with no space in Settings, or turn on short (8.3) names for that drive.'));
}

/** The notices for a provider's hooks, once: the first spawn after they were found. */
export function takeHookLineNotice(this: HiveManager, provider: string): string | undefined {
  const notices = this.hookLineNotices.get(provider);
  if (!notices || notices.size === 0) return undefined;
  this.hookLineNotices.delete(provider);
  return [...notices.values()].join(' ');
}

/** Remove hook wrappers whose launcher or script is gone (gate of #190, W5).
 *  One is written per target, and Gemini's target is per agent, so without
 *  this every retired Gemini agent and temp would leave one for good. Run
 *  once per launch; a wrapper still in use is rewritten on the next spawn
 *  anyway. Reads only files named md-hook-*.cmd, and only its own shape. */
export function sweepHookWrappers(this: HiveManager): void {
  const dir = this.runtimeBinDir();
  if (!dir || !existsSync(dir)) return;
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!/^md-hook-[0-9a-f]{8}\.cmd$/.test(name)) continue;
    const file = join(dir, name);
    try {
      const targets = hookWrapperTargets(readFileSync(file, 'utf8'));
      if (!targets || targets.every((t) => existsSync(t))) continue;
      unlinkSync(file);
    } catch { /* in use or already gone: the next launch tries again */ }
  }
}

/** The launcher text `writeNodeLauncher` bakes: it carries process.execPath,
 *  so it is part of the bundle hash (a moved or updated app gets a new bundle
 *  rather than overwriting the one a still running floor is using). */
export function nodeLauncherText(this: HiveManager): string {
  return process.platform === 'win32'
    ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\n`
    : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "$@"\n`;
}

/**
 * Write the shared shim bundle (both global config shims plus the bundled
 * node launcher they run under) into the shared bin under ONE content hashed
 * directory and return the paths a hook command for `name` should name.
 * Idempotent: an identical bundle is left untouched, a different text lands
 * in a new directory, nothing is ever deleted. null when no shared dir is
 * configured or the write failed, and the caller stays on the legacy per
 * floor paths (exactly the pre fix behaviour).
 */
export function installSharedShim(this: HiveManager, name: 'agy-hook.cjs' | 'grok-hook.cjs'): { shim: string; launcher: string } | null {
  const base = this._sharedBinDir;
  if (!base) return null;
  try {
    const launcherName = process.platform === 'win32' ? 'hive-node.cmd' : 'hive-node';
    const files: Record<string, string> = {
      [launcherName]: this.nodeLauncherText(),
      'agy-hook.cjs': AGY_HOOK_SHIM,
      'grok-hook.cjs': GROK_HOOK_SHIM
    };
    const dir = join(base, shimBundleHash(files));
    mkdirSync(dir, { recursive: true });
    for (const [file, body] of Object.entries(files)) {
      const p = join(dir, file);
      let current: string | null = null;
      if (existsSync(p)) { try { current = readFileSync(p, 'utf8'); } catch { current = null; } }
      if (current !== body) writeFileSync(p, body, 'utf8');
      if (file === launcherName && process.platform !== 'win32') chmodSync(p, 0o755);
    }
    return { shim: join(dir, name), launcher: join(dir, launcherName) };
  } catch (e) {
    console.error('[hive] installSharedShim failed:', e);
    return null;
  }
}
