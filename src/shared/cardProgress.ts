/**
 * THE WORK CARD ABOVE EACH EMPLOYEE (2026-12-11). Which card each agent is on, its stage, and roughly how far
 * along it is, for the small card the floor draws over the employee. Spec:
 * docs/superpowers/specs/2026-12-11-floor-work-card-design.md. Tests: test/card-progress.test.cjs.
 *
 *  - Cards in work only: status in taskTimes.ts DOING (doing, in-progress, active, wip ...) or a review status
 *    (review, in-review, in_review, reviewing). Authors: "coders" (solve-twice), else "coder", else "assignee".
 *    The card starts at "startedAt", else "updatedAt", else "createdAt"; a card with no date is left out.
 *  - Review: a review status, or "stage": "review" on the card. (Not read from turns: a turn carries no card
 *    id, so a reviewer busy on its own card would flip every card it reviews.) The authors show REVIEW_PCT
 *    (or a fresh reported number above it) and the reviewer gets the card too. A reviewer named on a card
 *    still being written does not hold it: no entry for it, not counted in its split or in `more`.
 *  - An agent's turns on a card: its turns (Stop / StopFailure ends) since the start, divided by the number
 *    of cards it holds. The split is like modelEstimate.ts's even split, but counts only the cards the agent
 *    holds (authored, or in review as reviewer).
 *  - Writing: the employee's own "progress" (0..99 while in work) when fresh, i.e. the author ended fewer
 *    than STALE_TURNS turns since "progressAt" (else "updatedAt"); else turns / the median turns per
 *    finished card of the author's model (CostTable, at least ESTIMATE_MIN_CARDS cards), capped at
 *    ESTIMATE_CAP; else null (the stage only).
 *  - One card per agent: the one started last; `more` counts the others it holds.
 * Pure: no fs, no clock.
 */
import { ESTIMATE_MIN_CARDS, type CostTable } from './modelEstimate';
import { DOING, statusOf } from './taskTimes';

export interface TurnMark { agentId: string; ts: number }

export interface WorkCardInput {
  /** Kept for the interface (Task 2 passes it); unused today. */
  now: number;
  /** tasks.json "tasks", raw. */
  cards: readonly unknown[];
  /** Stop / StopFailure ends, any order. */
  turns: readonly TurnMark[];
  /** agent id → "provider|model" it runs now. */
  modelOf: (agentId: string) => string | undefined;
  table: CostTable | null;
}

export interface WorkCard {
  agentId: string;
  cardId: string;
  title: string;
  role: 'author' | 'reviewer';
  stage: 'writing' | 'review';
  /** 0..100; null = show the stage only. */
  pct: number | null;
  /** true: the employee's own number. */
  reported: boolean;
  /** Other cards in work for this agent. */
  more: number;
}

/** A reported number the author ended this many turns after is stale. */
export const STALE_TURNS = 8;
/** An estimate never reads more than this while writing. */
export const ESTIMATE_CAP = 85;
/** A card in review reads at least this. */
export const REVIEW_PCT = 90;
/** A reported number on a card still in work reads at most this. */
const IN_WORK_MAX = 99;

/** Statuses that mean the card is in review (in work too). */
const REVIEW_STATUS: ReadonlySet<string> = new Set(['review', 'in-review', 'in_review', 'reviewing']);
const PERCENT = /^(-?\d+(?:\.\d+)?)\s*%?$/;

