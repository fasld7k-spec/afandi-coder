/**
 * The manager's mode (plan 2026-12-09, phase 4): how hard Sayed (the hive
 * agent "god") pushes the team. Picked by the owner in Settings, Manager &
 * Budgets, or from the top bar; stored as `config.managerMode`.
 *
 * The mode reaches the manager as ONE fixed line in its per-turn hook context
 * (core/hookServer.ts), never in the cached prompt prefix. The line reads no
 * clock, no counter and no id, so it is byte identical turn after turn.
 *
 * The caps (config.maxConcurrentWorkers, config.maxTempsPerAgent) are the
 * owner's: a higher mode only SUGGESTS larger ones (`suggestedCaps`), drawn as
 * current -> suggested with an Apply button the owner clicks. Nothing here, or
 * anywhere, writes them on a mode change.
 */

export type ManagerMode = 'normal' | 'higher' | 'higherPlus' | 'superPlus' | 'speed';

export const MANAGER_MODES: readonly ManagerMode[] = ['normal', 'higher', 'higherPlus', 'superPlus', 'speed'];

export const MANAGER_MODE_DEFAULT: ManagerMode = 'normal';

/** A stored value as a mode: anything unknown (absent, hand edited) reads as normal. */
export function normalizeManagerMode(v: unknown): ManagerMode {
  return typeof v === 'string' && (MANAGER_MODES as readonly string[]).includes(v) ? (v as ManagerMode) : MANAGER_MODE_DEFAULT;
}

/** The one line per mode the manager gets on every turn. Fixed text: keep it
 *  free of anything that changes between turns. */
export const MANAGER_MODE_LINES: Readonly<Record<ManagerMode, string>> = {
  normal: '[MANAGER MODE] Normal: run the office by your usual rules.',
  higher: '[MANAGER MODE] Higher: every project uses at least two engines; design and code go to L3 or L4; every review runs on a different engine from the author\'s.',
  higherPlus: '[MANAGER MODE] Higher+: independent pieces run at the same time as parallel temps; risky work gets two reviewers on two different engines, neither the author\'s; give each project a big team. The human\'s temp caps still hold: extra requests wait.',
  superPlus: '[MANAGER MODE] Super Plus: staff every project for quality. Put every free agent on its team ("members" in projects.json). Plan first, then give each independent piece one writer (L3-L4, own branch; never two writers on the same files), one reviewer on another engine, a second reviewer on a third engine for risky pieces, and an L4 final review of the whole branch before the tests on the project\'s machine or srv; the rest of the team reads, gathers context and finds test cases; start temps for the gaps. Read the md-team-lead skill in your skills folder once per session. Plan left (rule 10), the human\'s temp caps and the decisions that go to the human (rule 4) still hold.',
  speed: '[MANAGER MODE] Speed: for simple or well-known tasks, split the work into many small independent pieces and run them at the same time across free agents and parallel temps; give routine pieces to fast, cheap models (L1-L2 or free); a light review (one quick check on another engine, or the tests) replaces deep review rounds. Plan left (rule 10), the human\'s temp caps and the decisions that go to the human (rule 4) still hold.'
};

export function managerModeLine(v: unknown): string {
  return MANAGER_MODE_LINES[normalizeManagerMode(v)];
}

/** The caps as the spawn path reads them when unset (spawnRequests.ts, shared/responder.ts). */
export const CONCURRENT_WORKERS_DEFAULT = 4;
export const TEMPS_PER_AGENT_DEFAULT = 2;
/** shared/responder.ts MAX_TEMPS_PER_AGENT_MAX: a larger stored value reads as the default. */
const TEMPS_PER_AGENT_CEILING = 4;

/** What each mode would like the caps to be at least. Normal asks for nothing. */
const MODE_CAP_TARGETS: Readonly<Record<ManagerMode, { maxConcurrentWorkers: number; maxTempsPerAgent: number } | null>> = {
  normal: null,
  higher: { maxConcurrentWorkers: 6, maxTempsPerAgent: 3 },
  higherPlus: { maxConcurrentWorkers: 8, maxTempsPerAgent: 4 },
  superPlus: { maxConcurrentWorkers: 12, maxTempsPerAgent: 4 },
  // Speed fans out as wide as Super Plus: many small pieces at once.
  speed: { maxConcurrentWorkers: 12, maxTempsPerAgent: 4 }
};

export interface CapSuggestion {
  key: 'maxConcurrentWorkers' | 'maxTempsPerAgent';
  current: number;
  suggested: number;
}

function capNow(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
}

/**
 * The caps a mode suggests raising, each as current -> suggested. Only a raise
 * is suggested (a cap the owner already set higher stays out), so Normal and a
 * generous config suggest nothing. Pure: the caller shows it, the owner applies.
 */
export function suggestedCaps(
  mode: unknown,
  config: { maxConcurrentWorkers?: unknown; maxTempsPerAgent?: unknown }
): CapSuggestion[] {
  const target = MODE_CAP_TARGETS[normalizeManagerMode(mode)];
  if (!target) return [];
  const out: CapSuggestion[] = [];
  const workers = Math.max(1, capNow(config.maxConcurrentWorkers, CONCURRENT_WORKERS_DEFAULT));
  if (target.maxConcurrentWorkers > workers) out.push({ key: 'maxConcurrentWorkers', current: workers, suggested: target.maxConcurrentWorkers });
  const rawTemps = capNow(config.maxTempsPerAgent, TEMPS_PER_AGENT_DEFAULT);
  const temps = rawTemps > TEMPS_PER_AGENT_CEILING ? TEMPS_PER_AGENT_DEFAULT : rawTemps;
  const wantTemps = Math.min(TEMPS_PER_AGENT_CEILING, target.maxTempsPerAgent);
  if (wantTemps > temps) out.push({ key: 'maxTempsPerAgent', current: temps, suggested: wantTemps });
  return out;
}

/** The config patch the owner's Apply writes: exactly the suggested caps. */
export function capsPatch(suggestions: readonly CapSuggestion[]): { maxConcurrentWorkers?: number; maxTempsPerAgent?: number } {
  const patch: { maxConcurrentWorkers?: number; maxTempsPerAgent?: number } = {};
  for (const s of suggestions) patch[s.key] = s.suggested;
  return patch;
}
