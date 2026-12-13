/**
 * TEST MACHINES (أجهزة الاختبار, owner 2026-12-09).
 *
 * The machines the office can run tests, builds and renders on: "This PC" (where the app runs) and any
 * number of machines reached over SSH with the person's own SSH config and keys (never a password).
 * Each machine shows its live specs and usage (CPU, RAM, disks, GPU, OS, online), and offers a few
 * maintenance actions: clean the connecting user's temp folder, clean old files from the folders the
 * owner agreed may be emptied, stop leftover processes of the connecting user that run from the agreed
 * work folders, clear the standby memory list where that is allowed, show disk usage, and run a command.
 *
 * Each project may name the machine its tests, builds and renders run on (Project.machine); the agents
 * working on it get that in their project brief (shared/projectBrief.ts), and the manager sees it in
 * the projects line of his roster (shared/projects.ts projectsLine).
 *
 * `<hive>/machines.json` holds the list. Nothing secret is kept there: a host is an SSH alias or
 * user@host, the keys stay in the person's ~/.ssh.
 *
 * Pure: no fs, no child processes. main/machines.ts runs things; test/machines.test.cjs.
 */

export const LOCAL_MACHINE_ID = 'local';

export type MachineKind = 'local' | 'ssh';
export type MachineOs = 'windows' | 'linux';

