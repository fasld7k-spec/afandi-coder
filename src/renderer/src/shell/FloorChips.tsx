import { useEffect, useMemo, useState, type CSSProperties, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useRtl } from '@/i18n/useDirection';
import { VIEW_CHORDS } from './railModel';
import { openFleetTab } from '@/views/fleet/fleetTab';
import './floorChips.css';

/* ---- the contract with OfficeFloor (window CustomEvents) ------------------- */

export type FloorHotspotKind = 'board' | 'calendar' | 'askme' | 'meeting' | 'clock' | 'manager' | 'cafe' | 'lounge' | 'door' | 'team';

/** One piece of furniture that does something, in CSS px relative to the floor container.
 *  A 'team' pennant also carries its project's id, name and colour (an accent name). */
export interface FloorHotspotRect {
  kind: FloorHotspotKind; x: number; y: number; w: number; h: number;
  id?: string; label?: string; color?: string;
}

/** OfficeFloor sends this whenever the layout or the camera changes. */
export const FLOOR_HOTSPOTS_EVENT = 'mc:floor-hotspots';
export interface FloorHotspotsDetail { rects: FloorHotspotRect[] }

const KINDS: readonly FloorHotspotKind[] = ['board', 'calendar', 'askme', 'meeting', 'clock', 'manager', 'cafe', 'lounge', 'door', 'team'];
/** The accent names a pennant may use (its strip colour). */
const TEAM_COLORS = ['coral', 'mint', 'sky', 'lemon', 'lilac', 'peach'];

function isRect(v: unknown): v is FloorHotspotRect {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (KINDS as readonly unknown[]).includes(r.kind)
    && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n))
    && [r.id, r.label, r.color].every((v) => v === undefined || typeof v === 'string');
}

function rectsOf(e: Event): FloorHotspotRect[] {
  const detail = (e as CustomEvent<FloorHotspotsDetail | undefined>).detail;
  const rects: unknown = detail?.rects;
  return Array.isArray(rects) ? rects.filter(isRect) : [];
}

/* The floor sends its hotspots when its layout or camera changes, not when the
   labels mount: the stage hides the floor (never rebuilds it) while another
   view is open, so coming back sends nothing. The last list is kept here, from
   the first import on, for the labels to start from. */
let lastRects: FloorHotspotRect[] = [];
if (typeof window !== 'undefined') {
  window.addEventListener(FLOOR_HOTSPOTS_EVENT, (e) => { lastRects = rectsOf(e); });
}

/**
 * Where a hotspot leads in the mission layout (CONTRACT 4): the board, the
 * inbox, the fleet (its timers), the meeting sheet, the journal, or Eng.
 * Sayed's workspace. Returns false for furniture that leads nowhere.
 */
export function routeHotspot(kind: FloorHotspotKind, id?: string): boolean {
  const st = useStore.getState();
  switch (kind) {
    case 'team': {
      // A team pennant puts the project focus on that project (the floor dims the rest).
      if (!id) return false;
      st.setLens(id);
      return true;
    }
    case 'board': st.navigate({ view: 'board' }); return true;
    case 'askme': st.navigate({ view: 'inbox' }); return true;
    case 'calendar': openFleetTab('triggers'); st.navigate({ view: 'fleet' }); return true;
    case 'clock': st.navigate({ view: 'journal' }); return true;
    case 'meeting': st.openOverlay('meeting'); return true;
    case 'manager': {
      const god = st.agents.find((a) => a.isGod);
      if (!god) return false;
      st.navigate({ view: 'workspace', agentId: god.id });
      return true;
    }
    default: return false;
  }
}

/** Kinds a click can take somewhere (the others only get a label). */
function routes(kind: FloorHotspotKind): boolean {
  return kind !== 'cafe' && kind !== 'lounge' && kind !== 'door';
}

