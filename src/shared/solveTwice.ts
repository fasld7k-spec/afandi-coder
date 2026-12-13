/**
 * Two solutions for a hard card (office cleanup 2026-12-10, goal G3).
 *
 * The manager may mark a hard or risky card `"solveTwice": true` with
 * `"coders": [a, b]`: two writers on different engines solve it alone, each in
 * its own worktree and branch; the card's "reviewer", neither of them, compares
 * both against "doneWhen" and picks one (naming what the winner takes from
 * the other). The manager sets "coder" and "assignee" to the winner, who folds
 * that in; the usual review and fix loop runs on the winner's branch; after the
 * merge the loser is told to stop and its worktree and branch are removed
 * (agentPrompt.ts rule 12, PROTOCOL.md, the md-team-lead skill). Not while
 * Super savings is in force (savingsLines.ts SUPER_LINE_GOD; another manager
 * mode overrides savings); it counts as two writers against the caps.
 *
 * tasks.json is hand-written, so the reader is tolerant, like doneWhen.ts:
 * the flag is `true` or a "true"/"yes" text (`solve_twice` too); the writers
 * are a list of ids or one text of ids split on commas, spaces or "&"
 * (`coders` only), trimmed, deduped, the first two kept. Without the flag a
 * card is ordinary, whatever "coders" says. Pure; shared by main (the team notes) and the renderer.
 */

/** How many writers a card solved twice has. */
export const SOLVE_TWICE_WRITERS = 2;

const YES = /^(?:true|yes)$/i;

function flagOn(v: unknown): boolean {
  return v === true || (typeof v === 'string' && YES.test(v.trim()));
}

/** The writers a card names in "coders": cleaned, deduped, at most two. Never throws. */
export function parseCoders(raw: unknown): string[] {
  const ids = typeof raw === 'string'
    ? raw.split(/[\s,;&]+/)
    : Array.isArray(raw)
      ? raw.filter((v): v is string => typeof v === 'string')
      : [];
  const out: string[] = [];
  for (const id of ids) {
    const v = id.trim();
    if (v && !out.includes(v)) out.push(v);
    if (out.length === SOLVE_TWICE_WRITERS) break;
  }
  return out;
}

/**
 * The card's two-solution setup, or null for an ordinary card. `coders` may
 * hold fewer than two ids when the flag is set and the writers are not named
 * yet (the team check names that).
 */
export function parseSolveTwice(card: unknown): { coders: string[] } | null {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return null;
  const c = card as Record<string, unknown>;
  // The flag is required: "coders" alone never turns a card into one solved twice.
  if (!flagOn(c.solveTwice ?? c.solve_twice)) return null;
  return { coders: parseCoders(c.coders) };
}

/**
 * Both writers of a card solved twice while it waits for the pick ("coder" not set yet); [] for an ordinary card
 * and after the pick, when "coder" (and "assignee") name the winner alone. The idle-team note, Full Build and the
 * recovery handoff count a card as each writer's own through this.
 */
export function writersBeforePick(card: unknown): string[] {
  const two = parseSolveTwice(card);
  if (!two) return [];
  const coder = (card as Record<string, unknown>).coder;
  return typeof coder === 'string' && coder.trim() ? [] : two.coders;
}
