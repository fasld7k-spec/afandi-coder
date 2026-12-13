/**
 * HookServer — the bridge between `claude` lifecycle hooks and the harness.
 *
 * Each spawned agent is launched with `--settings` pointing its hooks at a tiny
 * shim (see HOOK_SHIM in hive.ts) that forwards the hook payload to the Unix
 * domain socket this server listens on. We then:
 *   - drive avatar state from PreToolUse/PostToolUse/Notification/etc., and
 *   - report lifecycle boundaries while renderer-side guarded queues deliver
 *     inbox work only after the session reaches a safe idle prompt.
 *
 * Claude Code 2.1.63+ skips the shim for every event but SessionStart and the
 * status line: its native http hooks POST to a loopback listener here instead
 * (0.5.5 perf, item 6; hookTransport.ts decides per spawn). Both paths run the
 * same handle(), so a reply cannot depend on how the hook arrived.
 *
 * Lives in src/core and imports nothing from Electron. Nothing here may
 * trust an event as proof that its own agent did something.
 */
import { hookSockTooLong, isShortHookSockPath, prepareHookSockFolder } from './hookSockPlace';
import { HookProofRecord } from '../main/hookProof';
import { promptTail } from '../shared/providerAutomation';
import { createServer, createConnection, type Server, type Socket } from 'node:net';
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, rmSync, statSync } from 'node:fs';
import type { PtyOwner } from './host';
import type { HiveManager } from '../main/hive';
import type { HarnessConfig } from '../main/config';
import type { ControlRegistry } from '../main/control';
import type { CircuitBreaker } from '../main/breaker';
import { estimateCostUsd } from '../main/pricing';
import { validateHookEvent } from '../shared/hookEvents';
import { todoCounts } from '../shared/todoProgress';
import { noteTurnEnd } from './turnLog';
import type { HookSink } from '../main/hookSink';

import { liveModelOf } from '../shared/liveModel';
import type { HookFacts } from '../shared/switchClear';
import { RESPONSE_STYLE_TAG, renderResponseStyle } from '../shared/responseStyle';
import { savingsDelivery } from '../shared/savingsLines';
import { isSavingsSwapModel } from './savingsSwaps';
import { managerModeLine } from '../shared/managerMode';
import { rosterSignature, ROSTER_UNCHANGED, ROSTER_REFRESH_MS } from '../shared/rosterSignature';
import { composeRoster, rosterDelta, rosterSeen, type RosterSeen } from '../shared/rosterDelta';
import { attentionOf } from '../shared/agentProblems';
import { idleTeamContext, projectBriefContext, teamCheckContext } from '../main/projectBriefStore';
import { briefSignature } from '../shared/projectBrief';
import { CheckpointClock } from '../shared/sessionCheckpoint';
import { checkpointRequestText, type CheckpointReason } from '../shared/handoff';
import { handoffPathOf } from './lastSessionSave';
import type { HookHttpEndpoint } from '../main/hookTransport';

/** Maximum JSON payload bytes in one newline-delimited hook frame (the socket: its shims fit their frames to it). */
const MAX_HOOK_FRAME_BYTES = 256 * 1024;
/** An http hook body is Claude's own payload, untrimmed: an image or a PDF read carries the whole tool result
 *  (310 to 330 KB seen), and the 256 KB socket limit refused 130 of them in one afternoon, so the app never saw
 *  those tools finish. A body is read up to this; the tool result is dropped before handle(). */
const MAX_HTTP_HOOK_BYTES = 64 * 1024 * 1024;
/** What is kept of a frame over its limit, to name its event. */
const HOOK_HEAD_BYTES = 64 * 1024;

/** The event of a frame too large to read whole, from its first and last bytes (a shim adds the agent id at the
 *  end): the event, the tool, the session, the agent. A turn's start or end and a tool's finish still reach
 *  handle(), without what the tool was given or gave back. Empty when neither end names an event. */
export function salvageHookHead(head: string, tail = ''): { hook_event_name?: string; tool_name?: string; session_id?: string; agent_id?: string; agent_type?: string } {
  const out: Record<string, string> = {};
  for (const key of ['hook_event_name', 'tool_name', 'session_id', 'agent_id', 'agent_type']) {
    const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.){0,512})"`);
    const m = re.exec(head) ?? (tail ? re.exec(tail) : null);
    if (!m) continue;
    try { out[key] = JSON.parse(`"${m[1]}"`); } catch { /* a cut escape: leave the field out */ }
  }
  return out;
}

/** What the hook server tells the owner about (main/notifier.ts turns it into a toast). */
export interface HookAttention {
  kind: 'hooks-down' | 'agent-finished' | 'approval' | 'question' | 'agent-idle';
  agentId?: string;
  /** One line of detail; the notifier cleans it before it is shown. */
  text?: string;
}

/** A Notification hook's meaning for the owner: Claude Code sends `permission_prompt`,
 *  `elicitation_dialog` and `idle_prompt` (older builds `idle`, or only the message). */
export function notificationKind(type: string | undefined, message: string | undefined): HookAttention['kind'] | null {
  const m = (message ?? '').trim();
  // The quiet one first: "waiting for your input" also comes while a permission prompt is open.
  const quiet = /waiting for your input|is idle|waiting for input/i.test(m);
  if (type === 'permission_prompt' || (!quiet && /permission|approve|approval|confirm|needs your/i.test(m))) return 'approval';
  if (type === 'elicitation_dialog') return 'question';
  if (type === 'idle_prompt' || type === 'idle' || quiet) return 'agent-idle';
  return null;
}

interface HookPayload {
  /** Ownership probe from ensureListening(): answered with { pong, instance }, never a hook. */
  ping?: string;
  hook_event_name?: string;
  agent_id?: string | null;
  session_id?: string;
  transcript_path?: string;
  /** Status-line payloads only: the session's live context accounting. */
  context_window?: { total_input_tokens?: number; context_window_size?: number };
  /** Claude Code's status line: the plan's 5 hour and weekly limits (shared/usageLimits.ts parses it). */
  rate_limits?: unknown;
  cwd?: string;
  tool_name?: string;
  tool_input?: unknown;
  stop_hook_active?: boolean;
  prompt?: string;
  source?: string;
  notification_type?: string;
  /** Notification hook text, e.g. "Claude is waiting for your input" (idle) vs a
   *  permission request. Used to tell "needs you" from "just done / lingering". */
  message?: string;
  /** CostSample payloads only (synthesized by the proxy-bridge sidecar for
   *  qwen). Raw token counts for one response, fed to the cost ledger. */
  model?: string | { id?: string; display_name?: string };
  /** Set by Claude Code and Codex on payloads sent from INSIDE a sub agent. */
  agent_type?: string;
  /** StopFailure (and any Stop that carries one): the API error that ended the turn, e.g. "rate_limit". */
  error?: unknown;
  error_type?: unknown;
  error_details?: unknown;
  input?: number;
  output?: number;
  cache_read?: number;
  cache_creation?: number;
}

/** Live health of the hook socket — the ONE endpoint every lifecycle hook,
 *  proxy-bridge emit and cost sample travels through. When nothing accepts on
 *  it the shims' connect() fails and they exit 0 with empty stdout, which the
 *  CLI reads as "allow": the breaker is inert, fleet.json never appears, no cost
 *  is recorded — and until #277 nothing said so. The beat writes this into
 *  fleet.json so an operator (or god) can see it without a debugger. */
export interface HookSocketHealth {
  /** HIVE_SOCK — where the shims connect. null while the hive has no root. */
  path: string | null;
  /** True only while our server is listening AND (POSIX) the path still
   *  resolves to the socket we bound — a socket FILE can exist while nothing
   *  accepts on it, so existence proves nothing. */
  listening: boolean;
  /** Epoch ms of the current bind; null when not listening. */
  since: number | null;
  /** The last bind/verify failure — 'EADDRINUSE', 'TOOLONG', 'ENOENT', 'REPLACED',
   *  'NOROOT', … — or null when healthy. */
  lastError: string | null;
  /** Bind attempts since the last successful listen (0 when healthy). */
  attempts: number;
  /** Listeners this process had to abandon because a stranger took the path
   *  (see detach()) — a non-zero count is worth a look. */
  orphans: number;
}

/** Back-off between automatic re-bind attempts after a failure. Once spent, the
 *  beat still calls ensureListening() on its own cadence, so the server never
 *  stops trying — it just stops toasting. */
const BIND_RETRY_MS = [500, 1_000, 2_000, 4_000, 8_000];
/** The hook events logged as `hook-seen`: the session, its turns and its compacts, no tool events. */
const LOGGED_HOOKS: ReadonlySet<string> = new Set(['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd', 'PreCompact', 'PostCompact']);

