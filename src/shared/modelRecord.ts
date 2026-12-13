/**
 * A MODEL'S RECORD on this floor, learned from real work (owner, 2026-12-09): per model, over the last
 * 30 days, the cards its agents finished, how often their work passed its first review, how many
 * review rounds a card took, and the limit hits and stuck or crashed sessions. Shown in MODELS.md and
 * on the roster row as "record: 12 done, 75% pass first review, 2 stuck".
 *
 * Sources (main/modelGuide.ts reads them; this file only counts):
 *  - tasks.json cards: status, assignee / coder (the author) and reviewer, doneAt.
 *  - mail: a review verdict on a card is a message from someone other than the author that names
 *    the card (its `work`, or the key in the subject or body) and says "changes needed" (or alike)
 *    or "passes" (or alike), and comes from the card's reviewer or mentions a review.
 *    A fail counts when it is sent TO the author (once, whether the reviewer or god sent it); a pass
 *    counts from anyone, since a pass usually goes to god, who closes the card.
 *  - log.jsonl: limit-hit, codex-screen-stuck, agent-exit (abnormal).
 * A card is put on the model its author runs now (the roster); an agent with no model known is left out.
 *
 * BY KIND (G1, 2026-12-10): the same counts per kind of card (frontend, backend, tests, review, docs,
 * research, other), so the manager picks the model with the best record on the card's kind. The kind
 * is the card's own "kind", else its "labels" / "tags", else words in its title, else the author's
 * role (registry), else "other" (cardKind). MODELS.md shows every kind with 3+ cards; the roster row
 * only the top 2, never "other" (ROSTER_KINDS), since it rides on every manager turn.
 *
 * Pure: no fs. test/model-record.test.cjs.
 */

export const RECORD_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface RecordCard {
  id: string;
  alias?: string;
  status?: string;
  assignee?: string;
  coder?: string;
  reviewer?: string;
  createdAt?: string;
  updatedAt?: string;
  doneAt?: string;
  /** The first move to doing (shared/taskTimes.ts); shared/modelEstimate.ts counts a card's turns from it. */
  startedAt?: string;
  /** The last move out of done (shared/taskTimes.ts): doneAt is kept on a reopen, so a card done again ends at
   *  updatedAt. */
  reopenedAt?: string;
  /** Read from tasks.json as written, so typed loosely: only strings (and string arrays) count. */
  title?: unknown;
  kind?: unknown;
  labels?: unknown;
  tags?: unknown;
}

export interface RecordMessage {
  from?: string;
  to?: string;
  act?: string;
  subject?: string;
  body?: string;
  work?: string;
  created_at?: string;
}

export interface RecordLogEvent { ts?: number; kind?: string; agentId?: string | null; abnormal?: boolean }

export const WORK_KINDS = ['frontend', 'backend', 'tests', 'review', 'docs', 'research', 'other'] as const;
export type WorkKind = typeof WORK_KINDS[number];

/** One kind's share of a model's record. */
export interface KindRecord {
  /** Cards of this kind counted (done, or reviewed, in the window). */
  cards: number;
  done: number;
  reviewed: number;
  passedFirst: number;
}

/** Only kinds with this many cards are shown: fewer is noise. */
export const KIND_MIN_CARDS = 3;

export interface ModelRecord {
  /** Cards done in the window. */
  done: number;
  /** Cards with at least one review verdict in the window. */
  reviewed: number;
  /** Of those, the ones whose first verdict was a pass. */
  passedFirst: number;
  /** Review rounds of the cards that passed (fails before the pass, plus the pass). */
  rounds: number;
  roundCards: number;
  limitHits: number;
  /** Sessions held stuck on a screen, or ended abnormally. */
  stuck: number;
  /** The card counts split by kind; a kind with no card is absent. */
  byKind: Partial<Record<WorkKind, KindRecord>>;
}

export const emptyRecord = (): ModelRecord => ({ done: 0, reviewed: 0, passedFirst: 0, rounds: 0, roundCards: 0, limitHits: 0, stuck: 0, byKind: {} });

/** Words that mark a kind. The earliest one in the text wins, so "Write tests for the API" is tests
 *  and "Add the login page with tests" is frontend. "review" counts only as the work itself ("Review
 *  HAG-3", "code review of"), not "fix review findings". Arabic words match anywhere. */
