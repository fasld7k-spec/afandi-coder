import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useRtl } from '@/i18n/useDirection';
import { workspaceTab, type NavView } from '@/store/nav';
import { MichaelBooting } from '@/components/MichaelBooting';
import { PixelPanel } from '@/components/PixelPanel';
import { PixelButton } from '@/components/PixelButton';
import { Icon } from '@/components/Icon';
import { BoardView } from '@/views/BoardView';
import { FleetView } from '@/views/FleetView';
import { KnowledgeView } from '@/views/KnowledgeView';
import { JournalView } from '@/views/JournalView';
import { MachinesView } from '@/views/MachinesView';
import { ChatView } from '@/views/chat/ChatView';
import { useMeetingFloorSync } from '@/views/chat/meetings';
import { AgentWorkspace } from './AgentWorkspace';
import { OrderLine } from './OrderLine';
import { MeetingBanner } from './MeetingSheet';
import { FloorChips } from './FloorChips';
import { LensBar } from './LensBar';
import { BubbleAnswer } from './BubbleAnswer';
import { PlanRibbon } from './PlanRibbon';
import { areaInsets, isMiniCorner, miniTile, type AreaSize, type MiniCorner } from './miniTile';
import { getMiniAnchor, subscribeMiniAnchor } from './miniAnchor';

/* The office floor is the ONLY owner of the app's Pixi/WebGL context (see
   App.tsx). The stage mounts it ONCE and never moves it: other views draw on
   top while the floor's box is hidden, so the canvas is never re-parented and
   never rebuilt when the person looks at the board and comes back. */
const OfficeFloor = lazy(async () => ({
  default: (await import('@/scene/office/OfficeFloor')).OfficeFloor
}));

/**
 * The stage (blueprint 2.1, item 3): the centre region. It shows the view in
 * `nav.view`; the floor is the default. Below it sit the plan ribbon (28px,
 * ./PlanRibbon, hidden while Sayed has no plan) and the order line (52px; not
 * under the chat, which has its own composer). The board, the team (fleet,
 * with Projects as a tab), knowledge, journal, machines and chat views live in ../views
 * (phase 4); while a meeting runs, MeetingBanner sits over the floor, and an
 * opinion meeting keeps the floor's team in step with its rounds.
 */
export function Stage() {
  useMeetingFloorSync();
  const view = useStore((s) => s.nav.view);
  const agentId = useStore((s) => s.nav.agentId);
  const navigateTo = useStore((s) => s.navigate);
  // The workspace tab on show (the same rule AgentWorkspace draws by).
  const tab = useStore((s) => (s.nav.view === 'workspace'
    ? workspaceTab(s.nav.sub, !!s.agents.find((a) => a.id === s.nav.agentId)?.isGod)
    : null));
  const onFloor = view === 'floor';
  // While an agent's Terminal tab is open the floor stays live as a small tile
  // in a corner of the terminal area (blueprint 3.4; the rules in miniTile.ts):
  // the same box, only its CSS size and position change, so the canvas is never
  // re-parented or rebuilt; OfficeFloor's own ResizeObserver fits the scene to
  // the tile. Off the Terminal tab, or folded to its chip, the box keeps the
  // tile's size and is only hidden.
  const rtl = useRtl();
  const [storedCorner, setCorner] = useState<MiniCorner | null>(readCorner);
  const [folded, setFolded] = useState<boolean>(readFolded);
  // The terminal area's size, measured below; the tile never leaves it.
  const [area, setArea] = useState<AreaSize | null>(null);
  const tile = miniTile({ view, tab, folded, corner: storedCorner, area });
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const floorRef = useRef<HTMLDivElement | null>(null);
  const foldRef = useRef<HTMLButtonElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  // Focus follows a fold: to the chip, and back to the fold button on unfold.
  const focusNext = useRef<'chip' | 'fold' | null>(null);
  const fold = (on: boolean) => {
    focusNext.current = on ? 'chip' : 'fold';
    setFolded(on);
    writeFolded(on);
  };
  useEffect(() => {
    const want = focusNext.current;
    focusNext.current = null;
    if (want === 'chip') chipRef.current?.focus();
    else if (want === 'fold') foldRef.current?.focus();
  }, [folded]);

  // The terminal area's insets in the stage body, as CSS variables the
  // corners add to their gap: the tile stays on the terminal, beside an open
  // chat pane and above the message box, in either direction.
  const anchor = useSyncExternalStore(subscribeMiniAnchor, getMiniAnchor, () => null);
  const measuring = tile.onTerminal;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !anchor || !measuring) return;
    const apply = () => {
      const r = anchor.getBoundingClientRect();
      const width = Math.round(r.width);
      const height = Math.round(r.height);
      setArea((cur) => (cur && cur.width === width && cur.height === height ? cur : { width, height }));
      const ins = areaInsets(r, body.getBoundingClientRect(), rtl);
      body.style.setProperty('--mc-term-bs', `${ins.blockStart}px`);
      body.style.setProperty('--mc-term-be', `${ins.blockEnd}px`);
      body.style.setProperty('--mc-term-is', `${ins.inlineStart}px`);
      body.style.setProperty('--mc-term-ie', `${ins.inlineEnd}px`);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(anchor);
    ro.observe(body);
    return () => ro.disconnect();
  }, [anchor, measuring, rtl]);

  return (
    <main className="mc-stage" data-view={view}>
      <div ref={bodyRef} className="mc-stage-body">
        {/* Hidden, not unmounted: other views cover it, the workspace shrinks
            it. Pixi keeps its context either way. */}
        <div
          ref={floorRef}
          className="mc-stage-floor"
          data-hidden={onFloor || tile.show ? undefined : 'true'}
          data-mini={tile.sized ? 'true' : undefined}
          data-corner={tile.sized ? tile.corner : undefined}
          aria-hidden={onFloor || tile.show ? undefined : true}
        >
          <Suspense fallback={<div className="mc-fill" />}>
            <OfficeFloor />
          </Suspense>
          {onFloor && <FloorChrome />}
          {/* The live map's DOM over the canvas (phase 5): room labels and the
              floor's keyboard map, the lens bar, the in-place answer. */}
          {onFloor && <FloorChips hostRef={floorRef} />}
          {onFloor && <LensBar />}
          {onFloor && <BubbleAnswer hostRef={floorRef} />}
          {onFloor && <MeetingBanner />}
          {tile.show && (
            <MiniFloorCatch
              floorRef={floorRef}
              onCorner={(c) => { setCorner(c); writeCorner(c); }}
            />
          )}
          {tile.show && <MiniFloorFold btnRef={foldRef} onFold={() => fold(true)} />}
        </div>
        {tile.chip && (
          <MiniFloorChip
            btnRef={chipRef}
            corner={tile.corner}
            // Standing in for a tile with no room, the chip opens the floor itself.
            onUnfold={() => (tile.cramped ? navigateTo({ view: 'floor' }) : fold(false))}
          />
        )}
        {!onFloor && (
          <div className="mc-stage-view">
            <StageView view={view} agentId={agentId} />
          </div>
        )}
      </div>
      <PlanRibbon />
      {/* Draws nothing under the chat, which has its own composer (audit F1). */}
      <OrderLine />
    </main>
  );
}