export interface Machine {
  id: string;
  name: string;
  kind: MachineKind;
  /** SSH only: an alias from ~/.ssh/config or user@host. */
  host?: string;
  /** SSH only: a port other than the alias's own. */
  port?: number;
  os: MachineOs;
  /** What agents should know about it: where tools live, which disk holds test files, who else uses it. */
  notes?: string;
  /** Agreed work folders: their disk usage is shown, and the connecting user's processes running from
   *  them are offered for stopping. */
  folders: string[];
  /** Folders the owner agreed may be emptied of old files ("clean leftovers"). The folder itself stays. */
  cleanFolders: string[];
  /** Read its usage on its own while the machines view is open. Off: only when asked. */
  autoRefresh: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MachinesFile { machines: Machine[] }

const MAX_NAME = 60;
const MAX_NOTES = 1500;
const MAX_FOLDERS = 20;

/* ---- reading and editing the list ------------------------------------------------------------- */

/** An SSH host as the app passes it to ssh: an alias or user@host, no spaces, no option-looking start. */
export function isValidHost(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 200 && /^[A-Za-z0-9_.@:[\]%-]+$/.test(v) && !v.startsWith('-');
}

function cleanPort(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

function cleanOs(v: unknown, fallback: MachineOs): MachineOs {
  return v === 'windows' || v === 'linux' ? v : fallback;
}

/** Folder lists from an array or a text with one folder per line: trimmed, unique, at most MAX_FOLDERS.
 *  Unsafe ones (isSafeFolder) are dropped. */
export function cleanFolderList(v: unknown, os: MachineOs): string[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : [];
  const out: string[] = [];
  for (const f of raw) {
    if (typeof f !== 'string') continue;
    const p = f.trim().replace(/^"(.*)"$/, '$1').trim();
    if (!p || !isSafeFolder(p, os)) continue;
    if (!out.some((x) => folderKey(x, os) === folderKey(p, os))) out.push(p);
    if (out.length >= MAX_FOLDERS) break;
  }
  return out;
}

function folderKey(p: string, os: MachineOs): string {
  const k = p.replace(/[\\/]+$/, '');
  return os === 'windows' ? k.replace(/\//g, '\\').toLowerCase() : k;
}

/**
 * May a maintenance action work inside this folder? It must be absolute, plain (no wildcards, no `..`,
 * no environment variables), and not a drive root, the Windows folder, Program Files, ProgramData,
 * the Users folder itself or a whole user profile; on Linux not `/` or a system folder.
 */
export function isSafeFolder(p: unknown, os: MachineOs): boolean {
  if (typeof p !== 'string') return false;
  const s = p.trim();
  if (!s || s.length > 260 || /[*?<>|"%$`\0]/.test(s)) return false;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(s)) return false;
  if (os === 'windows') {
    const w = s.replace(/\//g, '\\').replace(/\\+$/, '');
    if (!/^[A-Za-z]:\\./.test(w)) return false;
    const rest = w.slice(3).toLowerCase();
    const parts = rest.split('\\').filter(Boolean);
    if (!parts.length) return false;
    const top = parts[0];
    if (['windows', 'program files', 'program files (x86)', 'programdata', 'system volume information', '$recycle.bin', 'recovery', 'boot'].includes(top)) return false;
    if (top === 'users' && parts.length <= 2) return false;
    return true;
  }
  const u = s.replace(/\/+$/, '');
  if (!u.startsWith('/')) return false;
  const parts = u.split('/').filter(Boolean);
  if (!parts.length) return false;
  if (['bin', 'boot', 'dev', 'etc', 'lib', 'lib32', 'lib64', 'proc', 'root', 'run', 'sbin', 'sys', 'usr', 'var'].includes(parts[0]) && parts.length <= 2) {
    // /var/tmp/x and /usr/local/x are fine; /var, /usr/lib and the like are not.
    if (!(parts[0] === 'var' && parts[1] === 'tmp' && parts.length > 2)) return false;
  }
  if (parts[0] === 'home' && parts.length <= 2) return false;
  return true;
}

/** The machine for "This PC" when the file has none yet. */
export function defaultLocalMachine(os: MachineOs, nowIso: string): Machine {
  return { id: LOCAL_MACHINE_ID, name: 'This PC', kind: 'local', os, folders: [], cleanFolders: [], autoRefresh: true, createdAt: nowIso, updatedAt: nowIso };
}

/** Read whatever the file holds into clean machines, This PC first (made when missing). Never throws. */
export function parseMachines(raw: unknown, localOs: MachineOs, nowIso = new Date(0).toISOString()): Machine[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as MachinesFile).machines) ? (raw as MachinesFile).machines : [];
  const out: Machine[] = [];
  const seen = new Set<string>();
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const r = m as unknown as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(r.id) || seen.has(r.id)) continue;
    const local = r.id === LOCAL_MACHINE_ID;
    if (!local && !isValidHost(r.host)) continue;
    const os = local ? localOs : cleanOs(r.os, 'windows');
    seen.add(r.id);
    const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, MAX_NAME) : local ? 'This PC' : String(r.host);
    const port = local ? undefined : cleanPort(r.port);
    out.push({
      id: r.id,
      name,
      kind: local ? 'local' : 'ssh',
      ...(local ? {} : { host: r.host as string }),
      ...(port ? { port } : {}),
      os,
      ...(typeof r.notes === 'string' && r.notes.trim() ? { notes: r.notes.trim().slice(0, MAX_NOTES) } : {}),
      folders: cleanFolderList(r.folders, os),
      cleanFolders: cleanFolderList(r.cleanFolders, os),
      autoRefresh: r.autoRefresh !== false,
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : nowIso,
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : nowIso,
    });
  }
  const localAt = out.findIndex((m) => m.id === LOCAL_MACHINE_ID);
  if (localAt < 0) out.unshift(defaultLocalMachine(localOs, nowIso));
  else if (localAt > 0) out.unshift(...out.splice(localAt, 1));
  return out;
}

/** A machine id from its name or host: lower case words joined by dashes, never `local`. */
export function machineIdFor(name: string, taken: ReadonlySet<string>, now = Date.now()): string {
  let base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  if (!base || base === LOCAL_MACHINE_ID) base = `machine-${now.toString(36)}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

export interface MachineInput {
  id?: string;
  name?: string;
  host?: string;
  port?: number | string;
  os?: string;
  notes?: string;
  folders?: string[] | string;
  cleanFolders?: string[] | string;
  autoRefresh?: boolean;
}

/** Add or replace one machine from what the owner typed. This PC keeps its kind and OS. */
export function upsertMachine(list: Machine[], input: MachineInput, localOs: MachineOs, nowIso: string): { list: Machine[]; machine: Machine } | { error: string } {
  const old = input.id ? list.find((m) => m.id === input.id) : undefined;
  if (input.id && !old) return { error: 'no such machine' };
  const local = old?.kind === 'local';
  const host = typeof input.host === 'string' ? input.host.trim() : '';
  if (!local && !isValidHost(host)) return { error: 'host required (an SSH alias or user@host)' };
  const os = local ? localOs : cleanOs(input.os, old?.os ?? 'windows');
  const name = (typeof input.name === 'string' ? input.name.trim() : '').slice(0, MAX_NAME) || (local ? 'This PC' : host);
  const port = local ? undefined : cleanPort(input.port);
  const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, MAX_NOTES) : '';
  const machine: Machine = {
    id: old?.id ?? machineIdFor(name || host, new Set(list.map((m) => m.id))),
    name,
    kind: local ? 'local' : 'ssh',
    ...(local ? {} : { host }),
    ...(port ? { port } : {}),
    os,
    ...(notes ? { notes } : {}),
    folders: cleanFolderList(input.folders ?? old?.folders ?? [], os),
    cleanFolders: cleanFolderList(input.cleanFolders ?? old?.cleanFolders ?? [], os),
    autoRefresh: typeof input.autoRefresh === 'boolean' ? input.autoRefresh : old?.autoRefresh ?? true,
    createdAt: old?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };
  return { list: old ? list.map((m) => (m.id === old.id ? machine : m)) : [...list, machine], machine };
}

/** Remove one machine. This PC cannot be removed. */
export function removeMachine(list: Machine[], id: string): { list: Machine[] } | { error: string } {
  if (id === LOCAL_MACHINE_ID) return { error: 'This PC cannot be removed' };
  if (!list.some((m) => m.id === id)) return { error: 'no such machine' };
  return { list: list.filter((m) => m.id !== id) };
}

/* ---- SSH --------------------------------------------------------------------------------------- */

/** The Host aliases of an ssh_config text, without wildcard patterns or negations. */
export function sshConfigHosts(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*Host\s+(.+?)\s*$/i.exec(line);
    if (!m) continue;
    for (const h of m[1].split(/\s+/)) {
      const v = h.replace(/^"(.*)"$/, '$1');
      if (!v || /[*?!]/.test(v) || !isValidHost(v) || out.includes(v)) continue;
      out.push(v);
    }
  }
  return out;
}

/** The options every ssh and scp call gets: no password prompt ever, a short connect wait. */
export function sshBaseOptions(connectTimeoutSec = 10): string[] {
  return ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${connectTimeoutSec}`, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];
}

