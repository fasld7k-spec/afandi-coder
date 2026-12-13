import { Fragment, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentStatusBadge } from '@/components/AgentStatusBadge';
import { PixelButton } from '@/components/PixelButton';
import { SpritePortrait } from '@/components/SpritePortrait';
import { AccountDot, AccountLegend } from '@/components/AccountChip';
import { swatchForAgent, useAccountsVersion } from '@/store/accountColors';
import { Icon } from '@/components/Icon';
import { restartAgent } from '@/components/restartAgent';
import { showToast } from '@/components/toast';
import { useFleetTelemetry } from '@/hooks/useTelemetry';
import { useStore, type Agent } from '@/store/store';
import { useTaskLedger } from '@/store/taskLedger';
import {
  decodeProviderModel, encodeProviderModel, inferAgentProvider, modelProvidersForAgent, modelsForProvider, modelWord, providerPreset
} from '@/store/config';
import { useAllRailProjects, useRailProjects, projectColorVar } from '@/shell/ProjectRail';
import {
  AGENT_ACTIONS, type AgentAction, type AgentActionId, type AgentActionState, type AgentRestartOptions,
  actionIcon, actionLabelKey, actionState, actionsIn, agentAction, hasAgentRestart, provideAgentRestart, subscribeAgentRestart
} from '@/shell/agentActions';
import { prefillOrder } from '@/inbox/useInbox';
import i18n from '@/i18n';
import { agentCwdLookup, projectOfCard, type CardProject } from '../projectOfCard';
import { Select } from '../parts/panelBits';
import { TokenLimitEditor, useAgentTokenCaps } from './CrewCards';
import { ModelPrefInline, useModelPreference } from './ModelPrefStrip';
import { AGENT_PREF_PROVIDER, agentPrefOf } from '@shared/modelPreference';
import { hasLiveSecretary } from '@/views/chat/meetingViewModel';
import {
  type AgentLoad, type ProjectOf, type Selection,
  commonActions, contextPct, costToday, fleetLoads, fmtUsd, nextSelection,
  projectsOfAgent, sparkPoints
} from './fleetModel';

/*
 * THE FLEET VIEW'S EMPLOYEES TABLE (blueprint 3.7): the roster as dense rows,
 * over the same telemetry, token caps and actions registry the rest of the app
 * uses. The pure parts (load split, contention, selection) are fleetModel.ts.
 */

/* ---- the Fleet view's dense table (blueprint 3.7) ------------------------- */

/** The bulk actions offered for a selection, when every selected agent can take them. */
const BULK_ACTIONS: readonly AgentActionId[] = ['stopTools', 'hold', 'halt', 'restart', 'archive'];

/** The registry's Restart while the fleet is on screen: the same steps as the
 *  Command Center's Restart & Continue (components/restartAgent), a failure told
 *  in a toast, as the workspace's own port does. */
async function restartFromFleet(agentId: string, opts: AgentRestartOptions): Promise<void> {
  const agent = useStore.getState().agents.find((a) => a.id === agentId);
  if (!agent) return;
  try {
    await restartAgent(agent, opts.model, { resume: opts.resume, provider: opts.provider, resumeOptional: opts.resumeOptional });
  } catch (error) {
    showToast(String(i18n.t('agentActions.restartFailed', {
      name: agent.name,
      error: error instanceof Error ? error.message : String(error)
    })), { tone: 'bad', wrap: true });
  }
}

/** Which project a card is on: the same rule as the board and the projects
 *  view (../projectOfCard). Undefined there is null here: the General share. */
function makeProjectOf(projects: readonly CardProject[], cwdOf: (agentId: string) => string | undefined): ProjectOf {
  return (task) => projectOfCard(task, projects, cwdOf) ?? null;
}

const cellStyle: CSSProperties = {
  paddingBlock: 4, paddingInline: 8, textAlign: 'start', verticalAlign: 'middle',
  borderBottom: '1px solid var(--mc-divider)', whiteSpace: 'nowrap'
};
const headStyle: CSSProperties = {
  ...cellStyle,
  position: 'sticky', top: 0, zIndex: 1, background: 'var(--mc-bg-stage)',
  fontFamily: 'var(--mc-font-ui)', fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)',
  fontWeight: 600, color: 'var(--mc-text-3)'
};
const metaStyle: CSSProperties = { fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', color: 'var(--mc-text-2)' };
const smallButton: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
  minWidth: 24, height: 24, paddingInline: 4, border: 'none', cursor: 'pointer',
  background: 'transparent', color: 'var(--mc-text-2)', borderRadius: 'var(--mc-radius-1)'
};

