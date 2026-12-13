/**
 * The office gateway's discovery file (design 2026-12-11-office-gateway-design.md).
 *
 * The `afandi` MCP server finds the running app here: the broker's loopback URL, the gateway
 * token (new at every app start), the app's pid and version. Packaged builds use
 * `%USERPROFILE%\.config\afandi-coder\gateway.json`; the env var AFANDI_GATEWAY_FILE moves it
 * (dev runs and tests). A build that is not packaged and has no such env var writes nothing, so a
 * dev instance never takes over the installed office.
 *
 * Written whole (a temp file under a random name, opened `wx`, then renamed). A file whose pid is
 * alive and is not this process's is left alone: one office at a time. Removed on quit, only by the
 * process that wrote it. No electron import.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';

export interface DiscoveryInfo { url: string; token: string; pid: number; version: string; startedAt: string }

export function discoveryPath(env: NodeJS.ProcessEnv, home: string, isPackaged: boolean): string | null {
  const set = (env.AFANDI_GATEWAY_FILE ?? '').trim();
  if (set) return set;
  return isPackaged ? join(home, '.config', 'afandi-coder', 'gateway.json') : null;
}

/** process.kill(pid, 0): alive unless it throws ESRCH (EPERM: alive, someone else's). The floor lock's own check. */
export { pidAlive } from './floorLock';

function filePid(file: string): number | null {
  try {
    const pid = (JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }).pid;
    return typeof pid === 'number' && Number.isInteger(pid) ? pid : null;
  } catch { return null; }
}

export function writeDiscovery(file: string, info: DiscoveryInfo, isAlive: (pid: number) => boolean): boolean {
  const owner = filePid(file);
  if (owner !== null && owner !== info.pid && isAlive(owner)) return false;
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  let made = false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const fd = openSync(tmp, 'wx', 0o600);
    made = true;
    try { writeSync(fd, JSON.stringify(info) + '\n'); } finally { closeSync(fd); }
    renameSync(tmp, file);
    return true;
  } catch {
    if (made) { try { rmSync(tmp, { force: true }); } catch { /* noop */ } }
    return false;
  }
}

/** Does anything answer HTTP at the recorded URL? A live app answers its gateway (401 without a token); a
 *  stale file left by a crash whose pid Windows gave to another process refuses the connection. */
export function ownerServing(url: string, timeoutMs = 2000): Promise<boolean> {
  let u: URL;
  try { u = new URL(url); } catch { return Promise.resolve(false); }
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return Promise.resolve(false);
  return new Promise((resolve) => {
    const req = request({ host: u.hostname, port: Number(u.port), method: 'GET', path: '/gateway/team', timeout: timeoutMs }, (res) => { res.resume(); resolve(true); });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
}

/** writeDiscovery, except that a recorded owner whose pid is alive but whose URL answers nothing is stale (a
 *  reused pid after a crash) and is replaced. A live owner that serves is left alone. */
export async function publishDiscovery(file: string, info: DiscoveryInfo, isAlive: (pid: number) => boolean,
  serving: (url: string) => Promise<boolean> = (url) => ownerServing(url)): Promise<boolean> {
  let recorded: { pid?: unknown; url?: unknown } | null = null;
  try { recorded = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown; url?: unknown }; } catch { recorded = null; }
  const pid = recorded && typeof recorded.pid === 'number' ? recorded.pid : null;
  if (pid !== null && pid !== info.pid && isAlive(pid)) {
    if (typeof recorded?.url === 'string' && await serving(recorded.url)) return false;
    return writeDiscovery(file, info, () => false);
  }
  return writeDiscovery(file, info, isAlive);
}

export function removeDiscovery(file: string, pid: number): void {
  if (filePid(file) !== pid) return;
  try { rmSync(file, { force: true }); } catch { /* best effort */ }
}
