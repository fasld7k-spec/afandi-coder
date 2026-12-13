import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/store/store';
import { inferAgentProvider, modelWord, providerPreset } from '@/store/config';
import type { AgentProvider } from '@shared/agentProvider';
import type { ModelProfile } from '@shared/modelProfile';
import { guideLevel } from '@shared/modelGuide';
import {
  MODEL_PREF_MAX, MODEL_PREF_MIN, modelPrefKey, modelPrefOf, sanitizeModelPreference, withModelPreference,
  type ModelPreferenceMap
} from '@shared/modelPreference';

/*
 * FLEET + / − (plan 2026-12-09, Phase 6): the owner's liking per model, −3..+3
 * (shared/modelPreference.ts). One row per distinct model on the floor at the
 * top of the Employees tab; the table shows the same value as a small badge by
 * each agent's model. God reads it as a tie-breaker between alike models only.
 */

/** The saved likings, with an optimistic + / − that main confirms (or the saved map comes back). */
export function useModelPreference(): { prefs: ModelPreferenceMap; bump: (provider: string, model: string, delta: number) => void } {
  const [prefs, setPrefs] = useState<ModelPreferenceMap>({});
  useEffect(() => {
    let alive = true;
    window.cth.getConfig().then((c) => { if (alive) setPrefs(sanitizeModelPreference(c.modelPreference) ?? {}); }).catch(() => { /* noop */ });
    return () => { alive = false; };
  }, []);
  const bump = (provider: string, model: string, delta: number) => {
    setPrefs((cur) => withModelPreference(cur, provider, model, delta));
    const call = typeof window.cth?.setModelPreference === 'function' ? window.cth.setModelPreference : null;
    if (!call) return;
    void call(provider, model, delta)
      .then((saved) => setPrefs(sanitizeModelPreference(saved.modelPreference) ?? {}))
      .catch(() => {
        void window.cth.getConfig().then((c) => setPrefs(sanitizeModelPreference(c.modelPreference) ?? {})).catch(() => { /* noop */ });
      });
  };
  return { prefs, bump };
}

/** `+2`, `−1` (a real minus sign), `0`. */
export function prefWord(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0';
}

/** The small "+N" by an agent's model in the table; nothing at 0. */
export function ModelPrefBadge({ value }: { value: number }) {
  const { t } = useTranslation();
  if (!value) return null;
  return (
    <span
      data-model-pref={value}
      title={t('fleet.modelPref.badgeTitle', { value: prefWord(value) })}
      style={{
        marginInlineStart: 4, paddingInline: 4, fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-caption)',
        lineHeight: 'var(--mc-lh-caption)', fontWeight: 600,
        color: value > 0 ? 'var(--cth-ink-900)' : 'var(--mc-warn-ink, var(--cth-coral))',
        background: value > 0 ? 'var(--cth-mint-light, var(--cth-cream-200))' : 'var(--cth-coral-light, var(--cth-cream-200))'
      }}
    ><bdi>{prefWord(value)}</bdi></span>
  );
}

interface FloorModel { key: string; provider: AgentProvider; model: string; agents: string[] }

/** Each distinct model the floor runs (engine defaults with no model named have no liking). */
function floorModels(agents: readonly Agent[]): FloorModel[] {
  const out = new Map<string, FloorModel>();
  for (const a of agents) {
    if (!a.model) continue;
    const provider = inferAgentProvider(a.command, a.provider);
    const key = modelPrefKey(provider, a.model);
    if (!key) continue;
    const had = out.get(key);
    if (had) had.agents.push(a.name);
    else out.set(key, { key, provider, model: a.model, agents: [a.name] });
  }
  return [...out.values()];
}

