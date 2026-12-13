import { useTranslation } from 'react-i18next';
import { useFmtNum } from '@/design/digits';
import type { EstimateScope, PlanSummary } from '@shared/modelEstimate';
import { estimateWords } from './fullBuildEstimate';

/** The words of what a total covers (shared/modelEstimate.ts scopeText says the same to the manager). */
const SCOPE_KEY: Record<EstimateScope, string> = {
  both: 'fullBuild.estimateScopeBoth',
  some: 'fullBuild.estimateScopeSome',
  writers: 'fullBuild.estimateScopeWriters'
};

/**
 * The app's estimate of a plan's "staff" line (G4), numbers from the app, never from a model: what it covers
 * (writers + reviewers, writers + some reviewers, or writers only), agents, cards, turns, dollars and range;
 * then what has no estimate and what does not read. The Full Build bar shows it beside Build it, the opinion
 * meeting's recommendation bubble under the recommendation (views/chat/RecommendationBubble.tsx).
 */
export function EstimateLine({ e }: { e: PlanSummary }) {
  const { t, i18n } = useTranslation();
  const fmt = useFmtNum();
  const w = estimateWords(e, i18n.language);
  const scope = t(SCOPE_KEY[e.scope] ?? SCOPE_KEY.writers);
  return (
    <span data-estimate={e.ready ? 'yes' : 'none'} title={t('fullBuild.estimateHint')}>
      {e.ready
        ? t('fullBuild.estimate', { scope, agents: fmt(w.agents), cards: fmt(w.cards), turns: fmt(w.turns), usd: fmt(w.usd), low: fmt(w.low), high: fmt(w.high) })
        : t('fullBuild.noEstimate')}
      {e.ready && e.missing.length > 0 && <> · <bdi dir="auto">{t('fullBuild.estimateMissing', { names: w.missing })}</bdi></>}
      {e.unreadable.length > 0 && <> · <bdi dir="auto">{t('fullBuild.estimateUnreadable', { terms: w.unreadable })}</bdi></>}
    </span>
  );
}
