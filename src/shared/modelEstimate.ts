/**
 * AN ESTIMATE BEFORE WORK (G4, 2026-12-10). Before the manager puts a plan to the owner (a Full Build
 * discussion, an opinion meeting recommendation, any plan of 3+ cards) he states agents, cards,
 * expected turns and the cost. The numbers come from here, from this floor's own last 30 days; no
 * model guesses them. MODELS.md carries one short line per model (costLine) and `md-estimate`
 * (shared/mdLimitsScript.ts, through the broker) prints the estimate for a plan (estimatePlan).
 *
 * Per model (the "provider|model" the agent runs NOW, as modelRecord.ts does; an agent that switched
 * models carries its older work to the new one):
 *  - COST PER TURN = the dollars its agents spent / the turns they ended, both in the window.
 *    Dollars: cost-ledger.jsonl rows are CUMULATIVE per (agent, session), so a row adds what it climbed
 *    since the last row of that key; a drop is an app restart and the new value is all new (the same
 *    reading as main/tokenUsage.ts). The first row of a key counts whole: a trim (shared/retention.ts)
 *    keeps a baseline line for every session it cuts through. Retention carry lines are skipped.
 *    Turns: the `hook-seen` Stop / StopFailure events of log.jsonl, one per turn an agent ended.
 *  - TURNS PER FINISHED CARD (as its writer) = the turns its author (coder, else assignee) ended while
 *    the card was in work: from "startedAt" (the first move to doing) to "doneAt", or, for a card
 *    reopened after it was done and done again, to "updatedAt" (doneAt is stamped once and kept on a
 *    reopen, shared/taskTimes.ts, so the fix rounds would be lost).
 *  - REVIEW TURNS PER FINISHED CARD (as its reviewer, ruling 14) = the turns the card's "reviewer" ended
 *    inside the same span, put on the reviewer's model.
 *  - A turn while the agent had several cards in work (as writer or reviewer, done or still open) is
 *    split evenly between them. A card with no turn of that agent on file is left out for that role:
 *    the turn log does not see the agent, or someone else did the work.
 *  - The window is the last 30 days, cut to what both files still hold (each is trimmed to a few
 *    megabytes, about a week of a busy floor): it starts at the later of the two files' first line,
 *    or the last trim of the ledger. A card counts only when its whole span is in the window.
 *  - The manager's own turns are left out (skip): they route work, they are not card work.
 *  - Too little on file (fewer than ESTIMATE_MIN_TURNS turns or ESTIMATE_MIN_CARDS cards) is
 *    "no estimate yet", never a number.
 *
 * Estimate for "pam:3/omar" = 3 x Pam's model's turns per card x its cost per turn, plus 3 x Omar's
 * model's review turns per card x its cost per turn; the range uses the lower and upper quartiles.
 * Without "/reviewer" it is the writers only, and says so. Pure: no fs, no clock.
 * test/model-estimate.test.cjs.
 */
import { RECORD_WINDOW_MS, type RecordCard } from './modelRecord';
import { DOING, DONE, statusOf } from './taskTimes';

/** The retention carry's reserved session id (shared/retention.ts CARRY_SESSION_ID). */
const CARRY_SESSION = 'retention_carry';
/** Turns a model needs on file before it gets a number. */
export const ESTIMATE_MIN_TURNS = 10;
/** Finished cards a model needs on file (as writer, or as reviewer) before it gets a number. */
export const ESTIMATE_MIN_CARDS = 3;
/** At most this many cards per term in one estimate. */
export const ESTIMATE_MAX_CARDS = 500;
const EPS = 1e-9;

/** One cost-ledger.jsonl row as read (typed loosely: only usable fields count). */
export interface LedgerRow { agent_id?: unknown; session_id?: unknown; ts?: unknown; usd?: unknown }
/** One turn an agent ended (log.jsonl `hook-seen` Stop / StopFailure). */
export interface TurnEnd { agentId?: unknown; ts?: unknown }

