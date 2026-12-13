/** Temp workers and spawn requests: the request queue, processing a request, the worker tick and preserved-worktree GC (split out of main/index.ts). */
import { app } from 'electron';
import { rmSync, existsSync, readFileSync, readdirSync, statSync, unlinkSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve, sep, basename, dirname, isAbsolute } from 'node:path';
import type { AgentSpawnOptions } from '../core/spawnAgent';
import { isSafeCommandName } from './shellEnv';
import { readConfig } from './config';
import { expandTilde } from './fs';
import { getBranch, isRepo, removeWorktree, worktreeIsGcSafe } from './git';
import { unlinkWorktreeDeps } from './worktreeDeps';
import type { AgentMeta } from './hive';
import { queueInboundTemp } from './inboundTemp';
import { memoryContextBlock, writeMemoryIndex } from './memoryIndex';
import { cloneableIdsOf } from '../shared/responder';
import { buildWorkerLaunch, cloneBrief, cloneEngine, savedCardOf } from './workerLaunch';
import { INBOUND_TEMP_WAIT_MS, resolveMaxTempsPerAgent } from '../shared/responder';
import { savingsMaxTempsPerAgent, savingsMaxWorkers, savingsTempFallbackModel } from '../shared/savingsMode';
import type { InboundSource } from './inboundTemp';
import { isLive } from '../shared/agentLive';
import { effortFromArgs, modelFromArgs, spawnedCard } from '../shared/spawnedCard';
import { TEMP_ID_PREFIX } from '../shared/tempAgent';
import type { AgentProvider } from '../shared/agentProvider';
import { defaultHiveProjectFolder, inHiveProjects, makeHiveProjectFolder } from '../core/hiveProjects';
import { teardownPty, informTempAsker, removeWorkerScratch, noteCloneSource } from './workerTeardown';
import { liveWebContents } from './windows';
import { spawnAgentCore } from './agentStart';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type SpawnRequestsDeps = Pick<MainContext, 'brokerGrants' | 'hive' | 'inboundTemps' | 'knowledge' | 'launchEnvReady' | 'liveWorkers' | 'memory' | 'ORCHESTRATOR_ASKER' | 'plainCloneFolders' | 'preservedWorktrees' | 'ptyManager' | 'roster' | 'usageProvider' | 'worktreePaths'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let mainDeps!: SpawnRequestsDeps;
export function initSpawnRequests(main: SpawnRequestsDeps): void {
  mainDeps = main;
}

/** The folder a plain temp opens: the newest agent's, else the workspace. A
 *  temp needs a real folder; a git repo also gets a worktree. */
function resolveTempCwd(): string {
  const cfg = readConfig();
  try {
    // The registry is keyed by id in registration order, so the last entry is
    // the newest hire.
    const agents = Object.values(mainDeps.hive.registry().agents);
    for (let i = agents.length - 1; i >= 0; i -= 1) {
      const a = agents[i];
      if (a.isGod || !isLive(a) || !a.cwd || !existsSync(a.cwd)) continue;
      return a.cwd;
    }
  } catch { /* no registry yet */ }
  return cfg.harnessHome && existsSync(cfg.harnessHome) ? cfg.harnessHome : app.getPath('home');
}
// ─── A temp as the receiver (0.5.6) ──────────────────────────────────────────
// A receiver setting may be `temp` or `temp:<agent id>` (@shared/responder).
// A scheduled mission resolves it and, for a temp, queues a spawn request in
// place of mailing an agent (inboundTemp.ts). The watcher below runs the
// request like any other.

/** The agents a temp may be cloned from, read from the registry at the moment
 *  a message lands (@shared/responder cloneableIdsOf): registered, not
 *  archived, not the orchestrator, not the assistant, not a temp. The agent
 *  need not be running. The orchestrator is also left out by its id, for a
 *  registry record that names it only there. */
export function cloneableAgentIds(): string[] {
  try {
    const reg = mainDeps.hive.registry();
    return cloneableIdsOf(Object.values(reg.agents)).filter((id) => id !== reg.godId);
  } catch { return []; }
}
/** The folder an inbound temp opens: the source agent's for a clone, so its
 *  worktree is cut from that agent's branch; else the folder a plain temp
 *  opens. A clone whose folder is gone opens that one too. */
function inboundTempCwd(cloneOf?: string): string {
  if (cloneOf) {
    try {
      const cwd = mainDeps.hive.registry().agents[cloneOf]?.cwd;
      if (cwd && existsSync(cwd)) return cwd;
    } catch { /* no registry yet */ }
  }
  return resolveTempCwd();
}
/** Queue a temp for one scheduled mission. Throws when it cannot; the caller
 *  then sends the message to the orchestrator. */
export function queueTempFor(args: Parameters<typeof queueInboundTemp>[0]): ReturnType<typeof queueInboundTemp> {
  return queueInboundTemp(args, { spawnRequestsDir, tempCwd: inboundTempCwd });
}
// ─── god-triggered ephemeral workers ────────────────────────────────────────
// god drops a spawn-request JSON into HIVE_ROOT/spawn-requests/; MAIN polls that
// queue (same cadence + atomic-rename archival as the hive router — reliability
// over latency, no fs.watch/dedup needed), spins up a FRESH ISOLATED worker via
// the shared spawnAgentCore, dispatches the objective through the standard inbox
// path, then watches each worker for a terminal `act:"done"` (success → release)
// or excessive idleness (reap). All teardown flows through teardownPty, where a
// temp's worktree goes by default: what it left is committed to its branch first
// and the folder is kept only when that fails (0.5.6). Every terminal failure
// informs whoever asked.
//
// 0.5.6: any lasting agent may start a temp too, from its own folder
// HIVE_ROOT/agents/<agent id>/spawn-requests/. Who asked is the folder a request
// was in, never a field in the file, and every report about that temp goes to
// whoever asked. A temp's folder is never read: a temp cannot start a temp.

/** A spawn-request god drops into HIVE_ROOT/spawn-requests/<id>.json. god authors
 *  these directly; `objective` and `cwd` are the only required fields. */
