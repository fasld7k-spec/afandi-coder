/**
 * The test machines on disk and at work (shared/machines.ts says what they are).
 *
 *  - `<hive>/machines.json`: the list, This PC first.
 *  - probe: one run of the machine script in `probe` mode, read into a snapshot; one at a time per machine,
 *    the last answer kept so a second window or a quick re-render costs nothing.
 *  - runAction: one maintenance action. Folders come from the machine's saved lists only, never from the
 *    renderer, and the scripts check again on the machine itself (shared/machineScripts.ts).
 *
 * SSH machines are reached with the system `ssh` and `scp`, BatchMode on: the person's own config and
 * keys, never a password. On a Windows machine the script is copied to `~/.afandi/` once per app run and
 * run with `powershell -File`; on Linux it is piped to `sh -s`.
 *
 * No electron here: core/hookServer.ts reaches readMachines through main/projectBriefStore.ts.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LOCAL_MACHINE_ID, actionArgs, actionSupported, actionTimeoutMs, encodeActionArg, isDestructiveAction,
  isMachineAction, lastJsonOf, parseMachines, parseSnapshot, removeMachine, scpArgs, sshArgs, sshConfigHosts,
  upsertMachine, type Machine, type MachineInput, type MachineOs, type MachineSnapshot,
} from '../shared/machines';
import { MACHINE_PS1, MACHINE_SH, scriptHash } from '../shared/machineScripts';

type HiveLike = { root(): string | null | undefined; appendLog(e: Record<string, unknown>): void };

export function localOs(): MachineOs {
  return process.platform === 'win32' ? 'windows' : 'linux';
}

function file(root: string): string { return join(root, 'machines.json'); }

/** The machines in `<hive>/machines.json`, This PC first. Never throws. */
export function readMachines(root: string | null | undefined): Machine[] {
  let raw: unknown = null;
  if (root) { try { raw = JSON.parse(readFileSync(file(root), 'utf8')); } catch { /* none yet */ } }
  return parseMachines(raw, localOs());
}

