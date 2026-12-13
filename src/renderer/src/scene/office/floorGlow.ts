// The floor as a live map (Mission Control redesign 2026-12, blueprint 3.1 and
// phase 5): the pure decisions behind it. Which colour a desk screen takes for
// an agent's status, whether a desk glows and how, what a lens does to an
// agent, the cost figure a bubble shows, the colours of the
// status glyphs over the heads, and where a click on a floor hotspot goes in
// the mission layout. No Pixi, no DOM, no store: OfficeFloor.tsx and
// Character.ts draw what these say, and test/floor-glow.test.cjs pins them.
//
// Relative import on purpose: the test loader resolves './' and '@shared/'
// only, and tokens.ts imports nothing.
import { colors, mc, mcStatusColor, type McStatus, type McTheme } from '../../design/tokens';

/** The office's colouring (blueprint 3.1): status colours only, today's cost
 *  in the bubbles, or the room labels kept on. null: no colouring. The
 *  project's team is the project focus's (focusAlpha), not a colouring. */
export type FloorLens = 'status' | 'cost' | 'labels' | null;

/** A lens read from anything (the store field arrives untyped while the
 *  package that adds it is optional); anything else is no lens. */
export function parseFloorLens(v: unknown): FloorLens {
  return v === 'status' || v === 'cost' || v === 'labels' ? v : null;
}

/** What a desk shows: one of the Mission Control statuses, 'sleeping' (screen
 *  off), or null (nobody to show: a ghost). */
export type FloorStatus = McStatus | 'sleeping' | null;

/** An agent's store status (StatusKind, as text) on the floor. An open
 *  question to the person reads as waiting on them, except when the agent is
 *  blocked outright: blocked is the louder of the two. */
export function floorStatus(status: string | undefined, hasQuestion = false): FloorStatus {
  if (status === 'blocked') return 'blocked';
  if (status === 'ghost') return null;
  if (hasQuestion) return 'waiting';
  switch (status) {
    case 'working':
    case 'compacting':
    case 'typing':
    case 'looping':
      return 'working';
    case 'thinking': return 'thinking';
    case 'waiting': return 'waiting';
    case 'sleeping': return 'sleeping';
    case 'success': return 'done';
    default: return 'idle';
  }
}

/** The colour a desk screen takes, or null for its ordinary look. Only the four
 *  live statuses colour a screen (blueprint 3.1); a sleeper's screen is off,
 *  which `screenOff` says. */
export function screenColor(s: FloorStatus, theme: McTheme = 'light'): number | null {
  return s === 'working' || s === 'thinking' || s === 'waiting' || s === 'blocked'
    ? mcStatusColor(s, theme)
    : null;
}

/** A sleeping agent's screen is switched off. */
export function screenOff(s: FloorStatus): boolean {
  return s === 'sleeping';
}

/** The blocked desk's soft coral glow (blueprint 3.1): 24px, 35%. */
export const BLOCKED_GLOW = { radius: 24, alpha: 0.35 } as const;
/** The quiet halo round a working, thinking or waiting desk. */
export const LIVE_GLOW = { radius: 8, alpha: 0.18 } as const;

export interface DeskGlow { color: number; radius: number; alpha: number }

/** The glow round a desk, or null for none. Low graphics draws no glow at all. */
export function deskGlow(s: FloorStatus, graphicsLow: boolean, theme: McTheme = 'light'): DeskGlow | null {
  if (graphicsLow) return null;
  if (s === 'blocked') return { color: mcStatusColor('blocked', theme), ...BLOCKED_GLOW };
  if (s === 'working' || s === 'thinking' || s === 'waiting') return { color: mcStatusColor(s, theme), ...LIVE_GLOW };
  return null;
}

/** A soft glow drawn as nested rings round a rect, outermost first: ring i
 *  pads the rect by `pad` and fills it at `alpha`. The fills stack, so the rect
 *  itself gets about the full alpha and the outer edge 1/steps of it. */
export function glowRings(radius: number, alpha: number, steps = 6): Array<{ pad: number; alpha: number }> {
  const n = Math.max(1, Math.floor(steps));
  if (!(radius > 0) || !(alpha > 0)) return [];
  const out: Array<{ pad: number; alpha: number }> = [];
  for (let i = n; i >= 1; i--) out.push({ pad: (radius * i) / n, alpha: alpha / n });
  return out;
}

/** How much the floor may move: 'full'; 'reduced' (prefers-reduced-motion:
 *  steady glow, no blinking); 'low' (low graphics: no glow, no flicker). */
export type FloorMotion = 'full' | 'reduced' | 'low';

