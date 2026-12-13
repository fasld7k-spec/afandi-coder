/**
 * GOD'S LIVE ROSTER IN PARTS, so a turn can carry only the rows that changed.
 *
 * Owner, 2026-12-09 (faster turns, smaller per-turn context): the roster (main/hive/agentPrompt.ts
 * rosterParts) went to god in full whenever anything in it that matters changed, about 3.5 KB on a
 * floor of fifteen, though one agent falling asleep changes one row. Now:
 *  - the full roster at a session start, after a new session, every ROSTER_REFRESH_MS, and when a
 *    delta would not be much smaller (rosterSignature.ts, core/hookServer.ts);
 *  - otherwise only the changed, new and gone rows, plus the closing lines when they changed;
 *  - the legend (what `ctx`, `Ln/4`, `pref`, `twin:`, ON HOLD mean) lives in god's cached prompt
 *    prefix (the LIVE ROSTER line), not in every roster.
 *
 * Shorter marks: agents that spend from one account share one plan; the text of a plan that two or
 * more rows share is written once in a [PLANS] line and each row says `plan P1` (planRefs).
 *
 * Pure: no fs, no clock. test/roster-delta.test.cjs.
 */
import { rosterSignature } from './rosterSignature';

export interface RosterRow { id: string; text: string }

export interface RosterParts {
  /** The [ATTENTION] line, or null when nothing is wrong. */
  attention: string | null;
  /** How old the fleet.json snapshot is, e.g. "4s ago". */
  snapshot: string;
  /** Every active agent, shown or not. */
  count: number;
  rows: RosterRow[];
  /** " +N more" when the list was capped, else ''. */
  more: string;
  /** The closing lines ([PLANS], [PROJECTS], [LIMITS]), space joined, or ''. */
  tail: string;
}

/** What god was last told, per row and for the closing lines, as signatures. */
export interface RosterSeen { rows: Record<string, string>; tail: string; more: string }

/** The full roster. Starts with "[LIVE ROSTER" after the optional [ATTENTION] line (chatModel.isAppPrompt). */
export function composeRoster(p: RosterParts): string {
  return (p.attention ? `${p.attention}\n` : '')
    + `[LIVE ROSTER from fleet.json, snapshot ${p.snapshot}] ${p.count} ACTIVE agent(s): ${p.rows.map((r) => r.text).join('; ')}.${p.more} `
    + 'This is the CURRENT floor and supersedes any earlier roster: an agent you remember that is absent here was archived or killed, so do not message it. Marks: see LIVE ROSTER in your instructions.'
    + (p.tail ? ` ${p.tail}` : '');
}

export function rosterSeen(p: RosterParts): RosterSeen {
  const rows: Record<string, string> = {};
  for (const r of p.rows) rows[r.id] = rosterSignature(r.text);
  return { rows, tail: rosterSignature(p.tail), more: p.more };
}

/**
 * Only what changed since `prev`: changed and new rows in full, gone agents by id, and the closing
 * lines when they changed. Null when a delta cannot be trusted (a capped list, where an agent past
 * the cap would read as gone) or when no row and no closing line changed: send the full roster then.
 */
export function rosterDelta(prev: RosterSeen, p: RosterParts): string | null {
  if (p.more || prev.more) return null;
  const changed: string[] = [];
  const added: string[] = [];
  const now = new Set<string>();
  for (const r of p.rows) {
    now.add(r.id);
    const was = prev.rows[r.id];
    if (was === undefined) added.push(r.text);
    else if (was !== rosterSignature(r.text)) changed.push(r.text);
  }
  const gone = Object.keys(prev.rows).filter((id) => !now.has(id));
  const tailChanged = rosterSignature(p.tail) !== prev.tail;
  if (!changed.length && !added.length && !gone.length && !tailChanged) return null;
  return (p.attention ? `${p.attention}\n` : '')
    + `[LIVE ROSTER changes, snapshot ${p.snapshot}] ${p.count} ACTIVE agent(s).`
    + (changed.length ? ` Changed: ${changed.join('; ')}.` : '')
    + (added.length ? ` New: ${added.join('; ')}.` : '')
    + (gone.length ? ` Gone, archived or killed, do not message them: ${gone.join(', ')}.` : '')
    + ' Every other agent is as last listed.'
    + (tailChanged && p.tail ? ` ${p.tail}` : '');
}

/**
 * Shorter marks for plans: a plan text two or more rows carry becomes `P1`, `P2`... in order of
 * first use. Returns the mark for each row (null: keep the row's own text) and the [PLANS] line.
 */
export function planRefs(words: ReadonlyArray<string | null>): { marks: Array<string | null>; line: string } {
  const count = new Map<string, number>();
  for (const w of words) if (w) count.set(w, (count.get(w) ?? 0) + 1);
  const ref = new Map<string, string>();
  const marks = words.map((w) => {
    if (!w || (count.get(w) ?? 0) < 2) return null;
    let k = ref.get(w);
    if (!k) { k = `P${ref.size + 1}`; ref.set(w, k); }
    return `plan ${k}`;
  });
  const line = ref.size ? `[PLANS] ${[...ref].map(([w, k]) => `${k} = ${w}`).join('; ')}.` : '';
  return { marks, line };
}