/* ---- the mini floor tile ----------------------------------------------------- */

const LS_MINI_CORNER = 'cth.mission.miniFloorCorner';
/** A press that moves less than this is a click (back to the floor), not a drag. */
const DRAG_SLOP = 5;

const LS_MINI_FOLDED = 'cth.mission.miniFloorFolded';

function readFolded(): boolean {
  try { return window.localStorage.getItem(LS_MINI_FOLDED) === '1'; } catch { return false; }
}
function writeFolded(on: boolean): void {
  try { window.localStorage.setItem(LS_MINI_FOLDED, on ? '1' : '0'); } catch { /* the session still works */ }
}

/** The corner the person dragged the tile to, or null for the default. */
function readCorner(): MiniCorner | null {
  try {
    const v = window.localStorage.getItem(LS_MINI_CORNER);
    if (isMiniCorner(v)) return v;
  } catch { /* storage unavailable */ }
  return null;
}
function writeCorner(c: MiniCorner): void {
  try { window.localStorage.setItem(LS_MINI_CORNER, c); } catch { /* the session still works */ }
}

/**
 * The layer over the tile that makes it one control: a click goes back to the
 * floor, a drag moves the tile to the nearest corner (remembered). It covers
 * the canvas, so a click on the tile never reaches an agent on it; on the full
 * floor this layer is gone and agents answer clicks (and speak) as always.
 */