const KIND_WORDS: ReadonlyArray<readonly [WorkKind, RegExp]> = [
  ['frontend', /\b(front-?end|ui|ux|css|html|react|vue|svelte|renderer|components?|pages?|screens?|layout|styles?|buttons?|dialogs?|modals?|rtl|i18n|locales?)\b|واجهة/i],
  ['backend', /\b(back-?end|apis?|endpoints?|server|db|database|sql|migrations?|schema|queue|cron|auth|ipc|webhooks?)\b|خادم|قاعدة (ال)?بيانات/i],
  ['tests', /\b(tests?|testing|tester|e2e|qa|coverage|playwright|jest|vitest)\b|اختبار/i],
  ['review', /^\W*review\b|\b(code review|review (of|the|for)|audit(s|ing)?)\b|مراجعة/i],
  ['docs', /\b(docs?|documentation|document|readme|changelog|write-?up|tutorial)\b|توثيق/i],
  ['research', /\b(research(er)?|investigat(e|ion|ing)|spike|survey|explor(e|ation)|analy[sz](e|is)|compare|comparison|look into|find out)\b|بحث/i]
];

const KIND_ALIASES: Record<string, WorkKind> = {
  front: 'frontend', web: 'frontend', client: 'frontend',
  back: 'backend', infra: 'backend',
  test: 'tests', 'code-review': 'review', doc: 'docs', writing: 'docs', investigation: 'research', analysis: 'research'
};

/** The kind words in a free text name, or null. Pure. */
function kindOfText(text: string): WorkKind | null {
  let best: WorkKind | null = null;
  let at = Infinity;
  for (const [kind, re] of KIND_WORDS) {
    const m = re.exec(text);
    if (m && m.index < at) { best = kind; at = m.index; }
  }
  return best;
}

/** A label or an explicit kind as written on a card: a kind's name, an alias, or kind words. */
function kindOfLabel(v: unknown): WorkKind | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (!s) return null;
  if ((WORK_KINDS as readonly string[]).includes(s)) return s as WorkKind;
  return KIND_ALIASES[s] ?? kindOfText(s);
}

/** A card's kind: its "kind", else its labels / tags, else its title, else the author's role, else
 *  "other". Pure. */
export function cardKind(card: RecordCard, authorRole?: string): WorkKind {
  const explicit = kindOfLabel(card.kind);
  if (explicit) return explicit;
  for (const list of [card.labels, card.tags]) {
    if (!Array.isArray(list)) continue;
    for (const l of list) { const k = kindOfLabel(l); if (k) return k; }
  }
  if (typeof card.title === 'string') { const k = kindOfText(card.title); if (k) return k; }
  if (typeof authorRole === 'string') { const k = kindOfText(authorRole); if (k) return k; }
  return 'other';
}

export type Verdict = 'pass' | 'fail' | null;

const NO_CHANGES = /\bno (further |more )?(changes|fixes) (are )?(needed|required)\b/i;
const FAIL = /\b(changes? (needed|requested|required)|request(ed|ing)? changes|needs? (changes|fixes|another round|work)|fails?( the)? review|review (failed|fails)|not (yet )?pass(ing|es|ed)?|does(n't| not) pass|did(n't| not) pass|rejected|blocking (issue|finding)s?)\b/i;
const PASS = /\b(pass(es|ed)?|approved?|lgtm|looks good)\b/i;

/** A reviewer's verdict line (G2): "Verdict: passes" or "Verdict: changes needed", markdown bold allowed.
 *  The first one in the message counts; later ones are check text. */
const VERDICT_LINE = /^[ \t>*_]*verdict[*_]*[ \t]*:[ \t]*[*_]*(.*)$/im;

/** The words alone, in the whole-text order: "no changes needed" passes, a fail word fails, a pass word passes. */
function verdictOfWords(text: string): Verdict {
  if (NO_CHANGES.test(text)) return 'pass';
  if (FAIL.test(text)) return 'fail';
  if (PASS.test(text)) return 'pass';
  return null;
}

/** What a message says about a review, from its subject and body. Pure. A "Verdict:" line decides when it says
 *  pass or fail, so check text echoed under it ("a rejected login...", "no changes needed to the API") cannot flip
 *  it; without one, or when it says neither, the whole text is read as before. */
export function reviewVerdict(text: string): Verdict {
  if (!text) return null;
  const line = VERDICT_LINE.exec(text);
  const said = line ? verdictOfWords(line[1]) : null;
  if (said) return said;
  if (NO_CHANGES.test(text)) return 'pass';
  if (FAIL.test(text)) return 'fail';
  if (PASS.test(text)) return 'pass';
  return null;
}

