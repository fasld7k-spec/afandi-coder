import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { inboxShown, markOpensOnTraces, railAutoFold, railNarrow, type InboxShown } from '@/store/nav';
import { requestInboxFocus } from '@/inbox/inboxFocus';
import type { HarnessConfig } from '@/store/config';
import { useRtl } from '@/i18n/useDirection';
import { InboxCollapsed, InboxPanel } from '@/inbox/InboxPanel';
import { CommandBar } from './CommandBar';
import { ProjectRail } from './ProjectRail';
import { Stage } from './Stage';
import { RegionSplitter } from './RegionSplitter';
import { OverlayHost, typingTarget } from './OverlayHost';
import { PrayerBanner } from './prayer/PrayerBanner';
import { FOCUS_MODE_EVENT } from './agentActions';
import { useBootGate } from '@/store/bootGate';
import { showToast } from '@/components/toast';
import { useLastSeenTracker } from './MorningBrief';
import {
  captureLayout, isLayoutSlot, lastAgentOf, LAYOUT_NAMES, layoutFor, layoutsKey, parseLayouts, planLayout, saveLayoutInto,
  serializeLayouts, slotOfKey, type LayoutSlot, type SavedLayouts
} from './layouts';
import './shell.css';

/* Sizes from blueprint 2.1. */
const RAIL_DEFAULT = 248;
/** The rail under compact density (blueprint 4.7). */
const RAIL_COMPACT = 220;
const RAIL_MIN = 200;
const RAIL_MAX = 400;
const INBOX_DEFAULT = 380;
const INBOX_MIN = 300;
const INBOX_MAX = 560;
const COLLAPSED = 56;
const SPLITTER = 6;
/** The stage never gets narrower than this while a splitter is dragged. */
const STAGE_MIN = 480;
/** The floor a drawer leaves uncovered, at the least. */
const DRAWER_GAP = 160;

const LS_RAIL_WIDTH = 'cth.mission.railWidth';
const LS_INBOX_WIDTH = 'cth.mission.inboxWidth';
/** Set while the rail is folded because the window got narrow (not by the
 *  person), so widening the window opens it again. */
const LS_RAIL_AUTO = 'cth.mission.railAutoFolded';

function readWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const n = Number(window.localStorage.getItem(key));
    if (Number.isFinite(n) && n >= min && n <= max) return n;
  } catch { /* storage unavailable */ }
  return fallback;
}
function writeItem(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch { /* storage full or blocked: this session still works */ }
}

/* ---- saved layouts (blueprint 6.12) ---------------------------------------
 * Ctrl+Alt+1/2/3 apply Watch, Work, Review; Ctrl+Alt+Shift+1/2/3 save the
 * current arrangement into that slot, per hive (shell/layouts.ts). The mounted
 * shell registers the two actions here; the command palette calls
 * window.mcApplyLayout(slot) (or these exports), which answer false while no
 * mission shell is on screen. */

declare global {
  interface Window {
    mcApplyLayout?: (slot: number) => boolean;
    mcSaveLayout?: (slot: number) => boolean;
  }
}

let layoutActions: { apply: (slot: LayoutSlot) => void; save: (slot: LayoutSlot) => void } | null = null;

export function applyLayout(slot: number): boolean {
  if (!layoutActions || !isLayoutSlot(slot)) return false;
  layoutActions.apply(slot);
  return true;
}

export function saveCurrentLayout(slot: number): boolean {
  if (!layoutActions || !isLayoutSlot(slot)) return false;
  layoutActions.save(slot);
  return true;
}

function readLayouts(hiveRoot: string | null): SavedLayouts {
  try { return parseLayouts(window.localStorage.getItem(layoutsKey(hiveRoot))); } catch { return {}; }
}

