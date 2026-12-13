/**
 * LIMIT HITS, told at once (design/plan-2026-12-09.md, Phase 2).
 *
 * On 8 Dec Hoda ran out of plan mid task and nothing said so. This watches what
 * the app already reads, never an agent's screen:
 *  - every usage limits snapshot (main/usageLimits.ts, read by the panel,
 *    md-limits and god's roster, and here after a Claude status tick or a
 *    Codex session read): an agent whose account is at 0% left;
 *  - a Claude Code StopFailure (or Stop) payload whose `error` is a rate or
 *    usage limit;
 *  - a Codex session file whose newest row is a usage limit error.
 * Each hit sends the manager ONE system message per agent per reset window
 * ("[limit] Hoda is out of plan until ...; twin Hoda 2 has 90% left"), logs
 * kind 'limit-hit', and raises ONE owner alert per account per reset window
 * (the Inbox, through hive:degraded with reason `limit-hit`). No electron import.
 */
import {
  accountKeyOf, agentPlanLeft, agentResetAt, encodeLimitHit, findTwin, isLimitError, isTransientLimitError, limitEngineOf, twinsAllOut, limitHitMessage, LimitHitDedupe, LIMIT_HIT_UNKNOWN_RESET_MS,
  type AccountList, type Twin, type TwinAgent
} from '../shared/limitHit';
import type { UsageLimitsSnapshot } from '../shared/usageLimits';

/** A Codex limit error older than this is history, not news. */
const CODEX_ERROR_FRESH_MS = 15 * 60_000;
/** After a status tick or a session read, the snapshot is read again at most this often. */
const POKE_EVERY_MS = 60_000;
const POKE_DELAY_MS = 3_000;
/** A short throttle is logged at most this often per agent. */
const TRANSIENT_LOG_EVERY_MS = 10 * 60_000;

export type LimitHitSource = 'reading' | 'hook' | 'codex-session';

export interface LimitWatchDeps {
  /** The agents on the floor now (fleet.json). */
  agents(): TwinAgent[];
  accounts(): AccountList;
  /** A message to the manager from 'system'. */
  tellManager(subject: string, body: string): void;
  log(event: Record<string, unknown>): void;
  /** The owner's alert (hive.emitDegraded with reason `limit-hit`). */
  alert(agentId: string, name: string, message: string): void;
  /** A usage limits read (no engine is asked); its snapshot comes back through check(). */
  read?(): Promise<UsageLimitsSnapshot>;
  /** Owner, 2026-12-09 (main/autoRecover.ts): the app moves the hit agent's work itself. Called once per
   *  agent per reset window, for an agent that is not the manager. True: it told the manager itself, so
   *  the "[limit]" message is not sent (the log line and the owner's alert still are). */
  onHit?(agentId: string, resetsAt: number | null, twin: Twin | null): boolean;
  now?(): number;
}

export class LimitWatch {
  private readonly byAgent = new LimitHitDedupe();
  private readonly byAccount = new LimitHitDedupe();
  /** Each agent's limit hit still in force (limitHitFor). */
  private readonly current = new Map<string, { since: number; resetsAt: number | null }>();
  private snap: UsageLimitsSnapshot | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastPoke = 0;
  /** Bumped by stop() (a hive move tears the watch down): a read started before it, or anything
   *  that arrives while stopped, is ignored, so nothing is written into a hive being copied. */
  private generation = 0;
  private stopped = false;
  /** When a short throttle (no limit hit) was last logged, per agent. */
  private readonly transientLogged = new Map<string, number>();

