/**
 * One choice in the Office controls (OfficeControls.tsx): a radio row with the
 * mode's name, and its one-line hint under the picked one only, so five
 * manager modes and three savings levels fit in one short popover.
 *
 * A group is one Tab stop (roving tabindex: the picked row is `tabbable`), and
 * the arrow keys move focus inside it (onChoiceKeys, mirrored in Arabic);
 * Enter or Space picks. Moving does not pick: each pick is written to the
 * config at once, so walking past a mode must not switch the manager to it.
 */
import type { KeyboardEvent, ReactNode } from 'react';
import { Icon } from '@/components/Icon';
import { listKeyStep } from './officeChip';

/** The radiogroup's onKeyDown: arrows, Home and End move focus among its rows. */
export function onChoiceKeys(e: KeyboardEvent<HTMLElement>, rtl: boolean): void {
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const next = listKeyStep(rows.indexOf(document.activeElement as HTMLElement), rows.length, e.key, rtl);
  if (next === null) return;
  e.preventDefault();
  rows[next]?.focus();
}

export function OfficeChoice({ checked, tabbable, label, hint, onPick, data }: {
  checked: boolean;
  /** The group's one Tab stop: the picked row. */
  tabbable: boolean;
  label: string;
  hint?: string;
  onPick: () => void;
  data?: Record<`data-${string}`, string>;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={tabbable ? 0 : -1}
      onClick={onPick}
      {...data}
      style={{
        display: 'flex', alignItems: 'flex-start', gap: 8, padding: '5px 8px',
        border: 'none', cursor: 'pointer', textAlign: 'start', width: '100%',
        background: checked ? 'var(--mc-bg-stage)' : 'transparent',
        borderRadius: 'var(--mc-radius-1)', color: 'var(--mc-text-1)'
      }}
    >
      <span aria-hidden style={{ width: 12, flexShrink: 0, display: 'inline-flex', paddingBlockStart: 2 }}>
        {checked && <Icon name="check" style={{ width: 12, height: 12 }} />}
      </span>
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)', fontWeight: checked ? 600 : 400 }}>{label}</span>
        {hint && (
          <span style={{ fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-3)', whiteSpace: 'normal' }}>{hint}</span>
        )}
      </span>
    </button>
  );
}

/** A small heading over one group of the popover. */
export function OfficeHead({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <div id={id} style={{
      paddingInline: 8, paddingBlockStart: 4, minHeight: 22, display: 'flex', alignItems: 'center',
      fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-3)', fontWeight: 600
    }}>{children}</div>
  );
}