/** ssh's arguments to run `remote` (already one command line) on a machine. */
export function sshArgs(m: Pick<Machine, 'host' | 'port'>, remote: string, connectTimeoutSec = 10): string[] {
  if (!isValidHost(m.host)) throw new Error('invalid host');
  return [...sshBaseOptions(connectTimeoutSec), ...(m.port ? ['-p', String(m.port)] : []), '--', m.host, remote];
}

/** scp's arguments to copy one local file to `remotePath` (relative to the remote home) on a machine. */
export function scpArgs(m: Pick<Machine, 'host' | 'port'>, localPath: string, remotePath: string, connectTimeoutSec = 10): string[] {
  if (!isValidHost(m.host)) throw new Error('invalid host');
  return [...sshBaseOptions(connectTimeoutSec), ...(m.port ? ['-P', String(m.port)] : []), '-q', localPath, `${m.host}:${remotePath}`];
}

/** A JSON value as base64 of its UTF-8, safe to pass as one word through cmd, PowerShell and sh. */
export function encodeArg(value: unknown): string {
  const json = JSON.stringify(value ?? {});
  // btoa is not on every Node the tests run under, Buffer is not in the renderer; this file runs in both.
  const g = globalThis as unknown as { Buffer?: { from(s: string, enc: string): { toString(enc: string): string } } };
  if (g.Buffer) return g.Buffer.from(json, 'utf8').toString('base64');
  return btoa(unescape(encodeURIComponent(json)));
}

