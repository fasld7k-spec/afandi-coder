import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentStatusBadge } from '@/components/AgentStatusBadge';
import { PixelButton } from '@/components/PixelButton';
import { SpritePortrait } from '@/components/SpritePortrait';
import { CommandField } from '@/components/CommandField';
import { restartAgent } from '@/components/restartAgent';
import { useFleetTelemetry } from '@/hooks/useTelemetry';
import { useStore, type Agent } from '@/store/store';
import {
  AGENT_PROVIDER_PRESETS, type AgentProvider, buildSpawnCommand, type HarnessConfig, decodeProviderModel,
  encodeProviderModel, inferAgentProvider, modelProvidersForAgent, modelsForProvider, modelWord, providerPreset
} from '@/store/config';
import { orchestratorEngineOptions } from '@shared/engineOptions';
import { planAgentRestart } from '@shared/agentRestart';
import { isComposingKey } from '@shared/imeGuard';
import { Muted, Section, Select } from '../parts/panelBits';
import { fmtTokens } from './fleetModel';
import { agentAction, canBeManager } from '@/shell/agentActions';

/**
 * THE CREW CARDS (blueprint 3.7, the fleet split).
 *
 * `CrewCards` is the Command Center's Floor-tab AGENTS section, moved here
 * from CommandCenterPanel.tsx unchanged, so the classic layout draws it as it
 * always did. The token-cap editor and the cap writes are shared with the
 * Fleet view's dense table (EmployeesTable.tsx). Kept apart from that table so
 * the classic Command Center does not load the mission shell's modules.
 */

/* ---- shared with the Fleet view's table ---------------------------------- */

/** Block-character sparkline of recent token deltas — neo-brutalist mono. */
function Sparkline({ series }: { series: number[] }) {
  const blocks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...series);
  const text = series.length
    ? series.map((v) => blocks[Math.min(blocks.length - 1, Math.round((v / max) * (blocks.length - 1)))]).join('')
    : '▁▁▁▁▁▁';
  return (
    <span style={{ flex: 1, fontFamily: 'var(--cth-font-mono)', fontSize: 12, lineHeight: '12px', color: 'var(--cth-sky)', whiteSpace: 'nowrap', overflow: 'hidden', minWidth: 0 }}>
      {text}
    </span>
  );
}

/** One agent's token cap: a small button that shows it (or offers to set it),
 *  and a number box while it is being edited. Enter or leaving the box saves;
 *  Escape drops the edit; an empty box clears the cap. */
export function TokenLimitEditor({ value, onSet }: { value?: number; onSet: (tokens: number | undefined) => void }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value != null ? String(value) : '');
  const skipBlur = useRef(false);
  const commit = () => {
    const raw = text.trim();
    const n = raw === '' ? undefined : Number(raw);
    onSet(typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined);
    setEditing(false);
  };
  if (!editing) {
    return (
      <button
        type="button"
        data-token-cap-edit
        onClick={() => { setText(value != null ? String(value) : ''); setEditing(true); }}
        title={t('commandCenter.tokenLimitTitle', 'Set this agent\'s token limit (work tokens: input, output and cache writes; cache reads do not count)')}
        style={{
          flexShrink: 0, padding: '1px 6px', border: 'none', cursor: 'pointer',
          background: value && value > 0 ? 'var(--cth-lemon)' : 'var(--cth-cream-200)',
          boxShadow: `inset 0 0 0 1px ${value && value > 0 ? 'var(--cth-ink-900)' : 'var(--cth-ink-700)'}`,
          fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-900)'
        }}
      >{value && value > 0
        ? t('commandCenter.tokenLimit', { value: fmtTokens(value), defaultValue: 'limit {{value}}' })
        : t('commandCenter.setLimit', 'set limit')}</button>
    );
  }
  return (
    <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <input
        type="number" min="0" step="100000" value={text} autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (isComposingKey(e)) return;
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape') { skipBlur.current = true; setEditing(false); }
        }}
        onBlur={() => { if (skipBlur.current) { skipBlur.current = false; return; } commit(); }}
        placeholder={t('common.tokens')}
        style={{
          width: 84, padding: '2px 4px', background: 'var(--cth-paper-100)', border: 'none',
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)', fontFamily: 'var(--cth-font-mono)',
          fontSize: 11, color: 'var(--cth-ink-900)', outline: 'none'
        }}
      />
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()} onClick={commit} title={t('commandCenter.saveLimit')}
        style={{ flexShrink: 0, padding: '1px 5px', border: 'none', cursor: 'pointer', background: 'var(--cth-mint)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', fontSize: 11, color: 'var(--cth-ink-900)' }}
      >✓</button>
    </span>
  );
}

