/**
 * Make another agent the manager (owner, 2026-12-08).
 *
 * The role stays on the SEAT: id "god", folder hive/agents/god, pty-god. People
 * move between seats. The new manager X takes the god seat with a fresh
 * session; the old manager gets a new id and folder of his own, with his
 * memory.md and handoff.md, and becomes an ordinary engineer.
 *
 * Main does the hive files and config only. roster.json is the window's mirror
 * (store.ts), so the window changes its own rows, kills and starts the
 * terminals (agentActions.ts makeManager). Main never kills a pty here.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cloneableIdsOf } from '../shared/responder';
import { orchestratorEngineOptions } from '../shared/engineOptions';
import { namedAgentId } from '../shared/tempAgent';
import { bridgeOf, inferAgentProvider, providerPreset, type AgentProvider } from '../shared/agentProvider';
import { HANDOFF_FILE } from '../shared/handoff';
import type { HiveTask, Registry, RegistryAgent } from './hive/types';
import type { HarnessConfig } from './config';

export const GOD_SEAT = 'god';
export const FORMER_MANAGER_ROLE = 'Senior engineer';

export type ManagerSwapWarning = 'no-remote-control' | 'no-live-roster' | 'type-into-tui';

/** What the window knows of X that the registry does not (its roster row). */
export interface ManagerSwapRequest {
  model?: string;
  command?: string;
  /** Check only: refuse or pass, change nothing. */
  dryRun?: boolean;
}

export interface ManagerSwapResult {
  ok: boolean;
  error?: string;
  /** The old manager's new id. */
  sId?: string;
  /** The old manager as he was: the window rebuilds his row from it. */
  former?: { name: string; provider: AgentProvider; sessionId?: string };
  /** The new occupant of the god seat. */
  god?: { name: string; provider: AgentProvider; model?: string; command?: string };
  warnings?: ManagerSwapWarning[];
  backupDir?: string;
}

/** The hive calls this needs (HiveManager satisfies it). */
export interface ManagerSwapHive {
  root(): string | null;
  registry(): Registry;
  atomicWriteJson(p: string, data: unknown): void;
  tasks(): unknown;
  patchTasks(patches: ReadonlyArray<{ id: string; patch: Partial<Omit<HiveTask, 'id'>> }>): string[];
  appendLog(event: Record<string, unknown>): void;
  commit(message: string): void;
}

export interface ManagerSwapDeps {
  hive: ManagerSwapHive;
  readConfig(): HarnessConfig;
  writeConfig(patch: Partial<HarnessConfig>): unknown;
  /** Clock and stamp, replaceable in a test. */
  now?: () => number;
}

/** The warnings a manager on this engine comes with. */
export function swapWarnings(provider: AgentProvider, remoteControlOn = false): ManagerSwapWarning[] {
  const out: ManagerSwapWarning[] = [];
  // Phone approvals are lost only when they were on (config.godRemoteControl).
  if (remoteControlOn && provider !== 'claude') out.push('no-remote-control');
  const bridge = bridgeOf(provider);
  if (bridge?.kind === 'proxy' || provider === 'cursor') out.push('no-live-roster');
  if (providerPreset(provider).seedDelivery === 'type-into-tui') out.push('type-into-tui');
  return out;
}

/** Whether this engine may run the manager (the same rule as the engine picker). */
export function engineCanLead(provider: AgentProvider): boolean {
  return orchestratorEngineOptions('').some((o) => o.value === provider && !o.disabled);
}

function readText(p: string): string | null {
  try { return existsSync(p) ? readFileSync(p, 'utf8') : null; } catch { return null; }
}

/** Copy a file when it exists; a missing source removes the target. */
function copyOrRemove(from: string, to: string): void {
  if (existsSync(from)) copyFileSync(from, to);
  else rmSync(to, { force: true });
}

function backupFile(from: string, dir: string, name: string): void {
  if (existsSync(from)) copyFileSync(from, join(dir, name));
}

/** Check the request. An error string means refuse and change nothing. */
function check(reg: Registry, xId: string, req: ManagerSwapRequest): { error: string } | { x: RegistryAgent; provider: AgentProvider } {
  if (reg.godId !== GOD_SEAT || !reg.agents[GOD_SEAT]) return { error: 'the manager seat is not "god"' };
  const x = reg.agents[xId];
  if (!x) return { error: `unknown agent ${xId}` };
  if (xId === GOD_SEAT) return { error: 'already the manager' };
  if (!cloneableIdsOf([{ ...x, id: xId }]).includes(xId)) return { error: `${xId} cannot be the manager` };
  const provider = inferAgentProvider(req.command, x.provider);
  if (!engineCanLead(provider)) return { error: `${providerPreset(provider).label} cannot run the manager` };
  return { x, provider };
}

