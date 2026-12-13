/**
 * STRONG AT / WEAK AT, per model family (owner, 2026-12-09: the manager should understand each model's
 * strengths and weaknesses). Short, honest and general: what the family is known for in agent work,
 * not a benchmark. Written into MODELS.md beside each model (shared/modelGuide.ts).
 *
 * Overridable: `<hive>/model-notes.json` (main/modelGuide.ts reads it) maps a model id, or a word the
 * id contains, to {"strong": "...", "weak": "..."}; the longest matching key wins, and a field left
 * out keeps the written one. Pure: no fs. test/model-record.test.cjs.
 */

export interface ModelTraits { strong: string; weak: string }
export type ModelNotesOverrides = Record<string, Partial<ModelTraits>>;

/** First match wins, so the narrower families come first. */
const FAMILIES: Array<{ re: RegExp; traits: ModelTraits }> = [
  {
    re: /opus|fable/i,
    traits: {
      strong: 'long careful code, architecture and design, hard debugging, review of risky work',
      weak: 'dearest and slower; wasted on bulk or simple jobs'
    }
  },
  {
    re: /sonnet/i,
    traits: {
      strong: 'everyday coding and multi-file changes, good balance of speed and care',
      weak: 'less depth than Opus on the hardest design and debugging'
    }
  },
  {
    re: /haiku/i,
    traits: {
      strong: 'fast and cheap: search, summaries, small edits, simple checks',
      weak: 'shallow on multi-step or multi-file work; misses subtle bugs'
    }
  },
  {
    re: /codex/i,
    traits: {
      strong: 'strong coder: precise edits, tests, refactors to a clear spec',
      weak: 'literal (does what is written, not what is meant); sandboxed to its folders'
    }
  },
  {
    re: /^(gpt|o\d)|openai\//i,
    traits: {
      strong: 'strong coding and reasoning, careful analysis',
      weak: 'can be literal; needs a precise contract; sandboxed under Codex'
    }
  },
  {
    re: /gemini.*flash|flash.*gemini/i,
    traits: {
      strong: 'fast and cheap with a huge context: reading big code or docs, triage',
      weak: 'weaker on careful multi-file changes; check its edits'
    }
  },
  {
    re: /gemini/i,
    traits: {
      strong: 'huge context: research, reading whole codebases and long docs, images',
      weak: 'can wander off scope and spend many tokens; check its edits'
    }
  },
  {
    re: /grok/i,
    traits: {
      strong: 'fast coding and quick answers',
      weak: 'less proven on long careful changes; review its work'
    }
  },
  {
    re: /deepseek|kimi|qwen|glm|minimax|mistral|devstral|llama|(^|[-:/])free\b|:free$/i,
    traits: {
      strong: 'cheap bulk work: reading, searching, first drafts, simple fixes',
      weak: 'weaker at long multi-file changes and subtle bugs; verify its output'
    }
  }
];

/** The written traits for a model, or null when its family has none. */
export function familyTraits(model: string | null | undefined): ModelTraits | null {
  if (!model) return null;
  const id = model.trim();
  for (const f of FAMILIES) if (f.re.test(id)) return { ...f.traits };
  return null;
}

/** Keep only well formed override rows: string keys, short string fields. */
export function sanitizeModelNotes(raw: unknown): ModelNotesOverrides {
  const out: ModelNotesOverrides = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim().toLowerCase();
    if (!key || key === '__proto__' || !v || typeof v !== 'object') continue;
    const row: Partial<ModelTraits> = {};
    for (const f of ['strong', 'weak'] as const) {
      const t = (v as Record<string, unknown>)[f];
      if (typeof t === 'string' && t.trim()) row[f] = t.replace(/\s+/g, ' ').trim().slice(0, 200);
    }
    if (row.strong || row.weak) out[key] = row;
  }
  return out;
}

/** The traits MODELS.md shows: the written family's, with the owner's override on top. */
export function modelTraits(model: string | null | undefined, overrides?: ModelNotesOverrides): ModelTraits | null {
  const base = familyTraits(model);
  if (!model || !overrides) return base;
  const id = model.trim().toLowerCase();
  const key = Object.keys(overrides).filter((k) => id === k || id.includes(k)).sort((a, b) => b.length - a.length)[0];
  if (!key) return base;
  const o = overrides[key];
  const strong = o.strong ?? base?.strong ?? '';
  const weak = o.weak ?? base?.weak ?? '';
  return strong || weak ? { strong, weak } : null;
}
