/**
 * THE PROJECT RAIL'S MODEL (Mission Control redesign 2026-12, blueprint 3.2).
 *
 * Pure: which bucket an agent's state falls in (needs you, broken, working,
 * available, sleeping), how a team is ordered, how the roster splits into
 * project teams plus a final "General" group, the fleet lights' three counts,
 * and the one natural status line a row shows ("Writing tests · HES-118 ·
 * 3m ago"). No React and no app store: test/rail-model.test.cjs loads it
 * through load-ts, so every import from the app is `import type`.
 *
 * The one piece of state here is the fleet filter the command bar's lights
 * set and the rail reads (`railFilterStore`). It is a vanilla zustand store so
 * this file stays loadable in node; the components read it with zustand's
 * `useStore(railFilterStore, ...)`.
 */
import { createStore } from 'zustand/vanilla';
import type { StatusKind } from '@/components/PixelBadge';
import type { AgentExit } from '@shared/agentExit';
import type { NavView } from '@/store/nav';
import { WORD_BUCKET, agentStatusWord, bucketOf, statusWordKey, type RailBucket } from './agentStatusWord';

// The bucket is the status word's (agentStatusWord.ts): re-exported so the
// rail's callers keep one import.
export { bucketOf, type RailBucket };

/** The order a team is listed in: the ones asking for the person first. */
export const BUCKET_ORDER: readonly RailBucket[] = ['needsYou', 'broken', 'working', 'available', 'sleeping'];

/** The facts of an agent the rail reads. `Agent` from the store satisfies it. */
export interface RailAgentFacts {
  id: string;
  name?: string;
  status: StatusKind;
  isGod?: boolean;
  sleeping?: boolean;
  archived?: boolean;
  neverStarted?: true;
  exit?: AgentExit;
  action?: string;
  blockReason?: { summary?: string } | undefined;
  /** Epoch ms of the agent's last words: the "3m ago" of its status line. */
  recentTextTs?: number;
}

/** The parts of a project the rail reads (`window.cth.projectsList()` answers more). */
export interface RailProject {
  id: string;
  name: string;
  /** Agent ids on the team. */
  members: readonly string[];
  /** The project's folder, for the folder rule of projectForTask. */
  cwd?: string;
  /** One of the six agent accents (shared/projects PROJECT_COLORS). */
  color?: string;
  /** Put away: off the rail, the command bar and the pickers. */
  archived?: boolean;
}

/** An agent as the grouping needs it: its id, whether it is the orchestrator,
 *  and either the facts to rank it by or a rank worked out already (the rail
 *  subscribes to `id + rank` strings only, so it hands ranks in). */
export type RankedAgent = { id: string; isGod?: boolean; rank?: number } & Partial<Omit<RailAgentFacts, 'id' | 'isGod'>>;

/** 0 for "needs you" up to 4 for "sleeping": the sort key inside a team. */
export function statusRank(a: Partial<RailAgentFacts>): number {
  return BUCKET_ORDER.indexOf(bucketOf(a));
}

function rankOf(a: RankedAgent): number {
  return typeof a.rank === 'number' ? a.rank : statusRank(a);
}

/** A team ordered for the rail: the orchestrator pinned first, then by bucket,
 *  keeping the roster's own order inside a bucket (a stable sort). */
export function sortTeam<A extends RankedAgent>(agents: readonly A[]): A[] {
  return agents
    .map((a, i) => ({ a, i, r: rankOf(a) }))
    .sort((x, y) => (Number(!!y.a.isGod) - Number(!!x.a.isGod)) || (x.r - y.r) || (x.i - y.i))
    .map((e) => e.a);
}

/** One section of "Projects & teams". `projectId` is null for the General group. */
export interface RailGroup {
  key: string;
  projectId: string | null;
  /** The project's name; null for General (the component names it). */
  name: string | null;
  /** The team in rail order, the orchestrator pinned first. */
  agentIds: string[];
  /** Members on the roster now, the orchestrator not counted unless listed. */
  memberCount: number;
  needsYouCount: number;
  brokenCount: number;
}

