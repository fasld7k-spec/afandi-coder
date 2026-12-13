/**
 * WHAT IS WRONG WITH AN AGENT, for the manager (design/plan-2026-12-09.md, Phase 3).
 *
 * Until now an agent's problems (a setup that needs a fix, a held screen, a queued
 * message stuck in its box, a crash, a plan run out) reached only the owner's
 * window. Main now puts them on the agent's row in fleet.json as `problems`, and
 * god's live roster opens with one `[ATTENTION]` line listing only the agents that
 * have one, so the manager acts on them first (reassign, compact or clear, steer,
 * restart through control-requests/, or ask the human).
 *
 * Pure: no fs, no clock (the caller passes `now`). test/agent-problems.test.cjs.
 */

export type AgentProblemKind = 'degraded' | 'screenHeld' | 'stuckQueue' | 'exited' | 'limitHit';

export interface AgentProblem {
  kind: AgentProblemKind;
  /** degraded: the notice's reason (proxy-bind, hook-command, ...); screenHeld: why the screen holds
   *  (prompt-pending, codex-screen, ...); exited: crashed | exited | killed. */
  reason?: string;
  /** When it started, epoch ms; null when not known. */
  since: number | null;
  /** stuckQueue: how many queued messages are stuck. */
  count?: number;
  /** exited: the process's exit code and signal. */
  exitCode?: number;
  signal?: number;
  /** limitHit: when the plan resets, epoch ms; null when not reported. */
  resetsAt?: number | null;
}

/** A screen hold is news only after this long: a hold of a few seconds is a send waiting its turn. */
export const SCREEN_HELD_REPORT_MS = 2 * 60_000;
/** A needs a fix notice stays on the row this long after it was last raised. */
export const DEGRADED_KEEP_MS = 30 * 60_000;
/** The most agents the [ATTENTION] line names; the rest are counted. */
export const ATTENTION_MAX_AGENTS = 8;

/** What main knows of one agent, gathered from its owners. Each part optional. */
export interface ProblemFacts {
  degraded?: { reason: string; at: number } | null;
  screenHeld?: { reason: string; since: number } | null;
  stuckQueue?: number;
  /** The process ended on its own and nothing runs for the agent now. */
  ended?: { exitCode?: number; signal?: number; printMode?: boolean; at: number } | null;
  limitHit?: { since: number; resetsAt: number | null } | null;
}

/** The exit verdict: killed by a signal, crashed with a non zero code, or exited cleanly. */
export function exitVerdict(e: { exitCode?: number; signal?: number }): 'killed' | 'crashed' | 'exited' {
  if (typeof e.signal === 'number' && e.signal !== 0) return 'killed';
  if (typeof e.exitCode === 'number' && e.exitCode !== 0) return 'crashed';
  return 'exited';
}

/** The problems for one agent's fleet row, in the order the manager should read them. */
export function problemsOf(f: ProblemFacts, now: number): AgentProblem[] {
  const out: AgentProblem[] = [];
  if (f.ended && !(f.ended.printMode && exitVerdict(f.ended) === 'exited')) {
    out.push({
      kind: 'exited', reason: exitVerdict(f.ended), since: f.ended.at,
      ...(typeof f.ended.exitCode === 'number' ? { exitCode: f.ended.exitCode } : {}),
      ...(typeof f.ended.signal === 'number' ? { signal: f.ended.signal } : {})
    });
  }
  if (f.limitHit) out.push({ kind: 'limitHit', since: f.limitHit.since, resetsAt: f.limitHit.resetsAt });
  if (f.screenHeld && now - f.screenHeld.since >= SCREEN_HELD_REPORT_MS) {
    out.push({ kind: 'screenHeld', reason: f.screenHeld.reason, since: f.screenHeld.since });
  }
  if (typeof f.stuckQueue === 'number' && f.stuckQueue > 0) out.push({ kind: 'stuckQueue', count: Math.floor(f.stuckQueue), since: null });
  if (f.degraded && now - f.degraded.at < DEGRADED_KEEP_MS) out.push({ kind: 'degraded', reason: f.degraded.reason, since: f.degraded.at });
  return out;
}

/** "40s", "6m", "3h": how long, in the roster's own words (rosterSignature drops them). */
export function spanWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
}

/** One problem, tersely. */
export function problemWords(p: AgentProblem, now: number): string {
  const dur = typeof p.since === 'number' ? ` for ${spanWords(now - p.since)}` : '';
  switch (p.kind) {
    case 'exited': {
      const detail = p.reason === 'killed' && typeof p.signal === 'number' ? ` signal ${p.signal}` : p.reason === 'crashed' && typeof p.exitCode === 'number' ? ` exit ${p.exitCode}` : '';
      return `${p.reason ?? 'exited'}${detail}, no terminal${dur}`;
    }
    case 'limitHit':
      return `out of plan${dur}${typeof p.resetsAt === 'number' ? `, resets in ${spanWords(p.resetsAt - now)}` : ', reset not reported'}`;
    case 'screenHeld':
      return `screen held (${p.reason ?? 'unknown'})${dur}`;
    case 'stuckQueue':
      return `${p.count ?? 1} queued message${(p.count ?? 1) === 1 ? '' : 's'} stuck in its box`;
    case 'degraded':
      return `needs a fix (${p.reason ?? 'unknown'})${dur}`;
  }
}

export interface AttentionRow { id: string; name?: string; isGod?: boolean; problems?: unknown }

/** Read back a row's problems from fleet.json: only well formed entries. */
export function readProblems(raw: unknown): AgentProblem[] {
  if (!Array.isArray(raw)) return [];
  const kinds = new Set<AgentProblemKind>(['degraded', 'screenHeld', 'stuckQueue', 'exited', 'limitHit']);
  return raw.filter((p): p is AgentProblem => !!p && typeof p === 'object' && kinds.has((p as AgentProblem).kind));
}

/** The [ATTENTION] line: only agents with a problem, never the manager itself. Null when none. */
export function attentionLine(rows: readonly AttentionRow[], now: number): string | null {
  const parts: string[] = [];
  let more = 0;
  for (const r of rows) {
    if (!r || typeof r.id !== 'string' || r.isGod) continue;
    const ps = readProblems(r.problems);
    if (!ps.length) continue;
    if (parts.length >= ATTENTION_MAX_AGENTS) { more++; continue; }
    parts.push(`${r.id}${r.name ? ` "${r.name}"` : ''}: ${ps.map((p) => problemWords(p, now)).join(', ')}`);
  }
  if (!parts.length) return null;
  return `[ATTENTION] ${parts.join('; ')}${more ? `; +${more} more in fleet.json` : ''}.`;
}

/** The [ATTENTION] line at the head of a roster, or '' (the hook keeps it when the rest is unchanged). */
export function attentionOf(roster: string): string {
  const m = /^\[ATTENTION\][^\n]*/.exec(roster);
  return m ? m[0] : '';
}
