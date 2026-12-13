// The Office controls chip (office cleanup 2026-12-10, audit F2): the command
// bar's one labeled chip, «المكتب: عادي · توفير مقفول», for the office's modes
// (manager mode, savings, auto-delivery, Stop all). What it says comes from
// here: the manager mode and the savings level always, then anything that is
// holding work (auto-delivery paused, everything stopped). Pure, so
// test/office-controls.test.cjs drives it through load-ts.

import { normalizeManagerMode } from '@shared/managerMode';
import { normalizeSavingsMode } from '@shared/savingsMode';

export interface OfficeState {
  managerMode?: unknown;
  savingsMode?: unknown;
  deliveryPaused: boolean;
  allStopped: boolean;
}

/** The chip's words, as i18n keys in reading order (joined with « · »). */
export function officeChipParts(s: OfficeState): string[] {
  const parts = [`managerMode.mode.${normalizeManagerMode(s.managerMode)}`];
  const savings = normalizeSavingsMode(s.savingsMode);
  // "Off" alone would not say what is off: the chip names savings.
  parts.push(savings === 'off' ? 'officeControls.savingsOff' : `savingsMode.mode.${savings}`);
  if (s.deliveryPaused) parts.push('officeControls.deliveryPaused');
  if (s.allStopped) parts.push('officeControls.stopped');
  return parts;
}

/** plain: as set up; changed: a mode other than the default is on; held: work is held back. */
export type OfficeChipTone = 'plain' | 'changed' | 'held';
export function officeChipTone(s: OfficeState): OfficeChipTone {
  if (s.deliveryPaused || s.allStopped) return 'held';
  if (normalizeManagerMode(s.managerMode) !== 'normal' || normalizeSavingsMode(s.savingsMode) !== 'off') return 'changed';
  return 'plain';
}

/** Where the full form lives: Settings, Manager & Budgets (settingsIndex). */
export const OFFICE_SETTINGS_PLACE = { section: 'Manager & Budgets', field: 'managerMode' } as const;

/** One arrow-key step in a list of `count` items (the Office controls' radio
 *  groups, the inbox row's ⋯ menu): Down/Up one step with wrap, Home/End the
 *  ends, Right/Left one step forward/back in the reading direction (mirrored
 *  in Arabic). From outside the list (`current` -1) the first. Null for any
 *  other key, or an empty list. */
export function listKeyStep(current: number, count: number, key: string, rtl: boolean): number | null {
  if (count <= 0) return null;
  const forward = key === 'ArrowDown' || key === (rtl ? 'ArrowLeft' : 'ArrowRight');
  const back = key === 'ArrowUp' || key === (rtl ? 'ArrowRight' : 'ArrowLeft');
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (!forward && !back) return null;
  if (current < 0) return 0;
  return (current + (forward ? 1 : -1) + count) % count;
}