function writeMachines(root: string, list: Machine[]): void {
  const tmp = `${file(root)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ machines: list }, null, 2), 'utf8');
  renameSync(tmp, file(root));
}

export function saveMachine(hive: HiveLike, input: unknown): { ok: true; machine: Machine } | { ok: false; error: string } {
  const root = hive.root();
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  if (!input || typeof input !== 'object') return { ok: false, error: 'invalid machine' };
  const res = upsertMachine(readMachines(root), input as MachineInput, localOs(), new Date().toISOString());
  if ('error' in res) return { ok: false, error: res.error };
  writeMachines(root, res.list);
  snapshots.delete(res.machine.id);
  return { ok: true, machine: res.machine };
}

export function deleteMachine(hive: HiveLike, id: unknown): { ok: boolean; error?: string } {
  const root = hive.root();
  if (!root || typeof id !== 'string') return { ok: false, error: 'invalid' };
  const res = removeMachine(readMachines(root), id);
  if ('error' in res) return { ok: false, error: res.error };
  writeMachines(root, res.list);
  snapshots.delete(id);
  return { ok: true };
}

/** The Host aliases in the person's ~/.ssh/config, to pick from when adding a machine. */
export function sshHosts(): string[] {
  try { return sshConfigHosts(readFileSync(join(homedir(), '.ssh', 'config'), 'utf8')); } catch { return []; }
}

/* ---- running the script ------------------------------------------------------------------------ */

interface RunResult { code: number | null; stdout: string; stderr: string; timedOut: boolean }

function run(cmd: string, args: string[], timeoutMs: number, stdin?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: String((err as Error)?.message ?? err), timedOut: false });
      return;
    }
    const cap = (s: string, add: string) => (s.length > 4_000_000 ? s : s + add);
    child.stdout.on('data', (d: Buffer) => { stdout = cap(stdout, d.toString('utf8')); });
    child.stderr.on('data', (d: Buffer) => { stderr = cap(stderr, d.toString('utf8')); });
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.on('error', (err: Error) => { stderr += err.message; });
    child.on('close', (code: number | null) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
    try { child.stdin.end(stdin ?? ''); } catch { /* closed */ }
  });
}

/** The script, written once per text into the temp folder. */
function localScript(os: MachineOs): { path: string; hash: string } {
  const text = os === 'windows' ? MACHINE_PS1 : MACHINE_SH;
  const hash = scriptHash(text);
  const dir = join(tmpdir(), 'afandi-machines');
  const path = join(dir, `afandi-machine-${hash}.${os === 'windows' ? 'ps1' : 'sh'}`);
  mkdirSync(dir, { recursive: true });
  // UTF-8 with a BOM: Windows PowerShell 5.1 reads a file without one in the system code page.
  writeFileSync(path, os === 'windows' ? `﻿${text.replace(/\r?\n/g, '\r\n')}` : text, 'utf8');
  return { path, hash };
}

/** Machines (by id and host) whose copy of the current script is known to be there, this run. */
const uploaded = new Map<string, string>();

function remoteName(hash: string): string { return `.afandi\\afandi-machine-${hash}.ps1`; }

async function ensureUploaded(m: Machine): Promise<{ ok: true; remote: string } | { ok: false; error: string }> {
  const { path, hash } = localScript('windows');
  const key = `${m.id}|${m.host}|${m.port ?? ''}`;
  const remote = remoteName(hash);
  if (uploaded.get(key) === hash) return { ok: true, remote };
  const target = `.afandi/afandi-machine-${hash}.ps1`;
  let r = await run('scp', scpArgs(m, path, target), 60_000);
  if (r.code !== 0) {
    // First time on this machine: make the folder (mkdir works in both cmd and PowerShell), then again.
    // ssh's own words say best why a machine cannot be reached (scp only says the connection closed).
    const mk = await run('ssh', sshArgs(m, 'mkdir .afandi'), 30_000);
    if (mk.code === 255 || mk.timedOut) return { ok: false, error: sshError(mk) || 'could not connect' };
    r = await run('scp', scpArgs(m, path, target), 60_000);
  }
  if (r.code !== 0) return { ok: false, error: sshError(r) || 'could not copy the script' };
  uploaded.set(key, hash);
  return { ok: true, remote };
}

function sshError(r: RunResult): string {
  if (r.timedOut) return 'timed out';
  const lines = r.stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^warning: permanently added/i.test(l));
  return lines.slice(-3).join(' ').slice(0, 400);
}

/** Run the machine script in one mode; the parsed JSON it printed, or an error. */
async function runScript(m: Machine, mode: string, arg: string, timeoutMs: number): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string }> {
  let r: RunResult;
  const modeArgs = ['-Mode', mode, ...(arg ? ['-Arg', arg] : [])];
  if (m.kind === 'local') {
    const { path } = localScript(m.os);
    r = m.os === 'windows'
      ? await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path, ...modeArgs], timeoutMs)
      : await run('sh', [path, mode, arg], timeoutMs);
  } else if (m.os === 'windows') {
    let up = await ensureUploaded(m);
    if (!up.ok) return up;
    const line = () => `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${(up as { remote: string }).remote} ${modeArgs.join(' ')}`;
    r = await run('ssh', sshArgs(m, line()), timeoutMs);
    if (!r.timedOut && !lastJsonOf(r.stdout) && r.code !== 255) {
      // The copy may have been cleaned away on the machine: copy it again once.
      uploaded.delete(`${m.id}|${m.host}|${m.port ?? ''}`);
      up = await ensureUploaded(m);
      if (!up.ok) return up;
      r = await run('ssh', sshArgs(m, line()), timeoutMs);
    }
  } else {
    r = await run('ssh', sshArgs(m, `sh -s -- ${mode} ${arg || 'e30='}`), timeoutMs, MACHINE_SH);
  }
  const value = lastJsonOf(r.stdout);
  if (value && typeof value === 'object') return { ok: true, value: value as Record<string, unknown> };
  if (r.timedOut) return { ok: false, error: 'timed out' };
  return { ok: false, error: sshError(r) || r.stdout.trim().slice(-300) || `exit ${r.code}` };
}

/* ---- probe ------------------------------------------------------------------------------------- */

const snapshots = new Map<string, MachineSnapshot>();
const inFlight = new Map<string, Promise<MachineSnapshot>>();

/** A machine's live specs and usage. `maxAgeMs`: an answer this fresh is given again without asking. */
export function probeMachine(hive: HiveLike, id: unknown, maxAgeMs = 4000): Promise<MachineSnapshot | null> {
  if (typeof id !== 'string') return Promise.resolve(null);
  const m = readMachines(hive.root()).find((x) => x.id === id);
  if (!m) return Promise.resolve(null);
  const last = snapshots.get(id);
  if (last && Date.now() - last.at < maxAgeMs) return Promise.resolve(last);
  const running = inFlight.get(id);
  if (running) return running;
  const p = (async () => {
    const at = Date.now();
    let snap: MachineSnapshot;
    try {
      const r = await runScript(m, 'probe', '', m.kind === 'local' ? 30_000 : 45_000);
      snap = r.ok ? parseSnapshot(r.value, at) : parseSnapshot({ ok: false, error: r.error }, at);
    } catch (err) {
      snap = parseSnapshot({ ok: false, error: String((err as Error)?.message ?? err) }, at);
    }
    snapshots.set(id, snap);
    return snap;
  })().finally(() => inFlight.delete(id));
  inFlight.set(id, p);
  return p;
}

export function lastSnapshots(): Record<string, MachineSnapshot> {
  return Object.fromEntries(snapshots);
}

/* ---- maintenance actions ----------------------------------------------------------------------- */

const busy = new Set<string>();

export async function runAction(hive: HiveLike, id: unknown, action: unknown, opts: unknown): Promise<{ ok: boolean; error?: string; result?: Record<string, unknown> }> {
  if (typeof id !== 'string' || !isMachineAction(action)) return { ok: false, error: 'invalid request' };
  const m = readMachines(hive.root()).find((x) => x.id === id);
  if (!m) return { ok: false, error: 'no such machine' };
  if (!actionSupported(m.os, action)) return { ok: false, error: 'not available on this machine’s OS yet' };
  const o = opts && typeof opts === 'object' ? (opts as Record<string, unknown>) : {};
  // On This PC the app itself and the process that started it are never offered for stopping.
  const exclude = m.id === LOCAL_MACHINE_ID ? [process.pid, process.ppid].filter((n) => Number.isInteger(n) && n > 0) : [];
  const a = actionArgs(m, action, o, exclude);
  if ('error' in a) return { ok: false, error: a.error };
  const key = `${m.id}:${action}`;
  if (busy.has(key)) return { ok: false, error: 'already running' };
  busy.add(key);
  try {
    const r = await runScript(m, action, encodeActionArg(m.os, action, a.args), actionTimeoutMs(action, o));
    if (!r.ok) return { ok: false, error: r.error };
    const changes = isDestructiveAction(action) && a.args.dryRun !== true;
    if (changes) {
      try {
        hive.appendLog({
          kind: 'machine-action', machine: m.id, action,
          ...(action === 'kill' ? { pids: a.args.pids, killed: r.value.killed, refused: r.value.refused } : {}),
          ...(action === 'custom' ? { command: String(a.args.command).slice(0, 300), code: r.value.code ?? null } : {}),
          ...(action === 'cleanTemp' || action === 'cleanFolders' ? { results: summarizeClean(r.value.results) } : {}),
          ...(action === 'purgeStandby' ? { code: r.value.code ?? null } : {}),
        });
      } catch { /* the log never stops the answer */ }
      snapshots.delete(m.id);
    }
    if (r.value.ok !== true) return { ok: false, error: typeof r.value.error === 'string' && r.value.error ? r.value.error : 'failed', result: r.value };
    return { ok: true, result: r.value };
  } finally {
    busy.delete(key);
  }
}

function summarizeClean(v: unknown): unknown {
  const list = Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : [];
  return list.map((x) => {
    const r = (x ?? {}) as Record<string, unknown>;
    return { folder: r.folder, deleted: r.deleted, freed: r.freed, failed: r.failed };
  });
}