export interface SpawnRequest {
  id?: string;
  /** What kind of request. 'inbound' requests (written by main for a
   *  scheduled mission whose receiver is a temp, 0.5.6) run even while
   *  `orchestratorMaySpawn` is off: the person chose a temp as the receiver,
   *  and that is the consent for the spend. Absent means Michael wrote it.
   *  Read only from the orchestrator's own queue: a request in an agent's
   *  folder is 'agent' whatever its file says. */
  origin?: 'god' | 'inbound' | 'agent';
  /** The lasting agent to clone (0.5.6): its folder, engine, name and look. An
   *  id that cannot be cloned reads as a plain temp. */
  cloneOf?: string;
  /** The inbound channel a message came through (0.5.6). */
  source?: InboundSource;
  /** What the orchestrator is sent when an inbound message waits
   *  INBOUND_TEMP_WAIT_MS with no free temp slot (0.5.6). */
  fallback?: { subject: string; body: string };
  /** The card the channel made for this message, handed to the orchestrator
   *  with the fallback (0.5.6). */
  taskId?: string;
  objective?: string;
  command?: string;                                   // engine CLI; default = config.defaultCommand
  provider?: AgentProvider;                           // optional explicit provider
  model?: string;                                     // optional --model override (Claude)
  cwd?: string;                                        // repo the worker (and its worktree) runs in
  name?: string;                                       // display name
  isolate?: boolean;                                   // default true (fresh worktree)
  tokenCap?: number;                                   // optional per-worker token cap (advisory P1)
  // Appearance on the office floor. Both optional and both validated renderer-side
  // against the real cast and accent lists, so a bad value degrades to the default
  // rather than breaking the card.
  //
  // Naming a worker after a cast member ALREADY gets you their avatar: the floor
  // card infers it from the name. These two exist for the case that inference
  // cannot express, an agent called something else that should still look like a
  // particular character, and picking the accent instead of taking the one hashed
  // from the worker id.
  character?: string;
  accent?: string;
}
/** Polling cadence — matches the hive router. */
const WORKER_TICK_MS = 1500;
let workerWatchTimer: ReturnType<typeof setInterval> | null = null;
/** Re-entrancy guard so a slow tick (await spawn / git checks) never overlaps. */
let workerTickRunning = false;
/** HIVE_ROOT/spawn-requests — the queue dir god drops requests into. */
function spawnRequestsDir(): string | null {
  const root = mainDeps.hive.root();
  return root ? join(root, 'spawn-requests') : null;
}
/** One queue of spawn requests, and who its requests are from (0.5.6). */
interface TempQueue { dir: string; from: string }
/** The queues the watcher reads, in order: the orchestrator's, then the own
 *  folder of each agent that may start a temp (registered, not archived, not
 *  the orchestrator or its assistant, not a temp: the agents a temp may be
 *  cloned from). `withAgents` false lists the orchestrator's alone. */
function tempQueues(withAgents: boolean): TempQueue[] {
  const root = mainDeps.hive.root();
  const own = spawnRequestsDir();
  if (!root || !own) return [];
  const queues: TempQueue[] = [{ dir: own, from: mainDeps.ORCHESTRATOR_ASKER }];
  if (!withAgents) return queues;
  for (const id of cloneableIdsOf(Object.values(mainDeps.hive.registry().agents))) {
    queues.push({ dir: join(root, 'agents', id, 'spawn-requests'), from: id });
  }
  return queues;
}
/** Is a request id already filed, under `.done` or `.failed`, in any queue?
 *  Every registered agent's folder is looked at, an archived one's too: the
 *  temp it started still owns the id. */
function tempIdFiled(reqId: string): boolean {
  const root = mainDeps.hive.root();
  const own = spawnRequestsDir();
  if (!root || !own) return false;
  const file = `${reqId}.json`;
  const dirs = [own, ...Object.keys(mainDeps.hive.registry().agents).map((id) => join(root, 'agents', id, 'spawn-requests'))];
  return dirs.some((dir) => existsSync(join(dir, '.done', file)) || existsSync(join(dir, '.failed', file)));
}
/** How many temps an asker has running now. */
function tempsStartedBy(from: string): number {
  let n = 0;
  for (const rec of mainDeps.liveWorkers.values()) if (rec.from === from) n += 1;
  return n;
}
/** Move a processed request out of the queue so it's never reprocessed. Filed
 *  under the folder it was in: the orchestrator's queue or an agent's own.
 *  `as` is `<request id>.json` once the id is known, so tempIdFiled finds a used
 *  id by name even when the file was called something else. */
function archiveRequest(filePath: string, sub: '.done' | '.failed', as = basename(filePath)): void {
  try {
    const dir = join(dirname(filePath), sub);
    mkdirSync(dir, { recursive: true });
    renameSync(filePath, join(dir, as));
  } catch (e) {
    // Last resort: delete it so a poison file can't loop forever.
    try { unlinkSync(filePath); } catch { /* noop */ }
    console.error('[worker] archiveRequest failed:', e);
  }
}
/** Did this worker post a terminal `act:"done"` yet? Scans its own outbox AND
 *  outbox/.sent (the router archives delivered mail there ~every 1.5s), so the
 *  signal is caught whether or not it's been routed out yet. Returns the newest
 *  done's body and timestamp, or null. The timestamp is the cut off for settling
 *  its inbox (#472): mail that arrived after it is still pending.
 *
 *  Stale-done guard: agent dirs persist after teardown, so REUSING a reqId would
 *  leave a PRIOR worker's `done` sitting in this same dir. Without a guard that
 *  stale signal would release the new worker on its very first tick — before it
 *  does anything or replies — causing a silent hang. So we only count a
 *  `done` authored AFTER this worker spawned: by its `created_at` (the message's
 *  own timestamp), falling back to the file's mtime when `created_at` is missing
 *  or unparseable. When neither yields a usable timestamp we DON'T count it
 *  (fail toward keeping the worker alive — the idle reaper is the backstop). */