/** Identity of the socket FILE we bound — enough to tell, synchronously, whether
 *  the path still leads to it (APFS/NTFS never reuse inode numbers). */
interface FileMark { dev: number; ino: number }
const markOf = (p: string): FileMark | null => {
  try { const st = statSync(p); return { dev: st.dev, ino: st.ino }; } catch { return null; }
};
const sameMark = (a: FileMark | null, b: FileMark | null): boolean =>
  !!a && !!b && a.dev === b.dev && a.ino === b.ino;

/** Who answers at the path: nobody (missing, or a stale file from a crashed
 *  run), a stranger (another live instance — never touched), us, or no answer
 *  in time (busy). Busy is NOT a stranger: the probe and our own listener share
 *  this process's event loop, so a stall longer than the probe's timeout (heavy
 *  sync work, the PC waking from sleep) fires the timer before our listener can
 *  answer. On 9 Dec 2026 that was read as "a stranger took the pipe", our own
 *  listener was abandoned still holding the name, and every re-bind failed
 *  EADDRINUSE until the app restarted. */
type PathOwner = 'nobody' | 'other' | 'self' | 'busy';
/** A probe's answer: who, and which of our listeners answered (when it was us). */
interface ProbeResult { owner: PathOwner; listener?: string }

/** A hook boundary that may carry fresh token totals in its transcript (#629). */
export interface HookUsageEvent {
  agentId: string; event: string; transcriptPath: string; sessionId: string; model: string;
}

export class HookServer {
  private server: Server | null = null;
  /** This process's identity, echoed back by the ownership ping so a probe can
   *  tell "our listener" from "some other live instance" at the same path. */
  private readonly instanceId = randomUUID();
  /** The socket FILE we bound (POSIX), so stop() and the beat can tell our
   *  socket from one another instance created at the same path (#277). */
  private mark: FileMark | null = null;
  private bound: { path: string; since: number } | null = null;
  /** Listeners abandoned because a stranger owns the path now. Closing one would
   *  make libuv unlink(2) the PATH — by name, not by inode — and take the
   *  stranger's live socket with it. Kept unref()ed until the process exits. */
  private orphans: { server: Server; id: string }[] = [];
  /** The current listener's own id, echoed by its pong, so a listener this
   *  process abandoned can be told apart and taken back (adoptOrphan). */
  private listenerId: string | null = null;
  /** How long a probe waits for an answer. A field so tests can shrink it. */
  private probeTimeoutMs = 750;
  /** The check in flight: the beat, the retry timer and start() can all call
   *  ensureListening() at once; they share one probe instead of racing. */
  private checking: Promise<HookSocketHealth> | null = null;
  private lastError: string | null = null;
  private bindAttempts = 0;
  /** The failure code last written to the log, so a long outage logs once per
   *  reason after the back-off instead of once per beat. Null when healthy. */
  private loggedCode: string | null = null;
  private binding = false;
  private retryTimer: NodeJS.Timeout | null = null;
  /** One toast per outage, not one per retry. */
  private alerted = false;
  /** Set by stop(): the beat must not re-bind while the hive is being moved or
   *  the app is quitting — only start() re-arms. */
  private stopped = false;
  /** 0.5.5 perf, item 6: the loopback HTTP listener Claude Code's native http
   *  hooks POST to (see hookTransport.ts). Unlike the socket it lives for the
   *  whole app run: stop() (changeHome, reset) leaves it bound, because a new
   *  port would strand every running agent on a dead URL, failing open without
   *  a word. Only stopHttp() at quit closes it. */
  private http: HttpServer | null = null;
  private httpPort: number | null = null;
  /** Per app launch. Travels to agents in their env, never in a file or argv. */
  private readonly httpToken = randomBytes(32).toString('hex');
  /** Per agent hook times and prompt tails, read by the PTY submitter (autosend). */
  readonly proof = new HookProofRecord();
  /** agentId → the live session's transcript file, learned from hook payloads.
   *  Lets the harness read per-agent telemetry (e.g. current context size)
   *  even when several agents share one cwd. */
  private transcriptPaths = new Map<string, string>();
  /** agentId → the latest context-window accounting from the statusLine shim
   *  (current tokens + the REAL window size — 200k vs 1M, which nothing else
   *  exposes). The renderer already gets this pushed live on `hive:contextUpdate`;
   *  we also retain the last value here so a main-side read (the voice read-layer's
   *  get_agent_detail / list_agents) can report "how full is each agent's context"
   *  without depending on a renderer round-trip. */
  private contextById = new Map<string, { tokens: number; limit: number; ts: number }>();
  /** agentId to the model last seen running, so the renderer is told on CHANGE
   *  and not on every status line tick (0.5.3 bug 2). */
  private modelById = new Map<string, string>();
  /** The goal last delivered to each agent's current session. Goals are durable
   *  roster state, so repeating an unchanged multi-kilobyte briefing on every
   *  prompt only bloats the transcript. One entry per agent is sufficient: an
   *  agent has one live session, and a new session id replaces the old entry. */
  private deliveredGoalByAgent = new Map<string, { sessionId: string | null; goal: string | null }>();
  /** The last full roster sent to god, per agent: its session, signature and time (rosterSignature.ts). */
  private deliveredRosterByAgent = new Map<string, { sessionId: string | null; sig: string; at: number; seen?: RosterSeen }>();
  /** The response style last given to each agent's session (owner, 2026-12-09: once per session and on a change). */
  private deliveredStyleByAgent = new Map<string, { sessionId: string | null; text: string }>();
  /** Savings mode (shared/savingsLines.ts): whether this agent's session has been given a savings
   *  line, so turning savings off sends the one-time off line only where it is needed. */
  private savingsSeenByAgent = new Map<string, { sessionId: string | null; saw: boolean; text: string | null }>();
  /** The savings line for this turn (or the off line once, or nothing), remembered per session.
   *  The god's goes like the style: at a session start, in a new session and when it changes, not
   *  on every prompt, since each copy stays in the transcript (review finding 3). An agent's rides
   *  inside the style, which has that rule already. */
  private savingsLine(agentId: string, sessionId: string | null, isGod: boolean, event: string): string | null {
    const cfg = this.getConfig();
    const last = this.savingsSeenByAgent.get(agentId);
    const saw = !!last && last.sessionId === sessionId && last.saw;
    const d = savingsDelivery({ savingsMode: cfg.savingsMode, managerMode: cfg.managerMode }, isGod, saw);
    const repeat = isGod && event === 'UserPromptSubmit' && last && last.sessionId === sessionId && last.text === d.line;
    this.savingsSeenByAgent.set(agentId, { sessionId, saw: d.sawSavings, text: d.line });
    return repeat ? null : d.line;
  }
  /** Identity is a session introduction, not context to append on every model step. */
  private deliveredIdentityByAgent = new Map<string, string | null>();
  /** Plan 2026-12-09: the project brief block last given to each agent's session (its project and
   *  signature), so an unchanged brief is not sent again on every turn. */
  private deliveredBriefByAgent = new Map<string, { sessionId: string | null; sig: string | null }>();
  /** The manager's last [IDLE TEAM] note (projectBriefStore idleTeamContext): sent again only when the idle set changes. */
  private deliveredIdleByAgent = new Map<string, { sessionId: string | null; sig: string | null }>();
  /** The manager's last [TEAM CHECK] note (projectBriefStore teamCheckContext): sent again only when the set of
   *  open cards with no reviewer on another engine changes. */
  private deliveredTeamCheckByAgent = new Map<string, { sessionId: string | null; sig: string | null }>();
  /** Plan 2026-12-09: when each agent is asked to checkpoint its handoff.md (shared/sessionCheckpoint.ts). */
  private checkpoints = new CheckpointClock();
  /** The steer a hook's reply carries, until that reply is written. */
  private steersOut = new WeakMap<HookPayload, { agentId: string; event: string; text: string }>();

  constructor(
    private hive: HiveManager,
    /** Where renderer events go: a WebContents, or a fan out over every
     *  window (fanOutHookSink). */
    private getWebContents: () => HookSink | PtyOwner | null,
    private getConfig: () => HarnessConfig,
    /** #7C — operator control state. Optional so tests can omit it. */
    private control?: ControlRegistry,
    /** Circuit breaker (Lane A #6.6b) — fed the hook-derived signals (session id,
     *  repeated identical tool calls). Optional so the server still runs without it. */
    private breaker?: CircuitBreaker,
    /** Standing goal text for an agent (from the durable roster). Optional so
     *  tests can omit it; when set, injected at session start and when changed. */
    private getStandingGoal?: (agentId: string) => string | null,
    /** Optional observer of every hook boundary (agentId, event, message). The
     *  worker inbox-wake watchdog (workerWake.ts) feeds on this to learn when an
     *  agent is parked on a permission/HITL prompt so it never types into it. */
    private onEvent?: (agentId: string | undefined, event: string, message: string | undefined, tool?: string, source?: string) => void
  ) {}