export const GENERAL_GROUP_KEY = 'general';

/**
 * The roster split into project teams, in the projects' own order, and a final
 * General group for every agent on no project. An agent may be on several teams
 * and shows in each. Members that are not on the roster (an archived agent
 * still listed in projects.json) are left out. The orchestrator is pinned atop
 * every list (blueprint 3.2) and is not counted as a member of a team it is not
 * on. General is left out when nobody but the orchestrator would be in it and
 * there is at least one project; with no projects, General is the whole floor.
 */
export function groupByProject<A extends RankedAgent>(agents: readonly A[], projects: readonly RailProject[]): RailGroup[] {
  const byId = new Map<string, A>();
  for (const a of agents) if (!byId.has(a.id)) byId.set(a.id, a);
  const god = agents.find((a) => a.isGod);
  const onATeam = new Set<string>();
  const out: RailGroup[] = [];
  const seenProject = new Set<string>();

  const build = (key: string, projectId: string | null, name: string | null, members: A[]): RailGroup => {
    const team = sortTeam(god && !members.some((m) => m.id === god.id) ? [god, ...members] : members);
    const ranks = members.map(rankOf);
    return {
      key, projectId, name,
      agentIds: team.map((a) => a.id),
      memberCount: members.length,
      needsYouCount: ranks.filter((r) => r === 0).length,
      brokenCount: ranks.filter((r) => r === 1).length
    };
  };

  for (const p of projects) {
    if (!p || typeof p.id !== 'string' || seenProject.has(p.id)) continue;
    seenProject.add(p.id);
    const ids = Array.from(new Set(Array.isArray(p.members) ? p.members : []));
    const members = ids.map((id) => byId.get(id)).filter((a): a is A => !!a);
    for (const m of members) onATeam.add(m.id);
    out.push(build(`project:${p.id}`, p.id, p.name, members));
  }

  const seen = new Set<string>();
  const rest = agents.filter((a) => {
    if (seen.has(a.id)) return false;
    seen.add(a.id);
    return !onATeam.has(a.id) && !a.isGod;
  });
  if (rest.length > 0 || out.length === 0) out.push(build(GENERAL_GROUP_KEY, null, null, rest));
  return out;
}

/** The fleet lights' three counts, and the roster size. */
export interface FleetCounts { working: number; needsYou: number; broken: number; total: number }

export function fleetCounts(agents: readonly Partial<RailAgentFacts>[]): FleetCounts {
  const c: FleetCounts = { working: 0, needsYou: 0, broken: 0, total: agents.length };
  for (const a of agents) {
    const b = bucketOf(a);
    if (b === 'working') c.working++;
    else if (b === 'needsYou') c.needsYou++;
    else if (b === 'broken') c.broken++;
  }
  return c;
}

/** The three lights a person can filter the rail by. */
export type FleetFilter = 'working' | 'needsYou' | 'broken';

export function matchesFilter(a: Partial<RailAgentFacts>, filter: FleetFilter | null): boolean {
  return !filter || bucketOf(a) === filter;
}

/** Same as matchesFilter, from a rank the rail already holds. */
export function rankMatchesFilter(rank: number, filter: FleetFilter | null): boolean {
  return !filter || BUCKET_ORDER[rank] === filter;
}

export interface RailFilterState {
  filter: FleetFilter | null;
  /** Set a filter; the same one again clears it (the lights are toggles). */
  toggle: (f: FleetFilter) => void;
  clear: () => void;
}

/** The fleet filter, shared by the command bar's lights and the rail. Not persisted. */
export const railFilterStore = createStore<RailFilterState>()((set) => ({
  filter: null,
  toggle: (f) => set((s) => ({ filter: s.filter === f ? null : f })),
  clear: () => set({ filter: null })
}));

/** The translate function the status line needs (react-i18next's `t`, wrapped). */
export type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** "now", "3m ago", "2h ago", "4d ago". Empty for no time or a time in the future
 *  beyond a minute of clock skew. */
