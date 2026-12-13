/**
 * A card's "done when" checks (office cleanup 2026-12-10, goal G2).
 *
 * The manager writes `doneWhen` on a card when he makes it: 1 to 5 short,
 * measurable lines ("npm test passes on srv", "the Save button writes
 * settings.json"). The author reports against each and the reviewer's verdict
 * names each (agentPrompt.ts rules 7 and 12, the worker and temp lines); the
 * board card and the task sheet show them.
 *
 * tasks.json is hand-written, so the reader is tolerant: a list of strings is
 * the shape, one text is read as one check per line (list marks dropped), and
 * anything else, or nothing, is no checks. A card without the field works as
 * before. Pure; shared by the renderer's ledger parser and its views.
 */

/** How many checks the board card shows before "+N more". */
export const DONE_WHEN_PREVIEW = 2;

/** A leading list mark: "-", "*", "•", "1." / "1)", or a "[ ]" / "[x]" box. */
const LIST_MARK = /^(?:[-*•]\s+|\d+[.)]\s+|\[[ xX]?\]\s*)/;

const clean = (line: string): string => line.replace(/\s+/g, ' ').trim();

/** The checks a card carries, cleaned; [] when it carries none. Never throws. */
export function parseDoneWhen(raw: unknown): string[] {
  const lines = typeof raw === 'string'
    ? raw.split(/\r?\n/).map((l) => clean(l).replace(LIST_MARK, ''))
    : Array.isArray(raw)
      ? raw.filter((l): l is string => typeof l === 'string').map(clean)
      : [];
  const out: string[] = [];
  for (const line of lines) {
    const check = line.trim();
    if (check && !out.includes(check)) out.push(check);
  }
  return out;
}

/** What the board card draws: the first `max` checks and how many more there are. */
export function doneWhenPreview(checks: readonly string[], max: number = DONE_WHEN_PREVIEW): { shown: string[]; more: number } {
  const shown = checks.slice(0, Math.max(0, max));
  return { shown, more: checks.length - shown.length };
}
