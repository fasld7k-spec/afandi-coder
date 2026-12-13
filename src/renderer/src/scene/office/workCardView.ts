/**
 * THE WORK CARD ABOVE EACH EMPLOYEE, what the bubble draws (2026-12-11, Task 3). Spec:
 * docs/superpowers/specs/2026-12-11-floor-work-card-design.md. Tests: test/work-card-view.test.cjs.
 *
 *  - title: the card title (the card id when it has none). key: the card's key (its id), which leads the
 *    title only for the selected agent, so the card stays short on the floor. moreText: " +N" when the agent
 *    holds N more cards in work; kept whole when the bubble cuts the title (Task 4: a cut used to drop it).
 *  - titleRtl: the title's own reading direction (the script that dominates it, as the chat's contentDir.ts
 *    decides; the UI's when it has too few letters), so an Arabic title reads right to left in an English UI
 *    and an English one left to right in an Arabic UI.
 *  - line: the review word while the card is in review, else the agent's status word.
 *  - pctText: "" with no number (the bar shows the stage only), "40%" when the employee reported it,
 *    "~60%" for an estimate. An estimate of 0 shows the stage only too (ruling: it reads "just started",
 *    never "~0%"); a reported 0 reads "0%".
 * Cutting the title to two lines happens in the bubble (it measures the wrapped text), not here; it cuts by
 * code point (headOf), so an emoji is never split into "\uFFFD".
 * Pure: no DOM, no Pixi.
 */
import type { WorkCard } from '@shared/cardProgress';
import { countScripts, overallDir } from '@/markdown/contentDir';

export interface WorkCardView {
  cardId: string;
  /** The card's key when the agent is selected (it leads the title), else ''. */
  key: string;
  title: string;
  /** " +N" for N more cards in work, else ''. */
  moreText: string;
  /** The title reads right to left. */
  titleRtl: boolean;
  line: string;
  /** 0..100, or null: the stage only. */
  pct: number | null;
  pctText: string;
  /** The UI reads right to left (the row's layout). */
  rtl: boolean;
}

/** Whether a title reads right to left: Arabic letters dominate it (contentDir.ts's weighting, so
 *  "إصلاح login API" is Arabic); `fallback` (the UI's direction) when it has too few letters. Pure. */
export function readsRtl(s: string, fallback: boolean): boolean {
  const dir = overallDir(countScripts(s));
  return dir === null ? fallback : dir === 'rtl';
}

/** The first `n` code points of `s` (a surrogate pair stays whole). Pure. */
export function headOf(s: string, n: number): string {
  const points = Array.from(s);
  return points.length > n ? points.slice(0, Math.max(0, n)).join('') : s;
}

export function workCardView(c: WorkCard, statusText: string, reviewText: string, rtl: boolean, selected: boolean): WorkCardView {
  const title = c.title.trim() || c.cardId;
  const key = selected && title !== c.cardId ? c.cardId : '';
  const moreText = c.more > 0 ? ` +${c.more}` : '';
  const n = typeof c.pct === 'number' && Number.isFinite(c.pct) ? Math.min(100, Math.max(0, Math.round(c.pct))) : null;
  // An estimate of 0 is "just started": the stage only, never "~0%".
  const pct = n === 0 && !c.reported ? null : n;
  const pctText = pct === null ? '' : c.reported ? `${pct}%` : `~${pct}%`;
  return {
    cardId: c.cardId, key, title, moreText, titleRtl: readsRtl(title, rtl),
    line: c.stage === 'review' ? reviewText : statusText, pct, pctText, rtl
  };
}