/** Each agent's own token cap (work tokens), keyed by id, and the one way to
 *  write one: atomically in main (window.cth.setAgentTokenCap). Renderer
 *  config objects are snapshots, so persisting the whole map could clobber a
 *  cap added elsewhere after this surface loaded. */
export function useAgentTokenCaps(): { caps: Record<string, number>; setCap: (id: string, tokens: number | undefined) => void } {
  const [caps, setCaps] = useState<Record<string, number>>({});
  useEffect(() => {
    let alive = true;
    window.cth.getConfig().then((c) => { if (alive) setCaps(c.agentTokenCaps ?? {}); }).catch(() => { /* noop */ });
    return () => { alive = false; };
  }, []);
  const setAgentCap = (id: string, tokens: number | undefined) => {
    setCaps((current) => {
      const optimistic = { ...current };
      if (tokens && tokens > 0) optimistic[id] = tokens;
      else delete optimistic[id];
      return optimistic;
    });
    void window.cth.setAgentTokenCap(id, tokens).then((updated) => {
      setCaps(updated.agentTokenCaps ?? {});
    }).catch(() => {
      // Reconcile a failed optimistic edit with the persisted source of truth.
      void window.cth.getConfig().then((current) => {
        setCaps(current.agentTokenCaps ?? {});
      }).catch(() => { /* noop */ });
    });
  };
  return { caps, setCap: setAgentCap };
}

/* ---- the Command Center's crew cards ------------------------------------ */

/**
 * The Floor tab's AGENTS section (moved out of CommandCenterPanel.tsx in the
 * fleet split, blueprint 3.7, unchanged).
 * Each agent's identity, live telemetry, context window, token cap, model
 * picker, command line and restart controls; the god's engine row; the fleet
 * summary band.
 */
