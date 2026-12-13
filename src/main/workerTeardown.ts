/** Ending an agent's terminal: teardown, worker records, worktree finalising and scratch clean-up (split out of main/index.ts). */
import { rmSync, readdirSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { readConfig } from './config';
import { worktreeHasUnintegratedWork, finalizeTempWorktree } from './git';
import { unlinkWorktreeDeps } from './worktreeDeps';
import { appendWorkerHistory, setWorkerHistoryWorktree } from './workerHistory';
import { finalizeAgentWorktree } from './agentWorktree';
import { PERSON_ENDS, RESPAWNING, type TeardownReason } from '../shared/worktreeFate';
import { switchClear, codexSize, askedClear, askedCompact, clearHistory } from './contextRequests';
import { gcRefusedWorktrees, sendInboundFallback, workerSignaledDone, workerTokensUsed } from './spawnRequests';
import { liveWebContents } from './windows';
import { syncKeepAwake } from './missions';
import { noteFailure } from '../core/failureLog';
import type { MainContext, WorkerRec } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type WorkerTeardownDeps = Pick<MainContext, 'agyUsage' | 'breaker' | 'brokerGrants' | 'chatRecorder' | 'codexDaemons' | 'codexUsage' | 'endedAgents' | 'engineUsage' | 'hive' | 'ledgerGate' | 'liveCount' | 'liveWorkers' | 'loginWatcher' | 'ORCHESTRATOR_ASKER' | 'personSteer' | 'plainCloneFolders' | 'preservedWorktrees' | 'ptyOwners' | 'ptyToAgent' | 'telemetry' | 'wakeFiling' | 'workerWake' | 'worktreeBases' | 'worktreeFinalizing' | 'worktreeOrigins' | 'worktreePaths'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let mainDeps!: WorkerTeardownDeps;
export function initWorkerTeardown(main: WorkerTeardownDeps): void {
  mainDeps = main;
}

// NO DEFAULT REASON, ON PURPOSE (shared/worktreeFate.ts has the history). A
// default of "a person ended it" is what let three callers that are not a
// person keep force removing uncommitted work after the fix that was meant to
// stop it. Leaving the reason out is a compile error.
export function teardownPty(id: string, reason: TeardownReason): void {
  mainDeps.loginWatcher.forget(id); mainDeps.ptyOwners.delete(id); // I2 part 2: nothing to read from a dead pty
  // Ephemeral-worker flag, read BEFORE the cleanup below deletes the entry. All
  // worker deaths (done-release, idle/token reap, manual stop, crash) funnel
  // through here, so this is the one place their floor card gets archived
  // (workers card via the hive:agentSpawned broadcast in processSpawnRequest).
  // pty id == worker id == agent id for workers.
  const wasWorker = mainDeps.liveWorkers.has(id);
  // The Temps ledger row (workerHistory.ts), written HERE because this is the
  // one funnel every worker death passes, and written FIRST because step 1
  // below forgets the telemetry counter the token figure comes from. The kill
  // site stamped `result`; no stamp means the PTY ended on its own.
  const workerRec = mainDeps.liveWorkers.get(id);
  if (workerRec) recordWorkerTeardown(workerRec);
  // 0) Revoke this id's broker capability (if any) and remove its .broker file.
  //    Idempotent + harmless for a PTY with no grant; a dead agent's token can
  //    never reach an integration.
  try { mainDeps.brokerGrants.release(id); } catch { /* best-effort */ }
  // 1) Archive the agent — retained + flagged; only live-PTY agents are active.
  const agentId = mainDeps.ptyToAgent.get(id);
  if (agentId) {
    mainDeps.ptyToAgent.delete(id);
    // Only an ending of its own is kept for a reload; any other ending is a person's or a restart.
    if (reason !== 'exit') mainDeps.endedAgents.delete(agentId);
    // Its Codex daemon goes with it, unless the same agent comes
    // straight back (a restart reuses it) or another terminal still runs it.
    if (!RESPAWNING.includes(reason) && ![...mainDeps.ptyToAgent.values()].includes(agentId)) void mainDeps.codexDaemons.stop(agentId);
    // Drop watchdog state so a dead agent can't get nudged or leak its grace.
    try { mainDeps.workerWake.forget(agentId, id); } catch { /* best-effort */ }
    // A wake this terminal never finished a turn on files nothing (0.5.6).
    try { mainDeps.wakeFiling.forget(agentId); } catch { /* best-effort */ }
    // Its open turn gets no Stop now (a temp released after its done mail, a kill, a crash): the chat view closes
    // it here, from the transcript on disk, so it tells its work and stops «typing» (chatRecorder.ts).
    try { mainDeps.chatRecorder.endTurn(agentId); } catch (e) { noteFailure('chat.endTurn', e); }
    // A person's message steered into that turn and not landed goes back to the queue (personSteer.ts).
    try { mainDeps.personSteer.forget(agentId); } catch (e) { noteFailure('chat.personSteer', e); }
    // Its work, its session clock and its open sub agents go with it (0.5.6).
    try { switchClear.forget(agentId); } catch { /* best-effort */ }
    // And what is known of its Codex conversation file's size (0.5.6).
    try { codexSize.forget(agentId); } catch { /* best-effort */ }
    // And a clear the orchestrator asked for that has not gone in (0.5.6).
    try { askedClear.forget(agentId); } catch { /* best-effort */ }
    // And a compact an agent asked for that has not gone in.
    try { askedCompact.forget(agentId); } catch { /* best-effort */ }
    try { clearHistory.forget(agentId); } catch { /* best-effort */ }
    // Drop breaker state so a dead agent can't leak/zombie a tripped level.
    try { mainDeps.breaker.forget(agentId); } catch { /* best-effort */ }
    // A replacement using this id needs a new usage counter, not the dead PTY's.
    try { mainDeps.telemetry.forgetAgent(agentId); } catch { /* best-effort */ }
    mainDeps.engineUsage.delete(agentId);
    try { mainDeps.codexUsage.forget(agentId); } catch { /* best-effort */ }
    try { mainDeps.agyUsage.forget(agentId); } catch { /* best-effort */ }
    // And the live count guard: the next run of this id starts fresh (liveCount.ts).
    try { mainDeps.liveCount.forget(agentId); } catch { /* best-effort */ }
    // Same reason, for the ledger gate: a respawned agent's first sample
    // must be admitted rather than matched against the dead one's last row.
    try { mainDeps.ledgerGate.forget(agentId); } catch { /* best-effort */ }
    // W1 — kill this agent's proxy-bridge sidecar (qwen), if any, so a dead
    // PTY never leaves an orphan loopback listener. No-op for non-proxy agents.
    try { mainDeps.hive.stopProxyBridge(agentId); } catch (e) { console.error('[hive] stopProxyBridge failed:', e); }
    if (mainDeps.hive.enabled()) {
      // 0.5.8 (src/shared/agentLive.ts): only a PERSON archives. Their Stop,
      // Archive or a floor close, and a temp's end, set `archived`, which holds
      // the agent back at the next launch. Anything else (it exited, crashed,
      // the breaker stopped it, a restart or revive on the way) leaves it
      // `stopped`: skipped like an archived agent, and restored at the next
      // launch. The breaker's stop is held back from the automatic restore, so
      // a looping agent is not started again on its own.
      try {
        if (wasWorker || reason === 'worker' || PERSON_ENDS.includes(reason)) {
          mainDeps.hive.setArchived(agentId, true);
          mainDeps.hive.noteEndedOnItsOwn(agentId, null);
        } else if (reason === 'sleep') {
          mainDeps.hive.setSleeping(agentId, true);
        } else {
          mainDeps.hive.setStopped(agentId, true, reason === 'guardrail' ? 'guardrail' : undefined);
        }
      } catch (e) { console.error('[hive] archive or stop failed:', e); }
    }
  }
  // 2) Remove the isolated worktree, if any. Non-blocking; errors are logged.
  const wtPath = mainDeps.worktreePaths.get(id);
  if (wtPath) {
    const origCwd = mainDeps.worktreeOrigins.get(id) ?? wtPath;
    // A restart or a revive respawns under the SAME pty id with isolate off, so
    // nothing would ever track this folder again. Forgetting it here is what
    // made a kept folder unremovable: a person's later Stop found no path. Keep
    // the three entries and the folder stays this agent's.
    const respawning = RESPAWNING.includes(reason);
    if (!respawning) {
      mainDeps.worktreePaths.delete(id);
      mainDeps.worktreeOrigins.delete(id);
    }
    // Ephemeral workers get a SAFETY-GATED teardown: never auto-remove a worktree
    // that holds unintegrated work. This sits INSIDE teardownPty so it covers ALL
    // teardown routes — a worker that finished (controller kill), crashed, or was
    // idle-reaped all land here. Normal agents keep the immediate force-remove.
    const worker = mainDeps.liveWorkers.get(id);
    if (worker) {
      mainDeps.liveWorkers.delete(id);
      void finalizeWorkerWorktree(wtPath, origCwd, worker);
    } else {
      // 0.5.3: a normal agent's tree used to be force removed on EVERY route, a
      // crash included, which deleted whatever it had not committed. Since 0.5.5
      // no route removes a dirty tree: a person's Stop (founder's ruling, 29 Sep
      // 2026), Archive, a crash, the breaker and a floor sweep all ask git, and
      // keep the folder when it holds uncommitted work (shared/worktreeFate.ts,
      // main/agentWorktree.ts).
      const base = mainDeps.worktreeBases.get(id) ?? 'main';
      if (!respawning) mainDeps.worktreeBases.delete(id);
      const finalizing = finalizeAgentWorktree(wtPath, origCwd, base, reason)
        .then((out) => {
          if (out.fate === 'remove-failed') {
            console.error('[worktree] removeWorktree failed:', out.detail);
            if (out.refused) mainDeps.hive.appendLog({ kind: 'worktree-removal-refused', path: wtPath, error: out.detail });
            return;
          }
          if (out.fate !== 'kept' || respawning) return;
          console.warn(`[worktree] KEPT with uncommitted work inside (${reason}): ${wtPath} (${out.detail})`);
          informGod(
            `[agent worktree kept] ${agentId ?? id}`,
            `Agent ${agentId ?? id} ${reason === 'person' ? 'was stopped by a person' : reason === 'archive' ? 'was archived' : reason === 'guardrail' ? 'was stopped by the circuit breaker' : reason === 'sweep' ? 'was closed with the rest of the floor' : 'ended on its own (crashed, was killed from outside, or quit)'} with UNCOMMITTED work in its worktree, so the folder was NOT removed.\n`
            + `Worktree: ${wtPath}\nBranch: ${out.branch ?? '(unknown)'}\nState: ${out.detail}\n`
            + `Restarting the agent brings it back in that folder. To discard it instead: git -C "${origCwd}" worktree remove --force "${wtPath}"`
          );
        })
        .catch(e => console.error('[worktree] finalizeAgentWorktree threw (worktree left in place):', e))
        .finally(() => { if (mainDeps.worktreeFinalizing.get(wtPath) === finalizing) mainDeps.worktreeFinalizing.delete(wtPath); });
      mainDeps.worktreeFinalizing.set(wtPath, finalizing);
    }
  }
  // 0.5.6: a clone's own plain folder (its source's is not a git repository).
  // Empty: removed. Holding files: kept, and the one who should know is told.
  const plainDir = mainDeps.plainCloneFolders.get(id);
  if (plainDir && !RESPAWNING.includes(reason)) {
    mainDeps.plainCloneFolders.delete(id);
    const worker = mainDeps.liveWorkers.get(id);
    let left: string[] = [];
    try { left = readdirSync(plainDir); } catch { /* already gone */ }
    if (!left.length) {
      try { rmSync(plainDir, { recursive: true, force: true }); } catch (e) { console.error('[worker] clone folder not removed:', e); }
      if (worker) noteCloneSource(worker, 'It worked in an empty folder of its own, now removed.');
    } else if (worker) {
      const where = `It worked in a folder of its own, kept because it holds files: ${plainDir}. It is not a git repository; delete the folder when nothing in it is needed.`;
      if (worker.result === 'done') noteCloneSource(worker, where);
      else informTempAsker(worker.from, `[temp folder kept] ${id}`, where);
    }
  }
  // A worker whose isolation failed (non-repo cwd) has no worktree to gate above —
  // still clear its tracking entry so the controller stops watching a dead PTY.
  if (mainDeps.liveWorkers.has(id)) mainDeps.liveWorkers.delete(id);
  // Archive the dead worker's floor card (mirrors killAgent's voice-kill path;
  // the renderer's archiveAgent is a no-op if the card is already gone). NOT
  // done for regular agents: their kill flows already manage their own card.
  if (wasWorker) {
    try { liveWebContents()?.send('hive:agentArchived', { id }); } catch { /* window torn down */ }
  }
  syncKeepAwake();
}
/** One ledger row per worker teardown, then a poke so the Temps screen
 *  re-reads. Best-effort: the ledger must never fail the teardown. */
function recordWorkerTeardown(rec: WorkerRec): void {
  try {
    const cfg = readConfig();
    const defaultCap = typeof cfg.defaultWorkerTokenCap === 'number' && cfg.defaultWorkerTokenCap > 0 ? cfg.defaultWorkerTokenCap : 0;
    const effCap = (rec.tokenCap && rec.tokenCap > 0) ? rec.tokenCap : defaultCap;
    appendWorkerHistory({
      workerId: rec.workerId, reqId: rec.reqId, name: rec.name ?? rec.workerId, job: rec.job,
      firstPrompt: rec.job, finalResponse: rec.summary, model: rec.model, provider: rec.provider, effort: rec.effort,
      baseBranch: rec.baseBranch, spawnedAt: rec.spawnedAt,
      tokensUsed: workerTokensUsed(rec.workerId), tokenCap: effCap > 0 ? effCap : null,
      result: rec.result ?? 'exited'
    });
  } catch (e) { console.error('[worker] history append failed:', e); }
  notifyWorkerHistoryUpdated();
}
function notifyWorkerHistoryUpdated(): void {
  try { liveWebContents()?.send('workers:historyUpdated'); } catch { /* window gone */ }
}
/** Send an inform to the god agent (the human's proxy). The temp controller uses
 *  this to surface every terminal failure. The sender is "temps": the harness
 *  speaking for a temp, never the temp's own id. */
function informGod(subject: string, body: string, act: 'inform' | 'note' = 'inform'): void {
  try {
    mainDeps.hive.send({ to: 'god', act, subject, body }, 'temps');
  } catch (e) {
    console.error('[worker] informGod failed:', e);
  }
}
/** A report about a temp goes to whoever asked for it (0.5.6): the orchestrator
 *  for its own queue, where inbound requests also land, else the agent whose
 *  folder the request was in. Same sender as informGod. */
export function informTempAsker(from: string, subject: string, body: string): void {
  if (from === mainDeps.ORCHESTRATOR_ASKER) { informGod(subject, body); return; }
  try {
    mainDeps.hive.send({ to: from, act: 'inform', subject, body }, 'temps');
  } catch (e) {
    console.error('[worker] informTempAsker failed:', e);
  }
}
/** A clone that finished tells its source what it did and where the work is
 *  (0.5.6). An inform since 26 Oct 2026 (founder): the source is waiting on the
 *  clone's result, so it wakes at once. Only for a temp that reported done; a
 *  reaped one has no summary to pass on. */
export function noteCloneSource(worker: WorkerRec, where: string): void {
  if (!worker.cloneOf || worker.result !== 'done') return;
  try {
    const asker = worker.from === mainDeps.ORCHESTRATOR_ASKER ? 'the orchestrator' : worker.from;
    mainDeps.hive.send({
      to: worker.cloneOf, act: 'inform',
      subject: `A temp cloned from you is done: ${worker.workerId}`,
      body: `The temp ${worker.workerId} was cloned from you for a job ${asker} gave it, and it reported done.\n\n`
        + `Its summary: ${worker.summary?.trim() || '(none given)'}\n\n${where}`
    }, 'temps');
  } catch (e) {
    console.error('[worker] noteCloneSource failed:', e);
  }
}
/** Teardown of a temp's worktree. Since 0.5.6 the folder goes by default
 *  (founder, 10 Oct 2026: "worktree destruction must happen by default"): what
 *  the temp left uncommitted is committed to its branch, the folder is removed,
 *  and the branch is kept when it holds commits its base lacks and deleted when
 *  it holds none (git.ts finalizeTempWorktree). The folder is kept, and flagged
 *  as before, only when the commit or the removal fails. Whoever asked for the
 *  temp hears which. A lasting agent's folder never comes here: it keeps the
 *  29 September rule (agentWorktree.ts). Async + best-effort; a throw leaves
 *  the worktree in place. */
async function finalizeWorkerWorktree(wtPath: string, origCwd: string, worker: WorkerRec): Promise<void> {
  try {
    const deps = await unlinkWorktreeDeps(origCwd, wtPath);
    if (!deps.ok) console.error('[worktree] dependency unlink failed:', deps.error);
    const work = await worktreeHasUnintegratedWork(wtPath, worker.baseBranch);
    // A link left in place would be committed as a file, and git refuses to
    // remove the folder around it, so nothing is tried then.
    const fate = deps.ok
      ? await finalizeTempWorktree(origCwd, wtPath, worker.baseBranch, worker.workerId, work)
      : { removed: false as const, why: `its dependency link could not be removed: ${deps.error}` };
    if (!fate.removed) {
      const refused = 'refused' in fate && fate.refused === true;
      console.warn(`[worker] PRESERVING worktree ${refused ? '(removal refused)' : 'with unintegrated work'}: ${wtPath} (${work.detail}; ${fate.why})`);
      // Track it so the GC sweep can reclaim it (+ scratch dir) once integrated —
      // the worker is gone from liveWorkers by now, so its identity lives here.
      // A path refused before is asked again: this is a new preserve.
      gcRefusedWorktrees.delete(wtPath);
      mainDeps.preservedWorktrees.set(wtPath, {
        workerId: worker.workerId, wtPath, origCwd, baseBranch: worker.baseBranch,
        scratchDir: workerScratchDir(worker.workerId), preservedAt: Date.now(), from: worker.from
      });
      try { setWorkerHistoryWorktree(worker.workerId, 'preserved'); notifyWorkerHistoryUpdated(); } catch { /* ledger is best-effort */ }
      // A refused removal is not unintegrated work, and the plain
      // removal command is what the refusal exists to stop: neither is offered.
      informTempAsker(
        worker.from,
        `[worker worktree preserved] ${worker.workerId}`,
        refused
          ? `Ephemeral worker ${worker.workerId} ended and its worktree was kept because the removal was refused: ${fate.why}\n`
            + `Worktree: ${wtPath}\nBranch: ${work.branch}\nState: ${work.detail}\n`
            + 'No file or folder in it was deleted. Look at the folder before anything else removes it; the Worktrees screen lists it.'
          : `Ephemeral worker ${worker.workerId} ended but its worktree holds unintegrated work, so it was NOT auto-removed (you are the sole integrator).\n`
            + `Worktree: ${wtPath}\nBranch: ${work.branch}\nState: ${work.detail}\nWhy it was kept: ${fate.why}\n`
            + `Review/merge it — it will be auto-reclaimed once its work lands in ${worker.baseBranch}, or remove it now with: git -C "${origCwd}" worktree remove "${wtPath}"`
      );
      noteCloneSource(worker, `Its folder was kept, on branch ${work.branch}: ${wtPath}`);
      return;
    }
    try { setWorkerHistoryWorktree(worker.workerId, 'removed'); notifyWorkerHistoryUpdated(); } catch { /* ledger is best-effort */ }
    // The branch outlives the folder when it holds work: whoever asked merges it.
    const kept = fate.branch !== null && !fate.branchDeleted && fate.ahead !== 0;
    const count = fate.ahead === null ? 'commits git could not count' : `${fate.ahead} commit${fate.ahead === 1 ? '' : 's'}`;
    // A temp that ended on another branch may have left commits on the one the
    // app made for it as well (git.ts `made`): that branch is named too. When
    // it alone holds commits it is `fate.branch`, so "no commits" is never said
    // over it.
    const made = fate.made
      ? ` The branch the app made for it, ${fate.made.branch}, holds ${fate.made.ahead === null ? 'commits git could not count' : `${fate.made.ahead} commit${fate.made.ahead === 1 ? '' : 's'}`} that ${worker.baseBranch} does not have too.`
      : '';
    if (kept) {
      informTempAsker(
        worker.from,
        `[temp branch kept] ${worker.workerId}`,
        `The temp ${worker.workerId} ended and its folder was removed. Its branch ${fate.branch} holds ${count} that ${worker.baseBranch} does not have`
        + `${fate.committed ? ', the last one being the files it left uncommitted' : ''}.${made}\n`
        + `The branch is in the repo at ${origCwd}. Merge it where the work belongs. To drop it instead: git -C "${origCwd}" branch -D ${fate.branch}`
      );
    }
    noteCloneSource(worker, kept
      ? `Its work is on branch ${fate.branch}: ${count} that ${worker.baseBranch} does not have. Its folder was removed.` + made
      : 'It left no commits. Its folder was removed.');
    // Worktree is gone (clean/integrated at teardown), but DEFER its scratch-dir
    // cleanup to the throttled GC sweep rather than deleting it synchronously here:
    // HIVE_ROOT/agents/<id> holds the worker's memory.md and the MemPalace miner
    // ingests it asynchronously, so an immediate delete can beat the miner and
    // permanently lose the worker's durable notes from the shared palace. Register
    // it (its worktree path is now absent) so the sweep's path-gone branch reclaims
    // the scratch after a window — same throttled path the preserved case uses.
    gcRefusedWorktrees.delete(wtPath);
    mainDeps.preservedWorktrees.set(wtPath, {
      workerId: worker.workerId, wtPath, origCwd, baseBranch: worker.baseBranch,
      scratchDir: workerScratchDir(worker.workerId), preservedAt: Date.now(), from: worker.from
    });
  } catch (e) {
    console.error('[worker] finalizeWorkerWorktree threw (worktree left in place):', e);
  }
}
/** The hive scratch dir for a worker (its inbox/outbox/memory): HIVE_ROOT/agents/<id>.
 *  Null when there's no hive root. */
function workerScratchDir(workerId: string): string | null {
  const root = mainDeps.hive.root();
  return root ? join(root, 'agents', workerId) : null;
}
/** Best-effort removal of a worker's scratch (hive agent) dir. Guarded to ONLY ever
 *  delete a path that resolves to exactly HIVE_ROOT/agents/<workerId> and never a
 *  still-live worker — so a crafted/mismatched id can't escape the agents root. */
export function removeWorkerScratch(workerId: string): void {
  if (mainDeps.liveWorkers.has(workerId)) return; // never wipe a live worker's mailbox
  const dir = workerScratchDir(workerId);
  const root = mainDeps.hive.root();
  if (!dir || !root) return;
  const agentsRoot = join(root, 'agents');
  // Path-safety: the resolved dir must sit directly under agents/ with basename == id.
  if (resolve(dir) !== join(resolve(agentsRoot), basename(dir)) || basename(dir) !== workerId) return;
  try { rmSync(dir, { recursive: true, force: true }); }
  catch (e) { console.error('[worker] removeWorkerScratch failed:', e); }
}
/** A temp whose engine ended by itself before it reported done (0.5.6): not
 *  signed in, a bad flag, a crash. Nobody chose that, so nobody was told. An
 *  inbound message goes on to the orchestrator with its text, as when the temp could not start; any
 *  other temp's asker is told instead. Once per temp: only the exit handler
 *  calls this, before teardown drops the record, and a reap or a person's stop
 *  ends the terminal first and never reaches that handler (`releasing` covers a
 *  kill that lost that race). A temp that sent its done and then exited did
 *  finish, and is not reported. */
export function reportTempEndedByItself(rec: WorkerRec, exitCode: number | undefined, signal: number | undefined): void {
  if (rec.releasing || workerSignaledDone(rec.workerId, rec.spawnedAt) !== null) return;
  const how = typeof signal === 'number' && signal !== 0 ? `signal ${signal}` : `exit code ${exitCode ?? 'unknown'}`;
  const handed = rec.from === mainDeps.ORCHESTRATOR_ASKER && !!rec.request
    && sendInboundFallback(rec.request, `the temp ended by itself before it reported done (${how})`);
  if (!handed) {
    informTempAsker(
      rec.from,
      `[temp ended by itself] ${rec.workerId}`,
      `The temp ${rec.workerId} ended by itself before it reported done (${how}): its engine quit or crashed, or it was not signed in. Its job may not be finished. Anything it left is kept, and a message after this one says where.`
    );
  }
}