/** The chip's colour strip, from the agent accents. */
const STRIP: Record<FloorHotspotKind, string> = {
  board: 'var(--cth-lemon)',
  calendar: 'var(--cth-sky)',
  askme: 'var(--cth-lilac)',
  meeting: 'var(--cth-mint)',
  clock: 'var(--cth-peach)',
  manager: 'var(--cth-lemon)',
  cafe: 'var(--cth-peach)',
  lounge: 'var(--cth-mint)',
  door: 'var(--cth-ink-300)',
  team: 'var(--cth-ink-300)'
};

/** The strip colour of a chip: a pennant takes its project's colour. */
function stripOf(r: FloorHotspotRect): string {
  if (r.kind === 'team' && r.color && TEAM_COLORS.includes(r.color)) return `var(--cth-${r.color})`;
  return STRIP[r.kind];
}

/** One chip's identity, for hover and React keys (pennants share a kind). */
function keyOf(r: FloorHotspotRect): string {
  return r.kind === 'team' ? `team:${r.id ?? ''}` : r.kind;
}

/** The keyboard chord that opens the same place, when there is one. */
function chordFor(kind: FloorHotspotKind): string | undefined {
  switch (kind) {
    case 'board': return `G ${VIEW_CHORDS.board}`;
    case 'askme': return `G ${VIEW_CHORDS.inbox}`;
    case 'calendar': return `G ${VIEW_CHORDS.fleet}`;
    case 'clock': return `G ${VIEW_CHORDS.journal}`;
    default: return undefined;
  }
}

/** A chip this close to the top edge sits under its furniture instead of over it. */
const TOP_ROOM = 32;
/** Half a chip's usual width: keeps a chip off the side edges. */
const SIDE_ROOM = 64;
/** Slack around a hotspot that still counts as over it. */
const HOVER_SLACK = 6;

/**
 * Room labels over the office floor (blueprint 3.1): a Readex Pro chip on
 * cream with a colour strip above each piece of furniture that does
 * something, shown while the pointer is over it, always under the Labels
 * lens, and whenever the keyboard reaches it. They are also the floor's
 * keyboard map: a Tab-navigable list of buttons that go where a click on the
 * furniture goes. The canvas stays one canvas: these are DOM over it.
 */
