/**
 * THE COMMAND BAR (Mission Control redesign 2026-12, blueprint 2.1 item 1).
 *
 * The mission shell's 44px top row, and the window's drag region (every
 * interactive child is `cth-titlebar-nodrag`):
 *   start   the brand (WindowMenuButton off the Mac, the logo on it), then the
 *           breadcrumb project focus > place (no hive folder name: it meant
 *           nothing to the owner, audit F14). The crumb opens a menu: the
 *           project focus («تركيز على مشروع»: every project, or all), the
 *           Team view's Projects tab, and «مكتب تاني… / Another office…», the
 *           New Floor picker (window.cth.newFloor; audit F7).
 *   center  "Search or type a command… Ctrl K": opens the palette overlay
 *           (the palette itself lands in phase 6).
 *   end     the fleet lights (working / needs you / broken; a click filters the
 *           rail, railModel's railFilterStore), LimitsChip, the one Office
 *           controls chip (OfficeControls.tsx: manager mode, savings,
 *           auto-delivery, Stop all; office cleanup 2026-12-10, audit F2),
 *           Settings (the app's own `cth:open-settings` event). No inbox bell:
 *           the rail's Inbox row and the inbox column carry the count (F3).
 * Off the Mac the system's window controls are drawn over the bar's far end;
 * `cth-window-bar` (global.css) keeps their width free.
 */
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useFmtNum } from '@/design/digits';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@/store/store';
import type { HarnessConfig } from '@/store/config';
import { LimitsChip } from '@/components/limits/LimitsChip';
import { WindowMenuButton } from '@/components/WindowMenuButton';
import { Icon } from '@/components/Icon';
import { OWN_FRAME, windowBarRef } from '@/design/windowChrome';
import { useRtl } from '@/i18n/useDirection';
import brandLogo from '@brand/logo.png?url';
import { fleetCounts, railFilterStore, type FleetFilter } from './railModel';
import { RailGlyph, useFleetFilter, useRailProjects } from './ProjectRail';
import { OfficeControls } from './OfficeControls';

export interface CommandBarProps {
  /** For the Office controls (auto-delivery). */
  config?: HarnessConfig | null;
}

/** The Mac's traffic lights sit over the bar's physical left; this much stays free there. */
const MAC_LIGHTS_W = 80;

const BAR_BUTTON: CSSProperties = {
  display: 'inline-grid', placeItems: 'center', position: 'relative',
  width: 30, height: 30, padding: 0, flexShrink: 0,
  background: 'transparent', border: 'none', cursor: 'pointer',
  borderRadius: 'var(--mc-radius-1)', color: 'var(--mc-text-2)'
};

/** Overlays drawn at dialog level; the palette does not open over them. */
const DIALOG_KINDS: ReadonlySet<string> = new Set(['settings', 'edit', 'hire', 'confirm', 'newFloor', 'meeting', 'quit']);

/** Is the person typing somewhere (a field, the composer, a terminal)? Then Ctrl K is theirs. */
function typingTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.closest('.xterm');
}

