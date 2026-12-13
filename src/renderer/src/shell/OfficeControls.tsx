/**
 * THE OFFICE CONTROLS (office cleanup 2026-12-10, audit F2): the command bar's
 * one labeled chip, «المكتب: عادي · توفير مقفول» (officeChip.ts says what
 * it reads), opening one popover with the office's modes:
 *
 *   Manager mode    ManagerModeSwitch, written at once
 *   Savings         SavingsSwitch, written at once
 *   Auto-delivery   the floor wide switch (applyFloorDelivery, as the Command
 *                   Center header has done since v0.3.4)
 *   Stop all        StopButton, which asks first (after this step / now)
 *   All settings…   Settings, Manager & Budgets, the full form
 *
 * The fleet lights and the limits stay in the bar: they are status, not modes.
 * Every interactive child is `cth-titlebar-nodrag` (the bar is the window's
 * drag region).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import type { HarnessConfig } from '@/store/config';
import { applyFloorDelivery } from '@/components/floorDelivery';
import { StopAskHost, StopButton, useStopped } from '@/components/StopControl';
import { ManagerModeSwitch } from './ManagerModeSwitch';
import { SavingsSwitch } from './SavingsSwitch';
import { OfficeHead } from './OfficeChoice';
import { SECTION_LABEL_KEYS } from '@/components/settings/settingsIndex';
import { OFFICE_SETTINGS_PLACE, officeChipParts, officeChipTone } from './officeChip';

/* ---- the floor wide auto-delivery state ---------------------------------- */

interface FloorDelivery { godId: string | null; paused: boolean; busy: boolean; toggle: () => Promise<void> }

/** Seeded from the orchestrator's own control state, applied to every live
 *  agent through applyFloorDelivery, re-synced when one did not confirm
 *  (#530). Read again on window focus, since another door can change it. */
function useFloorDelivery(): FloorDelivery {
  const godId = useStore((s) => s.agents.find((a) => a.isGod)?.id ?? s.agents[0]?.id ?? null);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!godId) return;
    let alive = true;
    const seed = (): void => {
      window.cth.controlSnapshot(godId)
        .then((s) => { if (alive && s) setPaused(s.autoDeliveryPaused); })
        .catch(() => { /* no snapshot: keep what is shown */ });
    };
    seed();
    window.addEventListener('focus', seed);
    return () => { alive = false; window.removeEventListener('focus', seed); };
  }, [godId]);

  const toggle = async (): Promise<void> => {
    if (!godId || busy) return;
    const next = !paused;
    setPaused(next);
    setBusy(true);
    try {
      const all = useStore.getState().agents;
      const { shown } = await applyFloorDelivery(all.map((a) => a.id), next, godId, window.cth);
      if (shown !== null && shown !== next) setPaused(shown);
    } finally {
      setBusy(false);
    }
  };

  return { godId, paused, busy, toggle };
}

/* ---- the chip and its popover --------------------------------------------- */

