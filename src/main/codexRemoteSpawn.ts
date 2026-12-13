/** Codex remote control at spawn: run the daemon command, start the managed daemon and point the TUI at it (split out of main/index.ts). */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, lstatSync, readlinkSync, symlinkSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import type { SpawnOptions } from './pty';
import { resolveCommand as resolveCliCommand } from './shellEnv';
import type { AgentMeta } from './hive';
import { CODEX_REMOTE_SOCKET_RELATIVE, codexRemoteAliasPath, codexRemoteEndpoint, codexRemoteSocketFits, codexWritableRootsToml, isCodexResumeArgs, splitCodexAddDirs, withCodexRemoteArgs, withoutCodexDaemon } from '../shared/codexRemote';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type CodexRemoteSpawnDeps = Pick<MainContext, 'codexDaemons'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: CodexRemoteSpawnDeps;
export function initCodexRemoteSpawn(main: CodexRemoteSpawnDeps): void {
  deps = main;
}

export function runCodexDaemonCommand(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 20_000
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolveResult) => {
    let settled = false;
    let stderr = '';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(executable, args, {
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true
      });
    } catch (e) {
      resolveResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
      return;
    }
    let timer: NodeJS.Timeout;
    const finish = (result: { ok: boolean; error?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(result);
    };
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 8_000) stderr += String(chunk);
    });
    child.once('error', (e) => finish({ ok: false, error: e.message }));
    child.once('exit', (code) => {
      finish(code === 0
        ? { ok: true }
        : { ok: false, error: stderr.trim() || `Codex exited with code ${code ?? 'unknown'}` });
    });
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* already exited */ }
      finish({ ok: false, error: `Codex daemon command timed out after ${timeoutMs}ms` });
    }, timeoutMs);
  });
}
/** Start/enable one managed remote-control daemon for this isolated Codex home,
 * then point the TUI at its app-server socket. Failure is non-fatal: the worker
 * still starts as a normal local Codex session. */
export async function enableCodexRemoteForSpawn(
  opts: SpawnOptions & { hive?: AgentMeta },
  agentId: string
): Promise<boolean> {
  if (process.platform === 'win32') return false;
  const realHome = opts.env?.CODEX_HOME;
  if (!realHome) return false;
  // A resume stays on the LOCAL TUI. Under --remote, `codex resume` refuses the
  // permission flags outright (exit 1) and silently drops
  // --dangerously-bypass-hook-trust, which parks the worker on "Hooks need
  // review. 8 hooks are new or changed" with nobody to answer it. The local TUI
  // takes all of them, so the restart comes back with the hooks and permissions
  // of its first start. The cost is named, not silent: a resumed session is not
  // visible in ChatGPT mobile until it is started fresh.
  if (isCodexResumeArgs(opts.args ?? [])) {
    console.log('[codex-remote] a resume cannot carry the permission flags on a remote app-server; starting the local TUI for', agentId);
    // Taking --remote off the command line is not the whole job. A restart KEEPS
    // this agent's daemon alive on purpose, so the agent coming straight back
    // reuses it (teardownPty), and `codex resume` joins "the shared
    // background server ... even if it is already running" (0.164.0). The local
    // resume would then be a remote task by adoption and be refused all over
    // again — the crash loop of 8 Nov 2026 (three agents, a model change on a
    // live floor). So stop that server and tell this one invocation to run alone.
    // Both, and only when a control socket is really there: that is the one
    // situation this can happen in, and the one that proves the installed CLI
    // knows the flag. The daemon is not the session — the rollout is on disk in
    // CODEX_HOME, so nothing is lost and the next fresh start brings one back.
    try {
      // The launch sweep may be stopping an earlier run's daemon right now; a
      // resume must read the socket after it, not through it.
      await deps.codexDaemons.settled(15_000);
      // The socket lives in the real home; the alias is only a short name for it
      // and can be gone (a cleared /tmp) while a daemon or its socket file stays.
      // The real home is also the one the resume runs with, an owner home included.
      const alias = codexRemoteAliasPath(realHome, agentId);
      if (existsSync(join(realHome, CODEX_REMOTE_SOCKET_RELATIVE)) || existsSync(join(alias, CODEX_REMOTE_SOCKET_RELATIVE))) {
        await deps.codexDaemons.stop(agentId);
        opts.args = withoutCodexDaemon(opts.args ?? []);
        console.log('[codex-remote] the resume runs off the shared app-server (--no-daemon) for', agentId);
      }
    } catch (e) {
      console.warn('[codex-remote] could not take the resume off the shared app-server:',
        e instanceof Error ? e.message : e);
    }
    return false;
  }
  // The launch sweep may be stopping this agent's old daemon right now.
  await deps.codexDaemons.settled(15_000);
  try {
    const alias = codexRemoteAliasPath(realHome, agentId);
    // Bail before touching the filesystem if even the short alias would exceed
    // sun_path — the daemon would start and then die on bind, and the warning
    // below names the real reason instead of a generic readiness timeout.
    if (!codexRemoteSocketFits(alias)) {
      console.warn('[codex-remote] socket path exceeds sun_path; starting local TUI:', alias);
      return false;
    }
    const aliasRoot = dirname(alias);
    mkdirSync(aliasRoot, { recursive: true });
    if (existsSync(alias)) {
      const st = lstatSync(alias);
      if (!st.isSymbolicLink() || resolve(dirname(alias), readlinkSync(alias)) !== resolve(realHome)) {
        console.warn('[codex-remote] short home alias is occupied; starting local TUI:', alias);
        return false;
      }
    } else {
      symlinkSync(realHome, alias, 'dir');
    }

    // --add-dir is refused next to --remote, so the writable roots move into
    // this worker's own config.toml before the daemon reads it.
    const { dirs } = splitCodexAddDirs(opts.args ?? []);
    if (dirs.length > 0) {
      const configPath = join(realHome, 'config.toml');
      const toml = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
      const next = codexWritableRootsToml(toml, dirs);
      if (next === null) {
        console.warn('[codex-remote] config.toml sets writable_roots itself; starting local TUI');
        return false;
      }
      writeFileSync(configPath, next, 'utf8');
    }

    const socket = join(alias, CODEX_REMOTE_SOCKET_RELATIVE);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(opts.env ?? {}),
      CODEX_HOME: alias
    };
    // shellEnv's resolver mirrors PtyManager's (which is private + returns
    // {path, found}); the daemon just needs the best executable path.
    const executable = resolveCliCommand(opts.command);
    const started = await runCodexDaemonCommand(
      executable,
      ['app-server', 'daemon', 'start'],
      env
    );
    if (!started.ok) {
      console.warn('[codex-remote] daemon start failed; starting local TUI:', started.error);
      return false;
    }
    const enabled = await runCodexDaemonCommand(
      executable,
      ['app-server', 'daemon', 'enable-remote-control'],
      env
    );
    if (!enabled.ok) {
      console.warn('[codex-remote] enable failed; starting local TUI:', enabled.error);
      return false;
    }
    deps.codexDaemons.remember(agentId, { home: alias, executable, env });
    if (!existsSync(socket)) {
      console.warn('[codex-remote] daemon returned without a control socket; starting local TUI');
      return false;
    }
    opts.env = { ...(opts.env ?? {}), CODEX_HOME: alias };
    opts.args = withCodexRemoteArgs(opts.args ?? [], codexRemoteEndpoint(alias));
    return true;
  } catch (e) {
    console.warn('[codex-remote] setup failed; starting local TUI:',
      e instanceof Error ? e.message : e);
    return false;
  }
}
