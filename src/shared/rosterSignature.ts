/**
 * WHAT MATTERS IN GOD'S LIVE ROSTER, as a string to compare turn to turn.
 *
 * The roster (main/hive/agentPrompt.ts rosterContext) went to god in full on every prompt, about a
 * thousand tokens on a floor of twenty, though most turns nothing in it had changed but clocks and
 * counters. The hook now sends it in full only when this signature changes, and a one-line "unchanged"
 * note otherwise (core/hookServer.ts).
 *
 * The signature drops what moves every turn (times ago, resets, token and dollar counts) and rounds
 * every percentage down to its ten, so a plan going from 64% to 61% left is not news but one crossing
 * 60%, an agent waking, sleeping, getting a new model, a hold or a breaker, is.
 *
 * Pure: no fs, no clock. test/roster-signature.test.cjs.
 */
export function rosterSignature(roster: string): string {
  return roster
    .replace(/snapshot [^\]]*\]/g, ']')
    .replace(/\$\d+(?:\.\d+)?/g, '')
    .replace(/\d+k tok/g, '')
    .replace(/\(resets?[^)]*\)/gi, '')
    .replace(/\d+(?:\.\d+)?\s?(?:s|m|h|d|min|mins|hours?|days?)\b(?: ago)?/g, '')
    .replace(/(\d+)%/g, (_m, n: string) => `${Math.floor(Number(n) / 10) * 10}%`)
    .replace(/\s+/g, ' ')
    .trim();
}

/** What god gets instead of the roster when its signature has not changed since the last full one. */
export const ROSTER_UNCHANGED =
  '[LIVE ROSTER unchanged since the last one in this session: the same agents, states, models and plan levels. fleet.json has the live detail; a change brings the changed rows or the full roster.]';

/** A full roster is sent again at least this often, so a long session never leans on a stale one. */
export const ROSTER_REFRESH_MS = 30 * 60_000;
