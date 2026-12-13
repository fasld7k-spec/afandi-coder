/** The floor's beats: quiet and stuck detection, the heartbeat digest, the circuit-breaker beat and the fleet snapshot (split out of main/index.ts). */
import { emitAttention, type AttentionEvent } from './notifier';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeFleet } from '../core/fleet';
import { problemsFor } from './agentProblems';
import { guideLevelOf, modelPrefOf } from './modelGuide';
import { readConfig, writeConfig, type ScheduledMission } from './config';
import type { BreakerInput } from './breaker';
import { isLive } from '../shared/agentLive';
import { sampleProvesConversation } from '../shared/resumeKey';
import { wakesReceiver } from '../shared/hiveNudge';
import { isClaudeProvider } from '../shared/agentProvider';
import { overLimits, periodStart } from '../shared/tokenLimits';
import { teardownPty } from './workerTeardown';
import { liveWebContents } from './windows';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type FloorBeatsDeps = Pick<MainContext, 'breaker' | 'costTotals' | 'floorState' | 'hive' | 'hookServer' | 'ledgerGate' | 'liveCount' | 'missionTimers' | 'ptyManager' | 'ptyToAgent' | 'telemetry' | 'tokenUsage' | 'usageProvider' | 'wakeFiling' | 'workerWake' | 'endedAgents' | 'limitWatch' | 'ptySubmitter'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: FloorBeatsDeps;
export function initFloorBeats(main: FloorBeatsDeps): void {
  deps = main;
}

// ─── Heartbeat (Lane A #1) + circuit-breaker beat (#6.6b) ────────────────────

/** Is the floor quiet? Derived ONLY from signals the main process owns or can
 *  stat — log.jsonl mtime (the master signal: every routed msg/drain/spawn/task
 *  append touches it), each agent's inbox + outbox/.sent mtimes, and every live
 *  PTY's lastOutputAt (an agent printing/thinking counts as activity). Crucially
 *  NOT registry.status, which is written 'idle' once at spawn and never
 *  transitions in main — reading it would see the floor quiet forever. */
function isFloorQuiet(thresholdMs: number): boolean {
  const root = deps.hive.root();
  if (!root) return false;
  const times: number[] = [];
  const pushMtime = (p: string): void => { try { times.push(statSync(p).mtimeMs); } catch { /* missing */ } };
  pushMtime(join(root, 'log.jsonl'));
  const agentsDir = join(root, 'agents');
  if (existsSync(agentsDir)) {
    for (const id of readdirSync(agentsDir)) {
      pushMtime(join(agentsDir, id, 'inbox'));
      pushMtime(join(agentsDir, id, 'outbox', '.sent'));
    }
  }
  for (const t of deps.ptyManager.list()) times.push(t.lastOutputAt);
  if (times.length === 0) return false; // nothing to judge → don't fire
  return Date.now() - Math.max(...times) > thresholdMs;
}
/** Newest coordination-file mtime for one agent (inbox + inbox/.done, outbox +
 *  outbox/.sent, memory.md) — FILES only, deliberately excluding PTY output, so
 *  "no-progress" means "not coordinating" even while the agent is busy printing
 *  tokens. inbox/.done and the outbox dir count because handling mail (moving a
 *  message to .done, drafting an outbox message) IS coordination — without them
 *  an inbox-ack turn reads as no-progress (issue #109's second trigger). */
function lastCoordinationAt(agentId: string): number {
  const root = deps.hive.root();
  if (!root) return 0;
  const times: number[] = [0];
  const pushMtime = (p: string): void => { try { times.push(statSync(p).mtimeMs); } catch { /* missing */ } };
  const dir = join(root, 'agents', agentId);
  pushMtime(join(dir, 'inbox'));
  pushMtime(join(dir, 'inbox', '.done'));
  pushMtime(join(dir, 'outbox'));
  pushMtime(join(dir, 'outbox', '.sent'));
  pushMtime(join(dir, 'memory.md'));
  return Math.max(...times);
}
/** Newest mtime of the agent's OWN WORKING DIRECTORY — the work
 *  `lastCoordinationAt` cannot see. 0 when there is nothing to read.
 *
 *  Provider neutral by construction: `cwd` is the agent's registry entry, the
 *  same field every supported CLI is spawned into, and none of the paths below
 *  is specific to any one of them. An agent whose `cwd` is not a git checkout
 *  simply falls back to the directory's own mtime; an agent with no `cwd` at
 *  all returns 0 and behaves exactly as it does today.
 *
 *  Cheap by construction: a handful of `stat` calls on fixed paths, never a
 *  directory walk. This runs for every agent on every beat, and a working
 *  directory can hold hundreds of thousands of files. Git is what makes it
 *  affordable — each of these is rewritten by ordinary work:
 *
 *    cwd                  a file or directory added or removed at the top level
 *    .git/index           any `git add`, `git status`, `git checkout`
 *    .git/logs/HEAD       the reflog: commit, checkout, reset, merge, rebase
 *    .git/FETCH_HEAD      fetch and pull
 *    .git/packed-refs     and `.git/refs/remotes`: a push updating a tracking ref
 *
 *  Its honest limit: editing a file deep in the tree while running no git
 *  command moves none of these. That case is already covered by the breaker's
 *  own distinct-tool clock, so the two signals are complementary rather than
 *  redundant — this one exists for the window where tool events do not reach
 *  the breaker but the work is unmistakably real.
 */