const timeOf = (s: string | undefined): number => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : NaN;
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The card a message is about: its `work` first, else a card key named in the subject or body. */
function cardOfMessage(m: RecordMessage, byKey: Map<string, RecordCard>, keyRe: RegExp | null): RecordCard | undefined {
  if (m.work) {
    const c = byKey.get(m.work.trim().toLowerCase());
    if (c) return c;
  }
  if (!keyRe) return undefined;
  const hit = keyRe.exec(`${m.subject ?? ''}\n${m.body ?? ''}`);
  return hit ? byKey.get(hit[1].toLowerCase()) : undefined;
}

export interface RecordInputs {
  cards: readonly RecordCard[];
  messages: readonly RecordMessage[];
  events: readonly RecordLogEvent[];
  /** agent id → the model key ("provider|model") it runs, or undefined when not known. */
  modelOf: (agentId: string) => string | undefined;
  /** agent id → its role (registry), the last hint at a card's kind. Optional. */
  roleOf?: (agentId: string) => string | undefined;
  now: number;
  windowMs?: number;
}

/** Every model's record. Pure. */
export function computeModelRecords(inp: RecordInputs): Map<string, ModelRecord> {
  const since = inp.now - (inp.windowMs ?? RECORD_WINDOW_MS);
  const out = new Map<string, ModelRecord>();
  const rec = (key: string): ModelRecord => {
    let r = out.get(key);
    if (!r) { r = emptyRecord(); out.set(key, r); }
    return r;
  };
  const authorOf = (c: RecordCard) => c.coder || c.assignee;
  const kinds = new Map<RecordCard, WorkKind>();
  const kindOf = (c: RecordCard, author: string): WorkKind => {
    let k = kinds.get(c);
    if (!k) { k = cardKind(c, inp.roleOf?.(author)); kinds.set(c, k); }
    return k;
  };
  const counted = new Map<KindRecord, Set<RecordCard>>();
  const kindRec = (r: ModelRecord, c: RecordCard, author: string): KindRecord => {
    const k = kindOf(c, author);
    let kr = r.byKind[k];
    if (!kr) { kr = { cards: 0, done: 0, reviewed: 0, passedFirst: 0 }; r.byKind[k] = kr; counted.set(kr, new Set()); }
    const seen = counted.get(kr)!;
    if (!seen.has(c)) { seen.add(c); kr.cards++; }
    return kr;
  };

  // Card keys, for messages that name a card only in their text. Keys like "HAG-12" or "V53-299".
  const byKey = new Map<string, RecordCard>();
  for (const c of inp.cards) {
    if (!c || typeof c.id !== 'string') continue;
    byKey.set(c.id.toLowerCase(), c);
    if (c.alias) byKey.set(c.alias.toLowerCase(), c);
  }
  const keys = [...byKey.keys()].filter((k) => /^[a-z0-9]+-\d+$/i.test(k)).sort((a, b) => b.length - a.length);
  const keyRe = keys.length ? new RegExp(`\\b(${keys.map(escapeRe).join('|')})\\b`, 'i') : null;

  // Done cards.
  for (const c of inp.cards) {
    if (!c || c.status !== 'done') continue;
    const author = authorOf(c);
    const key = author ? inp.modelOf(author) : undefined;
    if (!author || !key) continue;
    const t = timeOf(c.doneAt ?? c.updatedAt ?? c.createdAt);
    if (Number.isFinite(t) && t < since) continue;
    const r = rec(key);
    r.done++;
    kindRec(r, c, author).done++;
  }

  // Review verdicts per card, oldest first.
  const verdicts = new Map<RecordCard, Array<{ t: number; v: 'pass' | 'fail' }>>();
  for (const m of inp.messages) {
    if (!m || m.act === 'query') continue;
    const t = timeOf(m.created_at);
    if (!Number.isFinite(t) || t < since) continue;
    const c = cardOfMessage(m, byKey, keyRe);
    if (!c) continue;
    const author = authorOf(c);
    if (!author || m.from === author) continue;
    const text = `${m.subject ?? ''}\n${m.body ?? ''}`;
    const fromReviewer = !!c.reviewer && m.from === c.reviewer;
    if (!fromReviewer && !/\breview/i.test(text)) continue;
    const v = reviewVerdict(text);
    if (!v) continue;
    if (v === 'fail' && m.to !== author) continue; // counted once: the copy the author gets
    const list = verdicts.get(c) ?? [];
    list.push({ t, v });
    verdicts.set(c, list);
  }
  for (const [c, list] of verdicts) {
    const author = authorOf(c);
    const key = author ? inp.modelOf(author) : undefined;
    if (!author || !key) continue;
    list.sort((a, b) => a.t - b.t);
    const r = rec(key);
    r.reviewed++;
    const kr = kindRec(r, c, author);
    kr.reviewed++;
    if (list[0].v === 'pass') { r.passedFirst++; kr.passedFirst++; }
    const firstPass = list.findIndex((x) => x.v === 'pass');
    if (firstPass >= 0) { r.rounds += firstPass + 1; r.roundCards++; }
    else if (c.status === 'done') { r.rounds += list.length + 1; r.roundCards++; } // passed with no pass mail on file
  }

  // Limit hits and stuck or crashed sessions.
  for (const e of inp.events) {
    if (!e || typeof e.ts !== 'number' || e.ts < since || !e.agentId) continue;
    const isLimit = e.kind === 'limit-hit';
    const isStuck = e.kind === 'codex-screen-stuck' || (e.kind === 'agent-exit' && e.abnormal !== false);
    if (!isLimit && !isStuck) continue;
    const key = inp.modelOf(e.agentId);
    if (!key) continue;
    if (isLimit) rec(key).limitHits++;
    else rec(key).stuck++;
  }
  return out;
}