export function workerSignaledDone(workerId: string, spawnedAt: number): { body: string; at: number } | null {
  const root = mainDeps.hive.root();
  if (!root) return null;
  const base = join(root, 'agents', workerId, 'outbox');
  let found: { body: string; at: number } | null = null;
  for (const dir of [base, join(base, '.sent')]) {
    if (!existsSync(dir)) continue;
    let files: string[];
    try { files = readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const fp = join(dir, f);
      try {
        const msg = JSON.parse(readFileSync(fp, 'utf8')) as { act?: string; created_at?: string; body?: unknown; subject?: unknown };
        if (msg.act !== 'done') continue;
        let ts = Date.parse(msg.created_at ?? '');
        if (!Number.isFinite(ts)) {
          try { ts = statSync(fp).mtimeMs; } catch { ts = NaN; }
        }
        // The body is the temp's own summary.
        if (Number.isFinite(ts) && ts > spawnedAt && (found === null || ts > found.at)) {
          const body = typeof msg.body === 'string' && msg.body.trim() ? msg.body : typeof msg.subject === 'string' ? msg.subject : '';
          found = { body, at: ts };
        }
      } catch { /* skip unreadable/partial */ }
    }
  }
  return found;
}
/** `origin` of a spawn request file in the orchestrator's own queue, read without
 *  processing it: 'inbound' for one main wrote for a scheduled mission, else
 *  undefined. Only consulted while Michael's own spawning is
 *  switched off, to let those through. Never asked of an agent's folder, where
 *  the field means nothing: who asked is the folder (0.5.6). */
function spawnRequestOrigin(filePath: string): 'inbound' | undefined {
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as SpawnRequest;
    return raw.origin === 'inbound' ? raw.origin : undefined;
  } catch { return undefined; }
}
/** The request id: the file's own `id`, else its name, folded to the characters
 *  an id may hold. The temp's id is `worker-` plus this. */
function spawnRequestId(raw: SpawnRequest, filePath: string): string {
  return (typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : basename(filePath).replace(/\.json$/i, ''))
    .replace(/[^A-Za-z0-9._-]/g, '-');
}
/** The lasting agent a request asks to clone, from the registry, or null. An id
 *  that cannot be cloned (the orchestrator, its assistant, a temp, an archived
 *  or unknown agent) is null, and the request then runs as a plain temp: the
 *  rule the receiver setting follows (shared/responder resolveReceiver). */
function cloneSourceOf(cloneOf: unknown): AgentMeta | null {
  const id = typeof cloneOf === 'string' ? cloneOf.trim() : '';
  if (!id) return null;
  const agents = Object.values(mainDeps.hive.registry().agents);
  return cloneableIdsOf(agents).includes(id) ? agents.find((a) => a.id === id) ?? null : null;
}
/** The channels an inbound request may name as its `source`. */
const INBOUND_SOURCES: readonly InboundSource[] = ['mission'];
/** 0.5.6: an inbound message that found no free temp. An 'inbound'
 *  request still waiting INBOUND_TEMP_WAIT_MS after it was written, with the
 *  floor at its limit, goes to the orchestrator instead: its `fallback` is sent
 *  as a request and the file is filed
 *  under .failed. A request with no `fallback` keeps waiting. Called only for
 *  the orchestrator's queue, and only while the floor is full. */
function sendWaitingInboundToOrchestrator(filePath: string): void {
  let raw: SpawnRequest;
  try {
    if (Date.now() - statSync(filePath).mtimeMs < INBOUND_TEMP_WAIT_MS) return;
    raw = JSON.parse(readFileSync(filePath, 'utf8')) as SpawnRequest;
    if (!raw || typeof raw !== 'object') return;
  } catch { return; } // unreadable: processSpawnRequest rejects it once a slot frees
  const reqId = spawnRequestId(raw, filePath);
  const reason = `no free temp slot in ${Math.round(INBOUND_TEMP_WAIT_MS / 60_000)} minutes; sent to the orchestrator`;
  // Not sent, so not filed: it waits and the next tick tries again.
  if (!sendInboundFallback(raw, reason)) return;
  archiveRequest(filePath, '.failed', `${reqId}.json`);
  console.warn(`[worker] ${basename(filePath)}: ${reason}`);
}
/** Whether a request carries a message the orchestrator can be handed: the two
 *  checks sendInboundFallback makes before it sends. Where this is true, a
 *  false from that function means the send itself failed. */
function hasInboundFallback(raw: SpawnRequest): boolean {
  if (raw.origin !== 'inbound') return false;
  const fb = raw.fallback;
  return !!fb && typeof fb.subject === 'string' && typeof fb.body === 'string' && !!(fb.subject.trim() || fb.body.trim());
}
/** Hand an inbound message to the orchestrator in place of the temp it was
 *  meant for: no slot freed in time, or the temp could not start. An inbound
 *  channel must never lose a message. False when the request is not an inbound
 *  one, carries no `fallback`, or the send failed. */
export function sendInboundFallback(raw: SpawnRequest, reason: string): boolean {
  if (raw.origin !== 'inbound') return false;
  const fb = raw.fallback;
  if (!fb || typeof fb.subject !== 'string' || typeof fb.body !== 'string' || !(fb.subject.trim() || fb.body.trim())) return false;
  // The sender is the channel when the file names a known one, never a free
  // string from the file: that would let a request speak as any agent.
  const sender = raw.source && INBOUND_SOURCES.includes(raw.source) ? raw.source : 'temps';
  try {
    mainDeps.hive.send({
      to: 'god', act: 'request', subject: fb.subject,
      body: `${fb.body}\n\n[TEMP] This was meant for a temp: ${reason}.`
    }, sender);
  } catch (e) {
    console.error('[worker] inbound fallback send failed:', e);
    return false;
  }
  // A card made for the temp is the orchestrator's now.
  if (typeof raw.taskId === 'string' && raw.taskId.trim()) {
    try { mainDeps.hive.patchTask(raw.taskId.trim(), { assignee: 'god' }); } catch { /* card only */ }
  }
  return true;
}
/** Spin up one ephemeral worker from a spawn-request. Terminal failures (bad
 *  request, missing CLI, spawn error) archive to .failed and inform whoever
 *  asked. On success the worker is
 *  registered (for done-scan / reaping / safe teardown) and dispatched its
 *  objective via the standard inbox path.
 *
 *  `from` is who asked (0.5.6), given by the watcher from the folder the file
 *  was in and never read from the file: every report about this request and
 *  the temp it starts goes there, and the temp sends its `done` there. */