export function CrewCards() {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const select = useStore((s) => s.select);
  const toolCounts = useStore((s) => s.toolCounts);
  // Live OpenTelemetry per agent — merged into each agent card below (the old
  // standalone Fleet tab folded in here so the roster shows identity + controls
  // AND live cost/usage in one place).
  const { samples, spark, rate, lastTool, breakers } = useFleetTelemetry();
  const [restarting, setRestarting] = useState<string | null>(null);
  // Each agent's own token cap (work tokens), keyed by id. Written only through
  // window.cth.setAgentTokenCap, which main applies to its latest config.
  const { caps: agentTokenCaps, setCap: setAgentCap } = useAgentTokenCaps();
  const [engineProvider, setEngineProvider] = useState<AgentProvider>('claude');
  const [engineModel, setEngineModel] = useState<string | undefined>(undefined);
  const [restartErrors, setRestartErrors] = useState<Record<string, string>>({});
  // Hand edits to an agent's command box, keyed by agent id. No entry means the
  // box shows the stored line; a restart or a model pick drops the entry.
  const [commandDrafts, setCommandDrafts] = useState<Record<string, string>>({});
  const dropDraft = (id: string) => setCommandDrafts((d) => { const { [id]: _dropped, ...rest } = d; return rest; });
  // The whole config, for the line an agent's picks resolve to (the box's
  // "use resolved"). Loaded with the fields below.
  const [floorConfig, setFloorConfig] = useState<HarnessConfig | null>(null);
  // The harness's own default model (Settings → default model). Michael and every
  // new agent spawn on this, so the picker marks it — otherwise the only entry
  // reading "default" was the CLI's, which is a different thing entirely.
  const [defaultModel, setDefaultModel] = useState<string | undefined>(undefined);

  useEffect(() => {
    window.cth.getConfig().then((c) => {
      setFloorConfig(c);
      setEngineProvider(c.godProvider ?? 'claude');
      setEngineModel(c.godModel);
      setDefaultModel(c.defaultModel);
    }).catch(() => { /* noop */ });
  }, []);

  // Restart an agent's PTY in place. `resume:true` reattaches its prior Claude
  // conversation (`--resume <sessionId>`, resolved in the main process from the
  // hive registry by agent id) — this is "Restart & Continue": a clean re-draw
  // of the TUI in a fresh process WITHOUT losing the thread, which is the escape
  // hatch for a corrupted/garbled terminal (e.g. xterm reflow after dragging the
  // window between displays of different sizes). With `resume` unset it's the
  // old behavior: a model change that starts a fresh session.
  const restartWithModel = async (
    a: Agent,
    model: string | undefined,
    opts: {
      resume?: boolean;
      provider?: AgentProvider;
      /** Resume if we can, start fresh if we can't, instead of refusing.
       *  "Restart & Continue" wants the hard failure — continuing is the entire
       *  point, so silently starting a blank session would be worse than an
       *  error. A model change wants the soft one: the user asked to change
       *  model, and an agent with no recorded session still has to get one. */
      resumeOptional?: boolean;
      /** The exact line to run, from the agent's command box. Unset runs the
       *  agent's own saved line with the model set (restartCommandLine), or the
       *  line the picks give when there is none or the engine changes. */
      command?: string;
    } = {}
  ) => {
    if (!a.ptyId) return;
    setRestarting(a.id);
    setRestartErrors((errors) => ({ ...errors, [a.id]: '' }));
    try {
      await restartAgent(a, model, opts);
      dropDraft(a.id);
    } catch (error) {
      setRestartErrors((errors) => ({
        ...errors,
        [a.id]: error instanceof Error ? error.message : String(error)
      }));
    } finally {
      setRestarting(null);
    }
  };

  // Fleet totals across the roster (for the AGENTS summary band).
  let sumTokens = 0, sumInput = 0, sumCacheRead = 0, sumRate = 0;
  for (const a of agents) {
    const s = samples[a.id];
    if (s) {
      sumTokens += s.input + s.output + s.cacheRead + s.cacheCreation;
      sumInput += s.input + s.cacheRead + s.cacheCreation;
      sumCacheRead += s.cacheRead;
    }
    sumRate += rate[a.id] ?? 0;
  }
  const fleetCachePct = sumInput > 0 ? Math.round((sumCacheRead / sumInput) * 100) : 0;

  return (
      <Section title={t('commandCenter.agents')}>
        {agents.map((a) => {
          const agentProvider = inferAgentProvider(a.command, a.provider);
          const agentPreset = providerPreset(agentProvider);
          const sample = samples[a.id];
          const breaker = breakers[a.id];
          const armed = !!breaker && (breaker.level === 'constrained' || breaker.level === 'stopped');
          const tokens = sample ? sample.input + sample.output + sample.cacheRead + sample.cacheCreation : 0;
          // The cap counts work tokens (cache reads excluded), as the breaker does.
          const workTokens = sample ? sample.input + sample.output + sample.cacheCreation : 0;
          const agentCap = agentTokenCaps[a.id];
          const capPct = agentCap && agentCap > 0 ? Math.min(100, Math.round((workTokens / agentCap) * 100)) : null;
          const capColor = armed || (capPct ?? 0) >= 90 ? 'var(--cth-coral)' : (capPct ?? 0) >= 60 ? 'var(--cth-lemon)' : 'var(--cth-mint)';
          // Sparkline only when the agent is actually burning tokens; otherwise the
          // flat baseline is just a mystery line. Label it with the live rate.
          const sparkSeries = spark[a.id] ?? [];
          const hasSpark = sparkSeries.some((v) => v > 0);
          const rateVal = Math.round(rate[a.id] ?? 0);
          const rateLabel = rateVal > 0 ? `${fmtTokens(rateVal)}/m` : 'rate';
          const currentModelKnown = modelsForProvider(agentProvider)
            .some((model) => model.id === a.model);
          // THE LINE THIS AGENT RUNS, editable here in the right panel next to
          // its model and restart (founder, 24 Sep). planAgentRestart runs an empty box as the resolved
          // line, refuses a line for another engine, and takes the model a
          // `--model` names.
          const resolvedLine = !floorConfig || agentProvider === 'custom' ? '' : buildSpawnCommand(floorConfig, a.model, agentProvider);
          const storedLine = (a.command ?? '').trim() || resolvedLine;
          const draftLine = commandDrafts[a.id] ?? storedLine;
          const draftDirty = draftLine.trim() !== storedLine.trim();
          const plan = planAgentRestart(draftLine, resolvedLine, agentProvider, a.model);
          const conflictText = plan.conflict ? t('pro.sheet.commandOtherEngine', { engine: providerPreset(plan.conflict).label, picked: agentPreset.label }) : null;
          const runBlocked = restarting === a.id || !a.ptyId || !!plan.conflict || !plan.command;
          return (
          <div key={a.id} style={{
            display: 'flex', flexDirection: 'column', gap: 4,
            padding: 6, marginBottom: 6,
            background: armed ? 'var(--cth-coral-light)' : 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{
                width: 24, height: 24, background: `var(--cth-${a.accent}-light)`,
                boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                display: 'flex', alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden', flexShrink: 0
              }}>
                <SpritePortrait character={a.character} scale={1} />
              </div>
              <button
                onClick={() => select(a.id)}
                style={{
                  border: 'none', background: 'transparent', cursor: 'pointer', padding: 0,
                  fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-900)'
                }}
              >{a.name}{a.isGod ? t('commandCenter.godTag') : ''}</button>
              <AgentStatusBadge agent={a} />
              {armed && <span title={breaker?.reason} style={{ color: 'var(--cth-coral)', fontSize: 12 }}>⚠</span>}
              <span style={{ marginInlineStart: 'auto', fontSize: 11, color: 'var(--cth-ink-500)' }}>
                {t('commandCenter.toolCalls', { count: toolCounts[a.id] ?? 0 })}
              </span>
              {!a.isGod && <TokenLimitEditor value={agentCap} onSet={(n) => setAgentCap(a.id, n)} />}
            </div>
            <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', wordBreak: 'break-all' }}>{a.cwd}</div>
            {/* Live telemetry (folded in from the old Fleet tab) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {hasSpark ? (
                <span style={{ flex: 1, minWidth: 0, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 10, color: 'var(--cth-ink-500)', flexShrink: 0 }}>{rateLabel}</span>
                  <Sparkline series={sparkSeries} />
                </span>
              ) : (
                <span style={{ flex: 1 }} />
              )}
              {lastTool[a.id] && (
                <span style={{
                  fontSize: 10, lineHeight: '14px', padding: '0 5px', flexShrink: 0,
                  background: 'var(--cth-paper-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', color: 'var(--cth-ink-700)'
                }}>{lastTool[a.id]}</span>
              )}
              <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-900)', textAlign: 'end', flexShrink: 0 }}>{fmtTokens(tokens)} {t('costHud.tok')}</span>
              {/* Against the agent's own cap, when it has one: work tokens, as the breaker counts them. */}
              {capPct !== null && (
                <>
                  <div
                    data-token-cap-meter={a.id}
                    title={t('commandCenter.meterTitle', {
                      used: workTokens.toLocaleString(),
                      limit: (agentCap as number).toLocaleString(),
                      note: t('commandCenter.agentLimit', ' (agent limit: work tokens, cache reads excluded)'),
                      defaultValue: 'Session usage: {{used}} of {{limit}} tokens{{note}}, not the context window'
                    })}
                    style={{ width: 64, height: 8, background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', flexShrink: 0 }}
                  >
                    <div style={{ width: `${capPct}%`, height: '100%', background: capColor }} />
                  </div>
                  <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)', width: 30, textAlign: 'end' }}>{capPct}%</span>
                </>
              )}
            </div>
            {/* Context window — the SAME exact statusLine-fed numbers as the
                avatar-card gauge (tokens currently in the window vs the real
                200k/1M size). Distinct from the cumulative budget meter above,
                which keeps growing forever and pins at 100% — that one is
                spend, this one is headroom before compaction. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ flex: 1 }} />
              <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 10, color: 'var(--cth-ink-300)', flexShrink: 0 }}>{t('commandCenter.ctx')}</span>
              {a.contextTokens !== undefined && a.contextLimit ? (() => {
                const cpct = Math.min(100, Math.round((a.contextTokens! / a.contextLimit!) * 100));
                const ccolor = cpct >= 88 ? 'var(--cth-coral)' : cpct >= 75 ? 'var(--cth-lemon)' : `var(--cth-${a.accent})`;
                return (
                  <>
                    <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-900)', width: 56, textAlign: 'end' }}>
                      {fmtTokens(a.contextTokens!)}
                    </span>
                    <div
                      title={t('commandCenter.contextTitle', {
                        used: a.contextTokens!.toLocaleString(),
                        limit: a.contextLimit!.toLocaleString(),
                        pct: cpct
                      })}
                      style={{ width: 96, height: 8, background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', flexShrink: 0 }}
                    >
                      <div style={{ width: `${cpct}%`, height: '100%', background: ccolor }} />
                    </div>
                    <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)', width: 30, textAlign: 'end' }}>{cpct}%</span>
                  </>
                );
              })() : (
                <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-300)' }}>
                  {t('commandCenter.noStatusTick')}
                </span>
              )}
            </div>
            {/* Non-god agents get the cross-provider model picker + restart controls
                here. The GOD agent's model lives in the engine row below
                (provider+model+apply), so we DON'T render this second selector for
                it — one model picker, not two. */}
            {!a.isGod && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Select
                value={encodeProviderModel(agentProvider, a.model)}
                disabled={restarting === a.id}
                onChange={(value) => {
                  const choice = decodeProviderModel(value);
                  if (!choice) return;
                  // A pick rewrites the line, so an unsaved edit goes with it.
                  dropDraft(a.id);
                  // Switching model within the SAME provider continues the
                  // conversation — that's the whole point of switching mid-task
                  // ("this got hard, go up a tier"), and starting fresh threw
                  // away the context that made the switch necessary.
                  // `resume` is best-effort: restartWithModel already refuses it
                  // across providers, and falls back to a fresh session when no
                  // session id or transcript is recorded.
                  void restartWithModel(a, choice.model, {
                    provider: choice.provider,
                    resume: choice.provider === agentProvider,
                    resumeOptional: true
                  });
                }}
              >
                {(!agentPreset.supportsModel || !currentModelKnown) && (
                  <option value={encodeProviderModel(agentProvider, a.model)}>
                    {agentPreset.label} · {modelWord(agentProvider, a.model) ?? 'current'}
                  </option>
                )}
                {modelProvidersForAgent(a.isGod).map((preset) => (
                  <optgroup key={preset.id} label={preset.label}>
                    {modelsForProvider(preset.id).map((model) => {
                      // `defaultModel` is a Claude model id, so it can only mark
                      // an entry in the Claude group.
                      const isHarnessDefault = preset.id === 'claude'
                        && !!defaultModel && model.id === defaultModel;
                      return (
                        <option
                          key={`${preset.id}:${model.id ?? 'cli-default'}`}
                          value={encodeProviderModel(preset.id, model.id)}
                        >
                          {model.label}{isHarnessDefault ? ' · default' : ''}
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </Select>
              <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
                {restarting === a.id
                  ? t('common.restarting')
                  : t('commandCenter.modelRestarts', { provider: agentPreset.label })}
              </span>
              {/* Restart & Continue — kill + respawn keeping the SAME model and
                  resuming the prior conversation (--resume). Use this to redraw a
                  garbled TUI (e.g. after dragging the window across displays)
                  without losing the thread. */}
              {(agentProvider === 'claude' || agentPreset.resumeFlag || agentPreset.resumeSubcommand) && <>
                <span style={{ flex: 1 }} />
                <PixelButton
                  variant="secondary"
                  size="sm"
                  disabled={runBlocked}
                  onClick={() => restartWithModel(a, plan.model, { resume: true, resumeOptional: draftDirty, command: plan.command })}
                >
                  <span title={t('commandCenter.restartContinueTitle', { name: a.name })}>
                    {t('commandCenter.restartContinue')}
                  </span>
                </PixelButton>
              </>}
            </div>
            )}
            {!a.isGod && (
            <div data-floor-command={a.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <CommandField
                ariaLabel={t('pro.sheet.command')}
                value={draftLine}
                resolved={resolvedLine}
                onChange={(next) => setCommandDrafts((d) => ({ ...d, [a.id]: next }))}
                disabled={restarting === a.id}
                testId="floor"
                error={conflictText}
              />
              {/* ALWAYS here, for every engine (restart & continue shows only
                  where a session can resume). Runs the line in the box. */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <PixelButton
                  variant={draftDirty ? 'primary' : 'secondary'}
                  size="sm"
                  disabled={runBlocked}
                  onClick={() => restartWithModel(a, plan.model, { resume: true, resumeOptional: true, command: plan.command })}
                >
                  {restarting === a.id ? t('common.restarting') : t('commandCenter.restartOnLine')}
                </PixelButton>
                <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
                  {draftDirty ? t('pro.agent.restartToApply') : t('commandCenter.commandLineHint')}
                </span>
              </div>
            </div>
            )}
            {restartErrors[a.id] && (
              <div style={{ fontSize: 11, color: 'var(--cth-coral)' }}>
                {restartErrors[a.id]}
              </div>
            )}
            {a.isGod && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11, color: 'var(--cth-ink-500)', flexShrink: 0 }}>{t('commandCenter.engine')}</span>
                <Select
                  value={engineProvider}
                  disabled={restarting === a.id}
                  onChange={(v) => {
                    const p = v as AgentProvider;
                    setEngineProvider(p);
                    const preset = AGENT_PROVIDER_PRESETS.find((x) => x.id === p);
                    setEngineModel(preset?.recommendedOrchestratorModel);
                  }}
                >
                  {/* Every engine is listed; the ones that cannot run him are disabled
                      and say why (0.5.3 feature 17, shared/engineOptions.ts). */}
                  {orchestratorEngineOptions(t('onboarding.orchestrator.workersOnly')).map((o) => (
                    <option key={o.value} value={o.value} disabled={o.disabled} title={o.disabled ? t('onboarding.orchestrator.workersOnlyHint') : undefined}>
                      {o.label}{o.value === 'claude' ? ' ★' : ''}
                    </option>
                  ))}
                </Select>
                <Select
                  value={engineModel ?? ''}
                  disabled={restarting === a.id}
                  onChange={(v) => setEngineModel(v || undefined)}
                >
                  {modelsForProvider(engineProvider).map((m) => (
                    <option key={m.label} value={m.id ?? ''}>{m.label}</option>
                  ))}
                </Select>
                <PixelButton
                  variant="secondary"
                  size="sm"
                  disabled={restarting === a.id}
                  onClick={async () => {
                    const currentProvider = inferAgentProvider(a.command, a.provider);
                    if (engineProvider !== currentProvider) {
                      if (!window.confirm(t('commandCenter.confirmRestartEngine', { name: a.name }))) return;
                    }
                    // Write the line too: a saved godCommand (a node wrapper reads as
                    // 'custom' and is never dropped) would otherwise keep the old engine.
                    const cfg = await window.cth.getConfig();
                    const line = buildSpawnCommand(cfg, engineModel, engineProvider).trim();
                    await window.cth.updateConfig({ godProvider: engineProvider, godModel: engineModel, godCommand: line });
                    await restartWithModel(a, engineModel, { provider: engineProvider, resume: false, command: line });
                  }}
                >
                  {restarting === a.id ? t('common.restarting') : t('commandCenter.apply')}
                </PixelButton>
                {/* Redraw a garbled terminal without losing the thread (resume the
                    SAME engine+model). Kept here since the god has no per-agent row above. */}
                <PixelButton
                  variant="secondary"
                  size="sm"
                  disabled={restarting === a.id}
                  onClick={() => restartWithModel(a, a.model, { resume: true })}
                >
                  <span title={t('commandCenter.restartContinueTitle', { name: a.name })}>
                    {t('commandCenter.restartContinue')}
                  </span>
                </PixelButton>
              </div>
            )}
            {a.isGod && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11, color: 'var(--cth-ink-500)', flexShrink: 0 }}>{t('makeManager.pick')}</span>
                {/* Another agent takes the seat; the action asks first (agentActions.ts makeManager). */}
                <Select
                  value=""
                  disabled={restarting === a.id}
                  onChange={(v) => { if (v) void agentAction('makeManager').run(v); }}
                >
                  <option value="">{t('makeManager.pickNone')}</option>
                  {agents.filter((x) => canBeManager(x)).map((x) => (
                    <option key={x.id} value={x.id}>{x.name} · {providerPreset(inferAgentProvider(x.command, x.provider)).label}</option>
                  ))}
                </Select>
              </div>
            )}
          </div>
          );
        })}
        {/* Fleet summary band */}
        <div style={{
          display: 'flex', gap: 14, marginTop: 2, padding: '6px 8px',
          background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
          fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-900)', flexWrap: 'wrap'
        }}>
          <span>Σ <strong>{fmtTokens(sumTokens)}</strong> {t('costHud.tok')}</span>
          <span style={{ color: 'var(--cth-ink-700)' }}>{t('commandCenter.fleetInputs', { value: fmtTokens(sumInput), pct: fleetCachePct })}</span>
          <span style={{ color: 'var(--cth-ink-700)' }}>{t('commandCenter.fleetRate', { value: Math.round(sumRate).toLocaleString() })}</span>
        </div>
        <div style={{ marginTop: 6 }}>
          <Muted>
            {t('commandCenter.telemetryNote')}
          </Muted>
        </div>
      </Section>
  );
}
