/**
 * Savings mode (docs/superpowers/specs/2026-12-09-savings-mode-design.md; rules
 * in shared/savingsMode.ts).
 *
 *   SavingsSwitch   the quick switch in the command bar's Office controls,
 *                   under the manager mode: the three levels as radio rows. A
 *                   pick is written at once (config.savingsMode), rolled back
 *                   if the save fails.
 *   SavingsPicker   the row in Settings, Manager & Budgets, staged like the
 *                   other rows there.
 *
 * Neither writes any other setting: savings is an overlay read where each
 * value is used, so Off is exactly the owner's settings.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HarnessConfig } from '@/store/config';
import { PixelButton } from '@/components/PixelButton';
import { OfficeChoice, OfficeHead, onChoiceKeys } from './OfficeChoice';
import { useRtl } from '@/i18n/useDirection';
import { normalizeManagerMode } from '@shared/managerMode';
import { SAVINGS_MODES, normalizeSavingsMode, type SavingsMode } from '@shared/savingsMode';

function Leaf() {
  return (
    <svg viewBox="0 0 12 12" width={11} height={11} aria-hidden focusable="false" style={{ flexShrink: 0 }}>
      <path d="M2 10C2 5 5 2 10.5 1.5 10 7 7 10 2 10Zm0 0 5-5" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The muted line shown while savings is on and another manager mode decides the spending. */
function ModeWins({ config }: { config?: HarnessConfig | null }) {
  const { t } = useTranslation();
  const manager = normalizeManagerMode(config?.managerMode);
  return (
    <span style={{ fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-3)', whiteSpace: 'normal' }}>
      {t('savingsMode.modeWins', { mode: t(`managerMode.mode.${manager}`) })}
    </span>
  );
}

export function SavingsPicker({ value, onChange }: { value: SavingsMode; onChange: (level: SavingsMode) => void }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div role="group" aria-label={t('savingsMode.title')} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {SAVINGS_MODES.map((m) => (
          <PixelButton
            key={m}
            dataAttrs={{ 'data-savings-mode': m, 'data-selected': value === m ? 'true' : undefined }}
            variant={value === m ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onChange(m)}
          >
            {t(`savingsMode.mode.${m}`)}
          </PixelButton>
        ))}
      </div>
      <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-900)' }}>{t(`savingsMode.hint.${value}`)}</span>
    </div>
  );
}

/** Savings in the command bar's Office controls (OfficeControls.tsx): the
 *  three levels as radio rows, the picked one with its hint. A pick is written
 *  at once (config.savingsMode), rolled back if the save fails. */
export function SavingsSwitch({ config }: { config?: HarnessConfig | null }) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const saved = normalizeSavingsMode(config?.savingsMode);
  const [level, setLevel] = useState<SavingsMode>(saved);
  const [failed, setFailed] = useState(false);
  // Another window or Settings changed it: show what is on disk.
  useEffect(() => { setLevel(saved); }, [saved]);

  const pick = async (next: SavingsMode): Promise<void> => {
    if (next === level) return;
    const prev = level;
    setLevel(next);
    setFailed(false);
    try {
      await window.cth.updateConfig({ savingsMode: next });
    } catch {
      setLevel(prev);
      setFailed(true);
    }
  };

  const managerWins = level !== 'off' && normalizeManagerMode(config?.managerMode) !== 'normal';

  return (
    <div role="radiogroup" aria-label={t('savingsMode.title')} data-savings-mode={level} onKeyDown={(e) => onChoiceKeys(e, rtl)} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <OfficeHead><span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><Leaf />{t('savingsMode.title')}</span></OfficeHead>
      {SAVINGS_MODES.map((m) => (
        <OfficeChoice
          key={m}
          checked={m === level}
          tabbable={m === level}
          label={t(`savingsMode.mode.${m}`)}
          hint={m === level ? t(`savingsMode.hint.${m}`) : undefined}
          onPick={() => { void pick(m); }}
          data={{ 'data-savings-choice': m }}
        />
      ))}
      {failed && <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--mc-p0)', paddingInline: 8 }}>{t('savingsMode.saveFailed')}</span>}
      {managerWins && (
        <div style={{ padding: '4px 8px 2px' }}>
          <ModeWins config={config} />
        </div>
      )}
    </div>
  );
}
