import { useEffect, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * A card's pull request (shared/prFlow.ts): "PR #12 · checks passing", coloured by the checks, a
 * click opens it on GitHub. Drawn on the board card and in the chat header. The app never merges;
 * the chip only shows and links.
 *
 * One shared list for every chip: read on mount, on `prs:changed` from main, and once a minute.
 */

export type PrChecks = 'none' | 'pending' | 'passing' | 'failing';
export interface PrChipRow { number: number; url: string; card: string; author: string; state: 'open' | 'merged' | 'closed'; checks: PrChecks; watching: boolean }

let rows: PrChipRow[] = [];
const subs = new Set<(r: PrChipRow[]) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let offChanged: (() => void) | null = null;

async function refresh(): Promise<void> {
  try {
    const list = await window.cth.prsList();
    rows = Array.isArray(list) ? list : [];
  } catch { /* keep the last list */ }
  for (const s of subs) s(rows);
}

function subscribe(fn: (r: PrChipRow[]) => void): () => void {
  subs.add(fn);
  if (subs.size === 1) {
    void refresh();
    timer = setInterval(() => { void refresh(); }, 60_000);
    try { offChanged = window.cth.onPrsChanged(() => { void refresh(); }); } catch { offChanged = null; }
  } else fn(rows);
  return () => {
    subs.delete(fn);
    if (!subs.size) {
      if (timer) clearInterval(timer);
      timer = null;
      offChanged?.();
      offChanged = null;
    }
  };
}

/** The newest PR for this card (the highest number), or null. */
export function usePrForCard(card: string | undefined | null): PrChipRow | null {
  const [list, setList] = useState<PrChipRow[]>(rows);
  useEffect(() => subscribe(setList), []);
  if (!card) return null;
  let best: PrChipRow | null = null;
  for (const r of list) if (r.card === card && (!best || r.number > best.number)) best = r;
  return best;
}

const COLOR: Record<PrChecks, string> = {
  passing: 'var(--mc-success-ink)',
  failing: 'var(--mc-danger-ink)',
  pending: 'var(--mc-warn-ink)',
  none: 'var(--mc-text-2)'
};

export function PrChip({ card, compact = false }: { card: string | undefined | null; compact?: boolean }) {
  const { t } = useTranslation();
  const pr = usePrForCard(card);
  if (!pr) return null;
  const stateWord = pr.state === 'open'
    ? t(`pr.checks.${pr.checks}`, { defaultValue: { none: 'no checks', pending: 'checks pending', passing: 'checks passing', failing: 'checks failing' }[pr.checks] })
    : t(`pr.state.${pr.state}`, { defaultValue: pr.state === 'merged' ? 'merged' : 'closed' });
  const color = pr.state === 'open' ? COLOR[pr.checks] : 'var(--mc-text-2)';
  const title = t('pr.chipTitle', { defaultValue: 'PR #{{number}}: {{state}}. Opens on GitHub.', number: pr.number, state: stateWord });
  const open = (e: MouseEvent) => {
    // On the board card the chip sits inside the card's button: the card must not open too.
    e.stopPropagation();
    e.preventDefault();
    void window.cth.openExternal(pr.url);
  };
  return (
    <span
      role="link"
      tabIndex={0}
      title={title}
      aria-label={title}
      onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); void window.cth.openExternal(pr.url); } }}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, cursor: 'pointer',
        paddingInline: 5, borderRadius: 'var(--mc-radius-1)', boxShadow: `inset 0 0 0 1px ${color}`,
        color, fontSize: 'var(--mc-fs-small)', lineHeight: '18px', whiteSpace: 'nowrap'
      }}
    >
      <span aria-hidden style={{ width: 6, height: 6, borderRadius: '50%', background: color }} />
      <bdi dir="ltr">PR #{pr.number}</bdi>
      {!compact && <span>· {stateWord}</span>}
    </span>
  );
}