/** The script argument for one action: base64 JSON, except Linux's custom command, which is the
 *  command's own text in base64 (the sh script has no JSON reader). */
export function encodeActionArg(os: MachineOs, action: string, args: Record<string, unknown>): string {
  if (os === 'linux' && action === 'custom') {
    const g = globalThis as unknown as { Buffer: { from(s: string, enc: string): { toString(enc: string): string } } };
    return g.Buffer.from(String(args.command ?? ''), 'utf8').toString('base64');
  }
  return encodeArg(args);
}

/* ---- what a probe reports ------------------------------------------------------------------- */

export interface DiskInfo { name: string; label?: string; total: number; free: number }
export interface GpuInfo { name: string; vram?: number; real: boolean }
export interface ProcInfo { name: string; pid: number; mem: number }

export interface MachineSnapshot {
  online: boolean;
  /** When it was read (epoch ms). */
  at: number;
  error?: string;
  os?: MachineOs;
  osName?: string;
  hostName?: string;
  user?: string;
  model?: string;
  cpu?: { model: string; sockets: number; cores: number; threads: number; load: number };
  mem?: { total: number; free: number };
  disks: DiskInfo[];
  gpus: GpuInfo[];
  top: ProcInfo[];
  /** Who is signed in (Windows: quser; Linux: who). */
  users: string[];
  uptimeSec?: number;
}

/** Adapters that are not a graphics card for rendering: basic, remote, virtual and server-board video. */
export function isRealGpu(name: string): boolean {
  return !!name.trim() && !/microsoft (basic|remote)|hyper-v|matrox|aspeed|vmware svga|virtualbox|citrix|parsec|virtual display|remote display|rdp|dameware|mirage|idd|spacedesk|cirrus logic|standard vga/i.test(name);
}

function num(v: unknown): number {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0;
}
function str(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '';
}
/** PowerShell 5.1 sends a one-item array as the item itself (a string too), and nothing as null. */
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : (v && typeof v === 'object') || (typeof v === 'string' && v) ? [v] : [];
}

/** The probe script's JSON as a snapshot. A reply that is not an `ok` probe is an offline machine. */
export function parseSnapshot(raw: unknown, at: number): MachineSnapshot {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!r || r.ok !== true) {
    return { online: false, at, error: r && typeof r.error === 'string' ? r.error.slice(0, 500) : 'no answer', disks: [], gpus: [], top: [], users: [] };
  }
  const cpu = r.cpu && typeof r.cpu === 'object' ? (r.cpu as Record<string, unknown>) : null;
  const mem = r.mem && typeof r.mem === 'object' ? (r.mem as Record<string, unknown>) : null;
  const disks = arr(r.disks).map((d) => {
    const x = (d ?? {}) as Record<string, unknown>;
    const label = str(x.label, 60);
    return { name: str(x.name, 120), ...(label ? { label } : {}), total: num(x.total), free: Math.min(num(x.free), num(x.total)) };
  }).filter((d) => d.name && d.total > 0);
  const gpus = arr(r.gpus).map((g) => {
    const x = (g ?? {}) as Record<string, unknown>;
    const name = str(x.name, 120);
    const vram = num(x.vram);
    return { name, ...(vram ? { vram } : {}), real: isRealGpu(name) };
  }).filter((g) => g.name);
  const top = arr(r.top).map((p) => {
    const x = (p ?? {}) as Record<string, unknown>;
    return { name: str(x.name, 80), pid: Math.trunc(num(x.pid)), mem: num(x.mem) };
  }).filter((p) => p.name).slice(0, 10);
  const users = [...new Set(arr(r.users).map((u) => str(u, 60)).filter(Boolean))].slice(0, 12);
  const os = r.os === 'windows' || r.os === 'linux' ? r.os : undefined;
  const load = Math.min(100, num(cpu?.load));
  return {
    online: true,
    at,
    ...(os ? { os } : {}),
    ...(str(r.osName) ? { osName: str(r.osName) } : {}),
    ...(str(r.host) ? { hostName: str(r.host, 80) } : {}),
    ...(str(r.user) ? { user: str(r.user, 80) } : {}),
    ...(str(r.model) ? { model: str(r.model, 120) } : {}),
    ...(cpu ? { cpu: { model: str(cpu.model) || '?', sockets: Math.max(1, Math.trunc(num(cpu.sockets))), cores: Math.trunc(num(cpu.cores)), threads: Math.trunc(num(cpu.threads)), load } } : {}),
    ...(mem && num(mem.total) > 0 ? { mem: { total: num(mem.total), free: Math.min(num(mem.free), num(mem.total)) } } : {}),
    disks,
    gpus,
    top,
    users,
    ...(num(r.uptime) ? { uptimeSec: Math.round(num(r.uptime)) } : {}),
  };
}

