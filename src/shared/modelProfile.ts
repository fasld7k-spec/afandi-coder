/**
 * A MODEL'S PROFILE: what an agent's model can do in general, for the quick
 * look in its panel. Every figure comes from models.dev (its public api.json,
 * the same list OpenCode reads); none is written by hand or guessed. A model
 * models.dev does not list has no profile, and the panel says so.
 *
 * Pure: no fs, no electron, no fetch. Main reads the file (main/modelProfiles.ts).
 */
import type { AgentProvider } from './agentProvider';

export type ModelInput = 'text' | 'image' | 'pdf' | 'audio' | 'video';

export interface ModelProfile {
  /** models.dev's provider and model id it was found under. */
  source: { provider: string; model: string };
  name: string;
  /** Tokens the model reads at once (its context window), or null when not listed. */
  context: number | null;
  /** The longest answer it gives, in tokens, or null. */
  output: number | null;
  /** It thinks before answering (a reasoning model). */
  reasoning: boolean;
  /** It can call tools (run commands, edit files through the CLI). */
  tools: boolean;
  /** What it reads besides text. Always holds 'text' first when known. */
  inputs: ModelInput[];
  /** US dollars per million tokens in and out; null when models.dev gives no price. 0 and 0 is free. */
  cost: { input: number; output: number } | null;
  /** When it came out and what it knows up to, as models.dev writes them ("2026-09-22", "2026-06"). */
  released: string | null;
  knowledge: string | null;
  openWeights: boolean;
  /** models.dev's one-line description of the model, or null. */
  description: string | null;
}

/** Where an agent's model is looked up on models.dev: the provider there, and the ids to try in order. */
export function profileLookup(provider: AgentProvider | undefined, model: string | undefined): { provider: string; ids: string[] } | null {
  const m = (model ?? '').trim();
  if (!m) return null;
  switch (provider ?? 'claude') {
    case 'claude': return { provider: 'anthropic', ids: [m] };
    case 'codex': return { provider: 'openai', ids: [m] };
    // Antigravity names an effort level after the model ("gemini-4-hydrogen-high"); models.dev lists the model.
    case 'antigravity': return { provider: 'google', ids: [m, m.replace(/-(low|medium|high|max|minimal)$/i, '')] };
    case 'opencode': {
      // "opencode/big-pickle" → opencode's own list; "openrouter/x/y" → openrouter's "x/y".
      const slash = m.indexOf('/');
      if (slash < 0) return { provider: 'opencode', ids: [m] };
      return { provider: m.slice(0, slash), ids: [m.slice(slash + 1)] };
    }
    default: return null;
  }
}

const INPUT_ORDER: ModelInput[] = ['text', 'image', 'pdf', 'audio', 'video'];

/** One models.dev model entry, cleaned; null when it is not one. */
export function parseModelsDevModel(provider: string, id: string, raw: unknown): ModelProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const limit = (r.limit && typeof r.limit === 'object' ? r.limit : {}) as Record<string, unknown>;
  const cost = (r.cost && typeof r.cost === 'object' ? r.cost : null) as Record<string, unknown> | null;
  const mods = (r.modalities && typeof r.modalities === 'object' ? r.modalities : {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const inputList = Array.isArray(mods.input) ? mods.input.filter((x): x is string => typeof x === 'string') : ['text'];
  const costIn = cost ? num(cost.input) : null;
  const costOut = cost ? num(cost.output) : null;
  return {
    source: { provider, model: id },
    name: str(r.name) ?? id,
    context: num(limit.context),
    output: num(limit.output),
    reasoning: r.reasoning === true,
    tools: r.tool_call === true,
    inputs: INPUT_ORDER.filter((k) => inputList.includes(k)),
    cost: costIn !== null && costOut !== null ? { input: costIn, output: costOut } : null,
    released: str(r.release_date),
    knowledge: str(r.knowledge),
    openWeights: r.open_weights === true,
    description: str(r.description)
  };
}

/** The profile for an agent's model in a models.dev api.json, or null when it is not listed. */
export function findProfile(data: unknown, provider: AgentProvider | undefined, model: string | undefined): ModelProfile | null {
  const look = profileLookup(provider, model);
  if (!look || !data || typeof data !== 'object') return null;
  const p = (data as Record<string, { models?: Record<string, unknown> }>)[look.provider];
  const models = p && typeof p === 'object' ? p.models : undefined;
  if (!models || typeof models !== 'object') return null;
  for (const id of look.ids) {
    const hit = parseModelsDevModel(look.provider, id, models[id]);
    if (hit) return hit;
  }
  return null;
}

/** Tokens as a short figure: 1M, 262K, 4M, 32K. */
export function tokensShort(n: number): string {
  if (n >= 1_000_000) {
    // 1,048,576 is "1M" (a binary million), and so is 1,050,000: a figure within 6% of a whole million reads whole.
    const m = n % 1_048_576 === 0 ? n / 1_048_576 : n / 1_000_000;
    const whole = Math.round(m);
    return `${Math.abs(m - whole) / whole < 0.06 ? whole : m.toFixed(1)}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

/** The price in words: "Free", or "$4 in / $20 out per 1M tokens". */
export function priceText(cost: ModelProfile['cost']): string | null {
  if (!cost) return null;
  if (cost.input === 0 && cost.output === 0) return 'Free';
  const d = (v: number) => `$${v < 1 ? v.toFixed(2).replace(/0$/, '') : Number.isInteger(v) ? v : v.toFixed(2)}`;
  return `${d(cost.input)} in / ${d(cost.output)} out per 1M tokens`;
}

/** How much the model holds at once, in words a person can picture. Thresholds only, from the context figure. */
export function memoryWord(context: number | null): 'huge' | 'very long' | 'long' | 'medium' | 'short' | null {
  if (context === null) return null;
  if (context >= 2_000_000) return 'huge';
  if (context >= 1_000_000) return 'very long';
  if (context >= 200_000) return 'long';
  if (context >= 64_000) return 'medium';
  return 'short';
}

/** A month from models.dev's date ("2026-09-22" or "2026-06") as "Sep 2026"; the text itself when it is not a date. */
export function monthText(date: string | null): string | null {
  if (!date) return null;
  const m = /^(\d{4})-(\d{2})/.exec(date);
  if (!m) return date;
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1];
  return month ? `${month} ${m[1]}` : date;
}
