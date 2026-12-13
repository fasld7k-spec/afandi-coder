/**
 * MODEL FACTS: what an agent's model can do in general, under its panel's header.
 * One line of chips (memory, reasoning, what it sees, price); a click opens every
 * figure. All figures come from models.dev through main (shared/modelProfile.ts);
 * a model it does not list says so instead of showing anything made up.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EngineMark } from './EngineMark';
import { modelWord } from '@/store/config';
import type { AgentProvider } from '@shared/agentProvider';
import { memoryWord, monthText, priceText, tokensShort, type ModelProfile } from '@shared/modelProfile';
import { modelBlurb, type ModelBlurb } from '@shared/modelBlurb';

/** One answer per provider+model for the app's life: the figures do not change while it runs. */
const cache = new Map<string, Promise<ModelProfile | null>>();

function useModelProfile(provider: AgentProvider | undefined, model: string | undefined): { profile: ModelProfile | null; loading: boolean } {
  const key = `${provider ?? 'claude'}|${model ?? ''}`;
  const [state, setState] = useState<{ key: string; profile: ModelProfile | null; loading: boolean }>({ key, profile: null, loading: !!model });
  useEffect(() => {
    if (!model) { setState({ key, profile: null, loading: false }); return; }
    let live = true;
    let ask = cache.get(key);
    if (!ask) {
      // A bridge without the call (a test's stand in, an older preload) has no profile to give, not an error.
      const call = typeof window.cth?.modelProfile === 'function' ? window.cth.modelProfile : null;
      ask = call ? call(provider, model).catch(() => null) : Promise.resolve(null);
      cache.set(key, ask);
      // A failed read (offline on first run) may be tried again next time the panel opens.
      void ask.then((p) => { if (!p) setTimeout(() => cache.delete(key), 60_000); });
    }
    setState({ key, profile: null, loading: true });
    void ask.then((profile) => { if (live) setState({ key, profile, loading: false }); });
    return () => { live = false; };
  }, [key, provider, model]);
  return state.key === key ? state : { profile: null, loading: !!model };
}

const chip: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
  padding: '1px 6px', fontSize: 11, lineHeight: '16px', whiteSpace: 'nowrap',
  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)', color: 'var(--cth-ink-700)'
};