function lastWorkAt(agentId: string): number {
  const cwd = deps.hive.registry().agents[agentId]?.cwd;
  if (!cwd) return 0;
  const times: number[] = [0];
  const pushMtime = (p: string): void => { try { times.push(statSync(p).mtimeMs); } catch { /* missing */ } };
  pushMtime(cwd);
  const git = join(cwd, '.git');
  pushMtime(join(git, 'index'));
  pushMtime(join(git, 'logs', 'HEAD'));
  pushMtime(join(git, 'FETCH_HEAD'));
  pushMtime(join(git, 'refs', 'remotes'));
  pushMtime(join(git, 'packed-refs'));
  return Math.max(...times);
}
/** PTY id owning a given agent id, or undefined. */
export function ptyForAgent(agentId: string): string | undefined {
  for (const [ptyId, a] of deps.ptyToAgent) if (a === agentId) return ptyId;
  return undefined;
}
/** "Stuck" = some worker's PTY is actively printing (recent output) while its
 *  coordination files have gone stale — working-but-not-coordinating. Tightens
 *  the heartbeat cadence so we notice a wedged agent sooner. */
function looksStuck(windowMs: number): boolean {
  const reg = deps.hive.registry();
  const now = Date.now();
  for (const [id, a] of Object.entries(reg.agents)) {
    if (!isLive(a) || id === reg.godId) continue;
    const ptyId = ptyForAgent(id);
    if (!ptyId) continue;
    const idle = deps.ptyManager.idleFor(ptyId) ?? Infinity;
    if (idle < 15_000 && now - lastCoordinationAt(id) > windowMs) return true;
  }
  return false;
}
/** Bounded digest for god — paths + counts, never full files (reference-passing,
 *  #6.2). A few hundred tokens at most. */
function buildHeartbeatDigest(quietMs: number, actionable = 0): string {
  const reg = deps.hive.registry();
  const active = Object.entries(reg.agents).filter(([id, a]) => isLive(a) && id !== reg.godId);
  const names = active.map(([, a]) => a.name).join(', ') || '—';
  const boardHead = deps.hive.board().split('\n').slice(0, 10).join('\n').trim();
  const log = deps.hive.logTail(8).map((e) => { try { return JSON.stringify(e); } catch { return ''; } }).filter(Boolean).join('\n');
  const withInbox = active.filter(([id]) => deps.hive.inbox(id).length > 0).map(([, a]) => a.name);
  // When real agent/human mail is waiting, lead with an explicit call-to-action
  // instead of the "quiet" line — this beat fired BECAUSE of unread actionable
  // inbox, not because the floor went quiet, and god must read it now.
  const header = actionable > 0
    ? `Floor heartbeat — ${actionable} actionable inbox message(s) awaiting you (worker/human mail). Drain your inbox NOW and act on them.`
    : `Floor heartbeat — quiet ~${Math.round(quietMs / 60000)}m.`;
  return [
    header,
    `Active agents (${active.length}): ${names}.`,
    withInbox.length ? `Undrained inbox: ${withInbox.join(', ')}.` : 'No undrained inboxes.',
    '',
    'Board (head):',
    boardHead || '(empty)',
    '',
    'Recent log:',
    log || '(none)',
    '',
    'Re-engage anyone stalled or blocked and keep the board accurate — or rest if the work is genuinely done.'
  ].join('\n');
}
/** Senders whose mail is the scheduler's OWN noise (heartbeat beats, ops-standup
 *  via 'scheduler', breaker steers, generic 'system') — never a reason to wake
 *  god. Everything else (a worker agent id, a human reply) is real
 *  mail god must act on. Kept narrow so any future real sender counts by default. */