  constructor(private readonly deps: LimitWatchDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private safe<T>(fn: () => T, fallback: T): T {
    try { return fn(); } catch { return fallback; }
  }

  /** A fresh snapshot: every agent whose account is at 0% left is a hit. */
  check(snap: UsageLimitsSnapshot): void {
    if (this.stopped) return;
    this.snap = snap;
    const now = this.now();
    const agents = this.safe(() => this.deps.agents(), []);
    const accounts = this.safe(() => this.deps.accounts(), []);
    for (const a of agents) {
      const left = agentPlanLeft(snap, a, accounts, now);
      // Plan left again: the hit is over (Phase 3, fleet.json `problems`).
      if (typeof left === 'number' && left > 0) this.current.delete(a.id);
      if (left !== 0) continue;
      this.hit(a, agentResetAt(snap, a, accounts, now), 'reading', agents, accounts);
    }
  }

  /** A turn that ended on an engine error (Claude Code StopFailure / Stop). Only a limit error counts. */
  noteTurnError(agentId: string | undefined, ...errors: unknown[]): void {
    if (!agentId || this.stopped) return;
    if (isTransientLimitError(...errors)) {
      // A short throttle (a per minute limit, a retry in seconds) passes by itself: logged, at most
      // every 10 minutes per agent, and no handoff notice.
      const now = this.now();
      if (now - (this.transientLogged.get(agentId) ?? -Infinity) >= TRANSIENT_LOG_EVERY_MS) {
        this.transientLogged.set(agentId, now);
        this.safe(() => this.deps.log({ kind: 'limit-transient', agentId, source: 'hook' }), undefined);
      }
      return;
    }
    if (!isLimitError(...errors)) return;
    this.hitById(agentId, 'hook');
  }

  /** The newest row of a Codex session file is a usage limit error, written at `ts`. */
  noteCodexLimitError(agentId: string, ts: number): void {
    if (this.stopped || this.now() - ts > CODEX_ERROR_FRESH_MS) return;
    this.hitById(agentId, 'codex-session');
  }

  /** A new reading arrived somewhere (a status tick, a session read): read the snapshot again soon. */
  poke(): void {
    if (!this.deps.read || this.timer || this.stopped) return;
    const wait = Math.max(POKE_DELAY_MS, this.lastPoke + POKE_EVERY_MS - this.now());
    const gen = this.generation;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.stopped || gen !== this.generation) return;
      this.lastPoke = this.now();
      // The read hands its snapshot to check() itself (UsageLimitsDeps.onRead); one that comes
      // back after stop() is dropped there.
      void this.deps.read?.().catch(() => undefined);
    }, wait);
    this.timer.unref?.();
  }

  /** Teardown (a hive move): no scheduled read, and whatever is still in flight is ignored. */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stopped = true;
    this.generation += 1;
  }

  /** Back on after stop() (a hive move that failed and kept the old home). */
  start(): void {
    this.stopped = false;
  }

  private hitById(agentId: string, source: LimitHitSource): void {
    const agents = this.safe(() => this.deps.agents(), []);
    const a = agents.find((x) => x.id === agentId);
    if (!a) return;
    const accounts = this.safe(() => this.deps.accounts(), []);
    this.hit(a, agentResetAt(this.snap, a, accounts, this.now()), source, agents, accounts);
  }

  /** The newest usage limits snapshot seen, or null (main/autoRecover.ts ranks replacements by plan left). */
  lastSnapshot(): UsageLimitsSnapshot | null { return this.snap; }

  /** Plan 9 Dec, Phase 3: the agent's hit while it lasts (until its reset, a reading with plan left, or an
   *  hour when no reset is reported), for its fleet.json `problems`. Null when it has none. */
  limitHitFor(agentId: string): { since: number; resetsAt: number | null } | null {
    const h = this.current.get(agentId);
    if (!h) return null;
    const now = this.now();
    if (h.resetsAt !== null ? now >= h.resetsAt : now - h.since >= LIMIT_HIT_UNKNOWN_RESET_MS) {
      this.current.delete(agentId);
      return null;
    }
    return { since: h.since, resetsAt: h.resetsAt };
  }

  private hit(a: TwinAgent, resetsAt: number | null, source: LimitHitSource, agents: TwinAgent[], accounts: AccountList): void {
    const now = this.now();
    const was = this.current.get(a.id);
    this.current.set(a.id, { since: was?.since ?? now, resetsAt: resetsAt ?? was?.resetsAt ?? null });
    const account = accountKeyOf(a.id, limitEngineOf(a.provider), accounts);
    // Each dedupe is asked on every hit, on its own: a reset learned later must reach the
    // account's entry too, even when the agent's message is held, or the account's hour-long
    // "unknown reset" window runs out and the owner is alerted a second time in one window.
    const sendAgent = this.byAgent.shouldSend(a.id, resetsAt, now);
    const sendAccount = !!account && this.byAccount.shouldSend(account, resetsAt, now);
    if (!sendAgent && !sendAccount) return;
    const name = a.name || a.id;
    // Never an exhausted twin (findTwin); with every twin out the wording says so.
    const twin = findTwin(a, agents, this.snap, accounts, now);
    const twinOut = !twin && twinsAllOut(a, agents, this.snap, accounts, now);
    if (sendAgent) {
      this.safe(() => this.deps.log({
        kind: 'limit-hit', agentId: a.id, account, source, resetsAt,
        twin: twin ? twin.id : null, twinLeft: twin ? twin.left : null, ...(twinOut ? { twinOut: true } : {})
      }), undefined);
      // The manager cannot act while it is out itself; the owner still hears of it.
      const handled = !a.isGod && this.safe(() => this.deps.onHit?.(a.id, resetsAt, twin) === true, false);
      if (!a.isGod && !handled) {
        const { subject, body } = limitHitMessage(name, resetsAt, now, twin, twinOut);
        this.safe(() => this.deps.tellManager(subject, body), undefined);
      }
    }
    if (sendAccount) {
      this.safe(() => this.deps.alert(a.id, name, encodeLimitHit({ twin: twin ? twin.name : null, twinLeft: twin ? twin.left : null, resetsAt })), undefined);
    }
  }
}
