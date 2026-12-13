/**
 * Small building blocks for the settings sections: little text, with (i)
 * tips in place of paragraphs.
 *
 *   FieldRow      a label with an optional (i), the control, an optional note.
 *
 * Classic tokens only, so both themes come out right.
 */
import { type ReactNode } from 'react';
import { InfoTip } from './SettingsFrame';
import { classicLabel, classicMonoInput } from './classicBits';

/** One labelled field row: the label above, the control, an optional note. */
export function FieldRow({ label, info, children, note }: { label: string; info?: string; children: ReactNode; note?: ReactNode }) {
  return (
    <div role="group" aria-label={label} style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, flex: 1 }}>
      <span style={{ ...classicLabel, display: 'flex', alignItems: 'center', gap: 6 }}>
        {label}
        {info && <InfoTip text={info} label={label} />}
      </span>
      {children}
      {note}
    </div>
  );
}

export const monoInput = classicMonoInput;
