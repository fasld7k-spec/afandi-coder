/**
 * THE MODEL GUIDE god reads when it routes work: `<hive>/MODELS.md` (main/modelGuide.ts writes it).
 *
 * Owner, 2026-12-08: god should understand every model on the floor and every one added later, and
 * spend fewer tokens doing it. The roster row keeps only the model and its level; the rest (what it is
 * good at, price, context, reasoning, who runs it) lives here, read when a choice needs it instead of
 * riding along on every turn.
 *
 * A model with a written note (shared/modelBlurb.ts) uses its level. Any other model, a new one
 * included, gets a level ESTIMATED from its models.dev profile (price, reasoning, context) and marked
 * "est.", so nothing on the floor is a blank. A model neither knows stays "L?".
 *
 * Pure: no fs, no fetch. test/model-guide.test.cjs.
 */
import { modelBlurb } from './modelBlurb';
import { memoryWord, priceText, type ModelProfile } from './modelProfile';
import { clampModelPref, modelPrefText } from './modelPreference';
import { modelTraits, type ModelTraits } from './modelTraits';

export interface GuideModel {
  provider: string;
  /** null: the engine's own default. */
  model: string | null;
  label?: string;
  /** Names of the agents on the floor that run it. */
  agents: string[];
  profile: ModelProfile | null;
  /** The owner's liking, −3..+3 (shared/modelPreference.ts); 0 or absent: none. */
  pref?: number;
  /** Strong at / weak at (shared/modelTraits.ts, the owner's overrides applied). Undefined: the
   *  written family traits; null: none. */
  traits?: ModelTraits | null;
  /** Its record on this floor (shared/modelRecord.ts recordLine), or null/undefined when none. */
  record?: string | null;
  /** Its cost per turn and turns per card on this floor (shared/modelEstimate.ts costLine), or none. */
  cost?: string | null;
}

export interface GuideLevel { level: number | null; estimated: boolean }

/** A level from a models.dev profile, for a model with no written note: dearer, reasoning and long
 *  context models do harder work. Free models sit low: they are for light or bulk work until proven. */
export function estimateLevel(p: ModelProfile | null): number | null {
  if (!p || !p.cost) return null;
  const out = p.cost.output;
  let level = out >= 30 ? 4 : out >= 8 ? 3 : out >= 1.5 ? 2 : 1;
  if (out === 0 && p.cost.input === 0) level = p.reasoning && (p.context ?? 0) >= 128_000 ? 2 : 1;
  if (p.reasoning && level < 4 && out >= 4) level += 1;
  return Math.min(4, level);
}

/** The level the guide and the roster show for a model: written, else estimated, else unknown. */
export function guideLevel(model: string | null | undefined, profile: ModelProfile | null): GuideLevel {
  const b = model ? modelBlurb(model, 'en') : null;
  if (b && !b.fromModelsDev && b.level !== null) return { level: b.level, estimated: false };
  if (b && !b.fromModelsDev && b.level === null) return { level: null, estimated: false };
  const e = estimateLevel(profile);
  return { level: e, estimated: e !== null };
}

const levelText = (l: GuideLevel): string => (l.level === null ? 'L?' : `L${l.level}${l.estimated ? ' est.' : ''}`);

/** One model's line. */
export function guideLine(m: GuideModel): string {
  const lv = guideLevel(m.model, m.profile);
  const b = m.model ? modelBlurb(m.model, 'en', m.profile?.description ?? null) : null;
  const facts: string[] = [];
  const p = m.profile;
  if (p) {
    const price = priceText(p.cost);
    if (price) facts.push(price);
    const mem = memoryWord(p.context);
    if (mem) facts.push(`${mem} context`);
    if (p.reasoning) facts.push('reasons');
    if (p.inputs.some((i) => i !== 'text')) facts.push(`reads ${p.inputs.filter((i) => i !== 'text').join(', ')}`);
  }
  const id = m.model ?? `(default${m.label ? `: ${m.label}` : ''})`;
  const parts = [`- \`${id}\` (${m.provider}) ${levelText(lv)}`];
  const pref = modelPrefText(m.pref ?? 0);
  if (pref) parts[0] += ` pref ${pref}`;
  if (m.agents.length) parts.push(`on the floor: ${m.agents.join(', ')}`);
  if (facts.length) parts.push(facts.join(', '));
  if (b?.can) parts.push(`can: ${b.can}`);
  if (b?.bestFor) parts.push(`best for: ${b.bestFor}`);
  const tr = m.traits === undefined ? modelTraits(m.model) : m.traits;
  if (tr?.strong) parts.push(`strong at: ${tr.strong}`);
  if (tr?.weak) parts.push(`weak at: ${tr.weak}`);
  if (m.record) parts.push(m.record);
  if (m.cost) parts.push(m.cost);
  return parts.join(' | ');
}