/** The last JSON object in a script's output (PowerShell may print a warning line before it). */
export function lastJsonOf(stdout: string): unknown {
  const lines = stdout.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.startsWith('{')) continue;
    try { return JSON.parse(l); } catch { /* not this one */ }
  }
  return null;
}

/* ---- the maintenance actions ----------------------------------------------------------------- */

export const MACHINE_ACTIONS = ['procs', 'kill', 'cleanTemp', 'cleanFolders', 'diskUsage', 'purgeStandby', 'custom'] as const;
export type MachineAction = typeof MACHINE_ACTIONS[number];

export function isMachineAction(v: unknown): v is MachineAction {
  return typeof v === 'string' && (MACHINE_ACTIONS as readonly string[]).includes(v);
}

/** Actions the Linux script does not have yet. */
const LINUX_MISSING: readonly MachineAction[] = ['procs', 'kill', 'cleanTemp', 'cleanFolders', 'purgeStandby'];

export function actionSupported(os: MachineOs, action: MachineAction): boolean {
  return os === 'windows' || !LINUX_MISSING.includes(action);
}

/** Actions that change something on the machine: the view asks before each one. */
export function isDestructiveAction(action: MachineAction): boolean {
  return action === 'kill' || action === 'purgeStandby' || action === 'custom'
    || action === 'cleanTemp' || action === 'cleanFolders';
}

export const CUSTOM_COMMAND_MAX = 3000;
/** How old a file must be before a clean removes it, in hours, unless the owner picks otherwise. */
export const CLEAN_DEFAULT_HOURS = 24;

/** The arguments main sends the script for one action. Folders come from the machine's own lists only,
 *  never from the renderer. Null when the request is not acceptable. */
export function actionArgs(
  m: Pick<Machine, 'folders' | 'cleanFolders' | 'os'>,
  action: MachineAction,
  opts: Record<string, unknown> | undefined,
  excludePids: number[] = [],
): { args: Record<string, unknown> } | { error: string } {
  const o = opts ?? {};
  const dryRun = o.dryRun !== false;
  const hoursRaw = typeof o.hours === 'number' && Number.isFinite(o.hours) ? o.hours : CLEAN_DEFAULT_HOURS;
  const hours = Math.min(24 * 90, Math.max(1, Math.round(hoursRaw)));
  const folders = cleanFolderList(m.folders, m.os);
  switch (action) {
    case 'procs':
      if (!folders.length) return { error: 'no agreed work folders on this machine' };
      return { args: { folders, exclude: excludePids } };
    case 'kill': {
      if (!folders.length) return { error: 'no agreed work folders on this machine' };
      const pids = Array.isArray(o.pids) ? [...new Set(o.pids.filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 4))] : [];
      if (!pids.length) return { error: 'no processes chosen' };
      return { args: { folders, exclude: excludePids, pids: pids.slice(0, 200) } };
    }
    case 'cleanTemp':
      return { args: { dryRun, hours } };
    case 'cleanFolders': {
      const clean = cleanFolderList(m.cleanFolders, m.os);
      if (!clean.length) return { error: 'no folders agreed for cleaning on this machine' };
      return { args: { dryRun, hours, folders: clean } };
    }
    case 'diskUsage':
      return { args: { folders } };
    case 'purgeStandby':
      return { args: {} };
    case 'custom': {
      const command = typeof o.command === 'string' ? o.command.trim() : '';
      if (!command) return { error: 'empty command' };
      if (command.length > CUSTOM_COMMAND_MAX) return { error: `command longer than ${CUSTOM_COMMAND_MAX} characters` };
      return { args: { command } };
    }
  }
}

