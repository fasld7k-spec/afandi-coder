/**
 * THE TURN ENDS IN MEMORY, for the floor's work card (2026-12-11, spec
 * docs/superpowers/specs/2026-12-11-floor-work-card-design.md). hive:workCards asks this many times a minute and
 * must not read log.jsonl each time, so the turn ends live here:
 *  - main/modelCostStore.ts `readModelCosts` seeds it from log.jsonl (`hook-seen` Stop / StopFailure) at each
 *    cost-table rebuild (every ten minutes). The log's turns replace what was here, so a turn noted live and then
 *    read from the log counts once; a live turn newer than the newest one read is kept (the log was read before it
 *    came, and the seed lands after: it would be missing until the next rebuild);
 *  - core/hookServer.ts notes each Stop / StopFailure as it arrives, in between.
 * The last TURN_KEEP_MS only, at most TURN_CAP marks (the oldest go). The effective window is what log.jsonl
 * still holds: it is trimmed to 4 MB (shared/retention.ts), so on a busy hive that can be less than 7 days. A log
 * read as '' seeds nothing (the store is kept). Tests: test/turn-log.test.cjs.
 */
import type { TurnMark } from '../shared/cardProgress';

export const TURN_KEEP_MS = 7 * 24 * 3600 * 1000;
export const TURN_CAP = 20000;

/** Every turn end, oldest first. */
let marks: TurnMark[] = [];
/** The turn ends noted live since the last seed, oldest first (a subset of `marks`). */
let live: TurnMark[] = [];

const byTs = (a: TurnMark, b: TurnMark): number => a.ts - b.ts;

/** `list` (oldest first) without what is older than a week before `ts` and what is past the cap. */
function trimmed(list: TurnMark[], ts: number): TurnMark[] {
  const from = ts - TURN_KEEP_MS;
  let cut = 0;
  while (cut < list.length && list[cut].ts < from) cut++;
  cut = Math.max(cut, list.length - TURN_CAP);
  return cut > 0 ? list.slice(cut) : list;
}

/** Replaces the store with the log's view, keeping the live turns newer than the newest turn in it. */
export function seedTurns(turns: readonly TurnMark[], now: number): void {
  let newest = -Infinity;
  for (const t of turns) if (t.ts > newest) newest = t.ts;
  live = live.filter((m) => m.ts > newest);
  marks = trimmed([...turns.map((t) => ({ agentId: t.agentId, ts: t.ts })), ...live].sort(byTs), now);
  live = trimmed(live, now);
}

/** Appends one live turn end. */
export function noteTurnEnd(agentId: string, ts: number): void {
  const mark = { agentId, ts };
  for (const list of [marks, live]) {
    const last = list[list.length - 1];
    list.push(mark);
    if (last && last.ts > ts) list.sort(byTs);
  }
  marks = trimmed(marks, marks[marks.length - 1].ts);
  live = trimmed(live, marks[marks.length - 1].ts);
}

/** The turn ends at `since` or later, oldest first (copies). */
export function recentTurns(since: number): TurnMark[] {
  const out: TurnMark[] = [];
  for (const m of marks) if (m.ts >= since) out.push({ agentId: m.agentId, ts: m.ts });
  return out;
}
