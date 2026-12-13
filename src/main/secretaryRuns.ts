/**
 * The secretary's follow-up runner. Each meeting member's follow-up question is answered by its own headless
 * Claude Code run (`claude -p`), at most SECRETARY_PARALLEL at once; a run is killed at its deadline or when its
 * meeting is cancelled. The prompt goes on stdin, never in argv: argv holds fixed words and a model id that
 * matches MODEL_ID only (a Windows `.cmd` shim runs through a shell). Every job's onDone fires exactly once.
 *
 * The real `start` (spawnEngineRun below) and `engine` are wired in src/main/index.ts; this class only queues,
 * starts, times and ends.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { hardKillTree } from './procKill';

export interface RunHandle { done: Promise<string | null>; kill(): void }

export interface SecretaryRunsDeps {
  /** Start one engine run: fixed argv, the prompt written to stdin then closed. null when it cannot start. */
  start(bin: string, args: string[], stdin: string, cwd: string): RunHandle | null;
  /** The secretary's program and model from the roster, or null when there is no secretary or no program. */
  engine(): { bin: string; model?: string } | null;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
  /** The clock, for a queued job whose deadline passed while it waited. Date.now when left out. */
  now?: () => number;
  /** One start at a time per Claude account folder (accountStartGate.ts, owner 2026-12-12): resolves when this run
   *  may start (`refused`: the app is quitting, it never starts); `release()` when it ended or could not start, or
   *  the gate's own 20 s cap. `runId` is this run's own (never shared by two runs). Left out: no wait. */
  turn?: (runId: string, bin: string, args: string[]) => Promise<{ refused?: boolean; release(): void }>;
}

export interface SecretaryJob {
  meetingId: string;
  q: number;
  prompt: string;
  cwd: string;
  until: number;
  now: number;
  onDone(answer: string | null): void;
}

export const SECRETARY_PARALLEL = 4;
export const RUN_OUTPUT_MAX = 64_000;

/** The only model ids that may go into argv: the plan's pattern, and never one that starts with `-`, so it can never
 *  read as a flag. */
const MODEL_ID = /^(?!-)[A-Za-z0-9._\[\]:-]{1,80}$/;
/** setTimeout's longest delay; a longer one fires at once, so a far deadline is held to this. */
const TIMER_MAX_MS = 0x7fffffff;
/** The fixed words of every run. Nothing else ever goes into argv but `--model <id>`. Web search and fetch are
 *  pre-approved, nothing else: reads inside the run's folder stay allowed by Claude Code's own default, and a read
 *  outside it needs a permission no one can give in `-p`. The tools that run commands (PowerShell too) or write files
 *  are refused outright (Ruling 11). `--strict-mcp-config` loads none of the user's MCP servers, and
 *  `--permission-mode default` keeps a user's own defaultMode (bypassPermissions) from opening everything. */
const FIXED_ARGS: readonly string[] = [
  '-p', '--output-format', 'text', '--permission-mode', 'default', '--strict-mcp-config',
  '--allowedTools', 'WebSearch,WebFetch',
  '--disallowedTools', 'Bash,PowerShell,Edit,MultiEdit,Write,NotebookEdit'
];

interface Entry {
  job: SecretaryJob;
  timer: unknown;
  handle: RunHandle | null;
  settled: boolean;
}

export class SecretaryRuns {
  private readonly queue: Entry[] = [];
  private readonly live = new Set<Entry>();
  private runSeq = 0;

  constructor(private readonly deps: SecretaryRunsDeps) {}

  /** Queue one run; `onDone(text | null)` is called exactly once (null: failed, killed or timed out). */
  enqueue(job: SecretaryJob): void {
    const entry: Entry = { job, timer: undefined, handle: null, settled: false };
    const left = job.until - job.now;
    if (!(left > 0) || !this.deps.engine()) { this.finish(entry, null); return; }
    entry.timer = this.deps.setTimer(() => this.expire(entry), Math.min(left, TIMER_MAX_MS));
    this.queue.push(entry);
    this.pump();
  }

  /** Kill every running and queued run of a meeting; their onDone(null) fire. */
  cancel(meetingId: string): void {
    const hit = [...this.live, ...this.queue].filter((e) => e.job.meetingId === meetingId);
    for (const e of hit) this.stop(e);
    this.pump();
  }

  /** Kill every running and queued run of every meeting (the owner's Stop all, the app quitting); each onDone(null)
   *  fires once. */
  cancelAll(): void {
    for (const e of [...this.live, ...this.queue]) this.stop(e);
  }

  running(): number {
    return this.live.size;
  }

  /** The deadline: a queued job is answered null without starting, a running one is killed. */
  private expire(entry: Entry): void {
    if (entry.settled) return;
    this.stop(entry);
    this.pump();
  }

  /** End one job now: kill it if it runs, drop it if it waits, onDone(null). */
  private stop(entry: Entry): void {
    if (entry.settled) return;
    if (entry.handle) { try { entry.handle.kill(); } catch { /* already gone */ } }
    this.finish(entry, null);
  }

  /** Start queued jobs while there is a free slot. */
  private pump(): void {
    while (this.live.size < SECRETARY_PARALLEL && this.queue.length > 0) {
      const entry = this.queue.shift() as Entry;
      if (entry.settled) continue;
      this.begin(entry);
    }
  }