/** models.dev profiles for the strip's levels, asked once per model. */
const profileCache = new Map<string, Promise<ModelProfile | null>>();
function useProfiles(models: readonly FloorModel[]): Record<string, ModelProfile | null> {
  const [profiles, setProfiles] = useState<Record<string, ModelProfile | null>>({});
  const keys = models.map((m) => m.key).join('\n');
  useEffect(() => {
    let alive = true;
    const call = typeof window.cth?.modelProfile === 'function' ? window.cth.modelProfile : null;
    if (!call) return;
    void Promise.all(models.map(async (m) => {
      let ask = profileCache.get(m.key);
      if (!ask) { ask = call(m.provider, m.model).catch(() => null); profileCache.set(m.key, ask); }
      return [m.key, await ask] as const;
    })).then((pairs) => { if (alive) setProfiles(Object.fromEntries(pairs)); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);
  return profiles;
}

const btn: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22,
  border: 'none', cursor: 'pointer', background: 'var(--cth-cream-200)', color: 'var(--mc-text-1)',
  boxShadow: 'inset 0 0 0 1px var(--mc-divider)', fontFamily: 'var(--mc-font-mono)', fontWeight: 700
};
const meta: CSSProperties = { fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-2)' };

/** The "Models" strip at the top of the Employees tab. */
export function ModelPrefStrip({ agents, prefs, bump }: {
  agents: readonly Agent[];
  prefs: ModelPreferenceMap;
  bump: (provider: string, model: string, delta: number) => void;
}) {
  const { t } = useTranslation();
  const models = useMemo(() => floorModels(agents), [agents]);
  const profiles = useProfiles(models);
  if (models.length === 0) return null;
  return (
    <section
      data-model-pref-strip
      aria-label={t('fleet.modelPref.title')}
      style={{ paddingBlock: 6, paddingInline: 12, borderBottom: '1px solid var(--mc-divider)', display: 'flex', flexDirection: 'column', gap: 4 }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontFamily: 'var(--mc-font-ui)', fontSize: 'var(--mc-fs-caption)', fontWeight: 600, color: 'var(--mc-text-3)' }}>{t('fleet.modelPref.title')}</span>
        <span style={{ ...meta, color: 'var(--mc-text-3)' }}>{t('fleet.modelPref.hint')}</span>
      </div>
      {models.map((m) => {
        const value = modelPrefOf(prefs, m.provider, m.model);
        const lv = guideLevel(m.model, profiles[m.key] ?? null);
        const level = lv.level === null ? 'L?' : `L${lv.level}${lv.estimated ? ` ${t('fleet.modelPref.estimated')}` : ''}`;
        const name = `${providerPreset(m.provider).label} · ${modelWord(m.provider, m.model) ?? m.model}`;
        const filled = Math.abs(value);
        return (
          <div key={m.key} data-model-pref-row={m.key} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 26, fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-1)' }}>
            <span title={m.agents.join(', ')} style={{ minWidth: 0, flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><bdi>{name}</bdi></span>
            <span style={{ ...meta, width: 64, flexShrink: 0 }}><bdi>{level}</bdi></span>
            <span role="group" aria-label={t('fleet.modelPref.groupAria', { model: name })} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                style={{ ...btn, opacity: value <= MODEL_PREF_MIN ? 0.4 : 1 }}
                disabled={value <= MODEL_PREF_MIN}
                aria-label={t('fleet.modelPref.less', { model: name })}
                title={t('fleet.modelPref.less', { model: name })}
                onClick={() => bump(m.provider, m.model, -1)}
              >−</button>
              <span aria-hidden style={{ letterSpacing: 2, color: value > 0 ? 'var(--mc-status-working, var(--cth-ink-900))' : value < 0 ? 'var(--cth-coral)' : 'var(--cth-ink-300)' }}>
                {'●'.repeat(filled) + '○'.repeat(MODEL_PREF_MAX - filled)}
              </span>
              <button
                type="button"
                style={{ ...btn, opacity: value >= MODEL_PREF_MAX ? 0.4 : 1 }}
                disabled={value >= MODEL_PREF_MAX}
                aria-label={t('fleet.modelPref.more', { model: name })}
                title={t('fleet.modelPref.more', { model: name })}
                onClick={() => bump(m.provider, m.model, 1)}
              >+</button>
              <span data-model-pref-value={value} aria-live="polite" style={{ ...meta, width: 24, textAlign: 'end', fontWeight: 600, color: 'var(--mc-text-1)' }}><bdi>{prefWord(value)}</bdi></span>
            </span>
          </div>
        );
      })}
    </section>
  );
}

/** − value + right by an employee's name (owner, 2026-12-09: "next to the name, not a block on top",
 *  and "the + belongs to the employee"): kept under `agent|<id>` (shared/modelPreference.ts). */
export function ModelPrefInline({ provider, model, label, value, bump }: {
  provider: string;
  model: string | undefined;
  /** What the buttons name (the employee). */
  label?: string;
  value: number;
  bump: (provider: string, model: string, delta: number) => void;
}) {
  const { t } = useTranslation();
  if (!model || !modelPrefKey(provider, model)) return null;
  const who = label ?? model;
  const small: CSSProperties = { ...btn, width: 16, height: 16, fontSize: 'var(--mc-fs-caption)', lineHeight: 1, padding: 0 };
  return (
    <span
      role="group"
      data-model-pref-inline={value}
      aria-label={t('fleet.modelPref.groupAria', { model: who })}
      onClick={(e) => e.stopPropagation()}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}
    >
      <button
        type="button"
        style={{ ...small, opacity: value <= MODEL_PREF_MIN ? 0.4 : 1 }}
        disabled={value <= MODEL_PREF_MIN}
        aria-label={t('fleet.modelPref.less', { model: who })}
        title={t('fleet.modelPref.less', { model: who })}
        onClick={() => bump(provider, model, -1)}
      >−</button>
      <span
        data-model-pref-value={value}
        aria-live="polite"
        title={t('fleet.modelPref.badgeTitle', { value: prefWord(value) })}
        style={{
          ...meta, minWidth: 18, textAlign: 'center', fontWeight: 600,
          color: value > 0 ? 'var(--cth-ink-900)' : value < 0 ? 'var(--cth-coral)' : 'var(--mc-text-3)'
        }}
      ><bdi>{prefWord(value)}</bdi></span>
      <button
        type="button"
        style={{ ...small, opacity: value >= MODEL_PREF_MAX ? 0.4 : 1 }}
        disabled={value >= MODEL_PREF_MAX}
        aria-label={t('fleet.modelPref.more', { model: who })}
        title={t('fleet.modelPref.more', { model: who })}
        onClick={() => bump(provider, model, 1)}
      >+</button>
    </span>
  );
}