export function floorMotion(graphicsLow: boolean, reducedMotion: boolean): FloorMotion {
  if (graphicsLow) return 'low';
  return reducedMotion ? 'reduced' : 'full';
}

/** Dimmed agents outside the project in focus: 35%. */
export const LENS_DIM_ALPHA = 0.35;

/** The alpha the project focus («تركيز على مشروع», nav.lensProjectId) gives
 *  an agent: with a project in focus, everyone outside its team is dimmed. A
 *  project with nobody of its team on the floor dims nobody: a whole dim
 *  office would say nothing. */
export function focusAlpha(lensProjectId: string | undefined | null, inTeam: boolean, teamOnFloor: number): number {
  return !!lensProjectId && teamOnFloor > 0 && !inTeam ? LENS_DIM_ALPHA : 1;
}

/** Whether a team (a project's members, ids or names) holds this agent. */
export function inTeam(members: readonly string[] | undefined, agentId: string, agentName?: string): boolean {
  if (!members || members.length === 0) return false;
  const name = (agentName ?? '').trim().toLowerCase();
  return members.some((m) => m === agentId || (!!name && m.trim().toLowerCase() === name));
}

/** The status lens shows status colours only: ordinary thought clouds go
 *  quiet. A question to the person is not a thought and stays. */
export function thoughtsMuted(lens: FloorLens): boolean {
  return lens === 'status';
}

/** What the cost lens puts in a bubble: today's dollars when the agent has
 *  them, else its live token count; null when neither is known. */
export type CostFigure = { kind: 'usd'; amount: string } | { kind: 'tokens'; amount: string };

export function costFigure(usd: unknown, tokens: unknown): CostFigure | null {
  if (typeof usd === 'number' && Number.isFinite(usd) && usd >= 0) return { kind: 'usd', amount: usd.toFixed(2) };
  if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0) return { kind: 'tokens', amount: compactCount(tokens) };
  return null;
}

/** 950 → "950", 12_345 → "12.3k", 1_200_000 → "1.2M". */
export function compactCount(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  if (v < 1_000_000) return `${trim1(v / 1000)}k`;
  return `${trim1(v / 1_000_000)}M`;
}

function trim1(x: number): string {
  const s = x >= 100 ? String(Math.round(x)) : x.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

/** The line a question bubble shows: the first non-empty line of the ask,
 *  cut to `max` characters with an ellipsis. */
export function questionHeadline(q: string, max = 80): string {
  const line = q.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '') ?? '';
  const chars = Array.from(line);
  return chars.length > max ? chars.slice(0, Math.max(1, max - 1)).join('').trimEnd() + '…' : line;
}

/** The status glyphs over the heads, in the status tokens (dark aware). */
export type GlyphKind = 'blocked' | 'success' | 'compacting' | 'looping' | 'loopingDim';

export function glyphColor(kind: GlyphKind, theme: McTheme = 'light'): number {
  const s = theme === 'dark' ? colors.statusDark : colors.status;
  switch (kind) {
    case 'blocked': return s.blocked;
    case 'success': return s.success;
    case 'compacting': return s.compacting;
    case 'looping': return s.looping;
    case 'loopingDim': return mc[theme].text3;
  }
}

/** What a desk screen shows: the agent's real tool, else its status. */
export type ScreenMotif = 'shell' | 'diff' | 'scan' | 'web' | 'todo' | 'mcp' | 'think' | 'wait' | 'idle';

/** The motif for an agent's screen. `carrying` comes only from Claude Code's
 *  tool lines; other CLIs leave it unset and get the status motif ('idle' is
 *  the plain scrolling lines). A tool shows only while the agent works. */
export function screenMotif(carrying: string | undefined, s: FloorStatus): ScreenMotif {
  if (s === null || s === 'sleeping' || s === 'idle' || s === 'done') return 'idle';
  if (s === 'waiting' || s === 'blocked') return 'wait';
  switch (carrying) {
    case 'Bash': return 'shell';
    case 'Edit':
    case 'Write': return 'diff';
    case 'Read':
    case 'Grep':
    case 'Glob': return 'scan';
    case 'WebFetch':
    case 'WebSearch': return 'web';
    case 'TodoWrite': return 'todo';
    case 'MCP': return 'mcp';
  }
  return s === 'thinking' ? 'think' : 'idle';
}

export interface Rect { x: number; y: number; w: number; h: number }

/** Project team zones: each member desk's rug, merged so neighbouring desks on
 *  one row share one rug and other rows keep their own. `gap`: the widest space
 *  between two desks that still joins them. Sorted top to bottom, left to right. */