/** A tiny line of the agent's recent token use, as inline SVG. */
function SparkSvg({ series, label }: { series: readonly number[]; label: string }) {
  const W = 56, H = 14;
  const points = sparkPoints(series, W, H);
  if (!points) return <span aria-hidden="true" style={{ ...metaStyle, color: 'var(--mc-text-3)' }}>—</span>;
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} style={{ display: 'block' }}>
      <polyline points={points} fill="none" stroke="var(--mc-status-working)" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

/** The share of an agent's time each project took, as one thin bar. */
function LoadBar({ load, projectName, projectColor }: {
  load: AgentLoad;
  projectName: (id: string | null) => string;
  projectColor: (id: string | null) => string;
}) {
  const { t } = useTranslation();
  if (load.totalMs <= 0 || load.slices.length === 0) return null;
  const words = load.slices.map((s) => t('fleet.load.slice', { project: projectName(s.projectId), pct: Math.round(s.share * 100) })).join(' · ');
  return (
    <div
      role="img"
      aria-label={t('fleet.load.aria', { split: words })}
      title={words}
      style={{ display: 'flex', width: 96, height: 6, background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--mc-divider)', overflow: 'hidden', flexShrink: 0 }}
    >
      {load.slices.map((s) => {
        return (
          <span
            key={s.projectId ?? '-'}
            style={{ width: `${s.share * 100}%`, height: '100%', background: projectColor(s.projectId) }}
          />
        );
      })}
    </div>
  );
}

/**
 * EMPLOYEES: the whole roster as one dense table (blueprint 3.7). Per agent:
 * who and their state, their projects with the split of their time and a
 * contention badge, engine and model (a pick goes through the actions
 * registry's Restart, which confirms a model change), context %, token cap,
 * today's cost, a sparkline of recent use, and the registry's actions.
 * Click a row's box to select it, Shift+click to select a range; the bar over
 * the table runs the actions every selected agent can take.
 */
export function EmployeesTable() {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const select = useStore((s) => s.select);
  const navigate = useStore((s) => s.navigate);
  const { samples, spark, breakers } = useFleetTelemetry();
  const { caps, setCap } = useAgentTokenCaps();
  const { prefs, bump } = useModelPreference();
  /** The active projects, for the team chips; every project (archived ones
   *  too) for finding a card's project and a name. */
  const projects = useRailProjects();
  const allProjects = useAllRailProjects();
  const restorable = useStore((s) => s.restorableAgents);
  const { tasks } = useTaskLedger();
  // Re-render when config's provider accounts change (each row's account chip).
  useAccountsVersion();

  // "Today" and open cards' elapsed time move on; a minute is fine enough.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  // The registry's Restart needs an owner; while the fleet shows, it is this table.
  const [canRestart, setCanRestart] = useState(hasAgentRestart());
  useEffect(() => subscribeAgentRestart(() => setCanRestart(hasAgentRestart())), []);
  useEffect(() => provideAgentRestart(restartFromFleet), []);

  // Each live agent's control snapshot (are its tools paused?), asked on open
  // and again after a Pause/Resume from here.
  const [paused, setPaused] = useState<Record<string, boolean>>({});
  const [snapTick, setSnapTick] = useState(0);
  const liveKey = agents.filter((a) => a.ptyId).map((a) => a.id).join('\n');
  useEffect(() => {
    let alive = true;
    const ids = liveKey ? liveKey.split('\n') : [];
    void Promise.all(ids.map(async (id) => {
      const snap = await window.cth.controlSnapshot(id).catch(() => null);
      return [id, !!snap?.paused] as const;
    })).then((pairs) => { if (alive) setPaused(Object.fromEntries(pairs)); });
    return () => { alive = false; };
  }, [liveKey, snapTick]);

  const canSpeak = typeof window.cth?.hiveVoiceClip === 'function';
  const canCopy = typeof window.cth?.copyToClipboard === 'function';
  const stateOf = (a: Agent): AgentActionState => actionState({ paused: !!paused[a.id], canRestart, canSpeak, canCopy });

  const cwdOf = useMemo(() => agentCwdLookup(agents, restorable), [agents, restorable]);
  const projectOf = useMemo(() => makeProjectOf(allProjects, cwdOf), [allProjects, cwdOf]);
  const order = useMemo(() => agents.map((a) => a.id), [agents]);
  const loads = useMemo(() => fleetLoads(order, tasks ?? [], projectOf, now), [order, tasks, projectOf, now]);
  const projectName = (id: string | null) => (id === null ? t('mission.rail.general') : allProjects.find((p) => p.id === id)?.name ?? id);
  /** The project's own colour (as on the projects view and the rail); grey for General. */
  const projectColor = (id: string | null) => {
    const i = id === null ? -1 : allProjects.findIndex((p) => p.id === id);
    return i >= 0 ? projectColorVar(allProjects[i], i) : 'var(--cth-ink-300)';
  };

  const [sel, setSel] = useState<Selection>({ selected: [], anchor: null });
  // Agents who left the floor leave the selection.
  const selected = sel.selected.filter((id) => order.includes(id));
  const pick = (id: string, shift: boolean) => setSel((prev) => nextSelection({ ...prev, selected: prev.selected.filter((x) => order.includes(x)) }, id, order, shift));
  const allSelected = order.length > 0 && selected.length === order.length;

  const [openContention, setOpenContention] = useState<string | null>(null);

  const runAction = async (action: AgentAction, a: Agent) => {
    await action.run(a.id, { paused: !!paused[a.id] });
    if (action.id === 'stopTools') setSnapTick((n) => n + 1);
  };

  const enabledIds = (id: string): string[] => {
    const a = agents.find((x) => x.id === id);
    if (!a) return [];
    const st = stateOf(a);
    return AGENT_ACTIONS.filter((x) => x.enabled(a, st)).map((x) => x.id);
  };
  const bulk = commonActions(selected, BULK_ACTIONS, enabledIds);
  const runBulk = async (id: AgentActionId) => {
    const action = agentAction(id);
    for (const agentId of selected) {
      const a = agents.find((x) => x.id === agentId);
      if (a) await action.run(a.id, { paused: !!paused[a.id] });
    }
    if (id === 'stopTools') setSnapTick((n) => n + 1);
    if (id === 'archive') setSel({ selected: [], anchor: null });
  };

  const openAgent = (id: string) => {
    select(id);
    navigate({ view: 'workspace', agentId: id });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {selected.length > 0 && (
        <div
          role="toolbar"
          aria-label={t('fleet.bulk.aria')}
          style={{
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            paddingBlock: 6, paddingInline: 12, background: 'var(--mc-p2-soft)',
            borderBottom: '1px solid var(--mc-divider)', fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-1)'
          }}
        >
          <span>{t('fleet.bulk.selected')} <bdi>{selected.length}</bdi></span>
          {bulk.map((id) => {
            const action = agentAction(id);
            return (
              <PixelButton key={id} size="sm" variant={action.danger ? 'secondary' : 'primary'} onClick={() => { void runBulk(id); }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Icon name={action.icon} /> {t(action.labelKey)}
                </span>
              </PixelButton>
            );
          })}
          {bulk.length === 0 && <span style={{ color: 'var(--mc-text-3)' }}>{t('fleet.bulk.none')}</span>}
          <span style={{ flex: 1 }} />
          <PixelButton size="sm" variant="secondary" onClick={() => setSel({ selected: [], anchor: null })}>
            {t('fleet.bulk.clear')}
          </PixelButton>
        </div>
      )}
      {/* A secretary waiting to be restored is still the office's: no second hire under its fixed id. */}
      {!hasLiveSecretary(agents, restorable) && <SecretaryHireCard />}
      <div style={{ ...metaStyle, paddingBlock: 4, paddingInline: 12, color: 'var(--mc-text-3)' }}>{t('fleet.employees.hint')}</div>
      <AccountLegend agents={agents} />
      {/* 9 Dec 2026: at 1440 px only five of the nine columns showed and Actions was out of reach.
          The table keeps its natural width and this box scrolls sideways. */}
      <div data-fleet-table-scroll style={{ overflowX: 'auto', maxWidth: '100%' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--mc-font-ui)', fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)', color: 'var(--mc-text-1)' }}>
        <thead>
          <tr>
            <th style={{ ...headStyle, width: 28 }}>
              <input
                type="checkbox"
                checked={allSelected}
                aria-label={t('fleet.employees.selectAll')}
                onChange={() => setSel(allSelected ? { selected: [], anchor: null } : { selected: [...order], anchor: order[0] ?? null })}
              />
            </th>
            <th style={headStyle}>{t('fleet.employees.cols.agent')}</th>
            <th style={headStyle}>{t('fleet.employees.cols.projects')}</th>
            <th style={headStyle}>{t('fleet.employees.cols.model')}</th>
            <th style={headStyle}>{t('fleet.employees.cols.context')}</th>
            <th style={headStyle}>{t('fleet.employees.cols.cap')}</th>
            <th style={headStyle}>{t('fleet.employees.cols.today')}</th>
            <th style={headStyle}>{t('fleet.employees.cols.activity')}</th>
            <th style={headStyle}>{t('fleet.employees.cols.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => {
            const st = stateOf(a);
            const isSel = selected.includes(a.id);
            const breaker = breakers[a.id];
            const armed = !!breaker && (breaker.level === 'constrained' || breaker.level === 'stopped');
            const provider = inferAgentProvider(a.command, a.provider);
            const preset = providerPreset(provider);
            const currentModelKnown = modelsForProvider(provider).some((m) => m.id === a.model);
            const pct = contextPct(a.contextTokens, a.contextLimit);
            const pctColor = pct === null ? 'var(--cth-ink-300)' : pct >= 88 ? 'var(--cth-coral)' : pct >= 75 ? 'var(--cth-lemon)' : `var(--cth-${a.accent})`;
            const cost = costToday(samples[a.id], now);
            const load = loads[a.id];
            const teams = projectsOfAgent(a.id, projects);
            const contention = load?.contention ?? null;
            const primary = actionsIn('primary', a, st);
            const menu = actionsIn('menu', a, st);
            const canPickModel = !a.isGod && !!a.ptyId && canRestart;
            const pref = agentPrefOf(prefs, a.id, provider, a.model);
            const account = swatchForAgent(a);
            return (
              <Fragment key={a.id}>
                <tr
                  data-fleet-row={a.id}
                  aria-selected={isSel}
                  onClick={(e) => {
                    // Shift (or Ctrl/⌘) on the row itself picks it, like its box does.
                    if (!(e.shiftKey || e.ctrlKey || e.metaKey)) return;
                    if ((e.target as HTMLElement).closest('button, select, input, a')) return;
                    e.preventDefault();
                    pick(a.id, e.shiftKey);
                  }}
                  style={{
                    height: 'var(--mc-row-dense)',
                    background: isSel ? 'var(--mc-p2-soft)' : armed ? 'var(--cth-coral-light)' : undefined
                  }}
                >
                  <td style={cellStyle}>
                    <input
                      type="checkbox"
                      checked={isSel}
                      readOnly
                      aria-label={t('fleet.employees.selectOne', { name: a.name })}
                      onClick={(e) => { e.stopPropagation(); pick(a.id, e.shiftKey); }}
                    />
                  </td>
                  <td style={cellStyle}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 280 }}>
                      <span style={{
                        width: 20, height: 20, background: `var(--cth-${a.accent}-light)`,
                        boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                        display: 'inline-flex', alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden', flexShrink: 0
                      }}>
                        <SpritePortrait character={a.character} scale={1} />
                      </span>
                      <button
                        type="button"
                        onClick={() => openAgent(a.id)}
                        title={t('fleet.employees.open', { name: a.name })}
                        style={{ ...smallButton, paddingInline: 0, color: 'var(--mc-text-1)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', justifyContent: 'flex-start' }}
                      >{a.name}{a.isGod ? t('commandCenter.godTag') : ''}</button>
                      {!a.isGod && <ModelPrefInline provider={AGENT_PREF_PROVIDER} model={a.id} label={a.name} value={pref} bump={bump} />}
                      <AgentStatusBadge agent={a} />
                      {armed && <span title={breaker?.reason} style={{ color: 'var(--cth-coral)' }}>⚠</span>}
                    </span>
                  </td>
                  <td style={cellStyle}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {teams.length === 0 && <span style={{ color: 'var(--mc-text-3)' }}>{t('mission.rail.general')}</span>}
                      {teams.map((p) => (
                        <span key={p.id} style={{
                          display: 'inline-flex', alignItems: 'center', gap: 4, paddingInline: 6,
                          fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)',
                          borderInlineStart: `3px solid ${projectColor(p.id)}`,
                          background: 'var(--cth-cream-200)', color: 'var(--mc-text-2)'
                        }}>{p.name}</span>
                      ))}
                      {load && <LoadBar load={load} projectName={projectName} projectColor={projectColor} />}
                      {contention && (
                        <button
                          type="button"
                          aria-expanded={openContention === a.id}
                          onClick={() => setOpenContention((cur) => (cur === a.id ? null : a.id))}
                          title={t('fleet.contention.title', { name: a.name, a: projectName(contention.projects[0]), b: projectName(contention.waiting) })}
                          style={{
                            ...smallButton, height: 20, paddingInline: 6,
                            background: 'var(--mc-p1-soft)', color: 'var(--mc-warn-ink)',
                            boxShadow: 'inset 0 0 0 1px var(--mc-p1)', fontSize: 'var(--mc-fs-caption)'
                          }}
                        >{t('fleet.contention.badge')}</button>
                      )}
                    </span>
                  </td>
                  <td style={cellStyle}>
                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                      {canPickModel ? (
                        <Select
                          ariaLabel={t('fleet.employees.modelFor', { name: a.name })}
                          value={encodeProviderModel(provider, a.model)}
                          onChange={(value) => {
                            const choice = decodeProviderModel(value);
                            if (!choice) return;
                            void agentAction('restart').run(a.id, { restartTo: { model: choice.model, provider: choice.provider } });
                          }}
                        >
                          {(!preset.supportsModel || !currentModelKnown) && (
                            <option value={encodeProviderModel(provider, a.model)}>
                              {preset.label} · {modelWord(provider, a.model) ?? t('fleet.employees.currentModel')}
                            </option>
                          )}
                          {modelProvidersForAgent(a.isGod).map((p) => (
                            <optgroup key={p.id} label={p.label}>
                              {modelsForProvider(p.id).map((m) => (
                                <option key={`${p.id}:${m.id ?? 'cli-default'}`} value={encodeProviderModel(p.id, m.id)}>{m.label}</option>
                              ))}
                            </optgroup>
                          ))}
                        </Select>
                      ) : (
                        <span style={metaStyle}><bdi>{preset.label} · {modelWord(provider, a.model) ?? t('fleet.employees.currentModel')}</bdi></span>
                      )}
                      {/* The engine is named once, in the cell; the dot says which shared quota it spends (audit F14). */}
                      {account && <span style={{ marginInlineStart: 6, display: 'inline-flex' }}><AccountDot swatch={account} /></span>}
                    </span>
                  </td>
                  <td style={cellStyle}>
                    {pct === null ? (
                      <span style={{ ...metaStyle, color: 'var(--mc-text-3)' }}>—</span>
                    ) : (
                      <span
                        title={t('commandCenter.contextTitle', { used: (a.contextTokens ?? 0).toLocaleString(), limit: (a.contextLimit ?? 0).toLocaleString(), pct })}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      >
                        <span style={{ width: 40, height: 6, background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', display: 'inline-block' }}>
                          <span style={{ display: 'block', width: `${pct}%`, height: '100%', background: pctColor }} />
                        </span>
                        <span style={metaStyle}><bdi>{pct}%</bdi></span>
                      </span>
                    )}
                  </td>
                  <td style={cellStyle}>
                    {a.isGod
                      ? <span style={{ ...metaStyle, color: 'var(--mc-text-3)' }}>—</span>
                      : <TokenLimitEditor value={caps[a.id]} onSet={(n) => setCap(a.id, n)} />}
                  </td>
                  <td style={cellStyle}>
                    <span style={metaStyle} title={t('fleet.employees.todayTitle')}>
                      <bdi>{cost === null ? '—' : fmtUsd(cost)}</bdi>
                    </span>
                  </td>
                  <td style={cellStyle}>
                    <SparkSvg series={spark[a.id] ?? []} label={t('fleet.employees.sparkAria', { name: a.name })} />
                  </td>
                  <td style={cellStyle}>
                    <span role="group" aria-label={t('shell.workspace.actionsLabel', { name: a.name })} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      {primary.map((action) => {
                        const label = t(actionLabelKey(action, a, st));
                        return (
                          <button
                            key={action.id}
                            type="button"
                            aria-label={label}
                            title={label}
                            aria-pressed={action.active ? !!action.active(a, st) : undefined}
                            onClick={() => { void runAction(action, a); }}
                            style={smallButton}
                          ><Icon name={actionIcon(action, a, st)} /></button>
                        );
                      })}
                      {menu.length > 0 && (
                        <select
                          value=""
                          aria-label={t('shell.workspace.more')}
                          title={t('shell.workspace.more')}
                          onChange={(e) => {
                            const action = menu.find((x) => x.id === e.target.value);
                            e.target.value = '';
                            if (action) void runAction(action, a);
                          }}
                          style={{
                            ...smallButton, width: 28, paddingInline: 2, appearance: 'none', textAlign: 'center',
                            boxShadow: 'inset 0 0 0 1px var(--mc-divider)', fontFamily: 'var(--mc-font-ui)'
                          }}
                        >
                          <option value="" disabled>⋯</option>
                          {menu.map((action) => (
                            <option key={action.id} value={action.id}>{t(actionLabelKey(action, a, st))}</option>
                          ))}
                        </select>
                      )}
                    </span>
                  </td>
                </tr>
                {contention && openContention === a.id && (
                  <tr data-fleet-contention={a.id}>
                    <td style={cellStyle} />
                    <td colSpan={8} style={{ ...cellStyle, whiteSpace: 'normal', background: 'var(--mc-p1-soft)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span>
                          {contention.current
                            ? t('fleet.contention.bodyBusy', { name: a.name, task: contention.current.title, a: projectName(contention.projects[0]), b: projectName(contention.waiting) })
                            : t('fleet.contention.body', { name: a.name, a: projectName(contention.projects[0]), b: projectName(contention.waiting) })}
                        </span>
                        <PixelButton
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            prefillOrder(contention.current
                              ? t('fleet.contention.queueTextBusy', { name: a.name, task: contention.current.title, project: projectName(contention.waiting) })
                              : t('fleet.contention.queueText', { name: a.name, project: projectName(contention.waiting) }));
                            setOpenContention(null);
                          }}
                        >{t('fleet.contention.queueAfter')}</PixelButton>
                        {/* "Hire a twin on the same model" (blueprint 3.7) returns when the
                            hire form can be opened prefilled from an agent; the 'hire'
                            overlay opens a blank form today, so it is not offered. */}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      </div>
      {agents.length === 0 && <div className="mc-view-note">{t('fleet.employees.empty')}</div>}
    </div>
  );
}

/**
 * «عيّن السكرتير» (secretary plan): while the office has no secretary, a card over the roster that opens the usual
 * add-agent dialog prefilled for it (its name, Pam, Claude Code, the office home, the role line locked, id fixed).
 * The app never hires it on its own; until the owner does, meetings run without research.
 */
function SecretaryHireCard() {
  const { t } = useTranslation();
  const openSecretaryHire = useStore((s) => s.openSecretaryHire);
  return (
    <div
      role="region"
      aria-label={t('fleet.secretary.hire')}
      data-secretary-hire=""
      style={{
        display: 'flex', alignItems: 'center', gap: 12, marginInline: 12, marginBlock: 8, paddingInline: 12, paddingBlock: 10,
        background: 'var(--mc-bg-inbox)', boxShadow: 'var(--mc-elev-0)', color: 'var(--mc-text-1)'
      }}
    >
      <span aria-hidden style={{ flexShrink: 0, display: 'inline-flex' }}>
        <SpritePortrait character="pam" size={36} />
      </span>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ fontSize: 'var(--mc-fs-small)', fontWeight: 600 }}>{t('fleet.secretary.hire')}</span>
        <span style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' }}>{t('fleet.secretary.hireBody')}</span>
      </div>
      <PixelButton variant="primary" size="sm" onClick={() => openSecretaryHire()}>{t('fleet.secretary.hire')}</PixelButton>
    </div>
  );
}