/** The whole file. Floor models first, strongest first; then what is installed but unused. */
export function renderModelGuide(models: GuideModel[]): string {
  const key = (m: GuideModel) => `${m.provider}|${m.model ?? ''}`;
  const seen = new Map<string, GuideModel>();
  for (const m of models) {
    const k = key(m);
    const had = seen.get(k);
    if (had) { had.agents = [...new Set([...had.agents, ...m.agents])]; had.profile = had.profile ?? m.profile; had.pref = had.pref || m.pref; had.record = had.record ?? m.record; had.cost = had.cost ?? m.cost; if (had.traits === undefined) had.traits = m.traits; }
    else seen.set(k, { ...m, agents: [...m.agents] });
  }
  const all = [...seen.values()];
  const rank = (m: GuideModel) => guideLevel(m.model, m.profile).level ?? 0;
  // The owner's liking breaks a tie between models of one level; it never moves one above a stronger one.
  const byLevel = (a: GuideModel, b: GuideModel) => rank(b) - rank(a) || clampModelPref(b.pref) - clampModelPref(a.pref) || key(a).localeCompare(key(b));
  const floor = all.filter((m) => m.agents.length).sort(byLevel);
  const idle = all.filter((m) => !m.agents.length).sort(byLevel);
  return [
    '# Models',
    '',
    'Written by the app; do not edit. Levels: L4 strongest and dearest, L1 light; "est." is estimated from the',
    'model\'s price, reasoning and context on models.dev (no written note yet); L? nobody can say yet.',
    'Use it to match a job to a model: hard, long or risky work to L4/L3, reading, searching, bulk and first',
    'drafts to L2/L1 or free. Try an L? or "est." model on low risk work first.',
    '"pref +N" / "pref -N" is the owner\'s liking (-3..+3): between two models that fit and are alike, take more +;',
    'a minus model only when nothing else fits. It never outranks level or plan left.',
    '"strong at" / "weak at" are short notes per model family (the owner can override them in model-notes.json',
    'in the hive: {"<model id or word in it>": {"strong": "...", "weak": "..."}}). "record:" is what this floor',
    'saw in the last 30 days: cards done, share passing their first review (rounds per card), stuck sessions',
    'and limit hits. Weigh the record above the notes once it has a few cards; a short record is a hint only.',
    '"by kind:" splits the record by the card\'s kind (frontend, backend, tests, review, docs, research, other;',
    'from the card\'s "kind", else its labels or title), kinds with 3 or more cards: "frontend 5 done 4/5" is 5',
    'cards done, a/b = passed first review / reviewed. The roster row shows only the top 2 kinds. For a card, among',
    'models that fit its level, prefer the best first-review pass rate on its kind (more done cards breaks ties).',
    '"cost:" is this floor\'s own last 30 days: dollars per turn, turns per finished card as writer and as reviewer',
    '("no estimate yet": too little on file). For a plan\'s agents, cards, turns and cost run',
    '`md-estimate <writer>:<cards>/<reviewer> ...` (writers + reviewers; without reviewers, writers only).',
    '',
    '## On the floor',
    ...(floor.length ? floor.map(guideLine) : ['- (none)']),
    '',
    '## Installed here, no agent on it yet (start a temp on one with "provider" and "model")',
    ...(idle.length ? idle.map(guideLine) : ['- (none)']),
    '',
  ].join('\n');
}