export function rugRects(rects: readonly Rect[], gap = 24): Rect[] {
  const sorted = [...rects]
    .filter((r) => [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const out: Rect[] = [];
  for (const r of sorted) {
    const row = out.find((o) => Math.abs(o.y - r.y) < Math.min(o.h, r.h) / 2
      && r.x <= o.x + o.w + gap && r.x + r.w >= o.x - gap);
    if (!row) { out.push({ ...r }); continue; }
    const x0 = Math.min(row.x, r.x), y0 = Math.min(row.y, r.y);
    const x1 = Math.max(row.x + row.w, r.x + r.w), y1 = Math.max(row.y + row.h, r.y + r.h);
    row.x = x0; row.y = y0; row.w = x1 - x0; row.h = y1 - y0;
  }
  return out.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** The floor's hotspots (the 'mc:floor-hotspots' contract). 'team' is a
 *  project's pennant over its rug. */
export type HotspotKind = 'board' | 'calendar' | 'askme' | 'meeting' | 'clock' | 'manager' | 'cafe' | 'lounge' | 'door' | 'team';

/** Where a click on a hotspot goes in the mission layout: a view, the meeting
 *  sheet, the manager's workspace, or nowhere (null) for the rooms that only
 *  carry a label. */
export type HotspotRoute =
  | { view: 'board' | 'inbox' | 'fleet' | 'journal' }
  | { overlay: 'meeting' }
  | { workspace: 'manager' };

export function missionRoute(kind: HotspotKind): HotspotRoute | null {
  switch (kind) {
    case 'board': return { view: 'board' };
    case 'askme': return { view: 'inbox' };
    case 'calendar': return { view: 'fleet' };
    case 'clock': return { view: 'journal' };
    case 'meeting': return { overlay: 'meeting' };
    case 'manager': return { workspace: 'manager' };
    default: return null;
  }
}

/** A screen rect rounded to whole CSS px, or null when it has no area. */
export function cssRect(x0: number, y0: number, x1: number, y1: number): { x: number; y: number; w: number; h: number } | null {
  const x = Math.min(x0, x1), y = Math.min(y0, y1);
  const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
  if (!(w > 0) || !(h > 0) || ![x, y, w, h].every(Number.isFinite)) return null;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** The desk light (plan 2026-12-09, phase 6): a small LED at the screen's
 *  corner. Green while the agent works, thinks or compacts (a soft pulse
 *  unless the floor holds still), amber while it waits on the person, coral
 *  when blocked, grey when idle or done, and none while it sleeps or for a
 *  ghost. LED colours, not theme tokens: a light reads the same by day and by
 *  night, and its layer is not tinted by the daylight ambient. */
export type DeskLedKind = 'working' | 'waiting' | 'blocked' | 'idle';
export interface DeskLed { kind: DeskLedKind; color: number; pulse: boolean }

export const LED_COLORS: Record<DeskLedKind, number> = {
  working: 0x4fd27c,
  waiting: 0xf2a93b,
  blocked: 0xec6a5e,
  idle: 0x9c98a6
};

export function deskLed(s: FloorStatus, motion: FloorMotion = 'full'): DeskLed | null {
  let kind: DeskLedKind;
  switch (s) {
    case 'working':
    case 'thinking': kind = 'working'; break;
    case 'waiting': kind = 'waiting'; break;
    case 'blocked': kind = 'blocked'; break;
    case 'idle':
    case 'done': kind = 'idle'; break;
    default: return null; // 'sleeping', or a ghost (null)
  }
  return { kind, color: LED_COLORS[kind], pulse: kind === 'working' && motion === 'full' };
}

/** Where a desk's LED sits (its top-left pixel, 2×2): the screen's top right
 *  corner, or for a desk without a screen (the manager's, a seat-only desk,
 *  whose homeRect is the seat tile) the top right of the desk above the seat. */
export function deskLedSpot(home: Rect, hasScreen: boolean): { x: number; y: number } {
  if (hasScreen) return { x: Math.round(home.x + home.w - 3), y: Math.round(home.y + 2) };
  return { x: Math.round(home.x + home.w - 4), y: Math.round(home.y - home.h / 2) };
}

/** The pulsing LED's alpha at `t` seconds: a soft breath between 0.55 and 1, every 1.6 s. */
export const LED_PULSE_S = 1.6;
export function ledPulseAlpha(t: number): number {
  if (!Number.isFinite(t)) return 1;
  return 0.775 + 0.225 * Math.cos((2 * Math.PI * t) / LED_PULSE_S);
}