  /** Bind the hook socket. Asynchronous and safe to call repeatedly — a
   *  listening server is left alone. Before #277 this returned SILENTLY when the
   *  hive had no root yet, and left the outcome of listen() to a console.error
   *  nobody reads: either way the whole control plane could be dead for a
   *  session with nothing logged. Now every outcome is logged (console and the
   *  hive's log.jsonl), failures are retried, and the beat keeps verifying. */
  /** #629: fire and forget observer of the hook boundaries that end a unit of
   *  work, for providers whose usage lives in their own transcript (Codex). It
   *  only schedules a read; it must never delay or change the hook reply. Set
   *  after construction so the digest stays the constructor's last argument. */
  private onUsageEvent?: (event: HookUsageEvent) => void;
  setUsageObserver(cb: ((event: HookUsageEvent) => void) | undefined): void {
    this.onUsageEvent = cb;
  }
  /** 0.5.6: observer of what each payload says about sub agents and sessions,
   *  for the clear on a switch of work (shared/switchClear.ts). It gets every
   *  payload, a sub agent's own included: Claude sends SubagentStop under the
   *  sub agent's id. Set after construction; it never changes the hook reply. */
  private onFacts?: (facts: HookFacts) => void;
  setFactsObserver(cb: ((facts: HookFacts) => void) | undefined): void {
    this.onFacts = cb;
  }
  /** Rewind (main/checkpoints.ts): every UserPromptSubmit and PostToolUse, for the checkpoint
   *  store. It only schedules work; it never delays or changes the hook reply. */
  private onCheckpoint?: (e: { agentId: string; event: string; prompt?: string; tool?: string; toolInput?: unknown; subAgent: boolean }) => void;
  setCheckpointObserver(cb: ((e: { agentId: string; event: string; prompt?: string; tool?: string; toolInput?: unknown; subAgent: boolean }) => void) | undefined): void {
    this.onCheckpoint = cb;
  }
  /** Usage limits (DATA.md, limits-bar): a Claude agent's status line `rate_limits`, as sent, for
   *  main/usageLimits.ts to parse and keep. Fire and forget; it never changes the hook reply. */
  private onRateLimits?: (agentId: string | undefined, rateLimits: unknown) => void;
  setRateLimitsObserver(cb: ((agentId: string | undefined, rateLimits: unknown) => void) | undefined): void {
    this.onRateLimits = cb;
  }
  /** Plan 9 Dec, Phase 2: a turn that ended on an API error (StopFailure, or a Stop that carries
   *  one), with the payload's error fields as sent, for main/limitWatch.ts. Never changes the reply. */
  private onTurnError?: (agentId: string | undefined, errors: unknown[]) => void;
  /** Plan 2026-12-09: does the app have a compact waiting to be typed for this agent (askedCompact)?
   *  The agent is then asked to checkpoint its handoff first. Optional; absent means no. */
  private compactPending?: (agentId: string) => boolean;
  setCompactPendingCheck(cb: ((agentId: string) => boolean) | undefined): void {
    this.compactPending = cb;
  }
  /** Full Build (shared/fullBuild.ts): at the end of an agent's turn, the text that makes it go on
   *  (main/fullBuildStore.ts fullBuildOnStop), or null to let it stop. Optional; absent means stop. */
  private stopContinuation?: (agentId: string) => string | null;
  setStopContinuation(cb: ((agentId: string) => string | null) | undefined): void {
    this.stopContinuation = cb;
  }
  setTurnErrorObserver(cb: ((agentId: string | undefined, errors: unknown[]) => void) | undefined): void {
    this.onTurnError = cb;
  }
  /** Answers `{ md_memory: {...} }` frames on the hive socket: `md-memory search`
   *  asking the app's search index (main/memorySearchService.ts). Unset: such a
   *  frame gets `{ md_memory: { ok: false } }` and the client falls back to MemPalace. */
  private memoryQuery?: (query: unknown) => Promise<unknown>;
  setMemoryQuery(fn: ((query: unknown) => Promise<unknown>) | undefined): void {
    this.memoryQuery = fn;
  }
  start(): void {
    this.stopped = false;
    void this.ensureListening();
  }

  /** The hook socket's live state — the beat writes it into fleet.json. */
  health(): HookSocketHealth {
    const listening = !!this.server?.listening && this.bound !== null;
    return {
      path: this.hive.sockPath(),
      listening,
      since: listening && this.bound ? this.bound.since : null,
      lastError: this.lastError,
      attempts: this.bindAttempts,
      orphans: this.orphans.length
    };
  }

  /** Make sure something is listening at HIVE_SOCK, and that it is US. Called
   *  by start() and then from the beat. Three outcomes:
   *    - not bound (never, or the last bind failed) → bind, with back-off;
   *    - bound, but the path no longer leads to our socket → we are "listening"
   *      on an orphaned inode while every shim's connect() fails: log it as lost
   *      and re-bind — unless a LIVE server owns the path now, which is never
   *      stolen;
   *    - bound and verified → nothing to do. */
  async ensureListening(): Promise<HookSocketHealth> {
    if (this.checking) return this.checking;
    const run = this.check();
    this.checking = run;
    try { return await run; } finally { if (this.checking === run) this.checking = null; }
  }

  private async check(): Promise<HookSocketHealth> {
    if (this.stopped || this.binding) return this.health();
    const sock = this.hive.sockPath();
    if (!sock) {
      if (this.lastError !== 'NOROOT') {
        this.lastError = 'NOROOT';
        console.warn('[hive] hook socket not bound: the hive has no root yet (the beat will retry)');
      }
      return this.health();
    }
    if (this.server?.listening && this.bound) {
      // Cheap check first (POSIX): the file at the path is still the one we bound.
      if (this.mark && sameMark(this.mark, markOf(sock))) return this.health();
      // Definitive check: does connecting to the path reach US?
      const { owner } = await this.probeDetail(sock);
      if (owner === 'self') { this.mark = markOf(sock); return this.health(); }
      // No answer in time proves nothing (see PathOwner): keep the listener, the next beat looks again.
      if (owner === 'busy') {
        console.warn(`[hive] hook socket check got no answer within ${this.probeTimeoutMs} ms at ${sock}; keeping the listener`);
        return this.health();
      }
      const code = owner === 'other' ? 'REPLACED' : 'ENOENT';
      // POSIX: closing a listener unlinks the PATH, which a live stranger may own now, so ours is
      // abandoned instead. Windows named pipes have no such unlink, and an abandoned listener would
      // keep holding the name: close it.
      const abandon = owner === 'other' && process.platform !== 'win32';
      this.detach(abandon);
      console.error(`[hive] hook socket LOST (${code}): ${sock} no longer reaches our listener — every hook has been allowed meanwhile`);
      this.hive.appendLog({ kind: 'hooks', state: 'lost', path: sock, code });
      if (abandon) { this.bindAttempts += 1; this.fail(sock, 'EADDRINUSE', 'another process is listening there now'); return this.health(); }
    }
    await this.bind(sock);
    return this.health();
  }