function clampTo(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/** Ctrl+Alt+digit inside a terminal: act only on a real digit, so an AltGr
 *  character (the same chord on many keyboards) still reaches the program.
 *  Unshifted, only a digit counts (AltGr+2 types '@' on Spanish, AltGr+3 '#'
 *  on Spanish and French); shifted (the save chord), the US symbols or the
 *  digits a layout keeps under Shift. */
function isTerminalLayoutKey(key: string, shift: boolean): boolean {
  return shift ? /^[123!@#]$/.test(key) : /^[123١٢٣]$/.test(key);
}

export interface MissionShellProps {
  config: HarnessConfig;
  /** Opens App's New Floor picker. */
  onNewFloor: () => void;
}

/**
 * The mission shell (blueprint 2.1): five fixed regions on one CSS grid.
 *
 *   bar  : the command bar, 44px, across the top (also the window drag region)
 *   rail : the project rail on the START side, 248px, folds to 56px (by itself
 *          under 1280px, and on the floor under 1440px: store/nav.ts railNarrow)
 *   stage: the current view, with the plan ribbon and the order line under it
 *   inbox: on the END side, 380px, folds to a 56px column of counts; the one
 *          inbox (office cleanup 2026-12-10). On the floor it opens as a drawer
 *          over the floor instead of taking the floor's width (inboxShown).
 *
 * The grid follows the document direction, so column 1 is on the right in
 * Arabic: the rail sits on the right and the inbox on the left with no extra
 * rule. Global things (boot gates, toasts, App's modals) stay in App.
 */
export function MissionShell({ config, onNewFloor }: MissionShellProps) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const railCollapsed = useStore((s) => s.nav.railCollapsed);
  const inboxCollapsed = useStore((s) => s.nav.inboxCollapsed);
  const view = useStore((s) => s.nav.view);
  const drawerOpen = useStore((s) => s.nav.drawerOpen);
  const [vpWidth, setVpWidth] = useState<number>(() => window.innerWidth);
  const compact = config.density === 'compact';
  const [railWidth, setRailWidth] = useState(() => readWidth(LS_RAIL_WIDTH, compact ? RAIL_COMPACT : RAIL_DEFAULT, RAIL_MIN, RAIL_MAX));
  // Switching density in Appearance narrows the rail (compact) or gives the
  // compact width back (comfortable); a width the person dragged stays theirs.
  const compactRef = useRef(compact);
  useEffect(() => {
    if (compactRef.current === compact) return;
    compactRef.current = compact;
    setRailWidth((w) => (compact ? Math.min(w, RAIL_COMPACT) : (w === RAIL_COMPACT ? RAIL_DEFAULT : w)));
  }, [compact]);
  const [inboxWidth, setInboxWidth] = useState(() => readWidth(LS_INBOX_WIDTH, INBOX_DEFAULT, INBOX_MIN, INBOX_MAX));

  useEffect(() => {
    const onResize = () => setVpWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Widths are remembered once the drag settles, not on every pointer move.
  useEffect(() => {
    const id = window.setTimeout(() => writeItem(LS_RAIL_WIDTH, String(railWidth)), 250);
    return () => window.clearTimeout(id);
  }, [railWidth]);
  useEffect(() => {
    const id = window.setTimeout(() => writeItem(LS_INBOX_WIDTH, String(inboxWidth)), 250);
    return () => window.clearTimeout(id);
  }, [inboxWidth]);

  // The rail folds by itself under 1280px (on the floor under 1440px, so the
  // office gets the room) and comes back when the window widens or the person
  // leaves the floor, unless they folded or opened it themselves in between.
  // A rail the owner opened himself on the floor stays open when he comes back
  // to the floor (railAutoFold): the shell marks its own folds, so any other
  // change made on the narrow floor is the owner's choice.
  const narrowForRail = railNarrow(view, vpWidth);
  const shellMovedRail = useRef(false);
  const ownerOpenedOnFloor = useRef(false);
  const railSeen = useRef(railCollapsed);
  const floorNarrow = useRef(false);
  floorNarrow.current = view === 'floor' && narrowForRail;
  useEffect(() => {
    if (railSeen.current === railCollapsed) return;
    railSeen.current = railCollapsed;
    if (shellMovedRail.current) { shellMovedRail.current = false; return; }
    if (floorNarrow.current) ownerOpenedOnFloor.current = !railCollapsed;
  }, [railCollapsed]);
  useEffect(() => {
    const st = useStore.getState();
    let autoFolded = false;
    try { autoFolded = window.localStorage.getItem(LS_RAIL_AUTO) === '1'; } catch { /* treat as not */ }
    const step = railAutoFold({
      narrow: narrowForRail, collapsed: st.nav.railCollapsed, autoFolded,
      onFloor: st.nav.view === 'floor', ownerOpenedOnFloor: ownerOpenedOnFloor.current
    });
    if (step === 'fold') {
      shellMovedRail.current = true;
      st.setRailCollapsed(true);
      writeItem(LS_RAIL_AUTO, '1');
    } else if (step === 'open') {
      shellMovedRail.current = true;
      st.setRailCollapsed(false);
      writeItem(LS_RAIL_AUTO, null);
    } else if (step === 'clearMark') {
      writeItem(LS_RAIL_AUTO, null);
    }
  }, [narrowForRail]);

  // Focus mode (blueprint 3.4, F): the rail and the inbox fold so the stage
  // gets the width. What they were is kept here, so F again (or Esc) puts them back.
  const focusRestore = useRef<{ rail: boolean; inbox: boolean | 'auto' } | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const toggleFocusMode = useCallback(() => {
    const st = useStore.getState();
    const prev = focusRestore.current;
    if (prev) {
      focusRestore.current = null;
      st.setRailCollapsed(prev.rail);
      st.setInboxCollapsed(prev.inbox);
      setFocusMode(false);
      return;
    }
    focusRestore.current = { rail: st.nav.railCollapsed, inbox: st.nav.inboxCollapsed };
    // The person folded the rail, not the window: widening must not reopen it.
    writeItem(LS_RAIL_AUTO, null);
    st.setRailCollapsed(true);
    st.setInboxCollapsed(true);
    if (st.nav.drawerOpen) st.closeInbox();
    setFocusMode(true);
  }, []);
  // The workspace's own focus buttons (the terminal's expand, the ⋯ Focus)
  // ask for the same toggle as F.
  useEffect(() => {
    const onFocus = () => toggleFocusMode();
    window.addEventListener(FOCUS_MODE_EVENT, onFocus);
    return () => window.removeEventListener(FOCUS_MODE_EVENT, onFocus);
  }, [toggleFocusMode]);

  // "While you were away" (blueprint 3.1): the last-look stamp and the brief.
  useLastSeenTracker();

  // Saved layouts: what the slot holds (or its preset), applied to the folds,
  // the widths and the place; the widths are read through refs so the
  // registered actions never hold stale ones.
  const hiveRoot = config.harnessHome;
  const widthsRef = useRef({ rail: railWidth, inbox: inboxWidth });
  widthsRef.current = { rail: railWidth, inbox: inboxWidth };
  useEffect(() => {
    const layoutName = (slot: LayoutSlot): string => t(`shell.layouts.${LAYOUT_NAMES[slot]}`);
    const apply = (slot: LayoutSlot): void => {
      const st = useStore.getState();
      const agentIds = st.agents.map((a) => a.id);
      const lastAgentId = lastAgentOf({
        view: st.nav.view, agentId: st.nav.agentId, back: st.nav.back, selectedId: st.selectedId,
        godId: st.agents.find((a) => a.isGod)?.id ?? null, agentIds
      });
      const plan = planLayout(layoutFor(slot, readLayouts(hiveRoot)), { lastAgentId, agentIds });
      // A layout replaces focus mode; nothing is put back from it afterwards.
      if (focusRestore.current) { focusRestore.current = null; setFocusMode(false); }
      if (plan.railCollapsed !== undefined) {
        writeItem(LS_RAIL_AUTO, null);
        st.setRailCollapsed(plan.railCollapsed);
      }
      if (plan.inboxCollapsed !== undefined) st.setInboxCollapsed(plan.inboxCollapsed);
      if (plan.railWidth !== undefined) setRailWidth(clampTo(plan.railWidth, RAIL_MIN, RAIL_MAX));
      if (plan.inboxWidth !== undefined) setInboxWidth(clampTo(plan.inboxWidth, INBOX_MIN, INBOX_MAX));
      // Only the slot being applied: a slot saved on the old Traces tab opens History on its traces.
      if (plan.historyTraces && plan.navigate.agentId) markOpensOnTraces(plan.navigate.agentId);
      st.navigate(plan.navigate);
      showToast(t('shell.layouts.applied', { name: layoutName(slot) }), { ms: 2000 });
    };
    const save = (slot: LayoutSlot): void => {
      const st = useStore.getState();
      // In focus mode the folds it changed are saved as they were before it.
      const folds = focusRestore.current ?? { rail: st.nav.railCollapsed, inbox: st.nav.inboxCollapsed };
      const layout = captureLayout({
        view: st.nav.view, agentId: st.nav.agentId, sub: st.nav.sub,
        railCollapsed: folds.rail, inboxCollapsed: folds.inbox,
        railWidth: widthsRef.current.rail, inboxWidth: widthsRef.current.inbox
      });
      try {
        const key = layoutsKey(hiveRoot);
        window.localStorage.setItem(key, serializeLayouts(saveLayoutInto(readLayouts(hiveRoot), slot, layout)));
        showToast(t('shell.layouts.saved', { name: layoutName(slot), slot }), { tone: 'ok', ms: 2500 });
      } catch {
        showToast(t('shell.layouts.saveFailed'), { tone: 'bad' });
      }
    };
    const actions = { apply, save };
    layoutActions = actions;
    window.mcApplyLayout = applyLayout;
    window.mcSaveLayout = saveCurrentLayout;
    // Capture phase, so the chord works from a terminal too (xterm swallows keys).
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || !e.altKey || e.metaKey || e.repeat) return;
      const slot = slotOfKey(e.code, e.key);
      if (!slot) return;
      const where = typingTarget(e.target);
      if (where === 'field') return;
      if (where === 'xterm' && !isTerminalLayoutKey(e.key, e.shiftKey)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) save(slot); else apply(slot);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (layoutActions === actions) {
        layoutActions = null;
        delete window.mcApplyLayout;
        delete window.mcSaveLayout;
      }
    };
  }, [hiveRoot, t]);

  // Keys: Ctrl+[ folds the rail (a bare [ is the rail's own key, ProjectRail);
  // Alt+arrow goes back and forward, mirrored in Arabic so "back" points to
  // the start side; F toggles focus mode and Esc leaves it, both only outside
  // fields and terminals and with no overlay open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const where = typingTarget(e.target);
      const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
      // Nothing on top: no overlay, no terminal overlay, no IDE.
      const clear = () => {
        const st = useStore.getState();
        return st.nav.overlays.length === 0 && !st.fullscreenAgentId && !st.ideOpen;
      };
      // The physical key too: on the Arabic layout F types another letter.
      const isF = e.code === 'KeyF' || e.key === 'f' || e.key === 'F';
      if (plain && !where && isF && !e.repeat) {
        if (!clear()) return;
        e.preventDefault();
        toggleFocusMode();
        return;
      }
      if (plain && !where && e.key === 'Escape' && focusRestore.current) {
        if (!clear()) return;
        e.preventDefault();
        toggleFocusMode();
        return;
      }
      const bracket = e.code === 'BracketLeft' || e.key === '[';
      if (bracket && e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        // In a terminal Ctrl+[ is Esc for the program running there.
        if (where === 'xterm') return;
        e.preventDefault();
        const st = useStore.getState();
        writeItem(LS_RAIL_AUTO, null);
        st.setRailCollapsed(!st.nav.railCollapsed);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (where) return;
        e.preventDefault();
        const towardStart = rtl ? e.key === 'ArrowRight' : e.key === 'ArrowLeft';
        const st = useStore.getState();
        if (towardStart) st.navBack(); else st.navForward();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rtl, toggleFocusMode]);

  const inboxShows = inboxShown(inboxCollapsed, vpWidth, view, drawerOpen);
  // The drawer lies over the floor: the grid keeps the folded column under it.
  const inboxIsFolded = inboxShows !== 'region';
  // Each region may grow only as far as leaves the stage its minimum.
  const railShown = railCollapsed ? COLLAPSED : Math.min(railWidth, Math.max(RAIL_MIN, vpWidth - STAGE_MIN - (inboxIsFolded ? COLLAPSED : inboxWidth)));
  const inboxPx = inboxIsFolded ? COLLAPSED : Math.min(inboxWidth, Math.max(INBOX_MIN, vpWidth - STAGE_MIN - railShown));
  const railMax = Math.max(RAIL_MIN, Math.min(RAIL_MAX, vpWidth - STAGE_MIN - inboxPx - 2 * SPLITTER));
  const inboxMax = Math.max(INBOX_MIN, Math.min(INBOX_MAX, vpWidth - STAGE_MIN - railShown - 2 * SPLITTER));

  const gridStyle = useMemo<CSSProperties>(() => ({
    gridTemplateColumns: `${railShown}px ${railCollapsed ? 0 : SPLITTER}px minmax(0, 1fr) ${inboxIsFolded ? 0 : SPLITTER}px ${inboxPx}px`
  }), [railShown, railCollapsed, inboxPx, inboxIsFolded]);

  return (
    <>
      <div
        className="mc-shell"
        style={gridStyle}
        data-rail-collapsed={railCollapsed ? 'true' : undefined}
        data-focus-mode={focusMode ? 'true' : undefined}
      >
        <div className="mc-region-bar">
          <CommandBar config={config} />
        </div>
        <BootProgressLine onboardingComplete={config.onboardingComplete === true} />
        <div className="mc-region-rail" data-collapsed={railCollapsed ? 'true' : undefined}>
          <ProjectRail config={config} viewportWidth={vpWidth} />
        </div>
        {!railCollapsed && (
          <div className="mc-region-split-start">
            <RegionSplitter
              side="start"
              width={railShown}
              onChange={setRailWidth}
              min={RAIL_MIN}
              max={railMax}
              resetTo={RAIL_DEFAULT}
              label={t('shell.rail.resize')}
            />
          </div>
        )}
        <div className="mc-region-stage">
          <Stage />
        </div>
        {!inboxIsFolded && (
          <div className="mc-region-split-end">
            <RegionSplitter
              side="end"
              width={inboxPx}
              onChange={setInboxWidth}
              min={INBOX_MIN}
              max={inboxMax}
              resetTo={INBOX_DEFAULT}
              label={t('shell.inbox.resize')}
            />
          </div>
        )}
        <InboxRegion shows={inboxShows} />
      </div>
      {inboxShows === 'drawer' && (
        <InboxDrawer width={Math.min(inboxWidth, Math.max(INBOX_MIN, vpWidth - railShown - DRAWER_GAP))} />
      )}
      <PrayerBanner />
      <OverlayHost onNewFloor={onNewFloor} />
    </>
  );
}

