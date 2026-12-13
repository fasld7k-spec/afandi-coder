/**
 * SESSION CHECKPOINTS (plan 2026-12-09): when the app asks an agent to bring its handoff.md up to date.
 *
 * Agents lost their place when a session was compacted or swapped to another account at a limit: the
 * summary kept the gist, not which files changed or in what order. So the app asks for a checkpoint
 * (the Timeline and Files touched of the work's handoff section, shared/handoff.ts):
 *
 *  - 'compact': before a compaction. A compaction the app will type (the manager's compact request,
 *    still waiting) or a context at CHECKPOINT_CTX_FRACTION of its window or more, where the engine's
 *    own auto compact is near. Once per compaction cycle: PreCompact, PostCompact and SessionStart
 *    open the next one.
 *  - 'time': after CHECKPOINT_ACTIVE_MS of active turns since the last checkpoint. Active time is the
 *    time between two hooks of the agent that are at most CHECKPOINT_GAP_MS apart, so an agent
 *    waiting for mail or a person does not count.
 *
 * Only on a boundary where an answer can carry context (UserPromptSubmit, PostToolUse), and never two
 * asks within CHECKPOINT_MIN_GAP_MS. The ask rides the hook's additionalContext (core/hookServer.ts):
 * nothing is typed into the terminal and the cached prompt prefix does not move.
 *
 * Pure (the clock is passed in): test/session-checkpoint.test.cjs.
 */
import type { CheckpointReason } from './handoff';

export const CHECKPOINT_ACTIVE_MS = 30 * 60_000;
export const CHECKPOINT_GAP_MS = 3 * 60_000;
export const CHECKPOINT_CTX_FRACTION = 0.7;
export const CHECKPOINT_MIN_GAP_MS = 5 * 60_000;

const ASK_EVENTS: ReadonlySet<string> = new Set(['UserPromptSubmit', 'PostToolUse']);
const CYCLE_EVENTS: ReadonlySet<string> = new Set(['PreCompact', 'PostCompact', 'SessionStart']);

interface ClockState {
  lastHookAt: number | null;
  activeMs: number;
  /** A 'compact' ask was given in this compaction cycle. */
  compactAsked: boolean;
  lastAskAt: number | null;
}

export interface CheckpointFacts {
  /** The live context occupancy, when known. */
  ctx?: { tokens: number; limit: number };
  /** The app has a compact waiting to be typed for this agent. */
  compactPending?: boolean;
}

export class CheckpointClock {
  private state = new Map<string, ClockState>();

  constructor(private opts: { activeMs?: number; gapMs?: number; ctxFraction?: number; minGapMs?: number } = {}) {}

  /** Feed one hook of one agent; returns why a checkpoint is due now, or null. */
  note(agentId: string, event: string, now: number, facts: CheckpointFacts = {}): CheckpointReason | null {
    if (!agentId || event === 'Status') return null;
    const activeMs = this.opts.activeMs ?? CHECKPOINT_ACTIVE_MS;
    const gapMs = this.opts.gapMs ?? CHECKPOINT_GAP_MS;
    const ctxFraction = this.opts.ctxFraction ?? CHECKPOINT_CTX_FRACTION;
    const minGapMs = this.opts.minGapMs ?? CHECKPOINT_MIN_GAP_MS;
    let s = this.state.get(agentId);
    if (!s) { s = { lastHookAt: null, activeMs: 0, compactAsked: false, lastAskAt: null }; this.state.set(agentId, s); }
    if (s.lastHookAt !== null) {
      const d = now - s.lastHookAt;
      if (d > 0 && d <= gapMs) s.activeMs += d;
    }
    s.lastHookAt = now;
    if (CYCLE_EVENTS.has(event)) s.compactAsked = false;
    if (!ASK_EVENTS.has(event)) return null;
    if (s.lastAskAt !== null && now - s.lastAskAt < minGapMs) return null;
    const full = !!facts.ctx && facts.ctx.limit > 0 && facts.ctx.tokens / facts.ctx.limit >= ctxFraction;
    if (!s.compactAsked && (facts.compactPending || full)) {
      s.compactAsked = true;
      s.activeMs = 0;
      s.lastAskAt = now;
      return 'compact';
    }
    if (s.activeMs >= activeMs) {
      s.activeMs = 0;
      s.lastAskAt = now;
      return 'time';
    }
    return null;
  }

  /** The agent's session ended or it left the floor. */
  forget(agentId: string): void { this.state.delete(agentId); }
}