  private async bind(sock: string): Promise<void> {
    this.binding = true;
    try {
      this.bindAttempts += 1;
      // A listener of ours that was abandoned earlier may still own the path: take it back.
      if (this.orphans.length && await this.adoptOrphan(sock)) return;
      // listen() would fail with EADDRINUSE, which names the wrong cause.
      if (process.platform !== 'win32' && hookSockTooLong(sock)) { this.fail(sock, 'TOOLONG', `the path is ${Buffer.byteLength(sock)} bytes, 100 at most`); return; }
      if (process.platform !== 'win32' && isShortHookSockPath(sock)) {
        try { prepareHookSockFolder(sock); } catch (e) { this.fail(sock, 'SOCKFOLDER', e instanceof Error ? e.message : String(e)); return; }
      }
      // A LINK at the socket's path is never bound through: listen() would put
      // the socket wherever the link points, outside the folder that was
      // prepared for it. A dangling one does not even show to existsSync. The
      // link is removed (never what it points at) and the socket made in its place.
      if (process.platform !== 'win32') {
        try { if (lstatSync(sock).isSymbolicLink()) rmSync(sock); } catch { /* nothing there */ }
      }
      if (process.platform !== 'win32' && existsSync(sock)) {
        // A file left by a crashed run is normal and is cleared. A file a LIVE
        // stranger accepts on is theirs: report it, never steal it.
        // Busy counts as a stranger here: a file is never removed while something may answer on it.
        const owner = (await this.probeDetail(sock)).owner;
        if (owner === 'other' || owner === 'busy') { this.fail(sock, 'EADDRINUSE', 'another process is listening there'); return; }
        try { rmSync(sock); } catch { /* listen() below reports it */ }
      }
      const lid = randomUUID();
      const server = createServer((conn) => this.serve(conn, lid));
      const outcome = new Promise<string | null>((resolve) => {
        server.once('listening', () => resolve(null));
        server.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? e.message));
      });
      // listen() binds the path — and creates the socket file — synchronously;
      // only the 'listening' event is deferred. Publish the handle and record
      // which file is ours right here, before anything else can run: a caller
      // that looks straight after start() sees the server, and a file that
      // replaces ours later can never be mistaken for it.
      // The file is made by listen() with what the umask leaves, and exists
      // from that call on: under umask 0 it was 0777 until the chmod below.
      // The umask is narrowed for the one synchronous call that makes it.
      const umaskWas = process.platform === 'win32' ? null : process.umask(0o177);
      try { server.listen(sock); } finally { if (umaskWas !== null) process.umask(umaskWas); }
      this.server = server;
      this.listenerId = lid;
      this.mark = process.platform === 'win32' ? null : markOf(sock);
      this.bound = { path: sock, since: Date.now() };
      const err = await outcome;
      if (this.server !== server) return; // stop() or a re-bind took this handle over meanwhile
      if (err !== null) {
        this.server = null;
        this.listenerId = null;
        this.mark = null;
        this.bound = null;
        try { server.close(); } catch { /* noop */ }
        this.fail(sock, err, 'listen() failed');
        return;
      }
      server.on('error', (e) => console.error('[hive] hook server error:', e));
      // The owner alone: listen() makes the file with whatever the umask leaves (0755 under 022).
      if (process.platform !== 'win32') { try { chmodSync(sock, 0o600); } catch (e) { console.error('[hive] hook socket mode not set:', e); } }
      this.nowListening(sock, false);
    } finally {
      this.binding = false;
    }
  }

  /** The path answers as one of our abandoned listeners: make it the current one
   *  again (it never stopped serving). False when no orphan of ours answers. */
  private async adoptOrphan(sock: string): Promise<boolean> {
    const p = await this.probeDetail(sock);
    if (p.owner !== 'self') return false;
    const i = this.orphans.findIndex((o) => o.id === p.listener && o.server.listening);
    if (i < 0) return false;
    const [o] = this.orphans.splice(i, 1);
    try { o.server.ref(); } catch { /* noop */ }
    this.server = o.server;
    this.listenerId = o.id;
    this.mark = process.platform === 'win32' ? null : markOf(sock);
    this.bound = { path: sock, since: Date.now() };
    this.nowListening(sock, true);
    return true;
  }

  /** A listener is up at `sock` (bound now, or taken back): clear the outage and log it. */
  private nowListening(sock: string, adopted: boolean): void {
    const recovered = adopted || this.loggedCode !== null;
    this.lastError = null;
    this.loggedCode = null;
    this.bindAttempts = 0;
    this.alerted = false;
    console.log(`[hive] hook server listening on ${sock}${adopted ? ' (taken back)' : recovered ? ' (recovered)' : ''}`);
    this.hive.appendLog({ kind: 'hooks', state: 'listening', path: sock, ...(recovered ? { recovered: true } : {}), ...(adopted ? { adopted: true } : {}) });
  }

  /** A bind (or verify) failed: say so where an operator can find it, schedule
   *  a retry, and — once the back-off is spent — toast once per outage. */
  private fail(sock: string, code: string, detail: string): void {
    this.lastError = code;
    const i = Math.max(0, this.bindAttempts - 1);
    // Loud through the back-off, then only when the reason changes: the beat
    // keeps retrying every 15 s, and a line per beat is 5,760 lines a day.
    if (i <= BIND_RETRY_MS.length || code !== this.loggedCode) {
      console.error(`[hive] hook socket bind FAILED (${code}) at ${sock}: ${detail} — attempt ${this.bindAttempts}. Until this recovers every agent hook is ALLOWED and no cost is recorded.`);
      this.hive.appendLog({ kind: 'hooks', state: 'bind-failed', path: sock, code, attempt: this.bindAttempts });
      this.loggedCode = code;
    }
    if (i < BIND_RETRY_MS.length) {
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.ensureListening(); }, BIND_RETRY_MS[i]);
      this.retryTimer.unref();
    } else if (!this.alerted) {
      this.alerted = true;
      this.notify({ kind: 'hooks-down', text: `Nothing is listening at ${sock} (${code}).` });
    }
  }

  /** One shim connection: a bounded, newline-delimited JSON frame in (#399),
   *  a JSON reply out. The ownership ping is answered here and never reaches
   *  handle(). */
  private serve(conn: Socket, listener: string): void {
    let pending = Buffer.alloc(0);
    // A frame over the limit: its head names the event; the rest is read to its newline and dropped.
    let head: Buffer | null = null;
    let tail = Buffer.alloc(0);
    let seen = 0;
    const keepTail = (b: Buffer): void => {
      tail = Buffer.concat([tail, b]);
      if (tail.length > HOOK_HEAD_BYTES) tail = tail.subarray(tail.length - HOOK_HEAD_BYTES);
    };
    const respond = (payload: HookPayload): void => {
      if (typeof payload.ping === 'string') { conn.end(JSON.stringify({ pong: payload.ping, instance: this.instanceId, listener })); return; }
      // `md-memory search|ask` (memorySearchClient.ts): a query for the app's search index, never a hook.
      const mdq = (payload as { md_memory?: unknown }).md_memory;
      if (mdq && typeof mdq === 'object') {
        const ask = this.memoryQuery;
        void (ask ? ask(mdq).catch(() => ({ ok: false })) : Promise.resolve({ ok: false }))
          .then((r) => { if (!conn.destroyed) conn.end(JSON.stringify({ md_memory: r })); });
        return;
      }
      let res: unknown = {};
      try { res = this.handle(payload); } catch { res = {}; }
      const steered = this.steersOut.get(payload);
      if (steered && conn.destroyed) { this.control?.returnSteer(steered.agentId, steered.text); return; }
      conn.end(JSON.stringify(res ?? {}), () => { if (steered) this.steerLanded(steered); });
    };
    const oversized = (): void => {
      const payload = salvageHookHead((head ?? Buffer.alloc(0)).toString('utf8'), tail.toString('utf8')) as HookPayload;
      head = null;
      tail = Buffer.alloc(0);
      if (!payload.hook_event_name) {
        this.hive.appendLog({ kind: 'hook-frame-rejected', reason: 'frame-too-large', bytes: seen, limit: MAX_HOOK_FRAME_BYTES });
        conn.destroy();
        return;
      }
      this.hive.appendLog({ kind: 'hook-frame-salvaged', bytes: seen, limit: MAX_HOOK_FRAME_BYTES, event: payload.hook_event_name, agentId: payload.agent_id ?? null });
      respond(payload);
    };
    conn.on('data', (chunk) => {
      if (head) {
        const nl = chunk.indexOf(0x0a);
        const part = nl === -1 ? chunk : chunk.subarray(0, nl);
        seen += part.length;
        keepTail(part);
        if (nl !== -1) oversized();
        return;
      }
      pending = Buffer.concat([pending, chunk]);
      const nl = pending.indexOf(0x0a);
      if (nl === -1) {
        if (pending.length > MAX_HOOK_FRAME_BYTES) {
          head = pending.subarray(0, HOOK_HEAD_BYTES);
          seen = pending.length;
          keepTail(pending);
          pending = Buffer.alloc(0);
        }
        return; // wait for the full line
      }
      // The byte limit covers the JSON payload and excludes its newline.
      if (nl > MAX_HOOK_FRAME_BYTES) {
        head = pending.subarray(0, HOOK_HEAD_BYTES);
        seen = nl;
        keepTail(pending.subarray(0, nl));
        pending = Buffer.alloc(0);
        oversized();
        return;
      }
      // Hook shims send one newline-delimited request per connection and stop writing.
      // conn.end() in respond() closes the connection after that single frame is handled.
      const frame = pending.subarray(0, nl).toString('utf8');
      let payload: HookPayload = {};
      try { payload = JSON.parse(frame); } catch { /* ignore */ }
      if (!payload || typeof payload !== 'object') payload = {};
      respond(payload);
    });
    conn.on('error', () => { /* shim hung up — ignore */ });
  }

  /** Connect to the path and ask who is there. An error before connecting is
   *  nobody, after it a stranger; no answer before the timeout is busy. */
  private probeDetail(sock: string, timeoutMs = this.probeTimeoutMs): Promise<ProbeResult> {
    return new Promise((resolve) => {
      let settled = false;
      let connected = false;
      let data = '';
      const nonce = randomUUID();
      const finish = (v: PathOwner, listener?: string): void => {
        if (!settled) { settled = true; resolve(listener ? { owner: v, listener } : { owner: v }); }
        try { c.destroy(); } catch { /* noop */ }
      };
      const c = createConnection(sock, () => { connected = true; c.write(JSON.stringify({ ping: nonce }) + '\n'); });
      c.setEncoding('utf8');
      c.on('data', (d) => { data += d; });
      c.on('end', () => {
        try {
          const r = JSON.parse(data) as { pong?: string; instance?: string; listener?: string };
          if (r.pong === nonce && r.instance === this.instanceId) finish('self', typeof r.listener === 'string' ? r.listener : undefined);
          else finish('other');
        } catch { finish('other'); }
      });
      c.on('error', () => finish(connected ? 'other' : 'nobody'));
      setTimeout(() => finish('busy'), timeoutMs).unref();
    });
  }

  /** Let go of the current listener. Closing it is right ONLY while the path
   *  still leads to our socket (or to nothing): libuv unlink(2)s the path by NAME
   *  on close, so closing a listener whose path a live stranger has since bound
   *  deletes THEIR socket — the app is up, hooks.sock is gone, every hook
   *  allows, nothing is logged (#277). In that case the handle is abandoned
   *  instead: unreachable by path, one fd, reclaimed at exit. */
  private detach(orphan: boolean): void {
    const s = this.server;
    this.server = null;
    this.mark = null;
    this.bound = null;
    if (!s) return;
    const id = this.listenerId ?? '';
    this.listenerId = null;
    if (orphan) {
      try { s.unref(); } catch { /* noop */ }
      this.orphans.push({ server: s, id });
      return;
    }
    try { s.close(); } catch { /* noop */ }
  }

  /** The SOCKET only. The #175 http listener is never stopped or restarted
   *  here (or by any re-bind above): it lives for the whole app run and only
   *  stopHttp() at quit closes it. */
  stop(): void {
    this.stopped = true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    // Synchronous (quit and relaunch paths cannot wait for a probe): the file
    // at the path is ours → close, and libuv removes it; missing → close, the
    // unlink is a no-op; a DIFFERENT file → someone else bound the path after
    // us, leave their socket alone and abandon ours.
    const sock = this.bound?.path ?? null;
    const now = sock && process.platform !== 'win32' ? markOf(sock) : null;
    const stranger = !!this.mark && !!now && !sameMark(this.mark, now);
    this.detach(stranger);
  }

  /** Bind the loopback HTTP listener once per app run (127.0.0.1, a free port).
   *  Resolves the endpoint, or null when it could not bind; every spawn then
   *  keeps the command hooks. Calling it again returns the same endpoint. */
  startHttp(): Promise<HookHttpEndpoint | null> {
    if (this.http) return Promise.resolve(this.httpEndpoint());
    return new Promise((resolve) => {
      const server = createHttpServer((req, res) => this.onHttp(req, res));
      this.http = server;
      server.on('error', (e) => {
        console.error('[hive] hook http listener error:', e);
        if (this.httpPort === null) resolve(null);
      });
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        this.httpPort = addr && typeof addr === 'object' ? addr.port : null;
        resolve(this.httpEndpoint());
      });
    });
  }

  /** The bound endpoint, or null before the listener is up. */
  httpEndpoint(): HookHttpEndpoint | null {
    return this.httpPort === null ? null : { port: this.httpPort, token: this.httpToken };
  }

  /** App quit only. See the `http` field for why stop() leaves it alone. */
  stopHttp(): void {
    try { this.http?.close(); } catch { /* noop */ }
    this.http = null;
    this.httpPort = null;
  }

  private httpTokenOk(header: string | undefined): boolean {
    const want = Buffer.from(`Bearer ${this.httpToken}`);
    const got = Buffer.from(header ?? '');
    return got.length === want.length && timingSafeEqual(got, want);
  }

  /** One hook per request: POST /hook/<agentId>, JSON body, JSON reply. Routed
   *  into the SAME handle() as the socket so the two paths cannot drift. */
  private onHttp(req: IncomingMessage, res: ServerResponse): void {
    const m = /^\/hook\/([^/?#]+)$/.exec(req.url ?? '');
    if (req.method !== 'POST' || !m) {
      res.writeHead(404).end();
      return;
    }
    if (!this.httpTokenOk(req.headers.authorization)) {
      // One line, never the token (neither ours nor what was sent).
      this.hive.appendLog({ kind: 'hook-http-rejected', reason: 'bad-token' });
      res.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    let over = false;
    let head = Buffer.alloc(0);
    let tail = Buffer.alloc(0);
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (head.length < HOOK_HEAD_BYTES) head = Buffer.concat([head, chunk.subarray(0, HOOK_HEAD_BYTES - head.length)]);
      tail = Buffer.concat([tail, chunk]);
      if (tail.length > HOOK_HEAD_BYTES) tail = tail.subarray(tail.length - HOOK_HEAD_BYTES);
      if (over) return;
      if (bytes > MAX_HTTP_HOOK_BYTES) { over = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      let payload: HookPayload = {};
      if (over) {
        // Too large to read whole: the head still names the event, so a tool's finish or a turn's end is not lost.
        payload = salvageHookHead(head.toString('utf8'), tail.toString('utf8')) as HookPayload;
        if (!payload.hook_event_name) {
          this.hive.appendLog({ kind: 'hook-frame-rejected', reason: 'frame-too-large', bytes, limit: MAX_HTTP_HOOK_BYTES });
          res.writeHead(413, { connection: 'close' }).end();
          return;
        }
        this.hive.appendLog({ kind: 'hook-frame-salvaged', bytes, limit: MAX_HTTP_HOOK_BYTES, event: payload.hook_event_name });
      } else {
        try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
      }
      chunks.length = 0;
      if (payload && typeof payload === 'object') {
        // What a tool gave back is never read here, and it is the large part (an image read is 300 KB and more).
        delete (payload as { tool_response?: unknown }).tool_response;
      }
      if (!payload || typeof payload !== 'object') payload = {};
      let urlId = '';
      try { urlId = decodeURIComponent(m[1]); } catch { /* an id that does not decode names no agent */ }
      // The shim's rule, exactly: a payload that names an agent keeps it (Claude's
      // own sub agent id, today), and the URL id only fills a missing one.
      if (!payload.agent_id) payload.agent_id = urlId || null;
      let out: unknown = {};
      try { out = this.handle(payload); } catch { out = {}; }
      // The CLI gave up on this hook and hung up: the steer goes back for the next one, not into a closed socket.
      const steered = this.steersOut.get(payload);
      if (steered && (res.destroyed || req.socket.destroyed)) { this.control?.returnSteer(steered.agentId, steered.text); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out ?? {}), () => { if (steered) this.steerLanded(steered); });
    });
    req.on('error', () => { /* client hung up, ignore */ });
  }

  /** The transcript file of an agent's CURRENT session, if any hook has fired. */
  transcriptPath(agentId: string): string | undefined {
    return this.transcriptPaths.get(agentId);
  }

  /** The latest context-window accounting for an agent (current tokens + the real
   *  window size), or undefined if no statusLine tick has fired for it yet. */
  contextFor(agentId: string): { tokens: number; limit: number; ts: number } | undefined {
    return this.contextById.get(agentId);
  }

  private handle(p: HookPayload): unknown {
    const agentId = p.agent_id ?? undefined;
    const event = p.hook_event_name ?? 'Unknown';
    // Autosend proof first, before any other work here can delay it.
    this.proof.note(agentId, event, p.prompt, { message: p.message, tool: p.tool_name });
    // The session and turn events as they arrive, so a hook lost in the CLI can be told from one lost here.
    // Tool events are left out: they add nothing to delivery and come by the hundred. A prompt's tail
    // length only, never its text.
    // One time for the log line and the live turn mark, so the next seed (core/turnLog.ts) knows them for the same turn.
    const ts = Date.now();
    if (LOGGED_HOOKS.has(event)) try {
      this.hive.appendLog({ kind: 'hook-seen', ts, event, agentId: agentId ?? null, ...(event === 'UserPromptSubmit' && typeof p.prompt === 'string' ? { tailLen: promptTail(p.prompt).length } : {}) });
    } catch { /* the log never affects the reply */ }
    // The floor's work card counts turns from memory (core/turnLog.ts), not from the log on each ask.
    if ((event === 'Stop' || event === 'StopFailure') && agentId) noteTurnEnd(agentId, ts);
    this.onEvent?.(agentId, event, p.message, p.tool_name, p.source);
    try {
      this.onFacts?.({ agentId, event, tool: p.tool_name, toolInput: p.tool_input, sessionId: p.session_id, agentType: p.agent_type, source: p.source });
    } catch { /* an observer must never affect the hook reply */ }
    // Rewind (main/checkpoints.ts): a turn begins (snapshot) or a tool ran (its files). Fire and forget.
    if (agentId && (event === 'UserPromptSubmit' || event === 'PostToolUse')) {
      try { this.onCheckpoint?.({ agentId, event, prompt: p.prompt, tool: p.tool_name, toolInput: p.tool_input, subAgent: !!p.agent_type }); } catch { /* never affects the reply */ }
    }
    if ((event === 'StopFailure' || event === 'Stop') && (p.error !== undefined || p.error_type !== undefined || p.error_details !== undefined)) {
      try { this.onTurnError?.(agentId, [p.error, p.error_type, p.error_details]); } catch { /* never affects the reply */ }
    }
    if (agentId && typeof p.transcript_path === 'string' && p.transcript_path) {
      this.transcriptPaths.set(agentId, p.transcript_path);
    }
    if (this.onUsageEvent && agentId && typeof p.transcript_path === 'string' && p.transcript_path
      && typeof p.session_id === 'string' && p.session_id
      && (event === 'PostToolUse' || event === 'Stop' || event === 'PostCompact')) {
      try {
        this.onUsageEvent({
          agentId,
          event,
          transcriptPath: p.transcript_path,
          sessionId: p.session_id,
          model: typeof p.model === 'string' ? p.model : ''
        });
      } catch { /* usage observation must never affect the hook reply */ }
    }

    // Status-line payloads carry the session's EXACT context accounting —
    // current tokens AND the real window size (200k vs 1M, which nothing else
    // exposes). Forward to the renderer for the agent-card context gauge.
    // Handled FIRST and returned early: this is pure telemetry from the
    // statusLine shim, not a real hook boundary — it must never trip the
    // HALT gate or feed the breaker's loop detector below. The early return
    // also (deliberately) skips recordSession for status ticks: a statusLine
    // payload's session_id adds nothing the real hooks don't already record,
    // and telemetry should never write to the registry. transcript_path IS
    // still captured above, where every payload shape benefits from it.
    // 0.5.3 bug 2(a): the model the agent is actually running. Claude Code sends
    // it on the status line and nowhere else, Codex on every hook payload, and
    // neither was read, so a `/model` inside the CLI never reached the sidebar.
    // BEFORE the Status return below: that tick is the only Claude source.
    const liveModel = liveModelOf(p);
    // A Super-savings swap is this launch only: the window would save it as the agent's model.
    if (agentId && liveModel && this.modelById.get(agentId) !== liveModel && !isSavingsSwapModel(agentId, liveModel)) {
      this.modelById.set(agentId, liveModel);
      this.getWebContents()?.send('hive:modelUpdate', { agentId, model: liveModel });
    }

    if (event === 'Status') {
      if (p.rate_limits && typeof p.rate_limits === 'object') {
        try { this.onRateLimits?.(agentId, p.rate_limits); } catch { /* the limits never affect a hook */ }
      }
      const cw = p.context_window;
      if (agentId && cw && typeof cw.total_input_tokens === 'number'
        && typeof cw.context_window_size === 'number' && cw.context_window_size > 0) {
        // Retain for main-side reads (voice get_agent_detail / list_agents) …
        this.contextById.set(agentId, {
          tokens: cw.total_input_tokens,
          limit: cw.context_window_size,
          ts: Date.now()
        });
        // … and forward live to the renderer's agent-card context gauge.
        this.getWebContents()?.send('hive:contextUpdate', {
          agentId,
          tokens: cw.total_input_tokens,
          limit: cw.context_window_size
        });
      }
      return {};
    }

    // 7C.3 — a graceful operator HALT overrides everything (incl. the inbox
    // drain below): stop the agent CLEANLY at this hook boundary rather than
    // killing the PTY. session_id is in the payload for a later --resume.
    // A one-shot stop asked by urgent STOP mail (main/midTurnMail.ts) rides the same reply, once: consumed here so
    // the wake that then types the mail is not refused as well.
    const ctl = this.control;
    if (agentId && ctl && (ctl.shouldHalt(agentId) || ctl.haltPending(agentId))) {
      const standing = ctl.shouldHalt(agentId);
      const once = ctl.consumeHalt(agentId);
      this.emit(agentId, event, p);
      return { continue: false, stopReason: standing ? 'Halted by the operator from the floor.' : (once ?? 'Halted by the operator from the floor.') };
    }

    // Capture the Claude Code session id for idempotent --resume + cost dedup
    // (Lane A #6.6a). Cheap: recordSession writes only when it changes.
    if (agentId && p.session_id) this.hive.recordSession(agentId, p.session_id);

    // CostSample — synthesized by the proxy-bridge sidecar (qwen) on every
    // response with usage. Persist it to the SAME cost ledger as Claude's OTel
    // path, keyed by the synthesized session_id, then return early so cost stays
    // OUT of the Claude-only OTel/breaker/drain paths below. `usd` is the fallback
    // per-model estimate (a local model normally costs ~$0, but the row keeps the
    // accounting schema uniform). Pure telemetry — never feeds the loop detector.
    if (event === 'CostSample') {
      if (agentId && p.session_id) {
        const input = p.input ?? 0;
        const output = p.output ?? 0;
        const cacheRead = p.cache_read ?? 0;
        const cacheCreation = p.cache_creation ?? 0;
        this.hive.appendCostLedger({
          agentId,
          sessionId: p.session_id,
          ts: Date.now(),
          input,
          output,
          cacheRead,
          cacheCreation,
          model: liveModel ?? '',
          usd: estimateCostUsd(liveModel, {
            inputTokens: input,
            outputTokens: output,
            cacheReadTokens: cacheRead,
            cacheWriteTokens: cacheCreation
          })
        });
      }
      return {};
    }

    // Feed the breaker its hook-derived loop signal: a tool that actually ran.
    // A repeated identical (name+input) PostToolUse is the runaway-loop tell.
    if (event === 'PostToolUse' && agentId) {
      this.breaker?.recordToolUse(agentId, p.tool_name, p.tool_input);
    }

    // A human just spoke to this agent (issue #376): stamp the third progress
    // clock the no-progress arm reads. A conversation is prose in, prose out —
    // no hive file changes, no tool spans — which the arm otherwise reads as
    // "generating tokens without coordinating". A runaway loop is ONE prompt
    // followed by many tool calls, so this clock goes stale exactly when it
    // should and blinds nothing.
    if (event === 'UserPromptSubmit' && agentId) {
      this.breaker?.recordUserPrompt(agentId);
    }

    // Compaction exemption (issue #109): PreCompact opens it so the compaction
    // token burst can't trip the Δoutput arms; PostCompact — or any SessionStart,
    // since a fresh session makes in-flight compaction state moot — closes it
    // down to the trailing grace (a no-op when nothing was compacting).
    if (event === 'PreCompact' && agentId) this.breaker?.recordCompactStart(agentId);
    if ((event === 'PostCompact' || event === 'SessionStart') && agentId) {
      this.breaker?.recordCompactEnd(agentId);
    }

    // Session checkpoints (plan 2026-12-09, shared/sessionCheckpoint.ts): the clock sees every
    // boundary here (before the Stop return below) and says when to ask for a handoff update.
    let checkpointWhy: CheckpointReason | null = null;
    if (agentId) {
      try {
        checkpointWhy = this.checkpoints.note(agentId, event, Date.now(), { ctx: this.contextFor(agentId), compactPending: this.compactPending?.(agentId) ?? false });
      } catch { checkpointWhy = null; }
    }

    if ((event === 'Stop' || event === 'SubagentStop') && agentId) {
      // Full Build: the manager's turn ended with checklist items open and nothing in flight, so he
      // goes on. Before the stop_hook_active check on purpose: the build keeps its own turn counter
      // and loop guard (shared/fullBuild.ts onManagerStop), which is what ends the chain.
      if (event === 'Stop' && this.stopContinuation) {
        let more: string | null = null;
        try { more = this.stopContinuation(agentId); } catch { more = null; }
        if (more) { this.emit(agentId, event, p); return { decision: 'block', reason: more }; }
      }
      // Respect any upstream Stop hook that already re-entered this boundary.
      if (p.stop_hook_active) { this.emit(agentId, event, p); return {}; }
      // Never turn unread hive mail into a forced continuation at Stop. That old
      // path bypassed terminal-draft/HITL safety and could spend credits while a
      // user was answering a question. Inbox files remain durable; the renderer
      // wakes the agent later through its guarded idle-only delivery path.
      // Every turn of every agent ends here (60 in a day of the owner's log): an info event,
      // off by default in the notifier's settings.
      this.notify({ kind: 'agent-finished', agentId });
      this.emit(agentId, event, p);
      return {};
    }

    // 7C.1 — HITL gate: deny a tool call at the PreToolUse boundary when the
    // agent is paused or this tool is gated. Race-free (immediate return, no
    // renderer round-trip → can't hit the shim timeout). Slow human APPROVAL is
    // deliberately left to Claude's native permission prompt.
    if (event === 'PreToolUse' && agentId && this.control) {
      const d = this.control.toolDecision(agentId, p.tool_name ?? '');
      if (d.deny) {
        this.emitControl(agentId, p.tool_name, d.reason);
        this.emit(agentId, event, p);
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: d.reason ?? 'Denied by operator.'
          }
        };
      }
    }

    // 7C.2 — mid-run steering: inject queued operator guidance as context on the
    // next eligible hook (no fragile typing into the TUI). Delivered once.
    // Merged with the roster line below so the two injections never displace each
    // other (only ONE additionalContext can be returned per hook).
    let steer: string | null = null;
    if ((event === 'UserPromptSubmit' || event === 'PostToolUse') && agentId && this.control) {
      steer = this.control.takeSteer(agentId) ?? null;
      if (steer) this.steersOut.set(p, { agentId, event, text: steer });
    }

    // Keep god's roster CURRENT. fleet.json is always fresh on disk, but god's
    // context is not: after a restart it resumes a transcript describing the old
    // floor and messages agents that are long gone. Push the live roster in as
    // additionalContext at the start of each session and on every prompt, so god
    // knows the floor all the time instead of only when it remembers to Read.
    // God-only and one line — every other agent is unaffected.
    const wantsRoster = (event === 'SessionStart' || event === 'UserPromptSubmit')
      && !!agentId && this.hive.isGod(agentId);
    // Hand the roster the LIVE context-window occupancy (contextById) so each
    // agent line can carry a `ctx NN%` — god then sees whose context is nearly
    // full when it routes work, instead of guessing from cumulative token spend.
    // In parts when the hive gives them (shared/rosterDelta.ts), so a changed roster can go as its changed rows.
    const rosterParts = wantsRoster && this.hive.rosterParts ? this.hive.rosterParts((id) => this.contextFor(id)) : null;
    let roster = rosterParts ? composeRoster(rosterParts)
      : wantsRoster ? this.hive.rosterContext((id) => this.contextFor(id))
      : null;
    // Owner, 2026-12-08 (save tokens, keep quality): the full roster only when something in it
    // that matters changed (shared/rosterSignature.ts), at every session start (a compact or a
    // clear is one), and at least every half hour; a one-line note on the turns between.
    if (roster && agentId) {
      const sessionId = p.session_id ?? null;
      const sig = rosterSignature(roster);
      const last = this.deliveredRosterByAgent.get(agentId);
      const now = Date.now();
      if (event === 'UserPromptSubmit' && last && last.sessionId === sessionId && last.sig === sig && now - last.at < ROSTER_REFRESH_MS) {
        // Plan 9 Dec, Phase 3: the [ATTENTION] line rides every turn, unchanged roster or not.
        const attention = attentionOf(roster);
        roster = attention ? `${attention}\n${ROSTER_UNCHANGED}` : ROSTER_UNCHANGED;
      } else {
        // Owner, 2026-12-09: within the same session and the refresh window, a changed roster goes as
        // its changed, new and gone rows when that is clearly smaller; the full one stays the fallback.
        const delta = event === 'UserPromptSubmit' && rosterParts && last?.seen && last.sessionId === sessionId && now - last.at < ROSTER_REFRESH_MS
          ? rosterDelta(last.seen, rosterParts) : null;
        const seen = rosterParts ? rosterSeen(rosterParts) : undefined;
        if (delta && last && delta.length < roster.length * 0.6) {
          roster = delta;
          this.deliveredRosterByAgent.set(agentId, { sessionId, sig, at: last.at, seen });
        } else {
          this.deliveredRosterByAgent.set(agentId, { sessionId, sig, at: now, seen });
        }
      }
    }

    // Standing goal (hire Briefing) — durable roster field, re-read every cycle so
    // an Edit Agent save is picked up on the next UserPromptSubmit without
    // restarting the worker. Deliver it once at SessionStart, then only when its
    // value changes; repeating an unchanged briefing on every prompt can make it
    // one of the largest elements in a long transcript. Kept out of
    // --append-system-prompt (volatile-free cache invariant); lives on the live
    // hook channel instead.
    const wantsGoal = (event === 'SessionStart' || event === 'UserPromptSubmit') && !!agentId;
    const goalRaw = wantsGoal ? (this.getStandingGoal?.(agentId) ?? null) : null;
    let goal: string | null = null;
    if (wantsGoal) {
      const sessionId = p.session_id ?? null;
      const delivered = this.deliveredGoalByAgent.get(agentId);
      const newSession = !delivered || delivered.sessionId !== sessionId;
      const changed = !!delivered && delivered.sessionId === sessionId && delivered.goal !== goalRaw;
      if (event === 'SessionStart' || newSession || changed) {
        this.deliveredGoalByAgent.set(agentId, { sessionId, goal: goalRaw });
        if (goalRaw) {
          goal = `<goal>\n${goalRaw}\n</goal>`;
        } else if (changed && delivered?.goal) {
          // Silence would leave the old briefing alive in the model's context.
          // Explicitly revoke it when the operator clears the durable field.
          goal = '<goal>\n[Cleared by the operator. Stop following the previous standing goal.]\n</goal>';
        }
      }
    }

    // Response style (v0.4.10) — the house brief for HOW to answer, user editable
    // in Settings and read fresh from the config on every boundary, so a save
    // reaches every hooks-bridge engine (claude, codex, gemini, grok) on its next
    // turn with NO restart. The two engines with no hook bridge (cursor, copilot)
    // get the identical block prepended to the text typed into their PTY by
    // useHive.ts; both sides render through renderResponseStyle so they cannot
    // drift. Every agent gets one — an absent/empty config value normalizes to
    // the shipped default rather than to nothing.
    //
    // CACHE: this string is re-sent on every UserPromptSubmit, so it must be
    // volatile free. shared/responseStyle.ts reads no clock, no counter and no
    // agent id, which is why the same brief renders byte identical turn after
    // turn. Same discipline as injectedPrompt()'s cache-invariance note.
    const wantsStyle = (event === 'SessionStart' || event === 'UserPromptSubmit') && !!agentId;
    let style = wantsStyle ? renderResponseStyle(this.getConfig().responseStyle) : null;
    // Savings mode: an agent's line rides inside the style, so a flip changes the text and the
    // brief goes again on the next turn. The god's line goes beside the manager-mode line instead.
    if (style && agentId && !this.hive.isGod(agentId)) {
      const line = this.savingsLine(agentId, p.session_id ?? null, false, event);
      if (line) style = style.replace(`</${RESPONSE_STYLE_TAG}>`, `${line}\n</${RESPONSE_STYLE_TAG}>`);
    }
    // Owner, 2026-12-09 (smaller turns): like the goal, the style is given at every session start (a
    // compact or a clear is one), in a new session and when the owner changes it, not on every prompt:
    // each copy stayed in the transcript. An edit still reaches the next turn with no restart.
    if (style && agentId) {
      const sessionId = p.session_id ?? null;
      const last = this.deliveredStyleByAgent.get(agentId);
      if (event === 'UserPromptSubmit' && last && last.sessionId === sessionId && last.text === style) style = null;
      else this.deliveredStyleByAgent.set(agentId, { sessionId, text: style });
    }

    // The manager's mode (plan 2026-12-09 phase 4, shared/managerMode.ts): ONE
    // fixed line per mode, god only, on the same boundaries as the roster. It
    // lives here and not in the cached prompt prefix, and it reads only the
    // config's mode, so it is byte identical turn after turn until the owner
    // switches modes (Settings or the top bar); the switch reaches the next turn.
    const godSavings = wantsRoster && agentId ? this.savingsLine(agentId, p.session_id ?? null, true, event) : null;
    const mode = wantsRoster ? [managerModeLine(this.getConfig().managerMode), godSavings].filter(Boolean).join('\n') : null;
    // Owner, 2026-12-09: the wide modes only asked; name the members left without a card, once per change.
    let idle: string | null = null;
    if (wantsRoster && agentId) {
      const got = idleTeamContext(this.hive, String(this.getConfig().managerMode ?? ''));
      const sessionId = p.session_id ?? null;
      const last = this.deliveredIdleByAgent.get(agentId);
      if (got && (event === 'SessionStart' || !last || last.sessionId !== sessionId || last.sig !== got.sig)) {
        idle = got.text;
        try { this.hive.appendLog({ kind: 'idle-team-note', agentId, sig: got.sig }); } catch { /* never breaks the reply */ }
      }
      this.deliveredIdleByAgent.set(agentId, { sessionId, sig: got?.sig ?? null });
    }
    // Super Plus (plan 2026-12-10): name the open cards with no reviewer on another engine, once per change.
    let team: string | null = null;
    if (wantsRoster && agentId) {
      const got = teamCheckContext(this.hive, String(this.getConfig().managerMode ?? ''));
      const sessionId = p.session_id ?? null;
      const last = this.deliveredTeamCheckByAgent.get(agentId);
      if (got && (event === 'SessionStart' || !last || last.sessionId !== sessionId || last.sig !== got.sig)) {
        team = got.text;
        try { this.hive.appendLog({ kind: 'team-check-note', agentId, sig: got.sig }); } catch { /* never breaks the reply */ }
      }
      this.deliveredTeamCheckByAgent.set(agentId, { sessionId, sig: got?.sig ?? null });
    }

    // PreInvocation is EVERY model step in Antigravity. Give identity only
    // at the first boundary of a session. Its conversationId reaches us as
    // session_id; Codex/Grok also report SessionStart on clear. An explicit
    // clear re-arms even an engine that keeps the same session id.
    if (agentId && (event === 'SessionEnd' || (event === 'SessionStart' && p.source === 'clear'))) {
      this.deliveredIdentityByAgent.delete(agentId);
    }
    let identity: string | null = null;
    if (agentId && (event === 'SessionStart' || event === 'UserPromptSubmit' || event === 'PreInvocation')) {
      const delivered = this.deliveredIdentityByAgent.get(agentId);
      // A hook omitting the id is not evidence of a new session.
      const sessionId = p.session_id ?? delivered ?? null;
      if (!this.deliveredIdentityByAgent.has(agentId) || sessionId !== delivered) {
        identity = this.hive.sessionIdentity?.(agentId) ?? null;
        if (identity) this.deliveredIdentityByAgent.set(agentId, sessionId);
      }
    }

    // The project brief (plan 2026-12-09, main/projectBriefStore.ts): the facts of the project this
    // agent works on (its open card's project, else its one team) and the latest decisions. Given at
    // every session start (a compact or a clear is one) and then only when it changed, so the facts
    // that used to arrive as follow-up mail are in the agent's next turn and an unchanged brief
    // costs nothing. Per-turn context only: the cached prompt prefix never moves.
    let brief: string | null = null;
    if (agentId && (event === 'SessionStart' || event === 'UserPromptSubmit')) {
      const got = projectBriefContext(this.hive, agentId);
      const sessionId = p.session_id ?? null;
      const sig = got ? `${got.projectId}:${briefSignature(got.text)}` : null;
      const last = this.deliveredBriefByAgent.get(agentId);
      if (got && (event === 'SessionStart' || !last || last.sessionId !== sessionId || last.sig !== sig)) brief = got.text;
      this.deliveredBriefByAgent.set(agentId, { sessionId, sig });
    }
    // The checkpoint ask (shared/handoff.ts checkpointRequestText), when the clock above said so.
    let checkpoint: string | null = null;
    if (agentId && checkpointWhy) {
      try {
        checkpoint = checkpointRequestText(checkpointWhy, handoffPathOf(this.hive.inboxPath(agentId)).replace(/\\/g, '/'));
        this.hive.appendLog({ kind: 'checkpoint-asked', agentId, reason: checkpointWhy });
      } catch { /* the ask and its log never break the reply */ }
    }

    if (steer || roster || goal || style || identity || mode || brief || idle || team || checkpoint) {
      this.emit(agentId, event, p);
      return {
        hookSpecificOutput: {
          hookEventName: event,
          // ORDER, deliberately: style, stable identity, the manager's mode (one
          // fixed line per mode, so it sits with the stable pieces), roster, goal, steer.
          //  - The style leads because it is the only invariant piece. It is the
          //    same text on every turn for every agent, so putting it ahead of the
          //    roster (whose token/cost/ctx numbers move every turn) keeps the
          //    stable prefix of this block stable.
          //  - The style is HOW to answer and the goal is WHAT to do, so the goal
          //    sits closer to the work: a standing tone brief must never read as
          //    if it outranks the mission.
          //  - The steer stays last, where it already was. It is the operator
          //    speaking about THIS turn, and the most immediate instruction is
          //    the one that should be read last.
          //  - The project brief sits with the goal (WHAT to do, and the facts it rests on); the
          //    checkpoint ask comes just before the steer: it is about this turn too.
          //  - The team check (Super Plus) follows the idle note: both are the manager's staffing notes.
          additionalContext: [style, identity, mode, roster, goal, brief, idle, team, checkpoint, steer].filter(Boolean).join('\n\n')
        }
      };
    }

    // A Notification hook: the agent's CLI asks for a permission (approval), asks a question of
    // its own (elicitation), or sits waiting at its prompt (idle, every turn: info only). The
    // permission itself is answered in the agent's own session; the toast takes the owner there.
    if (event === 'Notification') {
      const kind = notificationKind(p.notification_type, p.message);
      if (kind) this.notify({ kind, agentId, text: kind === 'approval' || kind === 'question' ? p.message : undefined });
    }

    // Forward everything else to the renderer so avatars reflect real activity.
    this.emit(agentId, event, p);
    return {};
  }


  /** Tell the owner (the app's notifier, main/notifier.ts, decides whether and how: its
   *  categories, the notifications switch, quiet hours, focus, batching). Only that is up to the
   *  host; the hive:hookEvent emit is always sent so avatars/UI stay live regardless.
   *  Best-effort: never throw into the hook. */
  private notify(ev: HookAttention): void {
    try {
      this.notifier?.(ev);
    } catch { /* no notifier, or it failed: the hook goes on */ }
  }

  /** How the owner is told: the host's business. The app hands its notifier; with none set,
   *  nothing is shown and the hook goes on. */
  private notifier: ((ev: HookAttention) => void) | null = null;
  setNotifier(notifier: ((ev: HookAttention) => void) | null): void {
    this.notifier = notifier;
  }

  /** Tell the renderer a tool call was gated/denied (#7C.1) so it can surface it
   *  (toast / control strip) — distinct from the avatar hook stream. */
  private emitControl(agentId: string, tool: string | undefined, reason: string | undefined): void {
    this.getWebContents()?.send('control:approvalRequest', { agentId, tool, reason });
  }

  /** A steer's proof: the reply that carries it was written to the CLI. A steer is never typed, so this is its
   *  pty-submit line, and the window says delivered only from here. Never the text. */
  private steerLanded(s: { agentId: string; event: string; text: string }): void {
    this.hive.appendLog({ kind: 'pty-submit', agentId: s.agentId, source: 'steer', chars: s.text.length, event: s.event, proof: 'hook', outcome: 'submitted' });
    this.getWebContents()?.send('hive:steerLanded', { agentId: s.agentId, tail: promptTail(s.text) });
    try { this.onSteerLanded?.(s.agentId, s.text); } catch { /* an observer never affects delivery */ }
  }
  /** Observer of each steer whose reply was written to the CLI: mid-turn mail (main/midTurnMail.ts) files the
   *  message it carried at the turn's end from here. */
  private onSteerLanded?: (agentId: string, text: string) => void;
  setSteerLandedObserver(cb: ((agentId: string, text: string) => void) | undefined): void {
    this.onSteerLanded = cb;
  }

  private emit(agentId: string | undefined, event: string, p: HookPayload, blocked = false): void {
    // A to-do list write (TodoWrite, Codex update_plan): its counts only, never the items' text.
    const todo = todoCounts(p.tool_name, p.tool_input);
    const payload = {
      agentId,
      event,
      tool: p.tool_name,
      notificationType: p.notification_type,
      source: p.source,
      message: p.message,
      blocked,
      ...(event === 'UserPromptSubmit' && typeof p.prompt === 'string' ? { promptTail: promptTail(p.prompt) } : {}),
      ...(todo ? { todo } : {})
    };
    if (!validateHookEvent(payload)) {
      console.warn('[hive] rejected invalid hook event:', event);
      return;
    }
    this.getWebContents()?.send('hive:hookEvent', payload);
  }
}