const SYSTEM_SENDERS = new Set(['heartbeat', 'scheduler', 'breaker', 'system']);
/** Count of UNREAD actionable messages in god's inbox — real agent/human mail,
 *  excluding the scheduler's own beats. Drives an inbox-aware re-engage so a
 *  worker's reply (or a human answer) doesn't sit unread while the floor is busy:
 *  the floor-quiet gate alone misses that case — any active agent keeps the floor
 *  "loud", so god was never re-engaged until everything else went idle. */
function godActionableInboxCount(): number {
  try {
    const godId = deps.hive.registry().godId;
    if (!godId) return 0;
    // 0.5.6: not a note that is still waiting for a wake (a note never wakes),
    // and not mail a wake has already carried and the turn end will file.
    return deps.wakeFiling.pending(godId, deps.hive.inbox(godId)).filter((m) => !SYSTEM_SENDERS.has(m.from) && wakesReceiver(m)).length;
  } catch { return 0; }
}
/** Re-engage a quiet floor: drop a durable digest into god's inbox. We never
 *  type directly into god's PTY here — if he's busy that would jam mid-step. The
 *  inbox message is delivered by the renderer's busy-aware inbox-wake (it nudges
 *  god to read his inbox only once he's idle), so the heartbeat defers around a
 *  working god instead of interrupting him. */
function reengageGod(digest: string): void {
  if (!deps.hive.enabled()) return;
  deps.hive.send({ to: 'god', act: 'request', subject: 'Heartbeat', body: digest }, 'heartbeat');
}
/** Tell the owner about a problem (main/notifier.ts decides whether and how). The title is the
 *  old English one, kept for the callers' sake; the toast's words come from the event's kind.
 *  With no event it is a needs-a-fix notice, keyed on its text so the hive:degraded push of the
 *  same notice shows once (main/attentionSources.ts). */
export function breakerToast(_title: string, body: string, ev?: Partial<AttentionEvent>): void {
  emitAttention({ kind: 'needs-fix', text: body, key: `needs-fix|${body}`, ...(ev ?? {}) } as AttentionEvent);
}
/** An agent whose token count never arrived: stopped like a guardrail stop, and the person told how to fix it (the
 *  window's needs-a-fix notice, words in the renderer, and the native toast). */
