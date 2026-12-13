// Saved layouts (redesign 2026-12, blueprint 6.12): three slots, Watch, Work
// and Review, switched with Ctrl+Alt+1/2/3. Each slot starts as a preset and
// the person can save the current arrangement over it (Ctrl+Alt+Shift+1/2/3);
// the saved ones are kept per hive in localStorage, keyed by the hive root.
// Pure: no React, no store, no window, so test/layouts.test.cjs drives it
// through load-ts. MissionShell applies what this returns.

import { normalizeSub, type NavSub, type NavView } from '../store/nav';

export type LayoutSlot = 1 | 2 | 3;
export const LAYOUT_SLOTS: readonly LayoutSlot[] = [1, 2, 3];
/** The slot's i18n name under shell.layouts.* */
export const LAYOUT_NAMES: Record<LayoutSlot, 'watch' | 'work' | 'review'> = { 1: 'watch', 2: 'work', 3: 'review' };

export const LAYOUTS_KEY_PREFIX = 'mc.layouts:';

/** One arrangement. A field left out is left as it is when applied. */
export interface SavedLayout {
  view: NavView;
  /** For 'workspace': whose. Left out, the last agent the person worked with. */
  agentId?: string;
  sub?: NavSub;
  /** Saved on the old Traces tab (before the office cleanup): History opens on its traces. */
  historyTraces?: true;
  railCollapsed?: boolean;
  inboxCollapsed?: boolean | 'auto';
  railWidth?: number;
  inboxWidth?: number;
}

export type SavedLayouts = Partial<Record<LayoutSlot, SavedLayout>>;

const VIEWS: readonly string[] = ['floor', 'board', 'inbox', 'chat', 'fleet', 'knowledge', 'journal', 'workspace', 'projects', 'machines'];

export function isLayoutSlot(v: unknown): v is LayoutSlot {
  return v === 1 || v === 2 || v === 3;
}

/** The slot a key event names: Digit1..3 (the physical key, so Shift and
 *  other layouts do not change it), else the typed 1..3; null otherwise. */
export function slotOfKey(code: string, key: string): LayoutSlot | null {
  const m = /^(?:Digit|Numpad)([123])$/.exec(code);
  if (m) return Number(m[1]) as LayoutSlot;
  if (key === '1' || key === '2' || key === '3') return Number(key) as LayoutSlot;
  return null;
}

/** The storage key for a hive. A hive with no root yet shares one default slot set. */
export function layoutsKey(hiveRoot: string | null | undefined): string {
  const root = (hiveRoot ?? '').trim().replace(/[\\/]+$/, '').toLowerCase();
  return `${LAYOUTS_KEY_PREFIX}${root || 'default'}`;
}

/** The presets (blueprint 6.12):
 *   1 Watch : the floor big, the inbox open, the rail open
 *   2 Work  : the last agent's workspace, the rail folded, the inbox following the window
 *   3 Review: the board with the inbox open (the rail as it is) */
export function presetLayout(slot: LayoutSlot): SavedLayout {
  switch (slot) {
    case 1: return { view: 'floor', railCollapsed: false, inboxCollapsed: false };
    case 2: return { view: 'workspace', railCollapsed: true, inboxCollapsed: 'auto' };
    case 3: return { view: 'board', inboxCollapsed: false };
  }
}

function cleanWidth(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 10000 ? Math.round(v) : undefined;
}

/** One stored slot, validated field by field; null when it has no usable view. */
export function parseLayout(data: unknown): SavedLayout | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (typeof d.view !== 'string' || !VIEWS.includes(d.view)) return null;
  // The inbox is no stage view any more: a slot saved there opens the floor with the inbox open.
  const oldInbox = d.view === 'inbox';
  const out: SavedLayout = { view: oldInbox ? 'floor' : d.view as NavView };
  if (typeof d.agentId === 'string' && d.agentId) out.agentId = d.agentId;
  // A slot saved on an old tab (Messages, Traces, Notes) opens the nearest one.
  const sub: NavSub | undefined = normalizeSub(d.sub);
  if (sub) out.sub = sub;
  if (d.sub === 'traces' || d.historyTraces === true) out.historyTraces = true;
  if (typeof d.railCollapsed === 'boolean') out.railCollapsed = d.railCollapsed;
  if (oldInbox) out.inboxCollapsed = false;
  else if (typeof d.inboxCollapsed === 'boolean' || d.inboxCollapsed === 'auto') out.inboxCollapsed = d.inboxCollapsed;
  const rw = cleanWidth(d.railWidth);
  if (rw !== undefined) out.railWidth = rw;
  const iw = cleanWidth(d.inboxWidth);
  if (iw !== undefined) out.inboxWidth = iw;
  return out;
}