function MiniFloorCatch({ floorRef, onCorner }: {
  floorRef: RefObject<HTMLDivElement | null>;
  onCorner: (c: MiniCorner) => void;
}) {
  const { t } = useTranslation();
  const navigate = useStore((s) => s.navigate);
  const drag = useRef<{ x: number; y: number; id: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);

  const reset = () => {
    const el = floorRef.current;
    if (el) {
      el.style.transform = '';
      delete el.dataset.dragging;
    }
    drag.current = null;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    const el = floorRef.current;
    if (!d || d.id !== e.pointerId || !el) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    d.moved = true;
    el.dataset.dragging = 'true';
    // A transform moves the box without resizing it: the canvas is untouched.
    el.style.transform = `translate(${dx}px, ${dy}px)`;
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    const el = floorRef.current;
    if (!d || d.id !== e.pointerId) return;
    justDragged.current = d.moved;
    if (d.moved && el && el.parentElement) {
      const tile = el.getBoundingClientRect();
      const box = el.parentElement.getBoundingClientRect();
      const cx = tile.left + tile.width / 2;
      const cy = tile.top + tile.height / 2;
      const rtl = getComputedStyle(el.parentElement).direction === 'rtl';
      const onRight = cx > box.left + box.width / 2;
      const atEnd = rtl ? !onRight : onRight;
      const atTop = cy < box.top + box.height / 2;
      onCorner(`${atTop ? 'top' : 'bottom'}-${atEnd ? 'end' : 'start'}` as MiniCorner);
    }
    reset();
  };

  return (
    <button
      type="button"
      className="mc-mini-catch"
      aria-label={t('shell.workspace.miniFloorAria')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={reset}
      onClick={() => {
        if (justDragged.current) { justDragged.current = false; return; }
        navigate({ view: 'floor' });
      }}
    >
      <span className="mc-mini-label" aria-hidden="true">
        <span>{t('shell.workspace.miniFloor')}</span>
        <span>{t('shell.workspace.miniFloorBack')}</span>
      </span>
    </button>
  );
}

/** Folds the tile to a chip. A sibling of the catch layer (a button cannot hold a button). */
function MiniFloorFold({ btnRef, onFold }: { btnRef: RefObject<HTMLButtonElement>; onFold: () => void }) {
  const { t } = useTranslation();
  const label = t('shell.workspace.miniFloorFold');
  return (
    <button ref={btnRef} type="button" className="mc-mini-fold cth-tip" data-tip={label} aria-label={label} onClick={onFold}>
      <Icon name="minimize" />
    </button>
  );
}

/** The folded tile: a chip in the tile's corner that brings it back. */
function MiniFloorChip({ btnRef, corner, onUnfold }: {
  btnRef: RefObject<HTMLButtonElement>;
  corner: MiniCorner;
  onUnfold: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      ref={btnRef}
      type="button"
      className="mc-mini-chip"
      data-corner={corner}
      aria-label={t('shell.workspace.miniFloorUnfold')}
      onClick={onUnfold}
    >
      <span className="mc-mini-chip-dot" aria-hidden="true" />
      <span>{t('shell.workspace.miniFloor')}</span>
    </button>
  );
}

/** What sits on the floor when it has nobody on it, as in the classic layout. */
function FloorChrome() {
  const { t } = useTranslation();
  const agentCount = useStore((s) => s.agents.length);
  const godStatus = useStore((s) => s.godStatus);
  const setAddAgentOpen = useStore((s) => s.setAddAgentOpen);
  if (agentCount > 0) return null;
  if (godStatus === 'booting') return <MichaelBooting />;
  return (
    <div className="mc-floor-empty">
      <div className="mc-floor-empty-card">
        <PixelPanel variant="dialog" title={t('app.emptyFloor.title')} noPadding>
          <div className="mc-floor-empty-body">
            <p>{t('app.emptyFloor.body')}</p>
            <PixelButton variant="primary" size="md" onClick={() => setAddAgentOpen(true)}>
              <span className="mc-inline-icon">
                <Icon name="plus" /> {t('agentStrip.addAgent')}
              </span>
            </PixelButton>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}

function StageView({ view, agentId }: { view: NavView; agentId?: string }) {
  switch (view) {
    case 'board': return <div className="mc-view-fill"><BoardView /></div>;
    // 'inbox' is no stage view: navigate opens the inbox region instead (store/nav.ts).
    case 'chat': return <div className="mc-view-fill"><ChatView /></div>;
    case 'fleet': return <div className="mc-view-fill"><FleetView /></div>;
    case 'knowledge': return <div className="mc-view-fill"><KnowledgeView /></div>;
    case 'journal': return <div className="mc-view-fill"><JournalView /></div>;
    case 'machines': return <div className="mc-view-fill"><MachinesView /></div>;
    case 'workspace': return agentId ? <WorkspaceView agentId={agentId} /> : <NoAgentView />;
    default: return null;
  }
}

/* ---- workspace: one AgentWorkspace for every agent, Eng. Sayed included ---- */

function WorkspaceView({ agentId }: { agentId: string }) {
  const exists = useStore((s) => s.agents.some((a) => a.id === agentId));
  if (!exists) return <NoAgentView />;
  // Keyed by agent: switching people starts a fresh header and menu state,
  // while the terminals still come from the shared pool (terminalPool).
  return (
    <div className="mc-view-fill">
      <AgentWorkspace key={agentId} agentId={agentId} />
    </div>
  );
}

function NoAgentView() {
  const { t } = useTranslation();
  const navigate = useStore((s) => s.navigate);
  return (
    <div className="mc-view-empty">
      <p className="mc-view-empty-title">{t('shell.workspace.goneTitle')}</p>
      <p>{t('shell.workspace.goneBody')}</p>
      <PixelButton variant="secondary" size="md" onClick={() => navigate({ view: 'floor' })}>
        {t('shell.workspace.backToFloor')}
      </PixelButton>
    </div>
  );
}