/** "record: 12 done, 75% pass first review (1.4 rounds), 2 stuck, 1 limit hit", or null when there is
 *  nothing on file. Parts with nothing to say are left out. Pure. */
export function recordText(r: ModelRecord | undefined | null): string | null {
  if (!r) return null;
  const parts: string[] = [];
  if (r.done) parts.push(`${r.done} done`);
  if (r.reviewed) {
    const pct = Math.round((r.passedFirst / r.reviewed) * 100);
    const n = r.roundCards ? Math.round((r.rounds / r.roundCards) * 10) / 10 : 0;
    const avg = r.roundCards ? ` (${n} round${n === 1 ? '' : 's'})` : '';
    parts.push(`${pct}% pass first review of ${r.reviewed}${avg}`);
  }
  if (r.stuck) parts.push(`${r.stuck} stuck`);
  if (r.limitHits) parts.push(`${r.limitHits} limit hit${r.limitHits === 1 ? '' : 's'}`);
  return parts.length ? `record: ${parts.join(', ')}` : null;
}

export interface KindTextOptions {
  /** Kinds with fewer cards are left out (KIND_MIN_CARDS). */
  min?: number;
  /** At most this many kinds, most cards first. */
  max?: number;
  /** Leave "other" out: it says nothing about the work. */
  skipOther?: boolean;
}

/** The roster row rides on every manager turn: only the top 2 kinds, never "other". MODELS.md lists all. */
export const ROSTER_KINDS: KindTextOptions = { max: 2, skipOther: true };

/** "by kind: frontend 5 done 4/5, backend 3 done": per kind, cards done and a/b = passed first review
 *  / reviewed (left out when none was reviewed). Kinds with KIND_MIN_CARDS or more cards, most cards
 *  first; null when none is left. Pure. */
export function kindRecordText(r: ModelRecord | undefined | null, o: KindTextOptions = {}): string | null {
  if (!r?.byKind) return null;
  const min = o.min ?? KIND_MIN_CARDS;
  const shown = WORK_KINDS
    .map((k, i) => ({ k, i, kr: r.byKind[k] }))
    .filter((x): x is { k: WorkKind; i: number; kr: KindRecord } => !!x.kr && x.kr.cards >= min && !(o.skipOther && x.k === 'other'))
    .sort((a, b) => b.kr.cards - a.kr.cards || a.i - b.i)
    .slice(0, o.max ?? WORK_KINDS.length);
  if (!shown.length) return null;
  return `by kind: ${shown.map(({ k, kr }) => `${k} ${kr.done} done${kr.reviewed ? ` ${kr.passedFirst}/${kr.reviewed}` : ''}`).join(', ')}`;
}

/** The record as MODELS.md (all kinds) and the roster row (ROSTER_KINDS) show it: recordText, then
 *  kindRecordText. Pure. */
export function recordLine(r: ModelRecord | undefined | null, o: KindTextOptions = {}): string | null {
  const t = recordText(r);
  if (!t) return null;
  const k = kindRecordText(r, o);
  return k ? `${t}; ${k}` : t;
}
