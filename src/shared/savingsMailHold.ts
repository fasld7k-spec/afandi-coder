/**
 * Savings mode, god-mail batching (docs/superpowers/specs/2026-12-09-savings-mode-design.md §5.3).
 *
 * While savings is on (any manager mode: it is a waste lever), the god's plain
 * report and info mail is held until GOD_MAIL_QUIET_MS pass with no new mail,
 * and never longer than GOD_MAIL_MAX_HOLD_MS, so several reports become one
 * manager turn instead of one turn each. Anything urgent by the existing rule
 * (`midTurnUrgency`: the person, the system, a STOP, a request or a query)
 * releases the whole batch at once.
 *
 * Held mail stays in the inbox on disk: holding only delays the wake, so a quit
 * or a switch to off loses nothing (off answers 'send' on the next poll).
 *
 * Pure: the caller passes `now` and when it first saw each message.
 */
import { midTurnUrgency, wakesReceiver } from './hiveNudge';
import { savingsOn } from './savingsMode';

export const GOD_MAIL_QUIET_MS = 20_000;
export const GOD_MAIL_MAX_HOLD_MS = 90_000;

export function godMailHold(input: {
  savingsMode: unknown;
  fresh: readonly { id: string; from?: unknown; act?: unknown; subject?: unknown; body?: unknown }[];
  firstSeenAt: Readonly<Record<string, number>>;
  godId: string;
  now: number;
}): 'send' | 'hold' {
  const { firstSeenAt, godId, now } = input;
  // Only mail that wakes the god counts: a quiet or held note never wakes it and
  // rides the next wake, so it must not start the 90 s clock (review finding 2).
  const fresh = input.fresh.filter((m) => wakesReceiver(m, now));
  if (!savingsOn(input.savingsMode) || fresh.length === 0) return 'send';
  if (fresh.some((m) => midTurnUrgency(m, { to: godId, godId }) !== null)) return 'send';
  const seen = fresh.map((m) => (typeof firstSeenAt[m.id] === 'number' ? firstSeenAt[m.id] : now));
  if (now - Math.max(...seen) >= GOD_MAIL_QUIET_MS) return 'send';
  if (now - Math.min(...seen) >= GOD_MAIL_MAX_HOLD_MS) return 'send';
  return 'hold';
}