export interface CostInputs {
  /** The ledger's rows in file order. */
  rows: readonly LedgerRow[];
  turns: readonly TurnEnd[];
  /** The time of the first line of the turn log read; null when there is none. */
  logFrom: number | null;
  /** Live and archived cards. */
  cards: readonly RecordCard[];
  /** agent id → "provider|model" it runs now, or undefined when not known. */
  modelOf: (agentId: string) => string | undefined;
  /** Agents left out (the manager). */
  skip?: (agentId: string) => boolean;
  now: number;
  windowMs?: number;
}

export interface ModelCost {
  usd: number;
  turns: number;
  /** Turns per finished card as its writer, one entry per card, ascending. */
  cardTurns: number[];
  /** Turns per finished card as its reviewer, one entry per card, ascending. */
  reviewTurns: number[];
}

export interface CostTable {
  /** Where the window starts: the later of 30 days ago and what both files still hold. */
  from: number;
  now: number;
  models: Map<string, ModelCost>;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const timeOf = (s: unknown): number | null => {
  if (typeof s !== 'string') return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};

/** When a card's work ended: null while it is in work. A card reopened after its done stamp and done
 *  again ends at its last write (updatedAt). Pure. */
export function cardEnd(c: RecordCard, now: number): { end: number; done: boolean } | null {
  const status = statusOf(c);
  if (DOING.has(status)) return { end: now, done: false };
  if (!DONE.has(status)) return null;
  const doneAt = timeOf(c.doneAt);
  const reopened = timeOf(c.reopenedAt);
  const updated = timeOf(c.updatedAt);
  if (doneAt !== null && (reopened === null || reopened <= doneAt)) return { end: doneAt, done: true };
  const last = Math.max(updated ?? -Infinity, reopened ?? -Infinity);
  return Number.isFinite(last) ? { end: last, done: true } : (doneAt !== null ? { end: doneAt, done: true } : null);
}

/** Every model's dollars, turns, and turns per finished card as writer and as reviewer. Pure. */
export function computeModelCosts(inp: CostInputs): CostTable {
  const now = inp.now;
  let ledgerStart = Infinity;
  let lastTrim = -Infinity;
  for (const r of inp.rows) {
    const ts = num(r?.ts);
    if (ts === null) continue;
    if (r.session_id === CARRY_SESSION) lastTrim = Math.max(lastTrim, ts);
    else ledgerStart = Math.min(ledgerStart, ts);
  }
  const from = Math.max(now - (inp.windowMs ?? RECORD_WINDOW_MS), Number.isFinite(ledgerStart) ? ledgerStart : now, lastTrim, inp.logFrom ?? now);
  const inWindow = (ts: number) => ts > from && ts <= now;
  const models = new Map<string, ModelCost>();
  const at = (key: string): ModelCost => {
    let m = models.get(key);
    if (!m) { m = { usd: 0, turns: 0, cardTurns: [], reviewTurns: [] }; models.set(key, m); }
    return m;
  };
  const keyOf = (id: string): string | undefined => (inp.skip?.(id) ? undefined : inp.modelOf(id));

  // Dollars: what each cumulative row climbed since the last row of its (agent, session).
  const last = new Map<string, number>();
  for (const r of inp.rows) {
    const agent = typeof r?.agent_id === 'string' ? r.agent_id : '';
    const usd = num(r?.usd);
    if (!agent || usd === null || usd < 0) continue;
    const session = typeof r.session_id === 'string' ? r.session_id : '';
    if (session === CARRY_SESSION) continue;
    const k = `${agent}\t${session}`;
    const prev = last.get(k);
    last.set(k, usd);
    const ts = num(r.ts);
    if (ts === null || !inWindow(ts)) continue;
    const add = prev === undefined || usd < prev - EPS ? usd : usd - prev;
    if (!(add > 0)) continue;
    const m = keyOf(agent);
    if (m) at(m).usd += add;
  }

  // Turns, per model and per agent (for the cards).
  const turnsOf = new Map<string, number[]>();
  for (const e of inp.turns) {
    const agent = typeof e?.agentId === 'string' ? e.agentId : '';
    const ts = num(e?.ts);
    if (!agent || ts === null || !inWindow(ts)) continue;
    const m = keyOf(agent);
    if (!m) continue;
    at(m).turns++;
    const list = turnsOf.get(agent) ?? [];
    list.push(ts);
    turnsOf.set(agent, list);
  }

  // Each agent's cards in work, as writer or reviewer: done ones to their end, open ones to now.
  interface Work { start: number; end: number; counted: boolean; author: string; reviewer?: string; writer: number; review: number }
  interface Span { work: Work; role: 'writer' | 'review' }
  const spans = new Map<string, Span[]>();
  const works: Work[] = [];
  const seen = new Set<string>();
  const add = (agent: string, s: Span) => { const l = spans.get(agent) ?? []; l.push(s); spans.set(agent, l); };
  for (const c of inp.cards) {
    if (!c || typeof c.id !== 'string' || seen.has(c.id)) continue;
    seen.add(c.id);
    const author = c.coder || c.assignee;
    const start = timeOf(c.startedAt);
    const span = cardEnd(c, now);
    if (typeof author !== 'string' || !author || start === null || !span || span.end < start) continue;
    const reviewer = typeof c.reviewer === 'string' && c.reviewer && c.reviewer !== author ? c.reviewer : undefined;
    const work: Work = { start, end: span.end, counted: span.done && start > from && span.end <= now, author, reviewer, writer: 0, review: 0 };
    works.push(work);
    add(author, { work, role: 'writer' });
    if (reviewer) add(reviewer, { work, role: 'review' });
  }
  for (const [agent, list] of spans) {
    for (const t of turnsOf.get(agent) ?? []) {
      const open = list.filter((s) => s.work.start <= t && t <= s.work.end);
      for (const s of open) s.work[s.role] += 1 / open.length;
    }
  }
  for (const w of works) {
    if (!w.counted) continue;
    const wm = keyOf(w.author);
    if (wm && w.writer > 0) at(wm).cardTurns.push(w.writer);
    const rm = w.reviewer ? keyOf(w.reviewer) : undefined;
    if (rm && w.review > 0) at(rm).reviewTurns.push(w.review);
  }
  for (const m of models.values()) { m.cardTurns.sort((a, b) => a - b); m.reviewTurns.sort((a, b) => a - b); }
  return { from, now, models };
}

/** A quantile of an ascending list (linear between neighbours). */
function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Mean and quartile range of turns per card, or null with fewer than ESTIMATE_MIN_CARDS cards. */
export interface PerCard { cards: number; mean: number; low: number; high: number }
function perCard(list: readonly number[]): PerCard | null {
  if (list.length < ESTIMATE_MIN_CARDS) return null;
  const mean = list.reduce((a, b) => a + b, 0) / list.length;
  return { cards: list.length, mean, low: Math.min(mean, quantile(list, 0.25)), high: Math.max(mean, quantile(list, 0.75)) };
}

export interface CostStats {
  turns: number;
  usd: number;
  /** Finished cards on file as writer, and as reviewer. */
  cards: number;
  reviews: number;
  /** null with fewer than ESTIMATE_MIN_TURNS turns. */
  usdPerTurn: number | null;
  /** null until there is enough on file for that role. */
  writer: PerCard | null;
  review: PerCard | null;
}

/** A model's averages; a part with too little on file is null. Pure. */
export function costStats(c: ModelCost | undefined | null): CostStats {
  const turns = c?.turns ?? 0;
  const usd = c?.usd ?? 0;
  const perTurn = turns >= ESTIMATE_MIN_TURNS;
  return {
    turns, usd, cards: c?.cardTurns.length ?? 0, reviews: c?.reviewTurns.length ?? 0,
    usdPerTurn: perTurn ? usd / turns : null,
    writer: perTurn && c ? perCard(c.cardTurns) : null,
    review: perTurn && c ? perCard(c.reviewTurns) : null
  };
}

/** "$0.42", "$12", "<$0.01". */
export function usdText(n: number): string {
  if (!(n > 0)) return '$0';
  if (n < 0.01) return '<$0.01';
  if (n < 10) return `$${n.toFixed(2)}`;
  return `$${Math.round(n).toLocaleString('en-US')}`;
}
const oneDecimal = (n: number): string => String(Math.round(n * 10) / 10);
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** MODELS.md's part for a model: "cost: $0.42/turn, 14 turns/card (12 cards), 3 review turns/card (5 reviews),
 *  310 turns", "cost: no estimate yet (6 turns, 1 card)", or null when nothing is on file. Pure. */
export function costLine(c: ModelCost | undefined | null): string | null {
  const s = costStats(c);
  if (!s.turns && !s.cards && !s.reviews) return null;
  if (!s.writer && !s.review) return `cost: no estimate yet (${plural(s.turns, 'turn')}, ${plural(s.cards, 'card')}${s.reviews ? `, ${plural(s.reviews, 'review')}` : ''})`;
  const parts = [`${usdText(s.usdPerTurn!)}/turn`];
  parts.push(s.writer ? `${oneDecimal(s.writer.mean)} turns/card (${plural(s.cards, 'card')})` : `as writer no estimate yet (${plural(s.cards, 'card')})`);
  if (s.review) parts.push(`${oneDecimal(s.review.mean)} review turns/card (${plural(s.reviews, 'review')})`);
  parts.push(plural(s.turns, 'turn'));
  return `cost: ${parts.join(', ')}`;
}

// ─── md-estimate ─────────────────────────────────────────────────────────────

/** An agent on the floor, for "<agent>:<cards>" terms. */
export interface EstimateAgent { id: string; name?: string; key: string }

/** One term: the writer (agent or model), its cards, and the reviewer, if named. */
export interface PlanTarget { term: string; cards: number; reviewer?: string }

const TERM = /^(.+):(\d+)(?:\/(.+))?$/;
/** Punctuation a term picks up in a sentence ("... pam:3/omar." / "(hoda:2)" / "`zed:1`"), dropped before reading it. */
const TERM_EDGE = /^[("'`«“[]+|[.,;:!?)"'`»”\]]+$/g;

/** "pam:3/omar claude-opus-5-5:2" (spaces or commas between; a sentence's punctuation around a term is dropped) → targets; a term that does not read is
 *  "unreadable", never a guess. A model id with a colon in it ("qwen3:8b:2") still reads. Pure. */
export function parsePlan(text: string): { targets: PlanTarget[]; unreadable: string[]; errors: string[] } {
  const targets: PlanTarget[] = [];
  const unreadable: string[] = [];
  const errors: string[] = [];
  for (const raw of String(text ?? '').split(/[\s,]+/)) {
    const bare = raw.trim();
    // A word of punctuation only ("??") stays as written, so it is named unreadable.
    const w = bare.replace(TERM_EDGE, '') || bare;
    if (!w) continue;
    const m = TERM.exec(w);
    const n = m ? Number(m[2]) : 0;
    if (!m || n < 1 || n > ESTIMATE_MAX_CARDS) {
      unreadable.push(w);
      errors.push(`"${w}": write <writer>:<cards> or <writer>:<cards>/<reviewer>, cards 1 to ${ESTIMATE_MAX_CARDS}`);
      continue;
    }
    targets.push({ term: m[1], cards: n, ...(m[3] ? { reviewer: m[3] } : {}) });
  }
  return { targets, unreadable, errors };
}

const modelPart = (key: string): string => key.slice(key.indexOf('|') + 1);

/** An agent id or name, else a model id ("model" or "provider|model"), else a part of one model id.
 *  Several models for a part is an error naming them. Pure. */
export function resolveTerm(term: string, agents: readonly EstimateAgent[], table: CostTable | null): { key: string; agent?: string } | { error: string } {
  const t = term.trim().toLowerCase();
  const agent = agents.find((a) => a.id.toLowerCase() === t || (a.name ?? '').toLowerCase() === t);
  if (agent) return { key: agent.key, agent: agent.name || agent.id };
  const keys = [...new Set([...(table?.models.keys() ?? []), ...agents.map((a) => a.key)])];
  const turns = (k: string) => table?.models.get(k)?.turns ?? 0;
  const best = (list: string[]) => [...list].sort((a, b) => turns(b) - turns(a) || a.localeCompare(b))[0];
  const exact = keys.filter((k) => k.toLowerCase() === t || modelPart(k).toLowerCase() === t);
  if (exact.length) return { key: best(exact) };
  const part = keys.filter((k) => modelPart(k).toLowerCase().includes(t));
  const models = [...new Set(part.map(modelPart))];
  if (models.length === 1) return { key: best(part) };
  if (models.length > 1) return { error: `"${term}" fits ${models.slice(0, 5).join(', ')}${models.length > 5 ? ', ...' : ''}; name one` };
  return { error: `"${term}" is no agent on the floor and no model on file` };
}

/** One role's part of a term: the writer's work or the reviewer's review. */
export interface EstimatePart {
  term: string;
  agent?: string;
  model?: string;
  status: 'ok' | 'no-data' | 'unknown';
  perCard?: number;
  turns?: number;
  usdPerTurn?: number;
  usd?: number;
  low?: number;
  high?: number;
  /** What is on file for a model with no estimate yet. */
  onFile?: { turns: number; cards: number };
  why?: string;
}

export interface EstimateLine extends EstimatePart {
  cards: number;
  /** The reviewer's part, when the term names one ("pam:3/omar"). */
  review?: EstimatePart;
}

/** What a plan's total covers: writers + reviewers, writers + some reviewers, or writers only. */
export type EstimateScope = 'both' | 'some' | 'writers';

/** The plan's sum over the parts that have an estimate. */
export interface PlanSummary {
  /** False: nothing in the plan has an estimate (the numbers below are 0). */
  ready: boolean;
  /** What the sum covers: 'both' when every writer with an estimate names a reviewer that has one too,
   *  'some' when only some of them do (the total holds those reviewers), 'writers' when none does. */
  scope: EstimateScope;
  /** Writers and reviewers counted. */
  agents: number;
  cards: number;
  turns: number;
  usd: number;
  low: number;
  high: number;
  /** Agents or models with no estimate yet, or not found ("omar (review)" for a reviewer). */
  missing: string[];
  /** Terms that do not read as <writer>:<cards>[/<reviewer>]. */
  unreadable: string[];
}

export interface PlanEstimate {
  /** False until the app has built its first table (a minute after it starts). */
  tableReady: boolean;
  from: number;
  lines: EstimateLine[];
  total: PlanSummary;
  errors: string[];
}

function partFor(term: string, cards: number, table: CostTable | null, agents: readonly EstimateAgent[], role: 'writer' | 'review'): EstimatePart {
  const r = resolveTerm(term, agents, table);
  if ('error' in r) return { term, status: 'unknown', why: r.error };
  const s = costStats(table?.models.get(r.key));
  const base = { term, model: modelPart(r.key), ...(r.agent ? { agent: r.agent } : {}) };
  const pc = role === 'writer' ? s.writer : s.review;
  if (!pc || s.usdPerTurn === null) return { ...base, status: 'no-data', onFile: { turns: s.turns, cards: role === 'writer' ? s.cards : s.reviews } };
  const per = s.usdPerTurn;
  return { ...base, status: 'ok', perCard: pc.mean, turns: cards * pc.mean, usdPerTurn: per, usd: cards * pc.mean * per, low: cards * pc.low * per, high: cards * pc.high * per };
}

/** The estimate for a plan ("pam:3/omar claude-opus-5-5:2"). Pure. */
export function estimatePlan(table: CostTable | null, plan: string, agents: readonly EstimateAgent[]): PlanEstimate {
  const { targets, unreadable, errors } = parsePlan(plan);
  const lines: EstimateLine[] = targets.map((tg) => ({
    ...partFor(tg.term, tg.cards, table, agents, 'writer'),
    cards: tg.cards,
    ...(tg.reviewer ? { review: partFor(tg.reviewer, tg.cards, table, agents, 'review') } : {})
  }));
  const ok = lines.filter((l) => l.status === 'ok');
  const parts: EstimatePart[] = [...ok, ...ok.map((l) => l.review).filter((r): r is EstimatePart => r?.status === 'ok')];
  const name = (p: EstimatePart) => p.agent ?? p.term;
  const missing = [
    ...lines.filter((l) => l.status !== 'ok').map(name),
    ...lines.filter((l) => l.review && l.review.status !== 'ok').map((l) => `${name(l.review!)} (review)`)
  ];
  const sum = (k: 'turns' | 'usd' | 'low' | 'high') => parts.reduce((a, p) => a + (p[k] ?? 0), 0);
  const reviewed = ok.filter((l) => l.review?.status === 'ok').length;
  const total: PlanSummary = {
    ready: ok.length > 0,
    scope: reviewed === 0 ? 'writers' : reviewed === ok.length ? 'both' : 'some',
    agents: new Set(parts.map((p) => name(p).toLowerCase())).size,
    cards: ok.reduce((a, l) => a + l.cards, 0),
    turns: sum('turns'), usd: sum('usd'), low: sum('low'), high: sum('high'),
    missing, unreadable
  };
  return { tableReady: table !== null, from: table?.from ?? 0, lines, total, errors };
}

/** "writers + reviewers", "writers + some reviewers" or "writers only (review not included)": the same words on
 *  the owner's bar (fullBuild.estimateScopeBoth / Some / Writers). */
const SCOPE_TEXT: Record<EstimateScope, string> = {
  both: 'writers + reviewers',
  some: 'writers + some reviewers',
  writers: 'writers only (review not included)'
};
export const scopeText = (scope: EstimateScope): string => SCOPE_TEXT[scope] ?? SCOPE_TEXT.writers;

function partText(p: EstimatePart, cards: number, what: string): string {
  const who = p.agent ? `${p.agent} (${p.model})` : p.model ?? p.term;
  if (p.status === 'unknown') return `${p.term}: ${p.why}`;
  if (p.status === 'no-data') return `${who}: ${plural(cards, 'card')}, no ${what} estimate yet (on file: ${plural(p.onFile!.turns, 'turn')}, ${plural(p.onFile!.cards, what === 'review' ? 'review' : 'finished card')}; needs ${ESTIMATE_MIN_TURNS} turns and ${ESTIMATE_MIN_CARDS} cards)`;
  return `${who}: ${plural(cards, 'card')} x ${oneDecimal(p.perCard!)} ${what === 'review' ? 'review ' : ''}turns = ${Math.round(p.turns!)} turns x ${usdText(p.usdPerTurn!)} = ${usdText(p.usd!)} (range ${usdText(p.low!)} to ${usdText(p.high!)})${p.usdPerTurn! > 0 ? '' : '; no cost on file: a free model, or its engine reports none'}`;
}

/** What `md-estimate` prints. Pure. */
export function estimateText(e: PlanEstimate): string {
  if (!e.tableReady) return 'md-estimate: not ready yet; the app builds these numbers a minute or so after it starts. Try again in a minute; until then say "no estimate yet".';
  const out: string[] = [`Estimate from this floor's own work since ${new Date(e.from).toISOString().slice(0, 10)} (last 30 days at most): cost per turn from the cost ledger, turns per finished card from the turn log.`];
  for (const l of e.lines) {
    out.push(`- writer ${partText(l, l.cards, 'writer')}`);
    if (l.review) out.push(`  reviewer ${partText(l.review, l.cards, 'review')}`);
  }
  for (const err of e.errors) out.push(`- ${err}`);
  if (!e.lines.length && !e.errors.length) out.push('- nothing asked: md-estimate <writer>:<cards>/<reviewer> ...');
  const t = e.total;
  if (t.ready) out.push(`Total, ${scopeText(t.scope)}: ${plural(t.agents, 'agent')}, ${plural(t.cards, 'card')}, about ${Math.round(t.turns)} turns, about ${usdText(t.usd)} (range ${usdText(t.low)} to ${usdText(t.high)}).${t.missing.length ? ` No estimate yet for ${t.missing.join(', ')}.` : ''}`);
  else if (e.lines.length) out.push('Total: no estimate yet: too little work on file. Say so; do not guess a number.');
  return out.join('\n');
}