async function processSpawnRequest(filePath: string, from: string): Promise<void> {
  await mainDeps.launchEnvReady();
  let raw: SpawnRequest;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8')) as SpawnRequest;
    // `null` and a bare string parse too. Read as a request they would throw on
    // every tick, and with agents' folders in the queue one such file would
    // stop the watcher for the whole floor.
    if (!raw || typeof raw !== 'object') throw new Error('not a JSON object');
  } catch (e) {
    console.error('[worker] unparseable spawn-request:', filePath, e);
    informTempAsker(from, '[worker spawn rejected] unparseable request', `Could not parse spawn-request ${basename(filePath)} — ${String(e)}`);
    archiveRequest(filePath, '.failed');
    return;
  }
  const reqId = spawnRequestId(raw, filePath);
  const workerId = `${TEMP_ID_PREFIX}${reqId}`;
  const fail = (reason: string): void => {
    // One line in log.jsonl, so a temp that never started can be found later.
    try { mainDeps.hive.appendLog({ kind: 'temp-failed', id: workerId, from, reason }); } catch { /* log only */ }
    // 0.5.6: an inbound message whose temp cannot start goes to the orchestrator
    // with the reason, so it is never lost. Only main's own requests carry a
    // fallback, and those are read from the orchestrator's queue alone.
    const handed = from === mainDeps.ORCHESTRATOR_ASKER && sendInboundFallback(raw, `the temp could not start (${reason})`);
    // The message was there to hand on and the send failed. Not sent, so not
    // filed, as on the two minute road: it waits and the next tick tries again.
    if (!handed && from === mainDeps.ORCHESTRATOR_ASKER && hasInboundFallback(raw)) return;
    if (!handed) informTempAsker(from, `[worker spawn rejected] ${reason}`, `Spawn-request ${basename(filePath)} rejected: ${reason}.`);
    archiveRequest(filePath, '.failed', `${reqId}.json`);
  };

  const objective = typeof raw.objective === 'string' ? raw.objective.trim() : '';
  if (!objective) { fail('missing "objective"'); return; }

  // One id, one temp, across every queue (0.5.6): the id names the temp's
  // folder, its branch and its mailbox, so an id that is live or was filed
  // before is refused rather than started on top of what the first one left.
  // Not through fail(): the card under this id belongs to the temp that has it.
  if (mainDeps.liveWorkers.has(workerId) || tempIdFiled(reqId)) {
    informTempAsker(
      from,
      '[worker spawn rejected] id already used',
      `Spawn-request ${basename(filePath)} rejected: id already used. An id names one temp for good: ${workerId} is running, or a request under this id is filed in .done or .failed. Write the request again under a new id.`
    );
    archiveRequest(filePath, '.failed', `${reqId}.json`);
    return;
  }

  // 0.5.6: a clone of a lasting agent. It opens that agent's folder as the
  // registry has it, so its worktree is cut from the agent's current branch
  // head and the agent's uncommitted changes are not carried.
  const clone = cloneSourceOf(raw.cloneOf);
  const cloneCard = clone ? savedCardOf(mainDeps.roster.read(), clone.id) : null;
  const cloneCwd = clone?.cwd && existsSync(clone.cwd) ? clone.cwd : '';
  // A clone of an agent whose folder is not a git repository gets no worktree,
  // and still never runs in that folder: it starts in a new empty folder of its
  // own beside the office's worktrees, and may read its source's folder
  // (founder's test, 15 Oct 2026: a clone of an agent in a plain folder refused
  // every message it was meant to answer).
  let cloneFolder = '';
  if (cloneCwd && !(await isRepo(cloneCwd).catch(() => false))) {
    const root = join(readConfig().harnessHome ?? mainDeps.hive.root() ?? cloneCwd, 'worktrees');
    const dir = join(root, workerId.replace(/[^A-Za-z0-9._-]/g, '-'));
    try {
      if (!resolve(dir).startsWith(resolve(root) + sep)) throw new Error('unsafe folder name');
      mkdirSync(dir, { recursive: true });
      cloneFolder = dir;
    } catch (e) {
      fail(`no folder of its own could be made (${e instanceof Error ? e.message : String(e)})`);
      return;
    }
  }

  // Worker request files are hand/LLM-authored, so `~/…` shows up here too — expand
  // before the existence check (Node reads `~` literally).
  let cwd = cloneFolder || cloneCwd || (typeof raw.cwd === 'string' && raw.cwd.trim() ? expandTilde(raw.cwd) : '');
  // A new install has no project folder. A temp may name a folder under <hive>/projects, made here (a git
  // repository of its own) when it is not, and one that names none on a computer with no project folder works in
  // <hive>/projects/<its id>.
  const hiveRootNow = mainDeps.hive.root();
  try {
    if (cwd && hiveRootNow && inHiveProjects(hiveRootNow, cwd)) makeHiveProjectFolder(hiveRootNow, cwd);
    else if (!cwd && hiveRootNow && !(readConfig().registeredRepos ?? []).length) cwd = defaultHiveProjectFolder(hiveRootNow, workerId);
  } catch (e) {
    fail(`its project folder could not be made (${e instanceof Error ? e.message : String(e)})`);
    return;
  }
  if (!cwd || !existsSync(cwd)) { fail(`"cwd" missing or not found (${cwd || 'unset'})`); return; }

  // Request line → executable + argv (auto-mode inheritance, tokenization,
  // model-flag dedupe). Pure and unit-tested — see workerLaunch.ts for why this
  // translation earned a test. A clone starts on its source's own line, provider
  // and model, read from its saved card (the registry has the provider alone),
  // unless the request names an engine itself.
  const cfgSpawn = readConfig();
  const engine = cloneEngine(raw, clone ? { ...cloneCard, provider: cloneCard?.provider ?? clone.provider } : null);
  const provider = engine.provider as AgentProvider | undefined;
  const launch = buildWorkerLaunch({
    requestCommand: engine.command,
    requestProvider: engine.provider,
    requestModel: engine.model,
    // Orchestrator hires multiply spend, so the user may give them their own
    // default (#585). Unset leaves spawnAgentCore's usual precedence alone
    // (defaultModel, then the role default), exactly as before.
    // Super savings (Normal manager mode): an unnamed Claude temp starts on Sonnet.
    fallbackModel: savingsTempFallbackModel(cfgSpawn.subAgentDefaultModel, cfgSpawn.savingsMode, cfgSpawn.managerMode),
    defaultCommand: cfgSpawn.defaultCommand,
    autoMode: !!cfgSpawn.autoMode
  });
  const bin = launch.bin;
  // Validate the executable name on the spawn path. A spawn-request file is
  // untrusted input (authored by the orchestrator, reachable by anything that can
  // write HIVE_ROOT/spawn-requests), so the bin must be a plain command token or
  // an absolute path — never a string a downstream shell `which`/`where` could
  // reinterpret. Rejected here, before any resolution; the resolver guards behind
  // it validate the same thing in depth.
  if (!isSafeCommandName(bin) && !isAbsolute(bin)) {
    fail(`refusing spawn: engine command "${bin}" is not a plain command name or an absolute path`);
    return;
  }
  // Missing-CLI → FAIL FAST. A headless worker has no human to watch an installer,
  // so we never run the cc49e1e install banner here — we reject and tell god.
  if (!mainDeps.ptyManager.isCommandAvailable(bin)) { fail(`engine CLI "${bin}" is not installed`); return; }

  // default true. A clone in its source's folder always gets a worktree of its
  // own: it must never write in the folder the agent is working in.
  const isolate = cloneFolder ? false : !!cloneCwd || raw.isolate !== false;
  // Base branch the worktree will be cut from (for the ahead-of-base safety check).
  let baseBranch = 'main';
  try { const br = await getBranch(cwd); if ('current' in br && br.current) baseBranch = br.current; } catch { /* keep default */ }

  const meta: AgentMeta = {
    id: workerId,
    // A clone is named after its source: `<agent name> (temp)`.
    name: clone ? `${clone.name} (temp)` : typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Temp ${reqId.slice(0, 12)}`,
    provider,
    // "temp" is the word on every screen and in every prompt (0.4.11). The id
    // prefix stays `worker-`: it is a contract with the ledger, the reaper and
    // the screens, and the prompts name it once as an id. A clone
    // stays a temp too: teardown, the reaper and the screens read this.
    role: 'temp',
    // A clone carries its source's capability tags. Unset for a plain temp, so
    // ensureAgent keeps what the id had (nothing).
    ...(clone?.capabilities ? { capabilities: clone.capabilities } : {}),
    cwd
  };
  // The broker grant (URL + a per-worker capability TOKEN, never a secret) is
  // made in spawnAgentCore for every hive agent since 0.5.5, this one included;
  // it is revoked in teardownPty (and below if the spawn fails). It covers every
  // enabled integration for every agent, and the bundled skills are copied into
  // every agent at start, so a clone holds the same of both as its source.
  const spawnOpts: AgentSpawnOptions = {
    id: workerId, cwd, command: bin, cols: 120, rows: 32,
    args: launch.args,
    hive: meta, isolate, provider,
    ...(clone ? { mcpAs: clone.id } : {}),
    // In its source's folder with no worktree of its own it is not started at
    // all: spawnAgentCore refuses before the engine runs, and that comes back
    // below as a failed spawn.
    ...(cloneCwd && !cloneFolder ? { ownWorktreeOnly: true } : {}),
    installNow: true // a god dispatched worker has nobody at the card (I2)
  };

  let res: { ok: boolean; error?: string; worktreePath?: string };
  try {
    res = await spawnAgentCore(spawnOpts, liveWebContents());
  } catch (e) {
    res = { ok: false, error: String(e) };
  }
  if (!res.ok) {
    mainDeps.brokerGrants.release(workerId);
    if (cloneFolder) { try { rmSync(cloneFolder, { recursive: true, force: true }); } catch { /* best effort */ } }
    fail(`spawn failed — ${res.error ?? 'unknown error'}`); return;
  }
  if (cloneFolder) mainDeps.plainCloneFolders.set(workerId, cloneFolder);

  // A god-hired worker is a MAIN-initiated spawn, so the renderer would never
  // card it on its own (same reason as the voice-spawn broadcast): without this
  // the worker is invisible on the floor, never enters the roster, and after a
  // restart nothing offers to restore it. The card rides the normal agent
  // lifecycle from here — teardownPty broadcasts the matching archive. A card
  // RESTORED after an app quit revives through the renderer's normal spawn path
  // and never re-enters liveWorkers: ephemerality is a property of the hiring,
  // not of the card, so a restored worker is a regular agent (no reaping).
  try {
    // spawnAgentCore wrote the resolved provider and the final argv (the
    // request's separate `model`, or the floor default) back onto spawnOpts.
    liveWebContents()?.send('hive:agentSpawned', spawnedCard({
      id: workerId,
      name: meta.name,
      provider: spawnOpts.provider ?? provider,
      cwd: res.worktreePath ?? cwd,
      command: launch.command,
      args: spawnOpts.args,
      role: meta.role,
      worktreePath: res.worktreePath,
      // A clone wears its source's character and accent, from its saved card.
      character: cloneCard?.character ?? (typeof raw.character === 'string' ? raw.character : undefined),
      accent: cloneCard?.accent ?? (typeof raw.accent === 'string' ? raw.accent : undefined)
    }));
  } catch { /* window torn down */ }

  // Register for done-scan / idle-reap / token-cap / safe teardown (pty id == workerId).
  // tokenCap is optional plumbing (default unlimited) — only a positive finite cap is kept.
  const tokenCap = typeof raw.tokenCap === 'number' && Number.isFinite(raw.tokenCap) && raw.tokenCap > 0
    ? raw.tokenCap : undefined;
  mainDeps.liveWorkers.set(workerId, { workerId, reqId, name: meta.name, baseBranch, spawnedAt: Date.now(), tokenCap, request: raw, job: objective, provider: spawnOpts.provider ?? provider, model: modelFromArgs(spawnOpts.args ?? []), effort: effortFromArgs(spawnOpts.args ?? []), from, cloneOf: clone?.id });
  if (from === mainDeps.ORCHESTRATOR_ASKER && raw.origin === 'inbound') mainDeps.inboundTemps.add(workerId);

  // Dispatch the objective via the standard inbox path (zero new transport),
  // with the autonomy preamble. The sender is whoever asked: `god` for the
  // orchestrator's queue, so the worker treats it as a god dispatch per its
  // protocol, else the agent that started it.
  try {
    const prefix = '[TEMP JOB] You are a temp: one job, and no human is watching in the app. Work autonomously; no interactive questions. The job: ';
    // 0.4.11, founder: "temporary agents should be able to fetch context from any
    // agent's memories". The harness writes the memory index now, so the brief
    // points at a file that exists, and the block sits between the policy and the
    // objective. A failure to write the index must not cost the spawn.
    let context = '';
    try {
      const root = mainDeps.hive.root();
      if (root) {
        const indexPath = writeMemoryIndex(root, mainDeps.hive.memoryIndexRows());
        const kg = mainDeps.knowledge.active() && mainDeps.knowledge.env().KG_CLI
          ? `"${mainDeps.hive.nodeCommand()}" "${mainDeps.knowledge.env().KG_CLI}" search "<the request in a few words>"`
          : undefined;
        context = memoryContextBlock(root, indexPath, mainDeps.memory.active(), kg) + '\n\n';
      }
    } catch (e) {
      console.error('[worker] memory index skipped:', e instanceof Error ? e.message : e);
    }
    // 0.5.6: a clone is told whose copy it is before the floor's memory. Built
    // outside the try above, so a memory index that failed does not cost it.
    if (clone) {
      const sourceDir = join(mainDeps.hive.root() ?? '', 'agents', clone.id);
      context = cloneBrief({
        id: clone.id, name: clone.name, role: clone.role,
        agentDir: sourceDir, memoryPath: join(sourceDir, 'memory.md'),
        cwd: cloneCwd && res.worktreePath ? cloneCwd : undefined,
        ...(cloneFolder ? { readOnly: cloneCwd, ownFolder: cloneFolder } : {}),
        palace: mainDeps.memory.active()
      }) + '\n\n' + context;
    }
    // 0.5.6: a temp an agent started reports to that agent, and says so first.
    if (from !== mainDeps.ORCHESTRATOR_ASKER) {
      context = `[REPORT] ${from} started you. Send your "act":"done" message to "${from}", not to god. ${from} merges your branch.\n\n` + context;
    }
    // The catalog path is spelled absolute and joined natively: `$AGENT_DIR` is
    // POSIX only and was dead on a Windows floor.
    const skillFile = join(mainDeps.hive.root() ?? '', 'agents', workerId, '.claude', 'skills', 'capabilities', 'SKILL.md');
    // The done goes to whoever asked (0.5.6), and that one merges the branch.
    const suffix = `\n\n[CAPABILITIES] Read ${skillFile} once (or run /capabilities) before you start: it lists your date skills (/today, /last30Days, /lastQuarter and more) and the integrations you reach through the loopback broker (MD_BROKER_URL is set for you), with how to call each. Resolve any time window with the date skills, never by hand.\n\n[DONE] When finished, send ${from} ONE outbox message with "act":"done" and a short result summary; that releases you (terminal closed, your branch handed to ${from}). Do not push to any remote; ${from} is the only integrator.`;
    mainDeps.hive.send({ to: workerId, conversation: `worker-${reqId}`, act: 'request', subject: meta.name, body: `${prefix}${context}${objective}${suffix}` }, from);
  } catch (e) {
    console.error('[worker] dispatch send failed:', e);
  }

  console.log(`[worker] spawned ${workerId} (cwd=${cwd}, base=${baseBranch}, from=${from}${clone ? `, clone of ${clone.id}` : ''})`);
  archiveRequest(filePath, '.done', `${reqId}.json`);
}
/** Total tokens (input+output+cache) a worker has burned so far, from the usage
 *  provider — 0 when unknown. Mirrors the breaker's `tokensOf`. Used only by the
 *  (default-off) per-worker token cap. */
export function workerTokensUsed(workerId: string): number {
  const s = mainDeps.usageProvider.getAgentUsage(workerId);
  return s ? s.input + s.output + s.cacheRead + s.cacheCreation : 0;
}
/** Throttle for the GC sweep — git checks are cheap but pointless every 1.5s tick. */
const GC_SWEEP_MS = 60_000;
let lastGcSweepAt = 0;
let gcSweepRunning = false;
/** Worktrees removeWorktree refused: logged once and not retried
 *  this run; the folder stays for a person, and the Worktrees screen lists it. */
export const gcRefusedWorktrees = new Set<string>();
/** Reclaim preserved worker worktrees (+ their scratch dirs) whose work is now
 *  integrated, or whose worktree was already removed by hand. Fail-safe: a worktree
 *  is removed ONLY when `worktreeIsGcSafe` proves it clean AND integrated; any doubt
 *  KEEPS it (never discards un-integrated work — god is the sole integrator). Runs
 *  inside the worker tick, throttled to GC_SWEEP_MS, and is a no-op when nothing is
 *  preserved (the common case → zero cost). */
async function gcPreservedWorktrees(): Promise<void> {
  if (gcSweepRunning || mainDeps.preservedWorktrees.size === 0) return;
  gcSweepRunning = true;
  try {
    for (const [key, e] of [...mainDeps.preservedWorktrees]) {
      // A worker id that is live again (reqId reuse) → never GC its worktree or
      // scratch out from under the new run; leave the stale entry for a later sweep.
      if (mainDeps.liveWorkers.has(e.workerId)) continue;
      // (a) Worktree already gone (removed at clean teardown, or god removed it by
      //     hand per the preserve note) → just reclaim the scratch dir + drop tracking.
      if (!existsSync(e.wtPath)) {
        removeWorkerScratch(e.workerId);
        mainDeps.preservedWorktrees.delete(key);
        console.log(`[worker gc] ${e.workerId}: worktree already gone — reclaimed scratch`);
        continue;
      }
      if (gcRefusedWorktrees.has(e.wtPath)) continue;
      // (b) Still on disk → reclaim ONLY when provably integrated + clean.
      const deps = await unlinkWorktreeDeps(e.origCwd, e.wtPath);
      if (!deps.ok) { console.error('[worker gc] dependency unlink failed (keeping):', deps.error); continue; }
      let safe: { gc: boolean; detail: string };
      try { safe = await worktreeIsGcSafe(e.wtPath, e.baseBranch); }
      catch (err) { console.error('[worker gc] gc-safe check threw (keeping):', err); continue; }
      if (!safe.gc) continue; // keep — fail-safe
      const r = await removeWorktree(e.origCwd, e.wtPath);
      if (!r.ok) {
        console.error(`[worker gc] removeWorktree failed (keeping ${e.workerId}):`, r.error);
        if (r.refused) {
          gcRefusedWorktrees.add(e.wtPath);
          mainDeps.hive.appendLog({ kind: 'worktree-removal-refused', path: e.wtPath, error: r.error });
        }
        continue;
      }
      removeWorkerScratch(e.workerId);
      mainDeps.preservedWorktrees.delete(key);
      console.log(`[worker gc] reclaimed ${e.workerId} (${safe.detail})`);
      informTempAsker(
        e.from,
        `[worker worktree reclaimed] ${e.workerId}`,
        `The preserved worktree for ${e.workerId} is now integrated (${safe.detail}), so it and its scratch dir were garbage-collected.\nWorktree: ${e.wtPath}`
      );
    }
  } finally {
    gcSweepRunning = false;
  }
}
/** One controller tick: (1) finish/reap live workers (frees slots), then (2) pull
 *  new requests up to the concurrency cap. Order matters so a freed slot is reused
 *  the same tick. */
async function ephemeralWorkerTick(): Promise<void> {
  if (workerTickRunning) return;
  workerTickRunning = true;
  try {
    const cfg = readConfig();
    // Savings mode (Normal manager mode) caps temps lower; off returns the owner's cap.
    const maxWorkers = savingsMaxWorkers(Math.max(1, cfg.maxConcurrentWorkers ?? 4), cfg.savingsMode, cfg.managerMode);
    const idleTimeoutMs = Math.max(1, cfg.workerIdleTimeoutMinutes ?? 20) * 60_000;
    // Per-worker token cap. 0 = UNLIMITED (the default — wired but never throttles
    // unless a positive cap is set per-request or via defaultWorkerTokenCap).
    const defaultTokenCap = typeof cfg.defaultWorkerTokenCap === 'number' && cfg.defaultWorkerTokenCap > 0
      ? cfg.defaultWorkerTokenCap : 0;

    // (1) Finish or reap. Each release calls teardownPty EXPLICITLY after the
    //     kill, like every other kill site: ptyManager.kill() deletes the session
    //     synchronously, so when node-pty's async onExit later fires it fails the
    //     session-identity guard and the global exit handler (→ teardownPty)
    //     never runs. Relying on onExit here left released workers un-torn-down:
    //     no hive archive, no hive:agentArchived, frozen floor cards, and god
    //     kept mailing dead agents (seen live 2026-08-16 with worker-business/
    //     worker-qa/worker-bizreview). A double teardown is a harmless no-op.
    for (const [workerId, rec] of [...mainDeps.liveWorkers]) {
      if (rec.releasing) continue;
      const done = workerSignaledDone(workerId, rec.spawnedAt);
      if (done !== null) {
        // Success: the worker reported done; just release it.
        rec.releasing = true;
        rec.result = 'done';
        console.log(`[worker] ${workerId} signaled done — releasing`);
        // 0.5.6: a clone's source hears the summary and the branch, in a note.
        // Kept on the record because the branch is only known once teardown has
        // run (finalizeWorkerWorktree sends it); a clone with no folder of its
        // own has no teardown to wait for, so its note goes now.
        rec.summary = done.body;
        if (!mainDeps.worktreePaths.has(workerId)) noteCloneSource(rec, 'It had no folder of its own, so there is no branch.');
        // Its mailbox is finished with too (#472). Workers seldom file their own
        // work order before signaling done, and the id is reused on every
        // re-hire of the same name, so anything left unread here would greet
        // the next incarnation as pending work (seen live: a re-hired worker
        // spent its first turns re-triaging yesterday's orders, and the wake
        // watchdog read them as mail unanswered for 21h). Only the DONE path
        // settles (an idle or token cap reap never signaled completion), and
        // only mail from BEFORE the done signal: a follow-up that crossed the
        // done stays pending. Whoever asked for the temp hears which
        // requests/queries were filed.
        const doneAt = done.at;
        const settled = mainDeps.hive.settleInbox(workerId, doneAt);
        if (settled.moved > 0) console.log(`[worker] ${workerId}: filed ${settled.moved} unread inbox message(s) under inbox/.done`);
        if (settled.kept > 0) console.log(`[worker] ${workerId}: left ${settled.kept} message(s) that arrived after its done signal pending`);
        // The worker's own work order is dispatched in conversation
        // `worker-<reqId>` (processSpawnRequest) and is what it just completed:
        // only OTHER requests/queries count. Subjects are agent-written: keep
        // each on its own line.
        const unanswered = settled.unanswered.filter((m) => m.conversation !== `worker-${rec.reqId}`);
        if (unanswered.length > 0) {
          const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ');
          const lines = unanswered.map((m) => `- ${m.act} ${oneLine(m.id)} from ${oneLine(m.from)}: "${oneLine(m.subject)}"`);
          informTempAsker(
            rec.from,
            `[worker released — mail filed unread] ${workerId}`,
            `Worker ${workerId} signaled done and was released. These messages were still unread in its inbox and were filed under inbox/.done without an answer:\n`
            + lines.join('\n')
            + `\nIf one of them is not the order it just completed, nobody is working on it: resend it to another agent or re-hire the worker.`
          );
        }
        mainDeps.ptyManager.kill(workerId);
        teardownPty(workerId, 'worker');
        continue;
      }
      // Token-cap reap (default-off plumbing). An effective cap > 0 → reap when the
      // worker's cumulative token use exceeds it; its committed work is preserved.
      const tokenCap = (rec.tokenCap && rec.tokenCap > 0) ? rec.tokenCap : defaultTokenCap;
      if (tokenCap > 0) {
        const used = workerTokensUsed(workerId);
        if (used > tokenCap) {
          rec.releasing = true;
          rec.result = 'token-cap';
          console.warn(`[worker] reaping ${workerId} — token cap (${used.toLocaleString()} > ${tokenCap.toLocaleString()})`);
          informTempAsker(
            rec.from,
            `[worker reaped — token cap] ${workerId}`,
            `Worker ${workerId} used ${used.toLocaleString()} tokens (> its cap of ${tokenCap.toLocaleString()}) and was reaped. Any committed work on its branch is preserved for you.`
          );
          mainDeps.ptyManager.kill(workerId);
          teardownPty(workerId, 'worker');
          continue;
        }
      }
      const idleMs = mainDeps.ptyManager.idleFor(workerId);
      if (idleMs === undefined) continue; // PTY already gone; teardownPty cleans up
      if (idleMs > idleTimeoutMs) {
        rec.releasing = true;
        rec.result = 'idle';
        console.warn(`[worker] reaping idle ${workerId} (${Math.round(idleMs / 60000)}min idle)`);
        informTempAsker(
          rec.from,
          `[worker reaped — idle] ${workerId}`,
          `Worker ${workerId} produced no output for ${Math.round(idleMs / 60000)} min (> the ${Math.round(idleTimeoutMs / 60000)} min cap) and never signaled done, so it was reaped. Any committed work on its branch is preserved for you.`
        );
        mainDeps.ptyManager.kill(workerId);
        teardownPty(workerId, 'worker');
      }
    }

    // (2) Process new requests, honoring the concurrency cap (backpressure: leave
    //     the rest in the queue for a later tick).
    //
    //     Gated on config.orchestratorMaySpawn (default ON since 0.5.3; was OFF): letting the
    //     orchestrator spin up agents unprompted is a SPEND decision, so the
    //     operator opts in. The gate sits HERE, on intake, and not on the watcher
    //     itself, because step (1) above owns the lifecycle of workers that are
    //     already running — reaping, teardown, the failure notice — and
    //     turning the toggle off mid-flight must not strand them.
    //
    //     Declining also means declining to CONSUME. A request dropped in while
    //     this is off stays in the queue and runs when it is turned on, rather
    //     than being eaten and failed for a reason god never asked about.
    //
    //     0.5.6: a request main wrote for a scheduled mission (`origin:
    //     'inbound'`) is consumed even while that toggle is off: the person
    //     chose a temp as the receiver. Michael's own requests still wait for
    //     the toggle. And any lasting agent may start a temp from its own folder,
    //     read after the orchestrator's queue. An agent's requests wait in its
    //     folder while the toggle is off, while the floor is at its limit, and
    //     while the agent has `maxTempsPerAgent` temps running (0: agents start
    //     none). The orchestrator is bound by the floor limit alone.
    const maySpawn = readConfig().orchestratorMaySpawn !== false;
    const perAgent = savingsMaxTempsPerAgent(resolveMaxTempsPerAgent(cfg.maxTempsPerAgent), cfg.savingsMode, cfg.managerMode);
    const floorFull = (): boolean => mainDeps.liveWorkers.size >= maxWorkers;
    for (const q of tempQueues(maySpawn && perAgent > 0 && !floorFull())) {
      const own = q.from === mainDeps.ORCHESTRATOR_ASKER;
      if (!own && (floorFull() || tempsStartedBy(q.from) >= perAgent)) continue;
      if (!existsSync(q.dir)) continue;
      let files: string[] = [];
      try { files = readdirSync(q.dir).filter(f => f.endsWith('.json')).sort(); } catch { /* dir vanished */ }
      for (const f of files) {
        const fp = join(q.dir, f);
        if (!own) {
          if (floorFull() || tempsStartedBy(q.from) >= perAgent) break;
        } else if (floorFull()) {
          // The rest waits, but an inbound message does not wait for ever: after
          // INBOUND_TEMP_WAIT_MS the orchestrator takes it instead.
          sendWaitingInboundToOrchestrator(fp);
          continue;
        } else if (!maySpawn && !spawnRequestOrigin(fp)) continue;
        await processSpawnRequest(fp, q.from);
      }
    }

    // (3) GC preserved worktrees whose work has since integrated. Throttled to
    //     GC_SWEEP_MS and a no-op when nothing is preserved (the common case).
    const now = Date.now();
    if (mainDeps.preservedWorktrees.size > 0 && now - lastGcSweepAt >= GC_SWEEP_MS) {
      lastGcSweepAt = now;
      await gcPreservedWorktrees();
    }
  } catch (e) {
    console.error('[worker] tick error:', e);
  } finally {
    workerTickRunning = false;
  }
}
export function startEphemeralWorkerWatcher(): void {
  if (workerWatchTimer || !mainDeps.hive.enabled()) return;
  const dir = spawnRequestsDir();
  if (dir) { try { mkdirSync(dir, { recursive: true }); } catch { /* noop */ } }
  workerWatchTimer = setInterval(() => { void ephemeralWorkerTick(); }, WORKER_TICK_MS);
}
export function stopEphemeralWorkerWatcher(): void {
  if (workerWatchTimer) { clearInterval(workerWatchTimer); workerWatchTimer = null; }
}