/** A card's "progress" as a whole percent 0..100: a number, "40" or "40%"; anything else is null. Pure. */
export function readProgress(v: unknown): number | null {
  let n: number;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string') {
    const m = PERCENT.exec(v.trim());
    if (!m) return null;
    n = Number(m[1]);
  } else return null;
  if (!Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, Math.round(n)));
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const timeOf = (v: unknown): number | null => {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** The middle of an ascending list (the mean of the two middle values for an even count). */
function median(sorted: readonly number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface Card {
  id: string;
  title: string;
  start: number;
  authors: string[];
  reviewer?: string;
  inReview: boolean;
  progress: number | null;
  progressAt: number | null;
}

function readCard(raw: unknown): Card | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const id = str(c.id);
  const status = statusOf(c);
  const reviewStatus = REVIEW_STATUS.has(status);
  if (!id || !(DOING.has(status) || reviewStatus)) return null;
  const start = timeOf(c.startedAt) ?? timeOf(c.updatedAt) ?? timeOf(c.createdAt);
  if (start === null) return null;
  const coders = Array.isArray(c.coders) ? c.coders.map(str).filter(Boolean) : [];
  const authors = [...new Set(coders.length ? coders : [str(c.coder) || str(c.assignee)].filter(Boolean))];
  if (!authors.length) return null;
  const reviewer = str(c.reviewer);
  return {
    id,
    title: typeof c.title === 'string' ? c.title : '',
    start,
    authors,
    ...(reviewer && !authors.includes(reviewer) ? { reviewer } : {}),
    inReview: reviewStatus || str(c.stage).toLowerCase() === 'review',
    progress: readProgress(c.progress),
    progressAt: timeOf(c.progressAt) ?? timeOf(c.updatedAt)
  };
}

/** The work card of every agent with a card in work. Pure. */
export function workCards(inp: WorkCardInput): WorkCard[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const raw of inp.cards) {
    const c = readCard(raw);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    cards.push(c);
  }

  const turnsOf = new Map<string, number[]>();
  for (const t of inp.turns) {
    const agent = typeof t?.agentId === 'string' ? t.agentId : '';
    const ts = typeof t?.ts === 'number' && Number.isFinite(t.ts) ? t.ts : null;
    if (!agent || ts === null) continue;
    const list = turnsOf.get(agent) ?? [];
    list.push(ts);
    turnsOf.set(agent, list);
  }
  const since = (agent: string, from: number): number[] => (turnsOf.get(agent) ?? []).filter((ts) => ts >= from);
  const after = (agent: string, from: number): number => (turnsOf.get(agent) ?? []).filter((ts) => ts > from).length;

  // Cards each agent holds: the ones it authors, and the ones in review it reviews.
  const held = new Map<string, number>();
  for (const c of cards) for (const a of [...c.authors, ...(c.reviewer && c.inReview ? [c.reviewer] : [])]) held.set(a, (held.get(a) ?? 0) + 1);

  /** The author's own number on this card when it is fresh, clamped below 100 while the card is in work. */
  const freshReported = (c: Card, author: string): number | null => {
    if (c.progress === null || c.progressAt === null) return null;
    return after(author, c.progressAt) < STALE_TURNS ? Math.min(IN_WORK_MAX, c.progress) : null;
  };
  const estimate = (c: Card, author: string): number | null => {
    const key = inp.modelOf(author);
    const list = key ? inp.table?.models.get(key)?.cardTurns : undefined;
    if (!list || list.length < ESTIMATE_MIN_CARDS) return null;
    const mid = median(list);
    if (!(mid > 0)) return null;
    const turns = since(author, c.start).length / (held.get(author) || 1);
    return Math.min(ESTIMATE_CAP, Math.round((100 * turns) / mid));
  };

  // Every agent's candidate entries, one per card.
  const candidates = new Map<string, { start: number; card: Omit<WorkCard, 'more'> }[]>();
  const offer = (agentId: string, start: number, card: Omit<WorkCard, 'more'>) => {
    const list = candidates.get(agentId) ?? [];
    list.push({ start, card });
    candidates.set(agentId, list);
  };
  for (const c of cards) {
    const inReview = c.inReview;
    const base = { cardId: c.id, title: c.title };
    let reviewPart: { pct: number; reported: boolean } | null = null;
    for (const author of c.authors) {
      const rep = freshReported(c, author);
      if (inReview) {
        const reported = rep !== null && rep >= REVIEW_PCT;
        const part = { pct: reported ? rep! : REVIEW_PCT, reported };
        if (!reviewPart || part.pct > reviewPart.pct) reviewPart = part;
        offer(author, c.start, { agentId: author, ...base, role: 'author', stage: 'review', ...part });
      } else {
        const pct = rep ?? estimate(c, author);
        offer(author, c.start, { agentId: author, ...base, role: 'author', stage: 'writing', pct, reported: rep !== null });
      }
    }
    if (inReview && reviewPart && c.reviewer) offer(c.reviewer, c.start, { agentId: c.reviewer, ...base, role: 'reviewer', stage: 'review', ...reviewPart });
  }

  const out: WorkCard[] = [];
  for (const [agentId, list] of candidates) {
    // The card started last; on a tie, the first in the file.
    const pick = list.reduce((best, x) => (x.start > best.start ? x : best));
    out.push({ ...pick.card, more: Math.max(0, (held.get(agentId) ?? 1) - 1) });
  }
  return out;
}