/**
 * The inbox region (blueprint 3.3): the merged, prioritized inbox (InboxPanel).
 * Folded, it is a 56px column of urgent counts per kind with a P0 dot; while
 * it folded by itself ('auto'), a new P0 opens the panel as an overlay over
 * the stage (InboxCollapsed). Under the floor's drawer it stays folded.
 */
function InboxRegion({ shows }: { shows: InboxShown }) {
  const { t } = useTranslation();
  const inboxCollapsed = useStore((s) => s.nav.inboxCollapsed);
  const setInboxCollapsed = useStore((s) => s.setInboxCollapsed);
  // The drawer on the floor, the region elsewhere; focus goes to the list (inboxFocus).
  const openInbox = useStore((s) => s.openInbox);

  // Under the floor's drawer the column has nothing to say: the drawer is the inbox.
  if (shows === 'drawer') return <div className="mc-region-inbox" data-collapsed="true" aria-hidden="true" />;
  if (shows === 'folded') {
    return (
      <aside className="mc-region-inbox" data-collapsed="true" aria-label={t('shell.inbox.title')}>
        <InboxCollapsed auto={inboxCollapsed === 'auto'} onOpen={openInbox} />
      </aside>
    );
  }

  return (
    <aside className="mc-region-inbox" aria-label={t('shell.inbox.title')}>
      <InboxPanel variant="region" onFold={() => setInboxCollapsed(true)} />
    </aside>
  );
}

