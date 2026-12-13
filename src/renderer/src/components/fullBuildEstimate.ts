/**
 * The words of the Full Build estimate line (FullBuildBar), from the app's numbers (shared/modelEstimate.ts
 * PlanSummary): counts and dollars in the owner's language (Intl, Latin digits here; the digits preference is
 * applied after), names joined with the language's list comma («، » in Arabic). Pure.
 * test/model-estimate.test.cjs.
 */
import type { PlanSummary } from '@shared/modelEstimate';

export interface EstimateWords {
  agents: string;
  cards: string;
  turns: string;
  usd: string;
  low: string;
  high: string;
  /** Names with no estimate yet, joined. */
  missing: string;
  /** Terms of the staff line that do not read, joined. */
  unreadable: string;
}

function formatter(lang: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  try { return new Intl.NumberFormat(`${lang || 'en'}-u-nu-latn`, opts); } catch { return new Intl.NumberFormat('en-u-nu-latn', opts); }
}

/** The list comma of a language: «، » in Arabic, ", " elsewhere. */
export const listSeparator = (lang: string): string => (/^(ar|fa|ur)\b/i.test(lang) ? '، ' : ', ');

export function estimateWords(e: PlanSummary, lang: string): EstimateWords {
  const count = formatter(lang, { maximumFractionDigits: 0 });
  const usd = (n: number): string => {
    const small = n < 10;
    const f = formatter(lang, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: small ? 2 : 0, maximumFractionDigits: small ? 2 : 0 });
    if (n > 0 && n < 0.01) return `<${f.format(0.01)}`;
    return f.format(n > 0 ? n : 0);
  };
  const sep = listSeparator(lang);
  return {
    agents: count.format(e.agents),
    cards: count.format(e.cards),
    turns: count.format(Math.round(e.turns)),
    usd: usd(e.usd),
    low: usd(e.low),
    high: usd(e.high),
    missing: e.missing.join(sep),
    unreadable: e.unreadable.join(sep)
  };
}
