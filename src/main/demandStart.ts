/**
 * A demand start: what main/index.ts agentDemand `start` runs when mail wakes a sleeping agent (the spawn options from
 * its registry row and its roster card), and the gate main/agentStart.ts wakeDemand asks before an automatic wake.
 *
 * Mail now starts employees who never started here (rosterEnrollMeta, localDemand.ts). Their card may come from
 * another computer, with a folder that does not exist here, and the demand beat asks for a wake every few seconds
 * while their mail waits. So an automatic wake of one who never started here is skipped while their folder is
 * missing (the mail stays, logged once), and after a failed automatic start the same agent is not tried again for
 * DEMAND_START_BACKOFF_MS. A person's own start (a click, typing) does not go through the gate.
 * No electron import (test/demand-start.test.cjs).
 */
import { statSync } from 'node:fs';
import type { AgentSpawnOptions } from '../core/spawnAgent';
import { inferAgentProvider, type AgentProvider } from '../shared/agentProvider';
import { joinCommandLine, tokenizeCommand } from '../shared/commandLine';
import { commandWithModel } from '../shared/liveModel';
import { localDemandAllowed } from '../shared/localDemand';
import { expandTilde } from './fs';
import type { RegistryAgent } from './hive/types';
import { buildWorkerLaunch } from './workerLaunch';

/** After a failed automatic start, the same agent is not started automatically again for this long. */
export const DEMAND_START_BACKOFF_MS = 10 * 60_000;

/** What a demand start reads of an agent's roster card (roster.json, the renderer's store.ts `Agent`). */
export interface DemandCard {
  command?: string;
  cwd?: string;
  worktreePath?: string;
  model?: string;
  ptyId?: string;
  neverStarted?: boolean;
}
type RosterLists = { agents: unknown[]; restorable: unknown[] } | null;

/** The agent's card on the floor or the restorable list, or undefined. */
export function demandCardOf(roster: RosterLists | undefined, id: string): DemandCard | undefined {
  return [...(roster?.agents ?? []), ...(roster?.restorable ?? [])]
    .find((r) => !!r && typeof r === 'object' && (r as { id?: unknown }).id === id) as DemandCard | undefined;
}

function isDir(p: string): boolean {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

/** The folder a demand start runs in: the card's worktree when it exists, else the card's folder, else the row's. */
export function demandCwd(row: Pick<RegistryAgent, 'cwd'>, card: DemandCard | undefined, exists: (p: string) => boolean = isDir): string {
  return card?.worktreePath && exists(card.worktreePath) ? card.worktreePath : card?.cwd ?? row.cwd;
}

/** Never started here: a card an old sync brought (`neverStarted`), or a row no start has written (every start sets
 *  `cwdValid`; a row written by enrollSleeping has none). */
export function neverStartedHere(row: Pick<RegistryAgent, 'cwdValid'>, card: DemandCard | undefined): boolean {
  return card?.neverStarted === true || row.cwdValid === undefined;
}

export interface DemandStartConfig { defaultCommand?: string; autoMode?: boolean; godCommand?: string; godModel?: string }

export interface DemandStartPlan {
  opts: AgentSpawnOptions;
  provider: AgentProvider;
  /** The command line the started card records. */
  recipeCommand: string;
  row: RegistryAgent;
}

/**
 * The spawn a demand start of `id` runs: this run's own saved start when there is one (resumed), else one built from
 * its card's command and model (else the floor's default for its engine) in its card's folder. The provider is the
 * card's command with the registry row's provider as the explicit one. Throws when mail may not start it
 * (localDemandAllowed) or there is nothing to start.
 */
export function demandStartPlan(id: string, i: {
  reg: { godId?: string | null; agents: Record<string, RegistryAgent> };
  roster: RosterLists;
  saved?: AgentSpawnOptions;
  config: DemandStartConfig;
  exists?: (p: string) => boolean;
}): DemandStartPlan {
  const a = i.reg.agents[id];
  if (!localDemandAllowed(id, a, i.roster, i.reg.godId ?? null)) throw new Error(`${id} is not on the current team`);
  const card = demandCardOf(i.roster, id);
  const provider = inferAgentProvider(card?.command, a.provider);
  const fallback = buildWorkerLaunch({ requestProvider: provider, defaultCommand: i.config.defaultCommand, autoMode: !!i.config.autoMode });
  const command = commandWithModel(
    card?.command ?? (a.isGod ? i.config.godCommand : undefined) ?? fallback.command,
    card?.model ?? (a.isGod ? i.config.godModel : undefined),
    provider
  );
  const [bin, ...args] = tokenizeCommand(command ?? '');
  if (!i.saved && !bin) throw new Error(`${id}: no saved start command`);
  const opts: AgentSpawnOptions = i.saved ? { ...i.saved, resume: true, isolate: false } : {
    id: card?.ptyId ?? `pty-${id}`, cwd: demandCwd(a, card, i.exists ?? isDir),
    command: bin, args, provider, hive: a, cols: 120, rows: 32, resume: true, isolate: false
  };
  const recipeCommand = i.saved ? joinCommandLine([i.saved.command, ...(i.saved.args ?? [])]) : command;
  return { opts, provider, recipeCommand, row: a };
}

/** The gate before an automatic wake (main/agentStart.ts wakeDemand). */
export class DemandWakeGate {
  private failedAt = new Map<string, number>();
  /** The missing folder last logged per agent: logged once, again only when it changes. */
  private missing = new Map<string, string>();
  private now: () => number;
  private backoffMs: number;
  private isDir: (p: string) => boolean;

  constructor(private d: {
    log: (e: Record<string, unknown>) => void;
    now?: () => number;
    backoffMs?: number;
    isDir?: (p: string) => boolean;
  }) {
    this.now = d.now ?? Date.now;
    this.backoffMs = d.backoffMs ?? DEMAND_START_BACKOFF_MS;
    this.isDir = d.isDir ?? isDir;
  }

  /** May an automatic wake start `id` now? Not within the back-off after a failed start, and not one who never
   *  started here while their folder is missing. */
  mayWake(id: string, row: RegistryAgent | undefined, card: DemandCard | undefined): boolean {
    const failed = this.failedAt.get(id);
    if (failed !== undefined) {
      if (this.now() - failed < this.backoffMs) return false;
      this.failedAt.delete(id);
    }
    if (row && neverStartedHere(row, card)) {
      const cwd = demandCwd(row, card, this.isDir);
      const where = cwd ? expandTilde(cwd) : '';
      if (!where || !this.isDir(where)) {
        if (this.missing.get(id) !== cwd) {
          this.missing.set(id, cwd);
          this.d.log({ kind: 'demand-start-skipped', agentId: id, why: 'cwd-missing', cwd });
        }
        return false;
      }
      this.missing.delete(id);
    }
    return true;
  }

  /** An automatic start of `id` failed: not again until the back-off has passed. */
  failed(id: string, error: string): void {
    this.failedAt.set(id, this.now());
    this.d.log({ kind: 'demand-start-failed', agentId: id, error, retryInMs: this.backoffMs });
  }

  /** `id` started (or was running): no back-off. */
  started(id: string): void {
    this.failedAt.delete(id);
    this.missing.delete(id);
  }
}