export function OfficeControls({ config }: { config?: HarnessConfig | null }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Opened with Enter or Space: focus goes into the popover, on the picked manager mode.
  const [byKeyboard, setByKeyboard] = useState(false);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const delivery = useFloorDelivery();
  const allStopped = useStopped({ kind: 'all' });

  /** Esc and a click away close it and give focus back to the chip. */
  const close = useCallback((): void => {
    setOpen(false);
    chipRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      // Stop all's own confirm is on top: Esc is not for the popover then.
      if (document.querySelector('[data-stop-confirm]')) return;
      close();
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, close]);

  useEffect(() => {
    if (!open || !byKeyboard) return;
    const id = window.requestAnimationFrame(() => {
      popRef.current?.querySelector<HTMLElement>('[data-manager-mode-choice][aria-checked="true"]')?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [open, byKeyboard]);

  const state = { managerMode: config?.managerMode, savingsMode: config?.savingsMode, deliveryPaused: delivery.paused, allStopped };
  const parts = officeChipParts(state).map((k) => t(k)).join(' · ');
  const label = t('officeControls.chip', { parts });
  const tone = officeChipTone(state);

  const openSettings = (): void => {
    setOpen(false);
    useStore.getState().openOverlay('settings', { ...OFFICE_SETTINGS_PLACE });
  };

  return (
    <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 1, minWidth: 0 }}>
      <button
        ref={chipRef}
        type="button"
        className="cth-titlebar-nodrag cth-tip"
        data-office-controls={tone}
        data-tip={t('officeControls.title')}
        aria-label={t('officeControls.chipAria', { parts })}
        aria-haspopup="dialog"
        aria-expanded={open}
        // A click from Enter or Space carries no pointer (detail 0).
        onClick={(e) => { setByKeyboard(e.detail === 0); setOpen((o) => !o); }}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, paddingInline: 10, minWidth: 0, maxWidth: 300,
          border: 'none', cursor: 'pointer', whiteSpace: 'nowrap',
          borderRadius: 'var(--mc-radius-pill)',
          background: tone === 'plain' ? 'var(--mc-bg-stage)' : 'var(--mc-text-1)',
          color: tone === 'plain' ? 'var(--mc-text-2)' : 'var(--mc-bg-stage)',
          boxShadow: 'var(--mc-elev-0)',
          fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)'
        }}
      >
        {tone === 'held' && <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--mc-status-waiting)', flexShrink: 0 }} />}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{label}</span>
        <svg viewBox="0 0 8 8" width={8} height={8} aria-hidden focusable="false" style={{ flexShrink: 0 }}>
          <path d="M1 2.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth={1.4} />
        </svg>
      </button>
      {open && (
        <>
          {/* click-away */}
          <div className="cth-titlebar-nodrag" onClick={close} style={{ position: 'fixed', inset: 0, zIndex: 'var(--mc-z-palette)', background: 'transparent' }} />
          <div
            ref={popRef}
            role="dialog"
            aria-label={t('officeControls.title')}
            className="cth-titlebar-nodrag"
            data-office-popover
            style={{
              position: 'absolute', insetBlockStart: 'calc(100% + 6px)', insetInlineEnd: 0,
              zIndex: 'var(--mc-z-palette)', width: 320, maxHeight: 'calc(100vh - 64px)', overflowY: 'auto',
              display: 'flex', flexDirection: 'column', padding: 6, gap: 4,
              background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-2)',
              borderRadius: 'var(--mc-radius-0)', color: 'var(--mc-text-1)', userSelect: 'text'
            }}
          >
            <ManagerModeSwitch config={config} />
            <Divider />
            <SavingsSwitch config={config} />
            <Divider />
            <AutoDeliverySwitch delivery={delivery} />
            <Divider />
            <OfficeHead>{t('officeControls.stopHead')}</OfficeHead>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingInline: 8, paddingBlockEnd: 2 }}>
              <StopButton target={{ kind: 'all' }} />
              <span style={{ fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-3)', whiteSpace: 'normal' }}>
                {allStopped ? t('stop.resumeHint') : t('stop.whatAll')}
              </span>
            </div>
            <Divider />
            <button
              type="button"
              onClick={openSettings}
              data-office-settings
              style={{
                display: 'flex', alignItems: 'center', height: 28, paddingInline: 8,
                border: 'none', cursor: 'pointer', textAlign: 'start', width: '100%',
                background: 'transparent', borderRadius: 'var(--mc-radius-1)',
                color: 'var(--mc-text-2)', fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)',
                textDecoration: 'underline', textUnderlineOffset: 3
              }}
            >
              {t('officeControls.allSettings', { section: t(SECTION_LABEL_KEYS[OFFICE_SETTINGS_PLACE.section]) })}
            </button>
          </div>
        </>
      )}
      {/* The palette's Stop all asks through here (StopControl.askStop). */}
      <StopAskHost />
    </span>
  );
}

function Divider() {
  return <div aria-hidden style={{ height: 1, background: 'var(--mc-divider)', marginInline: 4 }} />;
}

/** Auto-delivery as a real switch with its word and its state. */
function AutoDeliverySwitch({ delivery }: { delivery: FloorDelivery }) {
  const { t } = useTranslation();
  const { godId, paused } = delivery;
  const on = !paused;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <OfficeHead>{t('officeControls.deliveryHead')}</OfficeHead>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        disabled={!godId}
        aria-label={paused ? t('commandCenter.deliveryResumeAria') : t('commandCenter.deliveryHoldAria')}
        onClick={() => { void delivery.toggle(); }}
        style={{
          display: 'flex', alignItems: 'center', gap: 10, minHeight: 30, padding: '4px 8px',
          border: 'none', cursor: godId ? 'pointer' : 'default', background: 'transparent', textAlign: 'start', width: '100%',
          borderRadius: 'var(--mc-radius-1)', color: 'var(--mc-text-1)',
          fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)',
          opacity: godId ? 1 : 0.5
        }}
      >
        <span aria-hidden style={{
          position: 'relative', width: 28, height: 16, flexShrink: 0,
          borderRadius: 'var(--mc-radius-pill)',
          background: on ? 'var(--mc-status-done)' : 'var(--mc-divider)',
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
          transition: 'background var(--mc-dur-collapse) var(--mc-ease)'
        }}>
          <span style={{
            position: 'absolute', insetBlockStart: 2, insetInlineStart: on ? 14 : 2,
            width: 12, height: 12, borderRadius: '50%',
            background: 'var(--mc-bg-sheet)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
            transition: 'inset-inline-start var(--mc-dur-collapse) var(--mc-ease)'
          }} />
        </span>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span style={{ fontWeight: 600 }}>{t('mission.bar.autoDelivery')}</span>
          <span style={{ fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-3)', whiteSpace: 'normal' }}>
            {paused ? t('commandCenter.deliveryPausedTitle') : t('commandCenter.deliveryOnTitle')}
          </span>
        </span>
      </button>
    </div>
  );
}