/**
 * The inbox over the floor (audit F15): the same panel as the region, drawn
 * as a drawer from the end side over the floor, so opening it does not shrink
 * the office. Its own flag (nav.drawerOpen), apart from the region's fold.
 * Opened, its list takes focus (inboxFocus); its close button and Esc fold it
 * and give focus back to what opened it (or the folded column's door when
 * that went away under the drawer).
 */
function InboxDrawer({ width }: { width: number }) {
  const { t } = useTranslation();
  const closeInbox = useStore((s) => s.closeInbox);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const a = document.activeElement;
    opener.current = a instanceof HTMLElement && a !== document.body ? a : null;
    // Opened by the store's flag alone (a layout, a notification): the list still takes focus.
    requestInboxFocus();
  }, []);
  const fold = useCallback(() => {
    const back = opener.current;
    closeInbox();
    window.requestAnimationFrame(() => {
      const to = back && back.isConnected ? back : document.querySelector<HTMLElement>('[data-inbox-open]');
      to?.focus({ preventScroll: true });
    });
  }, [closeInbox]);
  return (
    <aside className="mc-inbox-drawer" style={{ width }} aria-label={t('shell.inbox.title')}>
      <InboxPanel variant="region" onClose={fold} />
    </aside>
  );
}

/** Restored agents carry this action until their session answers (store.ts). */
const RECONNECTING = 'reconnecting…';