export function agoText(at: number | undefined, now: number, t: Tr): string {
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return '';
  const s = Math.floor((now - at) / 1000);
  if (s < -60) return '';
  if (s < 60) return t('mission.rail.ago.now');
  const m = Math.floor(s / 60);
  if (m < 60) return t('mission.rail.ago.minutes', { count: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('mission.rail.ago.hours', { count: h });
  return t('mission.rail.ago.days', { count: Math.floor(h / 24) });
}

/** The status line in its parts, so a row can set the ticket id in <bdi>. */
export interface NaturalStatusParts {
  head: string;
  ticket?: string;
  ago?: string;
}

/** The longest live action shown before it is cut; the row ellipses anyway. */
const ACTION_MAX = 80;

export function naturalStatusParts(
  a: RailAgentFacts,
  t: Tr,
  opts: { ticketId?: string | null; now?: number } = {}
): NaturalStatusParts {
  // The word is the one every other place shows (agentStatusWord); the line
  // only adds what the agent is asking, or its live action while it works.
  const word = agentStatusWord(a);
  const bucket = WORD_BUCKET[word];
  const action = (a.action ?? '').replace(/\s+/g, ' ').trim();
  const what = a.blockReason?.summary?.trim();
  let head: string;
  if (word === 'needsYou' && what) head = t('mission.rail.status.needsYouWhat', { what });
  else if (bucket === 'working' && action && word !== 'waitingTeammate') head = action.length > ACTION_MAX ? `${action.slice(0, ACTION_MAX - 1)}…` : action;
  else head = t(statusWordKey(word));
  const parts: NaturalStatusParts = { head };
  const ticket = opts.ticketId?.trim();
  if (ticket && (bucket === 'working' || bucket === 'needsYou')) parts.ticket = ticket;
  const ago = agoText(a.exit ? a.exit.at : a.recentTextTs, opts.now ?? Date.now(), t);
  if (ago) parts.ago = ago;
  return parts;
}

/** The status line as one string: "Writing tests · HES-118 · 3m ago". */
export function naturalStatus(a: RailAgentFacts, t: Tr, opts: { ticketId?: string | null; now?: number } = {}): string {
  const p = naturalStatusParts(a, t, opts);
  return [p.head, p.ticket, p.ago].filter((x): x is string => !!x).join(' · ');
}

/** The office's places (office cleanup 2026-12-10, audit F8): the rail's five
 *  rows in order (the office, the chat, the board, the team, the inbox row),
 *  then the three under its folded More. The palette's Go to, the G chords
 *  and the order line's /commands list these same places. 'projects' is a
 *  tab of the team ('fleet'); 'workspace' needs an agent. */
export const RAIL_PLACES = ['floor', 'chat', 'board', 'fleet', 'inbox'] as const satisfies readonly NavView[];
export const RAIL_MORE = ['knowledge', 'journal', 'machines'] as const satisfies readonly NavView[];
export const OFFICE_PLACES: readonly NavView[] = [...RAIL_PLACES, ...RAIL_MORE];

/** The `G` then letter shortcuts to the places (blueprint 2.1), shown as hints in the rail. */
export const VIEW_CHORDS = {
  floor: 'F',
  board: 'B',
  inbox: 'I',
  chat: 'C',
  fleet: 'W',
  knowledge: 'K',
  journal: 'A',
  machines: 'M'
} as const satisfies Record<(typeof RAIL_PLACES)[number] | (typeof RAIL_MORE)[number], string>;

export type ChordView = keyof typeof VIEW_CHORDS;

/** The view a letter after `G` goes to, or null. Case-insensitive. */
export function viewForChord(key: string): ChordView | null {
  const k = key.toUpperCase();
  for (const [view, letter] of Object.entries(VIEW_CHORDS) as Array<[ChordView, string]>) {
    if (letter === k) return view;
  }
  return null;
}
