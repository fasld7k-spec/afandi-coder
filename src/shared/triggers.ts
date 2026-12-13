/**
 * TRIGGERS — every way the God orchestrator gets woken up without a human typing.
 *
 * This module is the single contract shared by main, preload and renderer. Two
 * trigger types live under one roof:
 *
 *   schedules  — recurring dispatched missions (the pre-existing `ScheduledMission`;
 *                still owned by config.missions, surfaced under Triggers)
 *   context    — auto-compaction / auto-clearing of agent terminal context
 */

import { DEFAULT_SWITCH_CLEAR, type SwitchClearRule } from './switchClear';

/* ──────────────────────────── context trigger ────────────────────────────── */

/**
 * One half of the context trigger (compact, or clear). Both the *message* sent to
 * the agent and the *conditions* that fire it are user-editable — that is the whole
 * point of surfacing this as a trigger rather than leaving it hardcoded.
 *
 * A run fires for an agent when BOTH conditions hold:
 *   - at least `everyMs` has elapsed since the last run, and
 *   - that agent's context is at least `minContextPct` full.
 * `minContextPct` of 0 disables the pressure gate (time alone fires it).
 *
 * 0.5.6, compact only: an agent that reports a token count does not wait for
 * `everyMs`. Its compact is queued when its turn ends at or over the bar, and
 * the bar is the percent turned into tokens of its window
 * (shared/contextBar.ts). The two conditions above still hold for clear, and
 * for the compact of an agent whose engine reports no token count.
 */
export interface ContextRule {
  enabled: boolean;
  /** Minimum wall-clock gap between runs. */
  everyMs: number;
  /** Percent (0-100) of the context window that must be used before firing. */
  minContextPct: number;
  /**
   * Separate, lower bar for very large context windows (~1M tokens), where a
   * smaller *fraction* is still an enormous absolute amount of text.
   */
  minContextPctLargeWindow: number;
  /**
   * For `compact`: extra focus text appended to the provider's compaction command,
   * on the providers that read trailing text (codex and opencode ignore it, so it
   * is dropped for them rather than typed as stray input).
   *
   * For `clear`: a literal command that OVERRIDES the provider's own clear verb.
   * That override doubles as the escape hatch for providers we deliberately map to
   * nothing — Crush (palette-only), Copilot (print mode), and custom binaries —
   * where the operator knows their CLI and we don't.
   *
   * Empty string = send the provider's bare command.
   */
  message: string;
  /**
   * Compact only: Force compact (19 Oct 2026, the founder). Off unless the
   * person turns it on. The compact goes to the front of the agent's queue,
   * and one that has waited a minute while a Claude agent is busy stops the
   * agent's turn with one Escape so it runs, then the agent is told to carry
   * on (renderer/src/hooks/queueDelivery.ts, forceCompactDue). Off, the
   * compact waits for the agent's turn to end, as it always has.
   */
  force?: boolean;
}

export interface ContextTriggerConfig {
  compact: ContextRule;
  clear: ContextRule;
  /** 0.5.6: the clear on a switch of work (shared/switchClear.ts). Its own
   *  small rule, and nothing to do with `clear` above, which goes by time and
   *  percent and ships off. Main fills it on read, so an old config loads. */
  switchClear: SwitchClearRule;
}

/**
 * The focus text that has always ridden along with `/compact`. Preserved verbatim
 * as the default so upgrading users see no behaviour change beyond the cadence.
 */
export const DEFAULT_COMPACTION_FOCUS =
  'Keep the current task, recent decisions, open questions, and file paths in play. Drop resolved tangents.';

/**
 * Defaults are deliberately TWICE the old cadence and TWICE the previously
 * documented pressure bar.
 *
 * History: `main/config.ts` documented a 30% / 20% context gate that was never
 * actually implemented — every live agent got compacted on every tick, hourly.
 * This makes the gate real and sets it at 2x, so compaction now costs an agent
 * half as many interruptions.
 *
 * Auto-clear ships DISABLED. `/clear` is destructive — it discards context rather
 * than summarising it, and the codebase already gates the manual verb behind a
 * spoken confirm word. Turning it on is an explicit operator choice.
 */
/** The most characters a context rule's message may hold: it is typed into an
 *  agent's prompt. The forms stop at it and the main process refuses past it. */
export const CONTEXT_MESSAGE_MAX = 4000;
export const CONTEXT_MESSAGE_TOO_LONG = `not saved: the message is longer than ${CONTEXT_MESSAGE_MAX} characters`;

/**
 * True when `next` (a context trigger a caller wants stored) holds a message
 * past the cap that is NOT the message already stored. Checked wherever the
 * value is stored, on this computer and on an office, by every call that can
 * store it.
 *
 * A stored message that is already too long (an older client put it there)
 * is never cut and never refused while it is unchanged: cutting it on a read
 * and writing the cut text back with the next save of any other field would
 * change words the person did not edit. The old message with its END CUT OFF
 * is taken even when it is still past the cap: a person trimming it down must
 * not be refused at every step on the way. Any other text past the cap is
 * refused, shorter or not: it is a new long message.
 */
export function contextMessageOverCap(next: unknown, stored: unknown): boolean {
  const half = (v: unknown, k: string): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined);
  return ['compact', 'clear'].some((k) => {
    const message = half(half(next, k), 'message');
    if (typeof message !== 'string' || message.length <= CONTEXT_MESSAGE_MAX) return false;
    const was = half(half(stored, k), 'message');
    // "Cut shorter" is the old text with its end taken off, nothing else: any
    // other text past the cap is a new long message, whatever its length.
    return !(typeof was === 'string' && was.startsWith(message));
  });
}

export const DEFAULT_CONTEXT_TRIGGER: ContextTriggerConfig = {
  compact: {
    enabled: true,
    // Founder, 23 Sep 2026 (0.5.3): every 40 minutes at 30% of the window,
    // and 30% on a ~1M window too, his word: one bar for every model size.
    // Was 2h at 60% / 40% (and 1h before that). The maintenance mission in
    // main/config.ts carries the same 40 minutes; the two must agree.
    //
    // Founder, 8 Oct 2026 (0.5.6): compaction goes by tokens. 50% of a 200,000
    // window is 100,000 tokens, 30% of a 1,000,000 window is 300,000. An agent
    // that reports a token count is compacted when its turn ends at or over
    // that bar (shared/contextBar.ts). The 40 minutes is now the fallback for
    // an engine that reports no count. The small window bar was 30.
    everyMs: 2_400_000,
    minContextPct: 50,
    minContextPctLargeWindow: 30,
    message: DEFAULT_COMPACTION_FOCUS
  },
  clear: {
    enabled: false,
    everyMs: 7_200_000,
    minContextPct: 90,
    minContextPctLargeWindow: 80,
    message: ''
  },
  switchClear: { ...DEFAULT_SWITCH_CLEAR }
};