function stopUncounted(agentId: string, name: string): void {
  const ptyId = ptyForAgent(agentId);
  if (ptyId) { try { deps.ptyManager.kill(ptyId); } catch { /* already gone */ } teardownPty(ptyId, 'guardrail'); }
  const message = 'Its token count is switched off. Remove CLAUDE_CODE_ENABLE_TELEMETRY and any OTEL_ settings from the env block of ~/.claude/settings.json and from the command that starts it, then start it again. If your organization manages your Claude Code settings, ask your administrator.';
  try { deps.hive.emitDegraded(agentId, name, 'telemetry-off', message); }
  catch { breakerToast(`${name} stopped`, message, { agentId, name }); }
}
export function runBreakerBeat(progressWindowMs: number): void {
  if (!deps.hive.enabled()) return;
  const reg = deps.hive.registry();
  const now = Date.now();
  const inputs: BreakerInput[] = [];
  for (const [id, a] of Object.entries(reg.agents)) {
    if (!isLive(a)) continue;
    // #57/#58: skip assistant + orphaned shells. The breaker must only evaluate
    // live, real agents. An assistant entry (e.g. the pre-acc13a3 headless
    // 'Dwight') or any orphaned entry left archived:false with NO live PTY would
    // otherwise be steered, and that steer bounces to GOD as a requires_reply GOD
    // can't clear → inbox flood. ptyForAgent(id) === undefined means no live PTY.
    // God is exempt from this orphan check (it keeps its own flow + the godId skip
    // below) so its ledger row is unaffected. Live real agents always own a PTY
    // (ptyToAgent is set at spawn), so their breaker behavior is unchanged.
    if (a.isAssistant) continue;
    if (id !== reg.godId && !ptyForAgent(id)) continue;
    const sample = deps.usageProvider.getAgentUsage(id);
    // #56: only append a ledger row for a LIVE session sample. A dead/orphaned
    // agent with a frozen transcript still yields a sample via the transcript
    // fallback, but with an EMPTY sessionId (aggregateLive returns null → no live
    // OTel session). Appending it every ~30s rewrote the identical row forever
    // (2,417 dupes observed). A truthy sessionId is set only by a live session
    // (aggregateLive picks the most-recent live session id), so this gates on
    // "is there a live session" without changing any live-agent behavior.
    if (sample?.sessionId) {
      deps.tokenUsage.record(sample, now);
      // A live session still repeats itself: an idle agent's cumulative sample
      // is identical beat after beat. Write the row only when it would differ.
      // Grok's ts is the file's write time, so it alone compares without it.
      const moved = deps.ledgerGate.admits(sample, { ignoreTs: a.provider === 'grok' });
      if (moved) deps.hive.appendCostLedger(sample); // ledger covers everyone incl. god
    }
    // Second source for the resume key. recordSession() is otherwise reachable
    // ONLY from the hook shim, so any window where hooks don't land leaves the
    // registry with no sessionId and "Restart & Continue" refuses to continue —
    // while this very sample proves the app knew the live session id all along
    // (it was already being written to the cost ledger one line above). Same id,
    // same liveness gate; recordSession writes only on change, so this is a
    // no-op once the hooks are flowing.
    // 0.5.3 bug 1: but NOT a sample that proves no conversation. The "most recent
    // live session" under an agent's id is also any child process that inherited
    // its telemetry environment, and one of those, zero tokens and no transcript
    // on disk, sat in a live registry as the resume key for two days.
    if (sample?.sessionId && sampleProvesConversation(sample)) deps.hive.recordSession(id, sample.sessionId);
    // USAGE DATA IS REQUIRED (0.5.8, liveCount.ts): a Claude agent whose live count never arrives after its first turn
    // is stopped.
    if (isClaudeProvider(a.provider)) {
      const v = deps.liveCount.observe(id, {
        now,
        live: !!sample?.sessionId,
        turnAt: deps.workerWake.turnHookAt(id)
      });
      // Only when the app's collector is up: a collector that failed to bind is the app's fault, not the person's.
      if (v.stop && deps.hive.otelEndpoint()) stopUncounted(id, a.name ?? id);
    }
    // Breaker skips god, and the secretary (secretary plan: left out of the worker checks). Its usage, ledger row and
    // resume key above still count, so its cost is seen and a restart resumes its session.
    if (id === reg.godId || a.isSecretary) continue;
    // Progress = fresh coordination files OR a recent OTel tool span. The span
    // leg closes the background-work blind spot: subagent/Workflow tool calls
    // never reach the parent session's PostToolUse hook (so the breaker's own
    // distinct-tool clock stays stale) but their spans DO flow through the
    // collector under this agent's id — an idle parent supervising a hard-
    // working background fleet is progressing, not wedged. Observed live: the
    // one residual no-progress false positive after the #109 fixes.
    const spans = deps.telemetry.getSpans(id);
    const lastSpanAt = spans.length ? spans[spans.length - 1].ts : 0;
    inputs.push({
      agentId: id,
      sample,
      progressing: now - lastCoordinationAt(id) < progressWindowMs || now - lastSpanAt < progressWindowMs,
      // Work, as distinct from coordination. The breaker decides what to do
      // with it; the beat only reports it.
      lastWorkAt: lastWorkAt(id)
    });
  }
  // 0.5.6: who is over a token limit for its period. The office counts the
  // orchestrator's tokens too; only an agent the breaker manages is named.
  const limits = readConfig().tokenLimits;
  if (limits) {
    const over = overLimits({
      limits,
      managed: inputs.map((i) => i.agentId),
      counted: Object.keys(reg.agents),
      used: (id, period) => deps.tokenUsage.usedSince(id, periodStart(period, now)),
    });
    for (const i of inputs) { const why = over.get(i.agentId); if (why) i.limitReason = why; }
  }
  deps.tokenUsage.flush(now);
  for (const d of deps.breaker.tick(inputs, now)) {
    try { liveWebContents()?.send('control:breakerState', d.state); } catch { /* window gone */ }
    if (d.action === 'none') continue;
    const name = reg.agents[d.state.agentId]?.name ?? d.state.agentId;
    const reason = d.state.reason;
    if (d.action === 'steer') {
      deps.hive.send({ to: d.state.agentId, act: 'request', subject: 'Circuit breaker: steer',
        body: `Automated guardrail: ${reason}. Re-check your approach — if you're looping or stuck, STOP repeating, summarize what you've tried, and ask god for direction.` }, 'breaker');
    } else if (d.action === 'constrain') {
      deps.hive.send({ to: d.state.agentId, act: 'request', subject: 'Circuit breaker: constrain',
        body: `Automated guardrail escalated: ${reason}. Stop active work now: switch to read-only/plan, write a short plan of your next step, and send it to god for sign-off BEFORE running more tools.` }, 'breaker');
      breakerToast(`${name} constrained`, reason, { kind: 'breaker', agentId: d.state.agentId, name, key: `breaker|${d.state.agentId}|constrain` });
    } else if (d.action === 'stop') {
      const ptyId = ptyForAgent(d.state.agentId);
      // A guardrail, not a person: nobody is at the keyboard, and an agent that is
      // looping or over budget is the likeliest of all to be halfway through an edit.
      if (ptyId) { try { deps.ptyManager.kill(ptyId); } catch { /* already gone */ } teardownPty(ptyId, 'guardrail'); }
      breakerToast(`${name} stopped by circuit breaker`, reason, { kind: 'breaker', agentId: d.state.agentId, name, key: `breaker|${d.state.agentId}|stop` });
    }
  }
}
/** Build + write the live fleet snapshot Michael reads (`<hive>/fleet.json`).
 *  Always-on (independent of the heartbeat) since `claude agents` can't see the
 *  hive's sibling sessions. PII-free; never throws (called from a timer). */