  private begin(entry: Entry): void {
    const now = this.deps.now ? this.deps.now() : Date.now();
    if (now >= entry.job.until) { this.finish(entry, null); return; }
    const engine = this.deps.engine();
    if (!engine || !engine.bin) { this.finish(entry, null); return; }
    const args = [...FIXED_ARGS];
    if (typeof engine.model === 'string' && MODEL_ID.test(engine.model)) args.push('--model', engine.model);
    if (!this.deps.turn) { this.run(entry, engine.bin, args, null, false); return; }
    // Its account's turn first: the run keeps its slot while it waits, and the deadline and a cancel still end it.
    this.live.add(entry);
    let turn: Promise<{ refused?: boolean; release(): void } | null>;
    try { turn = Promise.resolve(this.deps.turn(`secretary:${entry.job.meetingId}:${entry.job.q}:${++this.runSeq}`, engine.bin, args)); } catch { turn = Promise.resolve(null); }
    turn.then(
      (t) => {
        if (entry.settled) { t?.release(); return; }
        if (t?.refused) { this.finish(entry, null); this.pump(); return; }
        this.run(entry, engine.bin, args, t, true);
      },
      () => { if (!entry.settled) this.run(entry, engine.bin, args, null, true); }
    );
  }

  /** Start the run now; its account turn (if any) ends with it. `later`: not inside pump's loop, so pump again. */
  private run(entry: Entry, bin: string, args: string[], turn: { release(): void } | null, later: boolean): void {
    const free = (): void => { try { turn?.release(); } catch { /* the gate's own trouble */ } };
    let handle: RunHandle | null = null;
    try { handle = this.deps.start(bin, args, entry.job.prompt, entry.job.cwd); } catch { handle = null; }
    if (!handle) { free(); this.finish(entry, null); if (later) this.pump(); return; }
    entry.handle = handle;
    this.live.add(entry);
    let done: Promise<string | null>;
    try { done = Promise.resolve(handle.done); } catch { done = Promise.resolve(null); }
    done.then(
      (text) => { free(); this.finish(entry, answerOf(text)); this.pump(); },
      () => { free(); this.finish(entry, null); this.pump(); }
    );
  }

  /** The one place onDone fires: once per job, timer cleared, the job out of the queue and the slots. */
  private finish(entry: Entry, answer: string | null): void {
    if (entry.settled) return;
    entry.settled = true;
    if (entry.timer !== undefined) this.deps.clearTimer(entry.timer);
    this.live.delete(entry);
    const at = this.queue.indexOf(entry);
    if (at !== -1) this.queue.splice(at, 1);
    try { entry.job.onDone(answer); } catch { /* the caller's trouble must not stall the queue */ }
  }
}

/** Bytes of a run's output read at most; past it the run is killed and counts as failed. */
const RUN_BYTES_MAX = 1024 * 1024;

/**
 * Start one engine run as usageLimits.ts runEngine does: no window; a Windows `.cmd`/`.bat` shim through the shell
 * (Node refuses one without), and then killed with its tree (hardKillTree), so the slot's process really ends. `args`
 * are SecretaryRuns' fixed words (and a checked model id), never a person's text: the prompt is written to stdin,
 * which is then closed. `done` resolves with what it printed on a clean exit, else null; null when it cannot start.
 */
export function spawnEngineRun(bin: string, args: string[], stdin: string, cwd: string, env: Record<string, string>): RunHandle | null {
  const viaShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  let child: ChildProcess;
  try {
    child = spawn(viaShell ? `"${bin}"` : bin, args, { cwd, env, shell: viaShell, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  } catch { return null; }
  // Once only: the output cap is passed on every chunk that follows.
  let killed = false;
  const kill = (): void => {
    if (killed || child.exitCode !== null || child.signalCode !== null) return;
    killed = true;
    if (viaShell && child.pid) hardKillTree(child.pid);
    else { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  };
  const done = new Promise<string | null>((resolve) => {
    let settled = false;
    const end = (v: string | null): void => { if (!settled) { settled = true; resolve(v); } };
    const chunks: Buffer[] = [];
    let seen = 0;
    child.stdout?.on('data', (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > RUN_BYTES_MAX) { kill(); end(null); return; }
      chunks.push(chunk);
    });
    child.on('error', () => end(null));
    child.on('close', (code) => end(code === 0 ? Buffer.concat(chunks).toString('utf8') : null));
  });
  child.stdin?.on('error', () => { /* the run ended before it read its prompt: done says so */ });
  try { child.stdin?.end(stdin, 'utf8'); } catch { /* as above */ }
  return { done, kill };
}

/** Variables that name a hive agent (who it is, its folder, the hive, its hook socket) or carry its access to the
 *  integrations broker: `AGENT_*`, `HIVE_*` and `MD_BROKER_*`, in any case (Windows ignores it). */
const HIVE_IDENTITY = /^(AGENT_|HIVE_|MD_BROKER_)/i;

/**
 * The environment of a follow-up run: `base` (an agent terminal's, ptyManager.childEnv) without any hive identity or
 * broker access (Ruling 11), so the run can neither act as an agent, find the hive's mail through its variables, nor
 * reach the integrations broker.
 */
export function runEnv(base: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (!HIVE_IDENTITY.test(k)) out[k] = v;
  return out;
}

/** What a run printed, cut to RUN_OUTPUT_MAX; null when it printed nothing. */
function answerOf(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  return trimmed.length > RUN_OUTPUT_MAX ? trimmed.slice(0, RUN_OUTPUT_MAX) : trimmed;
}