/** What `serializeLayouts` wrote; anything unreadable is dropped, slot by slot. */
export function parseLayouts(raw: string | null | undefined): SavedLayouts {
  if (!raw) return {};
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return {}; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const out: SavedLayouts = {};
  for (const slot of LAYOUT_SLOTS) {
    const one = parseLayout((data as Record<string, unknown>)[String(slot)]);
    if (one) out[slot] = one;
  }
  return out;
}

export function serializeLayouts(layouts: SavedLayouts): string {
  return JSON.stringify(layouts);
}

/** The slot's arrangement: the saved one, else the preset. */
export function layoutFor(slot: LayoutSlot, saved: SavedLayouts): SavedLayout {
  return saved[slot] ?? presetLayout(slot);
}

/** The shell as it is now, for saving into a slot. */
export interface LayoutCurrent {
  view: NavView;
  agentId?: string;
  sub?: NavSub;
  railCollapsed: boolean;
  inboxCollapsed: boolean | 'auto';
  railWidth: number;
  inboxWidth: number;
}

export function captureLayout(cur: LayoutCurrent): SavedLayout {
  const out: SavedLayout = {
    view: cur.view,
    railCollapsed: cur.railCollapsed,
    inboxCollapsed: cur.inboxCollapsed,
    railWidth: Math.round(cur.railWidth),
    inboxWidth: Math.round(cur.inboxWidth)
  };
  if (cur.view === 'workspace' && cur.agentId) {
    out.agentId = cur.agentId;
    if (cur.sub) out.sub = cur.sub;
  }
  return out;
}

export function saveLayoutInto(saved: SavedLayouts, slot: LayoutSlot, layout: SavedLayout): SavedLayouts {
  return { ...saved, [slot]: layout };
}

/** The last agent the person worked with: the open workspace, else the
 *  nearest workspace in Back history, else the selected agent, else the
 *  orchestrator. Only agents still on the floor count. */
export function lastAgentOf(input: {
  view: NavView;
  agentId?: string;
  back: readonly { view: NavView; agentId?: string }[];
  selectedId: string | null;
  godId: string | null;
  agentIds: readonly string[];
}): string | null {
  const alive = (id: string | null | undefined): id is string => !!id && input.agentIds.includes(id);
  if (input.view === 'workspace' && alive(input.agentId)) return input.agentId;
  for (let i = input.back.length - 1; i >= 0; i--) {
    const b = input.back[i];
    if (b.view === 'workspace' && alive(b.agentId)) return b.agentId;
  }
  if (alive(input.selectedId)) return input.selectedId;
  if (alive(input.godId)) return input.godId;
  return input.agentIds[0] ?? null;
}

/** What applying a layout does to the shell. */
export interface LayoutPlan {
  /** Where to go; a workspace with no agent to open falls back to the floor. */
  navigate: { view: NavView; agentId?: string; sub?: NavSub };
  /** The saved agent's History opens on its traces (MissionShell marks it as it applies). */
  historyTraces?: true;
  railCollapsed?: boolean;
  inboxCollapsed?: boolean | 'auto';
  railWidth?: number;
  inboxWidth?: number;
}

export function planLayout(layout: SavedLayout, ctx: { lastAgentId: string | null; agentIds: readonly string[] }): LayoutPlan {
  let navigate: LayoutPlan['navigate'] = { view: layout.view };
  if (layout.view === 'workspace') {
    const saved = layout.agentId && ctx.agentIds.includes(layout.agentId) ? layout.agentId : null;
    const agentId = saved ?? ctx.lastAgentId;
    if (agentId) {
      navigate = { view: 'workspace', agentId };
      // A saved tab belongs to the saved agent only.
      if (saved && layout.sub) navigate.sub = layout.sub;
    } else {
      navigate = { view: 'floor' };
    }
  }
  const plan: LayoutPlan = { navigate };
  if (navigate.sub === 'history' && layout.historyTraces) plan.historyTraces = true;
  if (layout.railCollapsed !== undefined) plan.railCollapsed = layout.railCollapsed;
  if (layout.inboxCollapsed !== undefined) plan.inboxCollapsed = layout.inboxCollapsed;
  if (layout.railWidth !== undefined) plan.railWidth = layout.railWidth;
  if (layout.inboxWidth !== undefined) plan.inboxWidth = layout.inboxWidth;
  return plan;
}
