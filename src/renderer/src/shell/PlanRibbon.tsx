import { useMemo, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { workspaceTab } from '@/store/nav';
import { planProgress } from './planModel';
import { useGodPlan } from './godPlanSource';
import './floorChips.css';

/**
 * The plan ribbon (blueprint 2.1 item 5, 3.1): 28px above the order line,
 * Eng. Sayed's current plan as one segment per step, each in its owner's
 * accent (done steps full, the rest faded). A segment opens its owner's
 * workspace; the end link opens Sayed's plan tab. Hidden while there is no plan, and on that Plan tab itself (it
 * shows the same count and would link to itself).
 */
export function PlanRibbon() {
  const { t } = useTranslation();
  const plan = useGodPlan();
  const agents = useStore((s) => s.agents);
  const navigate = useStore((s) => s.navigate);
  const god = agents.find((a) => a.isGod);
  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  // The manager's Plan tab is on show (the same rule AgentWorkspace draws by).
  const onPlanTab = useStore((s) => s.nav.view === 'workspace'
    && workspaceTab(s.nav.sub, !!s.agents.find((a) => a.id === s.nav.agentId)?.isGod) === 'plan');

  if (!plan || plan.steps.length === 0 || onPlanTab) return null;
  const { done, total } = planProgress(plan);
  const godName = god?.name ?? t('mission.plan.manager');

  return (
    <div className="mc-plan-ribbon mc-plan" role="region" aria-label={t('mission.plan.label', { name: godName })}>
      <span className="mc-plan-title">{t('mission.plan.title', { name: godName })}</span>
      {plan.title && <span className="mc-plan-subject" dir="auto" title={plan.title}>{plan.title}</span>}
      <ol className="mc-plan-segs">
        {plan.steps.map((s) => {
          const owner = s.ownerId ? byId.get(s.ownerId) : undefined;
          const style = { ['--fc-plan-seg' as string]: owner ? `var(--cth-${owner.accent})` : 'var(--mc-divider)' } as CSSProperties;
          const label = owner
            ? t('mission.plan.stepOwned', { n: s.n, text: s.text, name: owner.name })
            : t('mission.plan.step', { n: s.n, text: s.text });
          const state = s.done ? t('mission.plan.done') : t('mission.plan.pending');
          return (
            <li key={s.n} className="mc-plan-seg-item">
              <button
                type="button"
                className="mc-plan-seg"
                data-done={s.done ? 'true' : undefined}
                style={style}
                disabled={!owner}
                aria-label={`${label} (${state})`}
                title={label}
                onClick={() => { if (owner) navigate({ view: 'workspace', agentId: owner.id }); }}
              />
            </li>
          );
        })}
      </ol>
      <span className="mc-plan-count" aria-label={t('mission.plan.progress', { done, total })}>
        <bdi>{done}</bdi> / <bdi>{total}</bdi>
      </span>
      {god && (
        <button
          type="button"
          className="mc-plan-open"
          onClick={() => navigate({ view: 'workspace', agentId: god.id, sub: 'plan' })}
        >
          {t('inbox.openPlan')}
        </button>
      )}
    </div>
  );
}
