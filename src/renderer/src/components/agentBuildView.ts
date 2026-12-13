/**
 * FULL BUILD PER AGENT, what the renderer shows (shared/agentBuild.ts says what it is). Pure:
 * test/agent-build-view.test.cjs.
 *   switchView         the switch's state line: off; on (turn N, the task's cards done/total); waiting on others;
 *                      paused (why).
 *                      Waiting comes from main with the list (AgentBuildEntry.waiting, the Stop decision's own rule,
 *                      its report to the manager included): no copy of the rule here.
 *   ownerQueuedAgents  the agents the owner has a message of his own queued for (useOwnerQueueReport sends it to main).
 *   errorKey           the words for a refused or failed switch: "nothing to build", "this engine can't", else the
 *                      shared "could not".
 *   liveKeys           what the live region says: the state kind, never the turn counter.
 *   stateKey           changes when the switch turns on, off, pauses or resumes (the shown error is cleared then).
 */
import type { AgentBuildEntry, AgentBuildPause, AgentBuildState } from '@shared/agentBuild';

export type SwitchView =
  | { kind: 'off' }
  | { kind: 'on'; turn: number; done: number; total: number }
  | { kind: 'waiting' }
  | { kind: 'paused'; reason: AgentBuildPause };

/** A switch as the renderer holds it: the list's entry, or the state agentBuildSet answered (no `waiting` until the
 *  next list). */
export type ShownBuild = AgentBuildState & Partial<Pick<AgentBuildEntry, 'waiting'>>;

/** The switch's state. A paused switch is still on (Resume turns it on again); paused wins over waiting. */
export function switchView(s: ShownBuild | undefined, board: Array<{ id: string; status: string }>): SwitchView {
  if (!s || !s.on) return { kind: 'off' };
  if (s.paused) return { kind: 'paused', reason: s.paused };
  if (s.waiting === true) return { kind: 'waiting' };
  const status = new Map(board.map((c) => [c.id, c.status]));
  const done = s.cards.filter((id) => status.get(id) === 'done').length;
  return { kind: 'on', turn: s.turns, done, total: s.cards.length };
}

/** The agent ids whose queue holds a message of the owner's own (`person`), sorted. */
export function ownerQueuedAgents(queues: Record<string, Array<{ person?: boolean }>>): string[] {
  return Object.entries(queues)
    .filter(([, list]) => Array.isArray(list) && list.some((m) => m?.person === true))
    .map(([id]) => id)
    .sort();
}

/** The words for a refused or failed switch. 'nothing' and 'engine' (the agent's engine never reaches a Stop) are the
 *  owner's to act on; anything else (an unknown agent, the manager, no hive, a disk error's raw text) is the shared
 *  "could not". */
export function errorKey(error: unknown): 'agentBuild.error.nothing' | 'agentBuild.error.engine' | 'fullBuild.failed' {
  if (error === 'nothing') return 'agentBuild.error.nothing';
  if (error === 'engine') return 'agentBuild.error.engine';
  return 'fullBuild.failed';
}

/** The i18n keys the live region reads, after the label: the state kind only, so a new turn is not announced. */
export function liveKeys(v: SwitchView): string[] {
  switch (v.kind) {
    case 'off': return ['agentBuild.off'];
    case 'on': return ['agentBuild.on'];
    case 'waiting': return ['agentBuild.on', 'agentBuild.waiting'];
    case 'paused': return [`agentBuild.paused.${v.reason}`];
  }
}

/** One string per state of the switch (on, off, paused and why, each start or Resume); turns do not change it. */
export function stateKey(s: AgentBuildState | undefined): string {
  return s ? `${s.on ? 'on' : 'off'}|${s.paused ?? ''}|${s.since}|${s.finishedAt ?? ''}` : 'none';
}
