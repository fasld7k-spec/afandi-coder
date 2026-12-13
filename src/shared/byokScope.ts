/**
 * WHICH SAVED AI PROVIDER KEYS A NON-CLAUDE ENGINE GETS AT START (OpenCode,
 * Crush, pi, qwen). Least privilege: the key of the model's own provider only.
 *
 *   - `anthropic/claude-…`, `openai/…`, `google/…` (or `gemini/…`), `groq/…`,
 *     `openrouter/…`: that provider's key, and no other.
 *   - A model with no provider prefix (the engine's default, qwen's own slugs,
 *     an empty `--model`): every saved key, as before, because the app cannot
 *     tell which one the engine will use.
 *   - A model whose prefix names a provider the app keeps no key for
 *     (`opencode/…` is OpenCode's own Zen, `nvidia-build/…`, `local/…`): none.
 *     Until 11 Dec 2026 these fell back to every key, so an Anthropic API key
 *     saved for Claude agents reached every OpenCode agent on a free model.
 *
 * Pure; spawnAgent.ts reads the keys and sets the env vars.
 */

/** A model prefix and the backend (BACKEND_KEY_ENV in main/index.ts) whose key it uses. */
export const PREFIX_BACKEND: Readonly<Record<string, string>> = Object.freeze({
  anthropic: 'anthropic', openai: 'openai', google: 'google', gemini: 'google', groq: 'groq', openrouter: 'openrouter'
});

/** The backends whose saved key goes to an engine started with `--model <modelSlug>`. */
export function byokBackendsFor(modelSlug: string, backends: readonly string[]): string[] {
  const slug = (modelSlug ?? '').trim();
  const slash = slug.indexOf('/');
  if (slash <= 0) return [...backends];
  const scoped = PREFIX_BACKEND[slug.slice(0, slash).toLowerCase()];
  return scoped && backends.includes(scoped) ? [scoped] : [];
}
