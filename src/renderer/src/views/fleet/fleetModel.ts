/**
 * THE FLEET VIEW'S MODEL (Mission Control redesign 2026-12, blueprint 3.7).
 *
 * Pure: how a token count is written, an agent's context and cost cells, the
 * tiny sparkline's points, how an agent's time splits across the projects it
 * works for (its load bar), when two projects contend for one agent, and how
 * Shift+click grows a selection and which bulk actions a selection allows.
 * No React, no store, no window: test/fleet-model.test.cjs loads this file
 * through load-ts, so nothing here is imported at run time.
 */

/* ---- numbers ------------------------------------------------------------- */

/** Compact token count: 1K / 10K / 100K / 1M / 100M / 1B (trailing .0 trimmed). */
export function fmtTokens(n: number): string {
  if (n >= 1e9) return `${+(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

/** The share of the context window in use, 0-100, or null when the window is unknown. */
export function contextPct(tokens: number | undefined, limit: number | undefined): number | null {
  if (tokens === undefined || !limit || limit <= 0 || !Number.isFinite(tokens)) return null;
  return Math.max(0, Math.min(100, Math.round((tokens / limit) * 100)));
}

/** Same local calendar day. */
export function sameLocalDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** The session's cost when its last usage report came in today, else null
 *  (a session last heard from yesterday spent nothing today that we know of). */
export function costToday(sample: { usd: number; ts: number } | undefined, now: number): number | null {
  if (!sample || !Number.isFinite(sample.usd)) return null;
  return sameLocalDay(sample.ts, now) ? sample.usd : null;
}

/** "$0.42": two decimals, a cent shown as "<$0.01" rather than "$0.00". */
export function fmtUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01';
  return `$${usd.toFixed(2)}`;
}

/** The points of an inline SVG polyline for a series, in a w x h box (y down).
 *  Empty when there is nothing to draw (no series, or every value is zero). */
export function sparkPoints(series: readonly number[], w: number, h: number): string {
  if (series.length === 0 || !series.some((v) => v > 0)) return '';
  const max = Math.max(...series.map((v) => (Number.isFinite(v) && v > 0 ? v : 0)));
  const n = series.length;
  const step = n > 1 ? w / (n - 1) : 0;
  const pad = 1;
  return series.map((v, i) => {
    const val = Number.isFinite(v) && v > 0 ? v : 0;
    const x = n > 1 ? i * step : w / 2;
    const y = h - pad - (val / max) * (h - 2 * pad);
    return `${+x.toFixed(1)},${+y.toFixed(1)}`;
  }).join(' ');
}

/* ---- projects and an agent's load --------------------------------------- */

/** The parts of a board card the load reads (HiveTask satisfies it). */
export interface FleetTask {
  id: string;
  title: string;
  assignee?: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  startedAt?: string;
  completedAt?: string;
  doneAt?: string;
  updatedAt?: string;
}

/** The parts of a project the load reads. */
export interface FleetProject {
  id: string;
  name: string;
  members: readonly string[];
}

/** Which project a card belongs to (a project id), or null for none. */
export type ProjectOf = (task: FleetTask) => string | null;

function lower(s: string): string { return s.toLocaleLowerCase(); }

/**
 * A stand-in for the shared `projectForTask` while a card carries no project of
 * its own: a `project` / `projectId` field naming a project (id or name), then a
 * project named in the title ("[Acme] …" or the plain word), then the one
 * project the assignee is on. Null when none of these decide it.
 */
export function guessProjectForTask(task: FleetTask, projects: readonly FleetProject[]): string | null {
  if (projects.length === 0) return null;
  const raw = task as unknown as Record<string, unknown>;
  for (const field of ['projectId', 'project']) {
    const v = raw[field];
    if (typeof v !== 'string' || !v.trim()) continue;
    const want = lower(v.trim());
    const hit = projects.find((p) => lower(p.id) === want || lower(p.name) === want);
    if (hit) return hit.id;
  }
  const title = lower(task.title ?? '');
  if (title) {
    // Longest name first, so "Acme app" wins over "Acme".
    const byLength = [...projects].sort((a, b) => b.name.length - a.name.length);
    for (const p of byLength) {
      const name = lower(p.name.trim());
      if (name.length < 3) continue;
      if (title.includes(`[${name}]`) || title.includes(name)) return p.id;
    }
  }
  if (task.assignee) {
    const teams = projects.filter((p) => p.members.includes(task.assignee as string));
    if (teams.length === 1) return teams[0].id;
  }
  return null;
}

/** What a card's time counts as when its start is not stamped. */
export const DEFAULT_TASK_MS = 30 * 60_000;
/** The least a started card counts for, so a card closed in seconds still shows. */
export const MIN_TASK_MS = 60_000;

function parseTs(s: string | undefined): number | null {
  if (!s) return null;
  const n = Date.parse(s);
  return Number.isFinite(n) ? n : null;
}

/** The time an agent has spent on a card: nothing for a card not started
 *  (todo); from its start to its close (or now, while it is open); a fixed
 *  estimate when the start was never stamped. */
export function taskWeightMs(task: FleetTask, now: number): number {
  if (task.status === 'todo') return 0;
  const start = parseTs(task.startedAt);
  if (start === null) return DEFAULT_TASK_MS;
  const end = task.status === 'done'
    ? parseTs(task.completedAt) ?? parseTs(task.doneAt) ?? parseTs(task.updatedAt) ?? start
    : now;
  return Math.max(MIN_TASK_MS, end - start);
}

export interface LoadSlice {
  /** A project id, or null for work that belongs to no project. */
  projectId: string | null;
  ms: number;
  /** 0-1 of the agent's counted time. */
  share: number;
  /** Cards not done. */
  open: number;
  /** Cards in progress (doing). */
  doing: number;
}

export interface Contention {
  /** The projects with open work for this agent, the one in progress first. */
  projects: string[];
  /** The card in progress now (the first doing card in board order). */
  current: { id: string; title: string; projectId: string | null } | null;
  /** The project that would wait: the first contending project that is not the current card's. */
  waiting: string;
}

export interface AgentLoad {
  agentId: string;
  totalMs: number;
  /** Largest first; null-project work last. */
  slices: LoadSlice[];
  contention: Contention | null;
}

/**
 * One agent's load across projects: its cards (by assignee) weighed by time,
 * grouped by project. Two projects contend for the agent when it holds open
 * cards in two or more projects and at least one of them is in progress.
 */
export function agentLoad(agentId: string, tasks: readonly FleetTask[], projectOf: ProjectOf, now: number): AgentLoad {
  const byProject = new Map<string | null, LoadSlice>();
  let current: Contention['current'] = null;
  for (const t of tasks) {
    if (t.assignee !== agentId) continue;
    const pid = projectOf(t);
    let slice = byProject.get(pid);
    if (!slice) { slice = { projectId: pid, ms: 0, share: 0, open: 0, doing: 0 }; byProject.set(pid, slice); }
    slice.ms += taskWeightMs(t, now);
    if (t.status !== 'done') slice.open += 1;
    if (t.status === 'doing') {
      slice.doing += 1;
      if (!current) current = { id: t.id, title: t.title, projectId: pid };
    }
  }
  const slices = [...byProject.values()];
  const totalMs = slices.reduce((sum, s) => sum + s.ms, 0);
  for (const s of slices) s.share = totalMs > 0 ? s.ms / totalMs : 0;
  slices.sort((a, b) => {
    if ((a.projectId === null) !== (b.projectId === null)) return a.projectId === null ? 1 : -1;
    return b.ms - a.ms || b.open - a.open;
  });

  let contention: Contention | null = null;
  const contending = slices.filter((s) => s.projectId !== null && s.open > 0);
  if (contending.length >= 2 && contending.some((s) => s.doing > 0)) {
    const ids = contending.map((s) => s.projectId as string);
    const cur = current as Contention['current'];
    const first = cur && cur.projectId !== null && ids.includes(cur.projectId)
      ? cur.projectId
      : (contending.find((s) => s.doing > 0)?.projectId as string);
    const ordered = [first, ...ids.filter((id) => id !== first)];
    contention = { projects: ordered, current: cur, waiting: ordered[1] };
  }
  return { agentId, totalMs, slices, contention };
}

/** Every agent's load, keyed by id. */
export function fleetLoads(agentIds: readonly string[], tasks: readonly FleetTask[], projectOf: ProjectOf, now: number): Record<string, AgentLoad> {
  const out: Record<string, AgentLoad> = {};
  for (const id of agentIds) out[id] = agentLoad(id, tasks, projectOf, now);
  return out;
}

/** The projects an agent is on (team membership), in the projects' own order. */
export function projectsOfAgent(agentId: string, projects: readonly FleetProject[]): FleetProject[] {
  return projects.filter((p) => p.members.includes(agentId));
}

/* ---- selection and bulk actions ------------------------------------------ */

export interface Selection {
  selected: string[];
  /** Where the next Shift+click range starts. */
  anchor: string | null;
}

/**
 * The selection after a click on `id`'s select box. A plain click toggles that
 * one row and moves the anchor to it; Shift+click adds every row from the
 * anchor to `id` (in table order) and keeps the anchor. Kept in table order.
 */
export function nextSelection(prev: Selection, id: string, order: readonly string[], shift: boolean): Selection {
  const has = new Set(prev.selected);
  if (shift && prev.anchor !== null && order.includes(prev.anchor) && order.includes(id)) {
    const a = order.indexOf(prev.anchor);
    const b = order.indexOf(id);
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    for (let i = lo; i <= hi; i++) has.add(order[i]);
    return { selected: order.filter((x) => has.has(x)), anchor: prev.anchor };
  }
  if (has.has(id)) has.delete(id); else has.add(id);
  return { selected: order.filter((x) => has.has(x)), anchor: id };
}

/** The bulk actions a selection allows, in `candidates` order: those every
 *  selected agent can take (`allowed(id)` lists one agent's enabled ids). */
export function commonActions<A extends string>(
  selected: readonly string[],
  candidates: readonly A[],
  allowed: (agentId: string) => readonly string[]
): A[] {
  if (selected.length === 0) return [];
  const sets = selected.map((id) => new Set(allowed(id)));
  return candidates.filter((a) => sets.every((s) => s.has(a)));
}