export function FloorChips({ hostRef }: { hostRef: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const always = useStore((s) => s.floorLens === 'labels');
  const godName = useStore((s) => s.agents.find((a) => a.isGod)?.name);
  const [rects, setRects] = useState<FloorHotspotRect[]>(() => lastRects);
  const [width, setWidth] = useState(() => hostRef.current?.clientWidth ?? 0);
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => {
    const onRects = (e: Event) => {
      setRects(rectsOf(e));
      setWidth(hostRef.current?.clientWidth ?? 0);
    };
    // Mounted after the last send: start from it.
    setRects(lastRects);
    setWidth(hostRef.current?.clientWidth ?? 0);
    window.addEventListener(FLOOR_HOTSPOTS_EVENT, onRects);
    return () => window.removeEventListener(FLOOR_HOTSPOTS_EVENT, onRects);
  }, [hostRef]);

  // Hover is read off the floor box, so the canvas keeps every click and the
  // agents still answer (and speak) when clicked.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onMove = (e: PointerEvent) => {
      // Over a chip itself: keep it shown.
      if (e.target instanceof Element && e.target.closest('.mc-floor-chip')) return;
      const box = host.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      const hit = rects.find((r) =>
        x >= r.x - HOVER_SLACK && x <= r.x + r.w + HOVER_SLACK && y >= r.y - HOVER_SLACK && y <= r.y + r.h + HOVER_SLACK);
      const next = hit ? keyOf(hit) : null;
      setHover((cur) => (cur === next ? cur : next));
    };
    const onLeave = () => setHover(null);
    host.addEventListener('pointermove', onMove, { passive: true });
    host.addEventListener('pointerleave', onLeave);
    return () => {
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
    };
  }, [hostRef, rects]);

  // Reading order for Tab: top to bottom, then along the line in the UI's direction.
  const ordered = useMemo(() => [...rects].sort((a, b) => {
    const dy = a.y - b.y;
    if (Math.abs(dy) > 16) return dy;
    return rtl ? b.x - a.x : a.x - b.x;
  }), [rects, rtl]);

  if (ordered.length === 0) return null;

  const labelOf = (r: FloorHotspotRect): string => {
    switch (r.kind) {
      case 'board': return t('mission.rail.views.board');
      case 'calendar': return t('fleet.tabs.triggers');
      case 'askme': return t('mission.floorChips.askme');
      case 'meeting': return t('meeting.title');
      case 'clock': return t('mission.rail.views.journal');
      case 'manager': return godName || t('mission.floorChips.manager');
      case 'cafe': return t('mission.floorChips.cafe');
      case 'lounge': return t('mission.floorChips.lounge');
      case 'door': return t('mission.floorChips.door');
      case 'team': return r.label || t('mission.floorChips.teamFallback');
    }
  };

  const placeOf = (r: FloorHotspotRect): CSSProperties => {
    const center = r.x + r.w / 2;
    const x = width > SIDE_ROOM * 2 ? Math.min(Math.max(center, SIDE_ROOM), width - SIDE_ROOM) : center;
    const below = r.y < TOP_ROOM;
    return {
      // The layer is laid out left to right (the floor's own geometry), so the
      // logical start here is the floor's x = 0 in both languages.
      insetInlineStart: x,
      insetBlockStart: below ? r.y + r.h + 4 : r.y - 4,
      transform: below ? 'translateX(-50%)' : 'translate(-50%, -100%)',
      ['--fc-chip-strip' as string]: stripOf(r)
    } as CSSProperties;
  };

  const actionable = ordered.filter((r) => routes(r.kind));
  const plain = ordered.filter((r) => !routes(r.kind));

  return (
    // Every positioned element stays in this left-to-right layer (insetInlineStart
    // is the floor's x in both languages, and Chromium resolves it against the
    // element's own direction); only the text inside a chip follows the UI.
    <div className="mc-floor-chips" dir="ltr" data-always={always ? 'true' : undefined}>
      <ul className="mc-floor-chip-list" aria-label={t('mission.floorChips.listLabel')}>
        {actionable.map((r, i) => {
          const label = labelOf(r);
          const chord = chordFor(r.kind);
          // The manager's brass nameplate stays up, like a plate on a door.
          const plate = r.kind === 'manager';
          const cls = plate ? 'mc-floor-chip mc-floor-chip-manager' : r.kind === 'team' ? 'mc-floor-chip mc-floor-chip-team' : 'mc-floor-chip';
          return (
            <li key={`${keyOf(r)}-${i}`} className="mc-floor-chip-item" style={placeOf(r)}>
              <button
                type="button"
                className={cls}
                data-shown={always || plate || hover === keyOf(r) ? 'true' : undefined}
                aria-label={r.kind === 'team' ? t('mission.floorChips.team', { name: label }) : t('mission.floorChips.open', { place: label })}
                onClick={() => { routeHotspot(r.kind, r.id); }}
                dir={rtl ? 'rtl' : 'ltr'}
              >
                <span className="mc-floor-chip-name">{label}</span>
                {chord && <kbd className="mc-floor-chip-kbd" dir="ltr">{chord}</kbd>}
              </button>
            </li>
          );
        })}
      </ul>
      {plain.map((r, i) => (
        <span
          key={`${keyOf(r)}-${i}`}
          className="mc-floor-chip mc-floor-chip-plain"
          data-shown={always || hover === keyOf(r) ? 'true' : undefined}
          style={placeOf(r)}
          aria-hidden="true"
        >
          <span className="mc-floor-chip-name" dir={rtl ? 'rtl' : 'ltr'}>{labelOf(r)}</span>
        </span>
      ))}
    </div>
  );
}
