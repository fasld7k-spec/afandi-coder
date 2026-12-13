/**
 * Each agent's problems as main knows them, for its fleet.json row (plan 9 Dec, Phase 3; shared/agentProblems.ts).
 * Gathered from their owners: the hive's last needs a fix notice, the submitter's screen holds, the windows'
 * stuck queue counts (`hive:stuckReport`), the process that ended on its own (endedAgents) and the limit watch.
 */
import { problemsOf, type AgentProblem } from '../shared/agentProblems';
import type { HiveManager } from './hive';
import type { PtySubmitter } from './ptySubmit';
import type { LimitWatch } from './limitWatch';

/** Per window (webContents id): agent id -> how many of its queued messages are stuck. */
const stuckBySender = new Map<number, Map<string, number>>();

/** A window's report (preload reportStuckQueues). Anything malformed counts as none. */
export function noteStuckReport(senderId: number, raw: unknown): void {
  const counts = new Map<string, number>();
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, n] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof n === 'number' && Number.isFinite(n) && n > 0 && id.length <= 128) counts.set(id, Math.floor(n));
    }
  }
  if (counts.size) stuckBySender.set(senderId, counts); else stuckBySender.delete(senderId);
}

/** The window closed: its counts go with it. */
export function forgetStuckSender(senderId: number): void {
  stuckBySender.delete(senderId);
}

/** Stuck queued messages for this agent, over every window. */
export function stuckCount(agentId: string): number {
  let n = 0;
  for (const m of stuckBySender.values()) n += m.get(agentId) ?? 0;
  return n;
}

export interface ProblemSources {
  hive: Pick<HiveManager, 'degradedFor'>;
  ptySubmitter?: Pick<PtySubmitter, 'screenHeldFor'>;
  limitWatch?: Pick<LimitWatch, 'limitHitFor'>;
  endedAgents?: ReadonlyMap<string, { exitCode?: number; signal?: number; printMode?: boolean; at: number }>;
  /** Agents with a live terminal now: an ended record is old news for them. */
  liveAgents?: ReadonlySet<string>;
}

/** One agent's problems now. Never throws. */
export function problemsFor(s: ProblemSources, agentId: string, now = Date.now()): AgentProblem[] {
  const safe = <T>(fn: () => T): T | null => { try { return fn(); } catch { return null; } };
  const ended = s.liveAgents?.has(agentId) ? null : s.endedAgents?.get(agentId) ?? null;
  return problemsOf({
    degraded: safe(() => s.hive.degradedFor(agentId)),
    screenHeld: safe(() => s.ptySubmitter?.screenHeldFor(agentId) ?? null),
    stuckQueue: stuckCount(agentId),
    ended,
    limitHit: safe(() => s.limitWatch?.limitHitFor(agentId) ?? null)
  }, now);
}