export function CommandBar({ config }: CommandBarProps) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const openOverlay = useStore((s) => s.openOverlay);
  const isMac = typeof window !== 'undefined' && window.cth?.platform === 'darwin';

  const openPalette = useCallback(() => {
    const st = useStore.getState();
    const top = st.nav.overlays.at(-1);
    if (top?.kind === 'palette') return;
    // The palette sits below dialogs (blueprint 4.4): opened over one it would
    // be hidden yet take focus and keys, so it waits until the dialog closes.
    if (top && DIALOG_KINDS.has(top.kind)) return;
    if (st.addAgentOpen) return;
    if (typeof document !== 'undefined'
      && document.querySelector('[data-settings-sheet],[role="dialog"][aria-modal="true"],[role="alertdialog"][aria-modal="true"]')) return;
    openOverlay('palette');
  }, [openOverlay]);

  // Ctrl/Cmd K opens the palette, except where the person is typing (a shell's
  // Ctrl K is kill-line). Ctrl/Cmd Shift K opens it from anywhere, a terminal
  // included (terminalPool passes that chord up instead of typing it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.altKey || !(e.ctrlKey || e.metaKey)) return;
      // The physical K too: on the Arabic layout that key types another letter.
      if (e.code !== 'KeyK' && e.key !== 'k' && e.key !== 'K') return;
      if (!e.shiftKey && typingTarget(e.target)) return;
      e.preventDefault();
      openPalette();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openPalette]);

  // On the Mac the traffic lights take the physical left: the inline start in
  // left-to-right, the inline end in right-to-left.
  const macSpacer = !OWN_FRAME ? <span aria-hidden style={{ width: MAC_LIGHTS_W, flexShrink: 0 }} /> : null;

  return (
    <header
      ref={windowBarRef}
      data-command-bar
      className="cth-titlebar-drag cth-window-bar"
      style={{
        height: 44, minHeight: 44, flexShrink: 0,
        display: 'flex', alignItems: 'center', gap: 10,
        paddingInline: 12,
        background: 'var(--mc-bg-app)',
        borderBlockEnd: '1px solid var(--mc-divider)',
        fontFamily: 'var(--mc-font-ui)',
        color: 'var(--mc-text-2)',
        userSelect: 'none'
      }}
    >
      {!rtl && macSpacer}
      {/* Start: the brand and where the person is. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexShrink: 1 }}>
        <WindowMenuButton />
        {!OWN_FRAME && (
          <img src={brandLogo} alt={t('app.logoAlt')} style={{ height: 20, width: 'auto', display: 'block', flexShrink: 0 }} />
        )}
        <Breadcrumb />
      </div>

      {/* Center: the palette's door. */}
      <div style={{ flex: 1, minWidth: 120, display: 'flex', justifyContent: 'center' }}>
        <button
          type="button"
          className="cth-titlebar-nodrag"
          onClick={openPalette}
          aria-label={t('mission.bar.searchAria')}
          aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
          style={{
            display: 'flex', alignItems: 'center', gap: 8,
            width: '100%', maxWidth: 440, height: 30, paddingInline: 10,
            border: 'none', cursor: 'text', textAlign: 'start',
            background: 'var(--mc-bg-stage)', boxShadow: 'var(--mc-elev-0)',
            borderRadius: 'var(--mc-radius-1)', color: 'var(--mc-text-3)',
            fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)'
          }}
        >
          <SearchGlyph />
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t('mission.bar.search')}
          </span>
          <kbd style={{
            fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', lineHeight: '16px',
            paddingInline: 5, borderRadius: 'var(--mc-radius-1)',
            boxShadow: 'var(--mc-elev-0)', color: 'var(--mc-text-3)', whiteSpace: 'nowrap'
          }}>
            <bdi>{isMac ? t('mission.bar.searchKeyMac') : t('mission.bar.searchKey')}</bdi>
          </kbd>
        </button>
      </div>

      {/* End: the floor at a glance and the office's modes. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 1, minWidth: 0 }}>
        <FleetLights />
        <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
          <LimitsChip />
        </span>
        <OfficeControls config={config} />
        <button
          type="button"
          className="cth-titlebar-nodrag cth-tip"
          onClick={() => window.dispatchEvent(new CustomEvent('cth:open-settings'))}
          data-tip={t('app.settings')}
          aria-label={t('app.settings')}
          style={BAR_BUTTON}
        >
          <Icon name="gear" />
        </button>
      </div>
      {rtl && macSpacer}
    </header>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 16 16" width={14} height={14} aria-hidden focusable="false" style={{ flexShrink: 0 }}>
      <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth={1.6} />
      <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth={1.6} />
    </svg>
  );
}

/* ---- breadcrumb: project focus > place ------------------------------------- */

function Breadcrumb() {
  const { t } = useTranslation();
  const projects = useRailProjects();
  const lensProjectId = useStore((s) => s.nav.lensProjectId);
  const view = useStore((s) => s.nav.view);
  const agentName = useStore((s) => (s.nav.view === 'workspace' && s.nav.agentId
    ? s.agents.find((a) => a.id === s.nav.agentId)?.name ?? null
    : null));
  const setLens = useStore((s) => s.setLens);
  const navigate = useStore((s) => s.navigate);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { setOpen(false); e.stopPropagation(); e.preventDefault(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const lens = lensProjectId ? projects.find((p) => p.id === lensProjectId) : undefined;
  const project = lens ? lens.name : t('mission.bar.allProjects');
  const where = view === 'workspace' ? agentName : t(`mission.rail.views.${view}`);

  const pick = (fn: () => void) => () => { setOpen(false); fn(); };

  return (
    <nav aria-label={t('mission.bar.breadcrumb')} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
      <button
        type="button"
        className="cth-titlebar-nodrag"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('mission.bar.switchAria', { project })}
        style={{
          display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, height: 30, paddingInline: 6,
          border: 'none', cursor: 'pointer', background: open ? 'var(--mc-bg-stage)' : 'transparent',
          borderRadius: 'var(--mc-radius-1)', color: 'var(--mc-text-3)', textAlign: 'start',
          fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)', whiteSpace: 'nowrap'
        }}
      >
        <b style={{ color: 'var(--mc-text-1)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 200 }}>{project}</b>
        <DropGlyph />
      </button>
      {where && (
        <span style={{
          display: 'flex', alignItems: 'center', gap: 6, minWidth: 0,
          color: 'var(--mc-text-3)', fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)', whiteSpace: 'nowrap'
        }}>
          <Chevron />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 180 }}>{where}</span>
        </span>
      )}
      {open && (
        <>
          {/* click-away */}
          <div className="cth-titlebar-nodrag" onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 'var(--mc-z-palette)', background: 'transparent' }} />
          <div
            role="menu"
            className="cth-titlebar-nodrag"
            style={{
              position: 'absolute', insetBlockStart: 'calc(100% + 6px)', insetInlineStart: 0,
              zIndex: 'var(--mc-z-palette)',
              minWidth: 240, maxHeight: '60vh', overflowY: 'auto',
              display: 'flex', flexDirection: 'column', padding: 6, gap: 2,
              background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-2)',
              borderRadius: 'var(--mc-radius-0)', color: 'var(--mc-text-1)'
            }}
          >
            <MenuHead>{t('mission.bar.projectsHead')}</MenuHead>
            <MenuItem checked={!lensProjectId} onClick={pick(() => setLens(undefined))}>{t('mission.bar.allProjects')}</MenuItem>
            {projects.map((p) => (
              <MenuItem key={p.id} checked={p.id === lensProjectId} onClick={pick(() => setLens(p.id))}>{p.name}</MenuItem>
            ))}
            <MenuItem onClick={pick(() => navigate({ view: 'projects' }))}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><RailGlyph name="projects" size={12} />{t('mission.bar.openProjects')}</span>
            </MenuItem>
            <div aria-hidden style={{ height: 1, background: 'var(--mc-divider)', marginBlock: 4 }} />
            <MenuItem onClick={pick(() => { void window.cth.newFloor(); })}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><RailGlyph name="floor" size={12} />{t('mission.bar.switchFloor')}</span>
            </MenuItem>
          </div>
        </>
      )}
    </nav>
  );
}

