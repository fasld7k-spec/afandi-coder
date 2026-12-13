/**
 * The manager's mode (plan 2026-12-09, phase 4; rules in shared/managerMode.ts).
 *
 *   ManagerModeSwitch   the quick switch in the command bar's Office controls
 *                       (OfficeControls.tsx): the five modes as radio rows. A
 *                       pick is written at once (config.managerMode).
 *   ManagerModePicker   the row in Settings, Manager & Budgets: the five modes
 *                       as buttons, staged like every other row there.
 *   CapsSuggestion      what a higher mode suggests for the temp caps, as
 *                       current -> suggested with an Apply button. The caps are
 *                       the owner's: they change only when that button is
 *                       clicked, never because a mode was picked.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { HarnessConfig } from '@/store/config';
import { useFmtNum } from '@/design/digits';
import { PixelButton } from '@/components/PixelButton';
import { OfficeChoice, OfficeHead, onChoiceKeys } from './OfficeChoice';
import { useRtl } from '@/i18n/useDirection';
import {
  MANAGER_MODES,
  capsPatch,
  normalizeManagerMode,
  suggestedCaps,
  type ManagerMode
} from '@shared/managerMode';

type Caps = Pick<HarnessConfig, 'maxConcurrentWorkers' | 'maxTempsPerAgent'>;

/* ---- the caps suggestion ------------------------------------------------- */

export function CapsSuggestion({ mode, caps, onApply, appliedNote }: {
  mode: ManagerMode;
  caps: Caps;
  /** The owner clicked Apply: write (or stage) exactly this patch. */
  onApply: (patch: Caps) => void | Promise<void>;
  /** Shown once Apply was clicked (the top bar writes at once, Settings stages). */
  appliedNote?: string;
}) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const [applied, setApplied] = useState(false);
  const list = suggestedCaps(mode, caps);
  useEffect(() => { setApplied(false); }, [mode]);
  if (!list.length) return applied && appliedNote ? <span style={NOTE}>{appliedNote}</span> : null;
  return (
    <div data-manager-caps style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>{t('managerMode.capsHead')}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        {list.map((s) => (
          <span key={s.key} style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-900)' }}>
            {t('managerMode.capChange', { label: t(`managerMode.cap.${s.key}`), from: fmt(s.current), to: fmt(s.suggested) })}
          </span>
        ))}
        <PixelButton
          variant="secondary"
          size="sm"
          onClick={() => { setApplied(true); void onApply(capsPatch(list)); }}
        >
          {t('managerMode.apply')}
        </PixelButton>
      </div>
    </div>
  );
}

const NOTE: CSSProperties = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' };

/* ---- Settings, Manager & Budgets ---------------------------------------- */

export function ManagerModePicker({ value, onChange, caps, onApplyCaps, godName }: {
  value: ManagerMode;
  godName: string;
  onChange: (mode: ManagerMode) => void;
  caps: Caps;
  onApplyCaps: (patch: Caps) => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
        {t('managerMode.desc', { god: godName })}
      </span>
      <div role="group" aria-label={t('managerMode.title')} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {MANAGER_MODES.map((m) => (
          <PixelButton
            key={m}
            dataAttrs={{ 'data-manager-mode': m, 'data-selected': value === m ? 'true' : undefined }}
            variant={value === m ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onChange(m)}
          >
            {t(`managerMode.mode.${m}`)}
          </PixelButton>
        ))}
      </div>
      <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-900)' }}>{t(`managerMode.hint.${value}`)}</span>
      <CapsSuggestion mode={value} caps={caps} onApply={onApplyCaps} appliedNote={t('managerMode.appliedOnSave')} />
    </div>
  );
}

/* ---- the Office controls' quick switch ----------------------------------- */

/** The manager mode in the command bar's Office controls (OfficeControls.tsx):
 *  the five modes as radio rows, the picked one with its hint. A pick is
 *  written at once (config.managerMode, alone), rolled back if the save fails. */
export function ManagerModeSwitch({ config }: { config?: HarnessConfig | null }) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const saved = normalizeManagerMode(config?.managerMode);
  const [mode, setMode] = useState<ManagerMode>(saved);
  const [failed, setFailed] = useState(false);
  // Another window or Settings changed it: show what is on disk.
  useEffect(() => { setMode(saved); }, [saved]);

  const write = async (patch: Caps & { managerMode?: ManagerMode }): Promise<boolean> => {
    setFailed(false);
    try {
      await window.cth.updateConfig(patch);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  };

  const pick = async (next: ManagerMode): Promise<void> => {
    if (next === mode) return;
    const prev = mode;
    setMode(next);
    if (!(await write({ managerMode: next }))) setMode(prev);
  };

  const caps: Caps = { maxConcurrentWorkers: config?.maxConcurrentWorkers, maxTempsPerAgent: config?.maxTempsPerAgent };

  return (
    <div role="radiogroup" aria-label={t('managerMode.title')} data-manager-mode={mode} onKeyDown={(e) => onChoiceKeys(e, rtl)} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <OfficeHead>{t('managerMode.title')}</OfficeHead>
      {MANAGER_MODES.map((m) => (
        <OfficeChoice
          key={m}
          checked={m === mode}
          tabbable={m === mode}
          label={t(`managerMode.mode.${m}`)}
          hint={m === mode ? t(`managerMode.hint.${m}`) : undefined}
          onPick={() => { void pick(m); }}
          data={{ 'data-manager-mode-choice': m }}
        />
      ))}
      {failed && <span style={{ ...NOTE, color: 'var(--mc-p0)', paddingInline: 8 }}>{t('managerMode.saveFailed')}</span>}
      {suggestedCaps(mode, caps).length > 0 && (
        <div style={{ padding: '6px 8px 2px' }}>
          <CapsSuggestion mode={mode} caps={caps} onApply={async (patch) => { await write(patch); }} />
        </div>
      )}
    </div>
  );
}