export function makeManager(deps: ManagerSwapDeps, xId: string, req: ManagerSwapRequest = {}): ManagerSwapResult {
  const root = deps.hive.root();
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  const reg = deps.hive.registry();
  const checked = check(reg, xId, req);
  if ('error' in checked) return { ok: false, error: checked.error };
  const { x, provider } = checked;
  const cfg = deps.readConfig();
  const warnings = swapWarnings(provider, cfg.godRemoteControl === true);
  if (req.dryRun) return { ok: true, warnings };

  const now = deps.now?.() ?? Date.now();
  const god = reg.agents[GOD_SEAT];
  const formerProvider: AgentProvider = god.provider ?? cfg.godProvider ?? 'claude';
  const agentsDir = join(root, 'agents');
  const godDir = join(agentsDir, GOD_SEAT);
  const xDir = join(agentsDir, xId);

  // 1) Back up what this changes. Config: only the manager's fields (the full
  //    file can hold keys, and the hive is a git repo).
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const backupDir = join(root, '.manager-swap', stamp);
  mkdirSync(backupDir, { recursive: true });
  backupFile(join(root, 'registry.json'), backupDir, 'registry.json');
  backupFile(join(root, 'tasks.json'), backupDir, 'tasks.json');
  backupFile(join(godDir, 'memory.md'), backupDir, 'god-memory.md');
  backupFile(join(godDir, HANDOFF_FILE), backupDir, 'god-handoff.md');
  backupFile(join(xDir, 'memory.md'), backupDir, `${xId}-memory.md`);
  backupFile(join(xDir, HANDOFF_FILE), backupDir, `${xId}-handoff.md`);
  writeFileSync(join(backupDir, 'config-manager.json'),
    JSON.stringify({ godProvider: cfg.godProvider, godModel: cfg.godModel, godCommand: cfg.godCommand }, null, 2), 'utf8');

  // 2) The old manager's new seat: his memory and handoff only (the rest of
  //    the folder is made per spawn and per id).
  const sId = namedAgentId(god.name, now.toString(36));
  const sDir = join(agentsDir, sId);
  mkdirSync(join(sDir, 'inbox', '.done'), { recursive: true });
  mkdirSync(join(sDir, 'outbox', '.sent'), { recursive: true });
  if (existsSync(join(godDir, 'memory.md'))) copyFileSync(join(godDir, 'memory.md'), join(sDir, 'memory.md'));
  const oldHandoff = readText(join(godDir, HANDOFF_FILE)) ?? '';
  const day = new Date(now).toISOString().slice(0, 10);
  writeFileSync(join(sDir, HANDOFF_FILE), `${oldHandoff}${oldHandoff && !oldHandoff.endsWith('\n') ? '\n' : ''}
## Manager swap (${day})
You were the manager until ${day}. ${x.name} is the manager now (address "god").
You are now an engineer (${FORMER_MANAGER_ROLE}). Take work from the manager; never write board.md or spawn-requests.
`, 'utf8');

  // 3) The god seat: X's name and engine, a fresh session, X's memory.
  const seat: RegistryAgent = {
    ...god,
    name: x.name,
    provider,
    capabilities: x.capabilities ?? god.capabilities ?? [],
    isGod: true,
    quickExits: 0,
    restoreHold: undefined,
    lastSeen: now
  };
  delete seat.sessionId;
  delete seat.sessionHistory;
  delete seat.refusedSessions;
  copyOrRemove(join(xDir, 'memory.md'), join(godDir, 'memory.md'));
  copyOrRemove(join(xDir, HANDOFF_FILE), join(godDir, HANDOFF_FILE));

  const former: RegistryAgent = {
    id: sId,
    name: god.name,
    provider: formerProvider,
    role: FORMER_MANAGER_ROLE,
    capabilities: god.capabilities ?? [],
    cwd: god.cwd,
    isGod: false,
    status: 'idle',
    stopped: true,
    lastSeen: now,
    ...(god.sessionId ? { sessionId: god.sessionId } : {}),
    ...(god.sessionHistory?.length ? { sessionHistory: god.sessionHistory } : {})
  };

  // One manager only; X is archived (its row on the floor goes too).
  for (const k of Object.keys(reg.agents)) {
    if (k !== GOD_SEAT && reg.agents[k].isGod) reg.agents[k] = { ...reg.agents[k], isGod: false };
  }
  reg.agents[GOD_SEAT] = seat;
  reg.agents[sId] = former;
  reg.agents[xId] = { ...reg.agents[xId], archived: true, lastSeen: now };
  reg.godId = GOD_SEAT;
  deps.hive.atomicWriteJson(join(root, 'registry.json'), reg);

  deps.writeConfig({ godProvider: provider, godModel: req.model, godCommand: (req.command ?? '').trim() });

  // 4) X's mail and open cards follow it to the seat. Done cards keep who did the work.
  const moved = moveInbox(join(xDir, 'inbox'), join(godDir, 'inbox'));
  const ledger = deps.hive.tasks() as { tasks?: HiveTask[] } | null;
  const open = (Array.isArray(ledger?.tasks) ? ledger!.tasks : []).filter((t) => t.assignee === xId && t.status !== 'done');
  const reassigned = open.length ? deps.hive.patchTasks(open.map((t) => ({ id: t.id, patch: { assignee: GOD_SEAT } }))) : [];

  // 5) Log and commit.
  deps.hive.appendLog({ kind: 'archive', agentId: xId, archived: true });
  deps.hive.appendLog({
    kind: 'manager_swap', fromName: god.name, toId: xId, toName: x.name, provider,
    oldManagerNewId: sId, movedMail: moved, reassigned: reassigned.length, backup: backupDir
  });
  deps.hive.commit(`Manager swap: ${xId} -> god seat; ${god.name} -> ${sId}`);

  return {
    ok: true,
    sId,
    former: { name: god.name, provider: formerProvider, ...(god.sessionId ? { sessionId: god.sessionId } : {}) },
    god: { name: x.name, provider, model: req.model, command: req.command },
    warnings,
    backupDir
  };
}

/** Move the message files (not the .done folder) from one inbox to another,
 *  keeping their names. A name already there is left where it was. */
function moveInbox(from: string, to: string): number {
  let n = 0;
  try {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
      const src = join(from, name);
      const dst = join(to, name);
      try {
        if (!statSync(src).isFile() || existsSync(dst)) continue;
        renameSync(src, dst);
        n++;
      } catch { /* one file that will not move stays */ }
    }
  } catch { /* no inbox */ }
  return n;
}