function Chevron() {
  // A "›" that turns with the reading direction.
  const rtl = useRtl();
  return (
    <svg viewBox="0 0 8 8" width={8} height={8} aria-hidden focusable="false" style={{ flexShrink: 0, transform: rtl ? 'scaleX(-1)' : undefined }}>
      <path d="M2 1l3 3-3 3" fill="none" stroke="currentColor" strokeWidth={1.4} />
    </svg>
  );
}

function DropGlyph() {
  return (
    <svg viewBox="0 0 8 8" width={8} height={8} aria-hidden focusable="false" style={{ flexShrink: 0 }}>
      <path d="M1 2.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth={1.4} />
    </svg>
  );
}

function MenuHead({ children }: { children: ReactNode }) {
  return (
    <div style={{
      paddingInline: 8, height: 22, display: 'flex', alignItems: 'center',
      fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-3)', fontWeight: 600
    }}>{children}</div>
  );
}

function MenuItem({ children, onClick, checked }: { children: ReactNode; onClick: () => void; checked?: boolean }) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      onClick={onClick}
      style={{
        display: 'flex', alignItems: 'center', gap: 8, height: 30, paddingInline: 8,
        border: 'none', cursor: 'pointer', textAlign: 'start', width: '100%',
        background: checked ? 'var(--mc-bg-stage)' : 'transparent',
        borderRadius: 'var(--mc-radius-1)', color: 'var(--mc-text-1)',
        fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)',
        fontWeight: checked ? 600 : 400
      }}
    >
      <span aria-hidden style={{ width: 12, flexShrink: 0, display: 'inline-flex' }}>{checked && <Icon name="check" style={{ width: 12, height: 12 }} />}</span>
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{children}</span>
    </button>
  );
}

/* ---- fleet lights -------------------------------------------------------- */

const LIGHTS: ReadonlyArray<{ key: FleetFilter; color: string; labelKey: string }> = [
  { key: 'working', color: 'var(--mc-status-working)', labelKey: 'mission.bar.lights.working' },
  { key: 'needsYou', color: 'var(--mc-status-waiting)', labelKey: 'mission.bar.lights.needsYou' },
  { key: 'broken', color: 'var(--mc-status-blocked)', labelKey: 'mission.bar.lights.broken' }
];

function FleetLights() {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  // One object of three numbers, compared shallowly: the bar renders when a count changes, not on every agent write.
  const counts = useStore(useShallow((s) => {
    const c = fleetCounts(s.agents);
    return { working: c.working, needsYou: c.needsYou, broken: c.broken };
  }));
  const filter = useFleetFilter();
  return (
    <div role="group" aria-label={t('mission.bar.lights.aria')} style={{ display: 'flex', gap: 4 }}>
      {LIGHTS.map((l) => {
        const on = filter === l.key;
        const label = t(l.labelKey);
        return (
          <button
            key={l.key}
            type="button"
            className="cth-titlebar-nodrag cth-tip"
            data-tip={on ? t('mission.bar.lights.clear') : t('mission.bar.lights.filter', { what: label })}
            aria-pressed={on}
            aria-label={t('mission.bar.lights.count', { count: counts[l.key], what: label })}
            onClick={() => railFilterStore.getState().toggle(l.key)}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 5, height: 24, paddingInline: 8,
              border: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
              borderRadius: 'var(--mc-radius-pill)',
              background: on ? 'var(--mc-text-1)' : 'var(--mc-bg-stage)',
              color: on ? 'var(--mc-bg-stage)' : 'var(--mc-text-2)',
              boxShadow: 'var(--mc-elev-0)',
              fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)',
              opacity: counts[l.key] === 0 && !on ? 0.6 : 1
            }}
          >
            <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: l.color, flexShrink: 0 }} />
            <bdi style={{ fontFamily: 'var(--mc-font-mono)' }}>{fmt(counts[l.key])}</bdi>
            <span className="mc-bar-label">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