export function writeFleetSnapshot(): void {
  // The body lives in src/core/fleet.ts; the window's
  // one contribution is the floor state.
  const live = new Set(deps.ptyToAgent.values());
  writeFleet({ hive: deps.hive, telemetry: deps.telemetry, costTotals: deps.costTotals, breaker: deps.breaker, hookHealth: () => deps.hookServer.health(), contextFor: (id) => deps.hookServer.contextFor(id), levelOf: guideLevelOf, prefOf: modelPrefOf, floor: () => deps.floorState,
    // Plan 9 Dec, Phase 3: each row's `problems` (main/agentProblems.ts).
    problemsFor: (id) => problemsFor({ hive: deps.hive, ptySubmitter: deps.ptySubmitter, limitWatch: deps.limitWatch, endedAgents: deps.endedAgents, liveAgents: live }, id) });
}
/** Arm the heartbeat with an adaptive, self-rescheduling cadence (recursive
 *  setTimeout instead of a fixed setInterval). Each beat runs the cost/breaker
 *  pass, re-engages a quiet floor, stamps lastFiredAt, then re-arms: ~base on a
 *  normal beat, base/4 (min 30s) when an agent looks stuck, base*2.5 right after
 *  a re-engage. Registered into missionTimers so shutdown tears it down. */
export function armHeartbeat(m: ScheduledMission): void {
  const base = m.intervalMs;
  const quiet = m.quietThresholdMs ?? 300_000;
  const beat = (): void => {
    let next = base;
    try {
      // (the breaker beat + cost ledger now run on their own always-on timer)
      // Re-engage god when the floor is quiet OR when real agent/human mail is
      // waiting in god's inbox — the latter is independent of floor-quiet so a
      // worker's reply doesn't sit unread while other agents keep the floor busy.
      const actionable = godActionableInboxCount();
      if (isFloorQuiet(quiet) || actionable > 0) {
        reengageGod(buildHeartbeatDigest(quiet, actionable));
        next = Math.round(base * 2.5);            // back off after re-engaging
      } else if (looksStuck(quiet)) {
        next = Math.max(30_000, Math.round(base / 4)); // tighten when an agent is wedged
      }
      const cur = readConfig().missions ?? [];
      writeConfig({ missions: cur.map((x) => (x.id === m.id ? { ...x, lastFiredAt: Date.now() } : x)) });
      try { liveWebContents()?.send('missions:updated'); } catch { /* window gone */ }
    } catch (e) {
      console.error('[heartbeat]', e);
    }
    const entry = deps.missionTimers.get(m.id) ?? {};
    entry.timeout = setTimeout(beat, next);
    deps.missionTimers.set(m.id, entry);
  };
  const remaining = Math.max(0, base - (Date.now() - (m.lastFiredAt ?? 0)));
  deps.missionTimers.set(m.id, { timeout: setTimeout(beat, remaining) });
}
