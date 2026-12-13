/**
 * One start at a time per Claude account folder (owner, 2026-12-12). Starts with the same key
 * (shared/claudeAccountKey.ts) run one after another. The next start waits until the one before it:
 *  - sent a hook that proves an API round trip finished (RELEASE_HOOKS: PreToolUse, PostToolUse, Stop, StopFailure).
 *    Not SessionStart or UserPromptSubmit: Claude Code may refresh its token lazily, on its first API request, which
 *    is after both;
 *  - or its process exited, or its spawn failed (a headless run: it ended or could not start);
 *  - or ACCOUNT_START_CAP_MS (20 s) passed since it was started,
 * whichever comes first. Starts with other keys, or with none, never wait. `close()` (the app quitting) refuses every
 * waiting start and every later one.
 *
 * The clock and timers are injected so the order is unit-tested (test/account-start-gate.test.cjs).
 */

export const ACCOUNT_START_CAP_MS = 20_000;

/** The hooks that come only after an API request came back. */
export const RELEASE_HOOKS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse', 'Stop', 'StopFailure']);

export interface GateTimers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface StaggeredStart { kind: 'start-staggered'; agentId: string; key: string; waitedMs: number }

/** A start's turn on its key. `refused`: the app is quitting, do not start. `failed()` when the spawn did not start,
 *  `release()` when the run is over (a headless run that ended): the next start goes now. Both are the same act; a
 *  second call does nothing. */
export interface StartTurn { refused: boolean; failed(): void; release(): void }

interface Holder { agentId: string; timer: unknown }
interface Waiter { agentId: string; enteredAt: number; grant: (turn: StartTurn) => void }

const NO_TURN: StartTurn = { refused: false, failed: () => undefined, release: () => undefined };
const REFUSED: StartTurn = { refused: true, failed: () => undefined, release: () => undefined };

const realTimers: GateTimers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
};

export class AccountStartGate {
  private readonly timers: GateTimers;
  private readonly capMs: number;
  private readonly log: (e: StaggeredStart) => void;
  private readonly holders = new Map<string, Holder>();
  private readonly queues = new Map<string, Waiter[]>();
  private closed = false;

  constructor(opts: { timers?: GateTimers; capMs?: number; log?: (e: StaggeredStart) => void } = {}) {
    this.timers = opts.timers ?? realTimers;
    this.capMs = opts.capMs ?? ACCOUNT_START_CAP_MS;
    this.log = opts.log ?? (() => undefined);
  }

  /** Wait for this start's turn on `key` (at once for a null key or a free one; refused once closed). */
  enter(key: string | null, agentId: string): Promise<StartTurn> {
    if (this.closed) return Promise.resolve(REFUSED);
    if (!key) return Promise.resolve(NO_TURN);
    // The same agent started again: its old run is being replaced, so its hold ends here.
    const held = this.holders.get(key);
    if (held && held.agentId === agentId) this.release(key, held);
    const queue = this.queues.get(key) ?? [];
    if (!this.holders.has(key) && queue.length === 0) return Promise.resolve(this.take(key, agentId));
    return new Promise<StartTurn>((grant) => {
      queue.push({ agentId, enteredAt: this.timers.now(), grant });
      this.queues.set(key, queue);
    });
  }

  /** A hook of the agent: one of RELEASE_HOOKS means its first API round trip is done, so the next start may go. */
  noteHook(agentId: string, event: string | undefined): void {
    if (event && RELEASE_HOOKS.has(event)) this.releaseAgent(agentId);
  }

  /** The agent's process exited: the next start on its key may go. */
  exited(agentId: string): void {
    this.releaseAgent(agentId);
  }

  /** The app is quitting: every waiting start is refused, and so is every later one. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const holder of this.holders.values()) this.timers.clearTimeout(holder.timer);
    this.holders.clear();
    const waiting = [...this.queues.values()].flat();
    this.queues.clear();
    for (const w of waiting) w.grant(REFUSED);
  }

  private releaseAgent(agentId: string): void {
    for (const [key, holder] of [...this.holders]) if (holder.agentId === agentId) this.release(key, holder);
  }

  private take(key: string, agentId: string): StartTurn {
    const holder: Holder = { agentId, timer: null };
    holder.timer = this.timers.setTimeout(() => this.release(key, holder), this.capMs);
    this.holders.set(key, holder);
    const end = (): void => this.release(key, holder);
    return { refused: false, failed: end, release: end };
  }

  private release(key: string, holder: Holder): void {
    if (this.holders.get(key) !== holder) return;
    this.timers.clearTimeout(holder.timer);
    this.holders.delete(key);
    const queue = this.queues.get(key);
    const next = queue?.shift();
    if (queue && queue.length === 0) this.queues.delete(key);
    if (!next) return;
    try { this.log({ kind: 'start-staggered', agentId: next.agentId, key, waitedMs: this.timers.now() - next.enteredAt }); } catch { /* log only */ }
    next.grant(this.take(key, next.agentId));
  }
}