/** How long one action may run before the app stops waiting, in ms. */
export function actionTimeoutMs(action: MachineAction, opts?: Record<string, unknown>): number {
  if (action === 'custom') {
    const s = typeof opts?.timeoutSec === 'number' && Number.isFinite(opts.timeoutSec) ? opts.timeoutSec : 300;
    return Math.min(3600, Math.max(5, Math.round(s))) * 1000;
  }
  if (action === 'cleanTemp' || action === 'cleanFolders' || action === 'diskUsage') return 240_000;
  return 90_000;
}

/* ---- what agents are told ------------------------------------------------------------------- */

/**
 * The line a project's agents get about where its tests, builds and renders run. Empty when the
 * project names no machine or one that is gone.
 */
export function machineBriefLine(m: Machine | undefined): string {
  if (!m) return '';
  const notes = m.notes ? ` Notes from the owner: ${m.notes.replace(/\s+/g, ' ')}` : '';
  if (m.kind === 'local') {
    return `Where to run: run this project's tests, builds and renders on this PC ("${m.name}"), the computer you are on.${notes}`;
  }
  const ssh = `ssh -o BatchMode=yes${m.port ? ` -p ${m.port}` : ''} ${m.host}`;
  const shell = m.os === 'windows'
    ? 'Its remote shell is Windows PowerShell 5.1, not bash: for anything with quotes or several lines, copy a .ps1 file there with scp and run it with `powershell -NoProfile -ExecutionPolicy Bypass -File <file>`.'
    : 'Its shell is sh: pipe longer scripts with `ssh <host> sh -s < script.sh`.';
  return `Where to run: run this project's tests, builds and renders on the machine "${m.name}", not on this PC (keep this PC for what needs its screen or GPU, and say so when you do). Reach it with \`${ssh}\` (key auth; never type a password). ${shell} Processes left running there do not stop when ssh ends: stop the ones you started, matching on their command line, and never touch other users' processes.${notes}`;
}

/**
 * The manager's list of the machines he may give a project (owner, 9 Dec 2026: which project runs
 * where is the owner's call or the manager's): `[MACHINES] local "This PC"; srv "srv" (ssh srv, windows)`.
 * Empty while This PC is the only one, so an office with no test machine pays nothing for it.
 */
export function machinesLine(list: Machine[]): string {
  if (!list.some((m) => m.kind === 'ssh')) return '';
  const rows = list.map((m) => `${m.id} "${m.name}"${m.kind === 'ssh' ? ` (ssh ${m.host}, ${m.os})` : ' (the PC you are on)'}`);
  return `[MACHINES] ${rows.join('; ')}.`;
}

/** The short tag for the manager's projects line: `tests on srv`. */
export function machineTag(m: Machine | undefined): string {
  if (!m) return '';
  return m.kind === 'local' ? 'tests on this PC' : `tests on ${m.name}${m.name !== m.host ? ` (ssh ${m.host})` : ''}`;
}

/* ---- numbers for the view ------------------------------------------------------------------- */

/** Bytes as "12.3 GB" (1024-based, as Windows shows them). */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** Used share of a total, 0..100. */
export function usedPct(total: number, free: number): number {
  if (!(total > 0)) return 0;
  return Math.round(Math.min(100, Math.max(0, ((total - free) / total) * 100)));
}
