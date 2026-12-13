import { useTranslation } from 'react-i18next';

/**
 * An on/off setting as a real switch (office cleanup 2026-12-10, audit F10).
 *
 * The rows used to carry one button reading «تشغيل» or «إيقاف», which did not say whether that was the state or
 * the action. A switch shows the state twice over: the knob's side and the word beside it («مفعّل» / «متوقف»).
 * role="switch" with aria-checked, so a screen reader says the same. The knob moves to the inline end when on,
 * so it mirrors in Arabic like every other switch in the app (CommandBar's auto-delivery, AgentBuildSwitch).
 */
export function SettingSwitch({ on, onChange, label, disabled, dataAttrs }: {
  on: boolean;
  onChange: (next: boolean) => void;
  /** What the switch turns on and off, for screen readers and the tooltip. */
  label: string;
  disabled?: boolean;
  dataAttrs?: Record<string, string>;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      data-setting-switch={on ? 'on' : 'off'}
      {...dataAttrs}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0,
        blockSize: 28, paddingInline: 4, border: 'none', background: 'transparent',
        cursor: disabled ? 'default' : 'pointer', font: 'inherit',
        fontSize: 12, lineHeight: '16px',
        color: on ? 'var(--cth-ink-900)' : 'var(--cth-ink-500)',
        opacity: disabled ? 0.5 : 1
      }}
    >
      <span aria-hidden style={{
        position: 'relative', width: 32, height: 18, flexShrink: 0,
        borderRadius: 'var(--mc-radius-pill, 9px)',
        background: on ? 'var(--mc-status-done, var(--cth-mint))' : 'var(--mc-divider, var(--cth-ink-300))',
        boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
        transition: 'background var(--mc-dur-collapse, 120ms) var(--mc-ease, ease)'
      }}>
        <span style={{
          position: 'absolute', insetBlockStart: 2, insetInlineStart: on ? 16 : 2,
          width: 14, height: 14, borderRadius: '50%',
          background: 'var(--mc-bg-sheet, var(--cth-cream-50))',
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
          transition: 'inset-inline-start var(--mc-dur-collapse, 120ms) var(--mc-ease, ease)'
        }} />
      </span>
      <span aria-hidden style={{ minInlineSize: '5ch', textAlign: 'start' }}>
        {on ? t('settings.switch.on') : t('settings.switch.off')}
      </span>
    </button>
  );
}