export function ModelFacts({ provider, model }: { provider?: AgentProvider; model?: string }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const { profile, loading } = useModelProfile(provider, model);
  const blurb = model ? modelBlurb(model, i18n.language, profile?.description) : null;
  const label = modelWord(provider, model) ?? profile?.name ?? model ?? '';

  const inputName = (k: string) => t(`modelFacts.inputNames.${k}`);
  const sees = profile ? profile.inputs.filter((k) => k !== 'text') : [];
  const price = profile ? priceText(profile.cost) : null;
  const priceWord = price === 'Free' ? t('modelFacts.free') : price;

  let line: React.ReactNode;
  if (!model) line = <span style={{ color: 'var(--cth-ink-500)' }}>{t('modelFacts.none')}</span>;
  else if (loading) line = <span style={{ color: 'var(--cth-ink-500)' }}>{t('modelFacts.loading')}</span>;
  else if (!profile) line = <span style={{ color: 'var(--cth-ink-500)' }}>{t('modelFacts.unknown', { model: label })}</span>;
  else {
    line = (
      <>
        {profile.context !== null && <span style={chip} data-fact="memory">{t('modelFacts.chipMemory', { tokens: tokensShort(profile.context) })}</span>}
        {profile.reasoning && <span style={chip} data-fact="reasoning">{t('modelFacts.chipReasoning')}</span>}
        {sees.length > 0 && <span style={chip} data-fact="sees">{t('modelFacts.chipSees', { what: sees.map(inputName).join(', ') })}</span>}
        {priceWord && <span style={{ ...chip, ...(price === 'Free' ? { background: 'var(--cth-mint-light, var(--cth-paper-100))' } : {}) }} data-fact="price">{price === 'Free' ? priceWord : `$${profile.cost?.input} / $${profile.cost?.output}`}</span>}
      </>
    );
  }

  const row = (name: string, value: React.ReactNode) => (
    <div style={{ display: 'contents' }}>
      <span style={{ color: 'var(--cth-ink-500)' }}>{name}</span>
      <span style={{ color: 'var(--cth-ink-900)', fontWeight: 500 }}>{value}</span>
    </div>
  );
  const yesNo = (b: boolean) => (b ? t('modelFacts.yes') : t('modelFacts.no'));

  return (
    <div data-model-facts style={{ borderBottom: '1px solid var(--cth-ink-100)', background: 'var(--cth-cream-50, var(--cth-paper-100))', flexShrink: 0 }}>
      <button
        type="button"
        onClick={() => profile && setOpen(!open)}
        aria-expanded={profile ? open : undefined}
        title={profile ? (open ? t('modelFacts.less') : t('modelFacts.more')) : undefined}
        style={{
          display: 'flex', alignItems: 'center', gap: 6, width: '100%', minWidth: 0,
          padding: '5px 8px', border: 0, background: 'transparent', textAlign: 'start',
          cursor: profile ? 'pointer' : 'default', font: 'inherit', color: 'inherit'
        }}
      >
        <EngineMark provider={provider} size={14} />
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--cth-ink-900)', whiteSpace: 'nowrap', flexShrink: 0 }}>{label}</span>
        <span style={{ display: 'flex', gap: 4, minWidth: 0, overflow: 'hidden', fontSize: 11.5, alignItems: 'center' }}>{line}</span>
        {profile && <span aria-hidden style={{ marginInlineStart: 'auto', color: 'var(--cth-ink-500)', fontSize: 11, flexShrink: 0 }}>{open ? '▴' : '▾'}</span>}
      </button>
      {blurb && <BlurbLines blurb={blurb} />}
      {open && profile && (
        <div style={{ padding: '2px 10px 8px 30px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 14, rowGap: 3, fontSize: 12, lineHeight: '17px' }}>
            {profile.context !== null && row(t('modelFacts.memory'), t('modelFacts.memoryValue', { tokens: tokensShort(profile.context), word: t(`modelFacts.words.${memoryWord(profile.context)}`) }))}
            {profile.output !== null && row(t('modelFacts.output'), t('modelFacts.outputValue', { tokens: tokensShort(profile.output) }))}
            {row(t('modelFacts.reasoning'), yesNo(profile.reasoning))}
            {row(t('modelFacts.tools'), yesNo(profile.tools))}
            {row(t('modelFacts.inputs'), profile.inputs.map(inputName).join(', '))}
            {priceWord && row(t('modelFacts.price'), priceWord)}
            {profile.released && row(t('modelFacts.released'), monthText(profile.released))}
            {profile.knowledge && row(t('modelFacts.knowledge'), monthText(profile.knowledge))}
            {profile.openWeights && row(t('modelFacts.openWeights'), t('modelFacts.yes'))}
          </div>
          <div style={{ marginTop: 6, fontSize: 10.5, color: 'var(--cth-ink-500)' }}>{t('modelFacts.source')}</div>
        </div>
      )}
    </div>
  );
}

/** Level dots and the two lines on what the model is good at (shared/modelBlurb.ts). */
function BlurbLines({ blurb }: { blurb: ModelBlurb }) {
  const { t } = useTranslation();
  const level = blurb.level;
  return (
    <div data-model-blurb style={{ padding: '0 10px 7px 30px', fontSize: 11.5, lineHeight: '16px', color: 'var(--cth-ink-700)' }}>
      {!blurb.fromModelsDev && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
          <span style={{ color: 'var(--cth-ink-500)' }}>{t('modelFacts.level')}</span>
          <span aria-hidden style={{ letterSpacing: 1, color: level ? 'var(--cth-coral, var(--cth-ink-900))' : 'var(--cth-ink-300, var(--cth-ink-500))' }}>
            {level ? '●'.repeat(level) + '○'.repeat(4 - level) : '○○○○'}
          </span>
          <span data-blurb-level={level ?? 'unknown'} style={{ fontWeight: 600, color: 'var(--cth-ink-900)' }}>{t(`modelFacts.levels.${level ?? 'unknown'}`)}</span>
        </div>
      )}
      <div>{blurb.can}</div>
      {blurb.bestFor && (
        <div style={{ marginTop: 2 }}>
          <span style={{ color: 'var(--cth-ink-500)' }}>{t('modelFacts.bestFor')} </span>
          {blurb.bestFor}
        </div>
      )}
    </div>
  );
}
