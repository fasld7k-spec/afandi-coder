/**
 * Quick choices on mail to the human (plan 2026-12-09, phase 4).
 *
 * A message to "human" may carry `options` (the same shape as an ASK ME
 * entry's: `[{ label, detail? }]` or bare strings, at most 8). The Inbox draws
 * them as buttons; a click replies to the sender with the label as the body
 * and `chosen: [index]`, counting from 0 in the cleaned list.
 *
 * Mail is written by hand, so both fields are cleaned where a message is
 * normalized (main/hive/router.ts) and again where it is read for the screen.
 */
import { normalizeOptionsIndexed, MAX_OPTIONS, type AskOption } from './askOptions';

/** The valid options of a message, or undefined for none. */
export function mailOptions(raw: unknown): AskOption[] | undefined {
  return normalizeOptionsIndexed(raw)?.options;
}

/** A reply's picked indexes: integers 0..7, no repeats, sorted; undefined for none. */
export function mailChosen(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = [...new Set(raw.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < MAX_OPTIONS))].sort((a, b) => a - b);
  return out.length ? out : undefined;
}
