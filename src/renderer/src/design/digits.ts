/**
 * THE DIGITS PREFERENCE (Mission Control redesign 2026-12, blueprint 6.14):
 * counts and amounts drawn as ٣٤ or 34. `config.digits` is the truth
 * ('latin' when unset); App mirrors it here with `applyAppearance`, and
 * components read it through `useFmtNum()`.
 *
 * Only a number a caller passes in is ever converted. Ids, paths, ticket keys,
 * model names and anything else that merely contains digits stay as they are,
 * because nothing here goes looking for digits in other text.
 *
 * The same `applyAppearance` also stamps the two other Appearance settings on
 * <html>: `data-mc-density` (comfortable | compact) and `data-mc-ar-size`
 * (1 | 2, the Arabic font step tokens.css reads).
 */
import { useCallback, useSyncExternalStore } from 'react';

export type DigitsPref = 'arabic' | 'latin';
export type Density = 'comfortable' | 'compact';
export type ArabicSize = 1 | 2;

const ARABIC_INDIC = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
/** The Arabic decimal separator (U+066B). */
const ARABIC_DECIMAL = '٫';

export function normalizeDigits(v: unknown): DigitsPref {
  return v === 'arabic' ? 'arabic' : 'latin';
}
export function normalizeDensity(v: unknown): Density {
  return v === 'compact' ? 'compact' : 'comfortable';
}
export function normalizeArabicSize(v: unknown): ArabicSize {
  return v === 2 || v === '2' ? 2 : 1;
}

/**
 * A number in the chosen digits. With 'latin' (or no preference) it is the
 * number as JavaScript writes it. With 'arabic', each 0-9 becomes ٠-٩ and, for
 * a number, the decimal point becomes ٫. A string is taken as a number
 * already written out ("12", "3/5", "1.2k"): its digits are converted, the rest
 * of it is left alone. Pass numbers only, never an id or a path.
 */
export function fmtNum(n: number | string, digits: DigitsPref | undefined | null): string {
  const isNum = typeof n === 'number';
  const text = isNum ? String(n) : String(n ?? '');
  if (digits !== 'arabic') return text;
  if (isNum && !Number.isFinite(n)) return text;
  const converted = text.replace(/[0-9]/g, (d) => ARABIC_INDIC[d.charCodeAt(0) - 48]);
  return isNum ? converted.replace('.', ARABIC_DECIMAL) : converted;
}

// ─── The live preference, for the hook ─────────────────────────────────────

let current: DigitsPref = 'latin';
const subscribers = new Set<() => void>();

export function digitsPreference(): DigitsPref {
  return current;
}

export function setDigitsPreference(next: DigitsPref): void {
  const v = normalizeDigits(next);
  if (v === current) return;
  current = v;
  for (const fn of [...subscribers]) {
    try { fn(); } catch { /* one listener's failure is not the others' */ }
  }
}

function subscribe(fn: () => void): () => void {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
}

/** The digits preference, re-rendering the caller when it changes. */
export function useDigits(): DigitsPref {
  return useSyncExternalStore(subscribe, digitsPreference, digitsPreference);
}

/** `fmtNum` bound to the live preference: `const fmt = useFmtNum(); fmt(3)`. */
export function useFmtNum(): (n: number | string) => string {
  const digits = useDigits();
  return useCallback((n: number | string) => fmtNum(n, digits), [digits]);
}

/** The Appearance settings that live on <html>, plus the digits preference.
 *  Safe to call with a partial or missing config (every value falls back). */
export function applyAppearance(config: { digits?: unknown; density?: unknown; arabicSize?: unknown } | null | undefined): void {
  setDigitsPreference(normalizeDigits(config?.digits));
  try {
    const root = document.documentElement;
    root.dataset.mcDensity = normalizeDensity(config?.density);
    root.dataset.mcArSize = String(normalizeArabicSize(config?.arabicSize));
  } catch { /* no document (tests) */ }
}
