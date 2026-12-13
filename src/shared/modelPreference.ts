/**
 * THE OWNER'S LIKING FOR EACH MODEL (plan 2026-12-09, Phase 6, "Fleet + / −").
 *
 * `config.modelPreference` maps `provider|model` to a whole number from −3 to +3, set with + / − in
 * the Fleet view. God uses it only to choose between two models that both fit a job and are alike
 * (same level or kind): more + wins; a minus model only when nothing else fits. It never outranks a
 * model's level or the plan an account has left (rule 10, MODELS.md, the roster's `pref` mark).
 *
 * Keys: the provider (unset reads as Claude Code) and the model id, trimmed and lower case, without
 * a trailing bracketed suffix, so `claude-opus-4-8[1m]` and `claude-opus-4-8` share one liking.
 * Zero is never stored. Pure: no fs. test/model-preference.test.cjs.
 */

export const MODEL_PREF_MIN = -3;
export const MODEL_PREF_MAX = 3;

export type ModelPreferenceMap = Record<string, number>;

/** A whole number from −3 to +3; anything else is 0. */
export function clampModelPref(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  const r = Math.round(n);
  return Math.max(MODEL_PREF_MIN, Math.min(MODEL_PREF_MAX, r)) || 0;
}

/** The model id a liking is kept under: `[1m]` and the like are the same model. */
export function modelPrefModelId(model: string): string {
  return model.trim().toLowerCase().replace(/\s*\[[^\]]*\]\s*$/, '').trim();
}

/** `provider|model`, or null for an engine's default (no model named): nothing to like. */
export function modelPrefKey(provider: string | null | undefined, model: string | null | undefined): string | null {
  if (typeof model !== 'string') return null;
  const id = modelPrefModelId(model);
  if (!id) return null;
  const p = (typeof provider === 'string' && provider.trim() ? provider.trim().toLowerCase() : 'claude');
  return `${p}|${id}`;
}

/** The liking for one model, 0 when none is set. */
export function modelPrefOf(map: ModelPreferenceMap | undefined, provider: string | null | undefined, model: string | null | undefined): number {
  const k = modelPrefKey(provider, model);
  return k && map ? clampModelPref(map[k]) : 0;
}

/** A stored map made safe: keys normalised, values clamped, zeros dropped. Not an object: undefined. */
export function sanitizeModelPreference(raw: unknown): ModelPreferenceMap | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: ModelPreferenceMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const bar = k.indexOf('|');
    if (bar <= 0) continue;
    const key = modelPrefKey(k.slice(0, bar), k.slice(bar + 1));
    const n = clampModelPref(v);
    if (key && n) out[key] = n;
  }
  return out;
}

/** The map after one + / − press (`delta`), clamped; a liking back at 0 is removed. */
export function withModelPreference(map: ModelPreferenceMap | undefined, provider: string | null | undefined, model: string | null | undefined, delta: number): ModelPreferenceMap {
  const next: ModelPreferenceMap = { ...(sanitizeModelPreference(map) ?? {}) };
  const k = modelPrefKey(provider, model);
  if (!k) return next;
  const n = clampModelPref((next[k] ?? 0) + clampModelPref(delta));
  if (n) next[k] = n;
  else delete next[k];
  return next;
}

/** `+2`, `-1`, or '' for 0: how god reads it (ASCII minus, so it costs one token). */
export function modelPrefText(n: number): string {
  const v = clampModelPref(n);
  return v > 0 ? `+${v}` : v < 0 ? `-${-v}` : '';
}

/** PER EMPLOYEE (owner, 2026-12-09: "the + belongs to the employee"): the liking can also be kept
 *  under `agent|<id>`, set with + / − beside the employee's name. It wins over the model's own liking. */
export const AGENT_PREF_PROVIDER = 'agent';

/** One employee's liking: its own `agent|<id>` if set, else its model's. */
export function agentPrefOf(map: ModelPreferenceMap | undefined, agentId: string | null | undefined, provider: string | null | undefined, model: string | null | undefined): number {
  const own = agentId ? modelPrefOf(map, AGENT_PREF_PROVIDER, agentId) : 0;
  return own || modelPrefOf(map, provider, model);
}