/**
 * The boot, in the mission layout (blueprint 3.1): instead of the classic
 * CLOCKING IN blur over the whole window, a 2px line under the command bar
 * while the agents reconnect. It reads the same gate (store/bootGate.ts), so
 * the release drop still waits for it, and it goes when the gate settles.
 * Its share is the agents back out of the most seen waiting; with nothing
 * counted yet it pulses.
 */
function BootProgressLine({ onboardingComplete }: { onboardingComplete: boolean }) {
  const { t } = useTranslation();
  const reconnecting = useStore((s) => s.agents.filter((a) => a.action === RECONNECTING).length);
  const gate = useBootGate({ reconnecting, onboardingComplete });
  const most = useRef(0);
  if (gate.remaining > most.current) most.current = gate.remaining;
  if (gate.settled) return null;
  const total = most.current;
  const pct = total > 0 ? Math.round(((total - gate.remaining) / total) * 100) : null;
  return (
    <div
      role="progressbar"
      aria-label={t('shell.bootLine.label', { count: gate.remaining })}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(pct !== null ? { 'aria-valuenow': pct } : {})}
      data-boot-line="mission"
      style={{
        gridRow: 1, gridColumn: '1 / -1', alignSelf: 'end',
        height: 2, position: 'relative', zIndex: 1, pointerEvents: 'none',
        background: 'var(--mc-divider)'
      }}
    >
      <div
        style={{
          height: '100%',
          inlineSize: pct !== null ? `${Math.max(4, pct)}%` : '30%',
          background: 'var(--mc-focus)',
          transition: 'inline-size var(--mc-dur-collapse) var(--mc-ease)',
          ...(pct === null ? { animation: 'cth-pulse 1.2s ease-in-out infinite' } : {})
        }}
      />
    </div>
  );
}
