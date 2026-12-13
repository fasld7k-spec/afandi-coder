/**
 * THE HIRE SHEET (Mission Control redesign 2026-12, blueprint 3.13).
 *
 * The mission layout's hiring and editing: one fixed-size sheet in steps.
 *   1 «مين؟» Who?       name, CharacterPicker, colour, role template (description, goal);
 *   2 «فين؟» Where?     the project (default: the caller's, else the lens, else
 *                        the twin's team). A project sets the working folder, and
 *                        the new agent joins its team through projectsSave;
 *   3 «بإيه؟» With what? engine and model cards with the ModelFacts summary.
 * A folded Advanced part on step 3 holds the raw command, the resume id, git
 * isolation, import and the AI prompt. Everything a hire does is the classic
 * Add Agent modal's own form (useHireForm): the same checks, spawn, Codex
 * hold and hire-queue review. Only the layout is new.
 *
 * Editing (props.agent) is the same sheet without step 2 (an agent keeps its
 * folder), with [Save] and [Save & restart now].
 *
 * Doors: AddAgentModal and EditAgentModal hand over to this sheet in the
 * mission layout (as MeetingModal hands over to MeetingSheet); the overlay
 * host can also draw HireSheetOverlay for the 'hire' kind, which carries
 * { cloneOf?: agentId, projectId? } (the fleet's "hire a twin").
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useFmtNum } from '@/design/digits';
import { useStore, type Agent } from '@/store/store';
import type { Overlay } from '@/store/nav';
import type { AccentColorName } from '@/design/tokens';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import {
  type AgentProvider,
  type HarnessConfig,
  type ModelOption,
  AGENT_PROVIDER_PRESETS,
  buildSpawnCommand,
  inferAgentProvider,
  isClaudeProvider,
  modelsForProvider,
  providerPreset
} from '@/store/config';
import { CharacterPicker } from '@/components/CharacterPicker';
import { CodexFolderCard } from '@/components/CodexFolderCard';
import { Icon } from '@/components/Icon';
import { ModelFacts } from '@/components/ModelFacts';
import { PixelButton } from '@/components/PixelButton';
import { ProviderLogo } from '@/components/ProviderLogo';
import {
  ACCENTS,
  DESCRIPTION_TEMPLATES,
  HireImportBanner,
  HirePromptBox,
  OssQuickPicks,
  useHireForm
} from '@/components/AddAgentModal';
import { restartAgent } from '@/components/restartAgent';
import { nameAfterPick } from '@shared/pickName';
import { lastSegment } from '@shared/pathName';
import { useRtl } from '@/i18n/useDirection';
import { sheetStyles as S } from '@/views/ProjectsView';
import { refreshRailProjects, useRailProjects } from './ProjectRail';
import {
  PROBLEM_KEY,
  PROBLEM_STEP,
  canJumpTo,
  cwdForProject,
  defaultHireProject,
  firstProblem,
  isLastStep,
  nextStep,
  prevStep,
  stepProblems,
  stepsFor,
  withMember,
  type HireDraft,
  type HireMode,
  type HireStep
} from './hireSteps';

export interface HireSheetProps {
  onClose: () => void;
  /** App's config (the AddAgentModal door). Absent (the overlay host), the sheet reads it. */
  config?: HarnessConfig;
  onConfigChange?: (config: HarnessConfig) => void;
  /** Hire a twin of this agent (an id, or the agent): same engine, model and command, a new name. */
  cloneOf?: string | Agent;
  /** The project the hire joins by default (else the lens). */
  projectId?: string;
  /** Edit this agent instead of hiring. */
  agent?: Agent;
  /** Hire the office secretary (secretary plan): prefilled, id fixed, role locked, the office home as its folder. */
  secretary?: boolean;
}

/** The engines that bring their own key (Settings → Connections → Integrations) and local endpoint (Settings → Engines & Models). */
const BYOK_ENGINES: readonly AgentProvider[] = ['opencode', 'crush', 'pi', 'qwen'];

export function HireSheet({ onClose, config: given, onConfigChange, cloneOf, projectId, agent, secretary }: HireSheetProps) {
  const { t } = useTranslation();
  const config = useSheetConfig(given);
  const cloneId = typeof cloneOf === 'string' ? cloneOf : undefined;
  const cloneFromStore = useStore((s) => (cloneId ? s.agents.find((a) => a.id === cloneId) : undefined));
  const twin = typeof cloneOf === 'object' ? cloneOf : cloneFromStore;

  if (!config) {
    return (
      <SheetFrame title={agent ? t('hireSheet.editTitle', { name: agent.name }) : t('hireSheet.title')} onClose={onClose}>
        <p style={{ margin: 0, fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-3)' }}>{t('hireSheet.loading')}</p>
      </SheetFrame>
    );
  }
  if (agent) return <EditSheet key={agent.id} agent={agent} config={config} onClose={onClose} />;
  return (
    <HireBody
      config={config}
      onConfigChange={onConfigChange}
      onClose={onClose}
      cloneOf={secretary ? undefined : twin}
      projectId={projectId}
      secretary={secretary}
    />
  );
}

/** The overlay host's 'hire' (and, if wanted, 'edit') entry: props
 *  { cloneOf?: agentId, projectId?: string, agentId?: string }. */
export function HireSheetOverlay({ overlay }: { overlay: Overlay }) {
  const closeOverlay = useStore((s) => s.closeOverlay);
  const p = overlay.props ?? {};
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const agentId = overlay.kind === 'edit' ? str(p.agentId) : undefined;
  const agent = useStore((s) => (agentId ? s.agents.find((a) => a.id === agentId) : undefined));
  const close = () => closeOverlay(overlay.id);
  // An editor whose agent left the floor has nothing to edit.
  useEffect(() => { if (agentId && !agent) closeOverlay(overlay.id); }, [agentId, agent, overlay.id, closeOverlay]);
  if (agentId && !agent) return null;
  return <HireSheet onClose={close} agent={agent} cloneOf={str(p.cloneOf)} projectId={str(p.projectId)} />;
}

/** App's config when given; else read once, then kept current by main's broadcast. */
function useSheetConfig(given?: HarnessConfig): HarnessConfig | null {
  const [loaded, setLoaded] = useState<HarnessConfig | null>(null);
  const hasGiven = !!given;
  useEffect(() => {
    if (hasGiven) return;
    let live = true;
    void Promise.resolve(window.cth.getConfig()).then((c) => { if (live) setLoaded(c); }).catch(() => { /* stays loading */ });
    const off = typeof window.cth.onConfigChanged === 'function'
      ? window.cth.onConfigChanged((c) => { if (live) setLoaded(c); })
      : undefined;
    return () => { live = false; off?.(); };
  }, [hasGiven]);
  return given ?? loaded;
}

/** Add the new agent to a project's team (the projects view's save path). */
async function joinTeam(projectId: string, agentId: string): Promise<void> {
  type Row = Awaited<ReturnType<typeof window.cth.projectsList>>[number];
  const list: unknown = await Promise.resolve(window.cth.projectsList()).catch(() => []);
  const rows: Row[] = Array.isArray(list) ? (list as Row[]) : [];
  const p = rows.find((x) => !!x && x.id === projectId);
  if (!p) return;
  const current = Array.isArray(p.members) ? p.members : [];
  const members = withMember(current, agentId);
  if (members.length === current.length) return;
  await window.cth.projectsSave({
    id: p.id, name: p.name, goal: typeof p.goal === 'string' ? p.goal : '', cwd: p.cwd ?? '', members,
    ...(p.color ? { color: p.color } : {})
  });
  void refreshRailProjects();
}

/* ---- hiring --------------------------------------------------------------- */

function HireBody({ config, onConfigChange, onClose, cloneOf, projectId, secretary = false }: {
  config: HarnessConfig;
  onConfigChange?: (config: HarnessConfig) => void;
  onClose: () => void;
  cloneOf?: Agent;
  projectId?: string;
  secretary?: boolean;
}) {
  const { t } = useTranslation();
  const lens = useStore((s) => s.nav.lensProjectId);
  const projects = useRailProjects();
  const mode: HireMode = 'hire';
  const [step, setStep] = useState<HireStep>('who');
  const [advanced, setAdvanced] = useState(false);
  const pickDefault = () => defaultHireProject(projects, { preferId: projectId, lensId: lens, cloneOfId: cloneOf?.id });
  // undefined: not decided yet (projects.json still loading); null: no project. The secretary joins no team.
  const [projectSel, setProjectSel] = useState<string | null | undefined>(() => (secretary ? null : projects.length > 0 ? pickDefault() : undefined));
  const projectRef = useRef<string | null>(null);
  projectRef.current = projectSel ?? null;
  const [initialCwd] = useState(() => {
    const id = !secretary && projects.length > 0 ? pickDefault() : null;
    return id ? cwdForProject(projects, id, '') || undefined : undefined;
  });

  const f = useHireForm({
    config,
    onConfigChange,
    onClose,
    cloneOf,
    initialCwd,
    onInvalid: (p) => { setStep(PROBLEM_STEP[p]); if (p === 'command') setAdvanced(true); },
    onManifestApplied: () => setStep('who'),
    onHired: async (agent) => {
      const id = projectRef.current;
      if (id) await joinTeam(id, agent.id);
    },
    secretary
  });

  // projects.json arrived after the sheet opened: take the default now.
  useEffect(() => {
    if (projectSel !== undefined || projects.length === 0) return;
    const id = pickDefault();
    setProjectSel(id);
    if (id) {
      const c = cwdForProject(projects, id, '');
      if (c) f.setCwd(c);
    }
  // pickDefault and f.setCwd read this render; only the projects' arrival matters.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, projectSel]);

  const chooseProject = (id: string | null) => {
    setProjectSel(id);
    f.setCwd(cwdForProject(projects, id, f.cwd));
    f.setError(undefined);
  };

  const draft: HireDraft = { name: f.name, cwd: f.cwd, command: f.command };
  const steps = stepsFor(mode);
  const goNext = () => {
    const probs = stepProblems(step, draft, mode);
    if (probs.length > 0) {
      f.setError(t(PROBLEM_KEY[probs[0]]));
      if (probs[0] === 'command') setAdvanced(true);
      return;
    }
    f.setError(undefined);
    const n = nextStep(step, mode);
    if (n) setStep(n);
  };
  const goBack = () => {
    const p = prevStep(step, mode);
    if (p) { f.setError(undefined); setStep(p); }
  };
  const jump = (to: HireStep) => {
    if (!canJumpTo(to, step, draft, mode)) return;
    f.setError(undefined);
    setStep(to);
  };

  const chosen = projects.find((p) => p.id === projectSel);
  const title = secretary ? t('fleet.secretary.hire') : cloneOf ? t('hireSheet.twinTitle', { name: cloneOf.name }) : t('hireSheet.title');
  const last = isLastStep(step, mode);

  return (
    <SheetFrame
      title={title}
      onClose={onClose}
      bar={f.accent}
      rail={<StepRail steps={steps} step={step} canGo={(s) => canJumpTo(s, step, draft, mode)} onPick={jump} />}
      foot={
        <>
          <PixelButton variant="ghost" size="md" onClick={onClose} disabled={f.busy}>{t('common.cancel')}</PixelButton>
          <div style={{ flex: 1 }} />
          {f.pendingHire && (
            <PixelButton variant="secondary" size="md" onClick={f.skipHire} disabled={f.busy}>{t('addAgent.skipHire')}</PixelButton>
          )}
          {prevStep(step, mode) && (
            <PixelButton variant="secondary" size="md" onClick={goBack} disabled={f.busy}>{t('common.back')}</PixelButton>
          )}
          {last ? (
            <PixelButton variant="primary" size="md" onClick={() => void f.submit()} disabled={f.busy}>
              {f.busy ? t('hireSheet.hiring') : t('hireSheet.hire')}
            </PixelButton>
          ) : (
            <PixelButton variant="primary" size="md" onClick={goNext} disabled={f.busy}>{t('common.next')}</PixelButton>
          )}
        </>
      }
    >
      {f.hireMeta && <HireImportBanner hireMeta={f.hireMeta} reviewProgress={f.reviewProgress} />}

      {step === 'who' && (
        <WhoStep
          name={f.name}
          onName={(next) => {
            f.setName(next);
            f.setNameChosen(true);
            const match = f.characterForName(next);
            if (match) f.setCharacter(match);
          }}
          character={f.character}
          onCharacter={(c, displayName) => { f.setCharacter(c); f.setName((cur) => nameAfterPick(cur, f.nameChosen, displayName)); }}
          accent={f.accent}
          onAccent={f.setAccent}
          description={f.description}
          onDescription={f.setDescription}
          goal={f.goal}
          onGoal={f.setGoal}
          roleLocked={secretary}
        />
      )}

      {/* The secretary works from the office home, where the manager runs, and joins no project's team. */}
      {step === 'where' && secretary && (
        <div style={S.FIELD}>
          <span style={S.LABEL}>{t('hireSheet.folder')}</span>
          <bdi dir="ltr" style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-small)', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {f.cwd}
          </bdi>
          <p style={NOTE}>{t('hireSheet.secretaryFolder')}</p>
        </div>
      )}

      {step === 'where' && !secretary && (
        <>
          <div style={S.FIELD}>
            <span style={S.LABEL}>{t('addAgent.project')}</span>
            {projects.length === 0 ? (
              <p style={NOTE}>{t('hireSheet.noProjectsYet')}</p>
            ) : (
              <div role="radiogroup" aria-label={t('addAgent.project')} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <ChoiceRow active={!projectSel} onClick={() => chooseProject(null)} accent={f.accent}>
                  <span style={{ flex: 1 }}>{t('hireSheet.noProject')}</span>
                </ChoiceRow>
                {projects.map((p) => (
                  <ChoiceRow key={p.id} active={projectSel === p.id} onClick={() => chooseProject(p.id)} accent={f.accent}>
                    {p.color && <span aria-hidden style={{ width: 4, alignSelf: 'stretch', background: `var(--cth-${p.color})`, flexShrink: 0 }} />}
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.id === lens ? t('mission.meeting.lensed', { name: p.name }) : p.name}
                    </span>
                    {p.cwd && (
                      <bdi dir="ltr" style={{ fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', color: 'var(--mc-text-3)' }}>
                        {lastSegment(p.cwd)}
                      </bdi>
                    )}
                  </ChoiceRow>
                ))}
              </div>
            )}
            {chosen && (
              <p style={NOTE}>
                {chosen.cwd ? t('hireSheet.joinsTeam', { name: chosen.name }) : t('hireSheet.projectNoFolder', { name: chosen.name })}
              </p>
            )}
          </div>

          <div style={S.FIELD}>
            <span style={S.LABEL}>{t('hireSheet.folder')}</span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                dir="ltr"
                value={f.cwd}
                onChange={(e) => f.setCwd(e.target.value)}
                placeholder={t('addAgent.projectPlaceholder')}
                aria-label={t('hireSheet.folder')}
                style={{ ...S.INPUT, flex: 1, fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-small)' }}
              />
              <PixelButton variant="secondary" size="md" onClick={() => void f.pickFolder()}>
                <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                  <Icon name="folder" /> {t('addAgent.pick')}
                </span>
              </PixelButton>
            </div>
            {f.repos.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBlockStart: 4 }}>
                <span style={{ ...S.LABEL, alignSelf: 'center' }}>{t('hireSheet.recentFolders')}</span>
                {f.repos.map((r) => (
                  <button key={r} type="button" title={r} onClick={() => f.setCwd(r)} style={chip(f.cwd === r, f.accent)}>
                    <bdi dir="ltr">{lastSegment(r)}</bdi>
                  </button>
                ))}
              </div>
            )}
            {f.folderNote && <p style={NOTE}>{f.folderNote}</p>}
          </div>
        </>
      )}

      {step === 'what' && (
        <>
          {/* The secretary is Claude Code's (its web search and fetch); only the model is the owner's to change. */}
          {!secretary && <EngineCards provider={f.provider} accent={f.accent} onPick={f.pickProvider} />}
          {f.preset.supportsModel && (
            <ModelCards
              options={withExtraModel(modelsForProvider(f.provider), f.model,
                f.hireMeta ? (m) => t('addAgent.fromHire', { model: m }) : (m) => t('editAgent.modelCurrent', { model: m }))}
              model={f.model}
              accent={f.accent}
              onPick={f.pickModel}
            />
          )}
          <OssQuickPicks provider={f.provider} model={f.model} accent={f.accent} onPick={f.pickModel} />
          {BYOK_ENGINES.includes(f.provider) && <p style={NOTE}>{t('addAgent.byokNote')}</p>}
          <ModelSummary provider={f.provider} model={f.model} />

          <Advanced open={advanced} onToggle={() => setAdvanced((v) => !v)}>
            <label style={S.FIELD}>
              <span style={S.LABEL}>{config.autoMode && f.preset.autoFlag ? t('addAgent.commandAuto') : t('addAgent.command')}</span>
              <input
                dir="ltr"
                value={f.command}
                onChange={(e) => f.setCommand(e.target.value)}
                placeholder={f.preset.defaultCommand || 'claude'}
                style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)' }}
              />
            </label>

            <label style={S.FIELD}>
              <span style={S.LABEL}>{t('addAgent.resumeSession')}</span>
              <input
                dir="ltr"
                value={f.resumeSessionId}
                onChange={(e) => { f.setResumeSessionId(e.target.value); f.setFolderNote(undefined); }}
                onBlur={() => void f.resolveFolderFromSession()}
                placeholder={t('addAgent.resumePlaceholder')}
                style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-small)' }}
              />
              {f.folderNote && <span style={NOTE}>{f.folderNote}</span>}
              {f.resuming && <span style={NOTE}>{t('addAgent.resumeNote')}</span>}
            </label>

            {/* Not for the secretary: never in a worktree, and an imported hire is a plain hire. */}
            {!secretary && (
            <>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: f.resuming ? 'not-allowed' : 'pointer', opacity: f.resuming ? 0.5 : 1 }}>
              <input
                type="checkbox"
                checked={f.resuming ? false : f.isolate}
                disabled={f.resuming}
                onChange={(e) => f.setIsolate(e.target.checked)}
                style={{ width: 16, height: 16 }}
              />
              <span style={{ fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-1)' }}>{t('addAgent.gitIsolation')}</span>
            </label>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <PixelButton
                variant="secondary"
                size="sm"
                onClick={() => void f.importHire()}
                disabled={f.busy}
                title={t('addAgent.importHireBtnTitle')}
              >
                {t('addAgent.importHireBtn')}
              </PixelButton>
            </div>
            <HirePromptBox
              showHirePrompt={f.showHirePrompt}
              setShowHirePrompt={f.setShowHirePrompt}
              copiedPrompt={f.copiedPrompt}
              copyHirePrompt={f.copyHirePrompt}
            />
            </>
            )}
          </Advanced>
        </>
      )}

      {/* A held Codex start asks here, in place of the error line. */}
      {f.held && f.heldCard.state && (
        <CodexFolderCard
          ptyId={f.held.ptyId}
          agentName={f.held.name}
          state={f.heldCard.state}
          placement="dialog"
          onAllow={() => { f.heldCard.keep(); f.setBusy(true); }}
          onStarted={(res) => { const held = f.held; f.heldCard.drop(); if (held) void f.finishStart(held, res); }}
          onRefused={() => f.setBusy(false)}
          onNotNow={() => { f.heldCard.drop(); f.setHeld(null); }}
        />
      )}
      {f.error && <div role="alert" style={ERROR}>{f.error}</div>}
    </SheetFrame>
  );
}

/* ---- editing -------------------------------------------------------------- */

function EditSheet({ agent, config, onClose }: { agent: Agent; config: HarnessConfig; onClose: () => void }) {
  const { t } = useTranslation();
  const updateAgent = useStore((s) => s.updateAgent);
  const mode: HireMode = 'edit';
  const originalProvider = inferAgentProvider(agent.command, agent.provider);
  const [step, setStep] = useState<HireStep>('who');
  const [advanced, setAdvanced] = useState(false);
  const [name, setName] = useState(agent.name);
  const [character, setCharacter] = useState<OfficeCharacterName>(agent.character);
  const [accent, setAccent] = useState<AccentColorName>(agent.accent);
  const [provider, setProvider] = useState<AgentProvider>(originalProvider);
  const [model, setModel] = useState<string | undefined>(agent.model);
  const [command, setCommand] = useState(agent.command?.trim() || buildSpawnCommand(config, agent.model, originalProvider));
  const [description, setDescription] = useState(agent.description);
  const [goal, setGoal] = useState(agent.goal ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  useEscape(onClose);

  const preset = providerPreset(provider);
  const pickProvider = (id: AgentProvider) => {
    setProvider(id);
    const nextModel = isClaudeProvider(id) ? config.defaultModel : config.providerDefaultModels?.[id];
    setModel(nextModel);
    setCommand(id === 'custom' ? (command.trim() || config.defaultCommand || '') : buildSpawnCommand(config, nextModel, id));
  };
  const pickModel = (id?: string) => {
    setModel(id);
    setCommand(buildSpawnCommand(config, id, provider));
  };
  const engineEdited = provider !== originalProvider
    || (model ?? '') !== (agent.model ?? '')
    || command.trim() !== (agent.command ?? '').trim();
  const canRestart = !!agent.ptyId && !agent.archived;

  const draft: HireDraft = { name, cwd: agent.cwd, command };
  const steps = stepsFor(mode);

  const patch = (): Partial<Agent> & { name: string; description: string } => ({
    name: name.trim() || agent.name,
    character,
    accent,
    provider,
    model,
    command: command.trim(),
    description: description.trim() || 'a fresh harness',
    goal: goal.trim() || undefined
  });
  const check = (): boolean => {
    const p = firstProblem(draft, mode);
    if (!p) return true;
    setError(t(PROBLEM_KEY[p]));
    setStep(PROBLEM_STEP[p]);
    if (p === 'command') setAdvanced(true);
    return false;
  };
  const save = () => {
    if (!check()) return;
    updateAgent(agent.id, patch());
    onClose();
  };
  const saveAndRestart = async () => {
    if (!check()) return;
    const p = patch();
    // restartAgent reads the engine it is leaving from the agent it is handed,
    // so it gets the agent as it runs now, with only the new words on it.
    const running: Agent = { ...agent, name: p.name, description: p.description, goal: p.goal, character, accent };
    updateAgent(agent.id, p);
    setBusy(true);
    setError(undefined);
    try {
      await restartAgent(running, p.model, { provider: p.provider, resume: true, resumeOptional: true, command: p.command });
      onClose();
    } catch (e) {
      setError(t('agentActions.restartFailed', { name: p.name, error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const last = isLastStep(step, mode);
  return (
    <SheetFrame
      title={t('hireSheet.editTitle', { name: agent.name })}
      onClose={onClose}
      bar={accent}
      rail={<StepRail steps={steps} step={step} canGo={(s) => canJumpTo(s, step, draft, mode)} onPick={(s) => { setError(undefined); setStep(s); }} />}
      foot={
        <>
          <PixelButton variant="ghost" size="md" onClick={onClose} disabled={busy}>{t('common.cancel')}</PixelButton>
          <div style={{ flex: 1 }} />
          {prevStep(step, mode) && (
            <PixelButton variant="secondary" size="md" onClick={() => { setError(undefined); setStep(prevStep(step, mode)!); }} disabled={busy}>
              {t('common.back')}
            </PixelButton>
          )}
          {!last && (
            <PixelButton variant="secondary" size="md" onClick={() => { setError(undefined); setStep(nextStep(step, mode)!); }} disabled={busy}>
              {t('common.next')}
            </PixelButton>
          )}
          <PixelButton variant={canRestart ? 'secondary' : 'primary'} size="md" onClick={save} disabled={busy}>
            {t('editAgent.saveChanges')}
          </PixelButton>
          {canRestart && (
            <PixelButton variant="primary" size="md" onClick={() => void saveAndRestart()} disabled={busy}>
              {busy ? t('common.restarting') : t('hireSheet.saveRestart')}
            </PixelButton>
          )}
        </>
      }
    >
      {step === 'who' && (
        <WhoStep
          name={name}
          onName={setName}
          character={character}
          onCharacter={(c, displayName) => { setCharacter(c); if (displayName) setName(displayName); }}
          accent={accent}
          onAccent={setAccent}
          description={description}
          onDescription={setDescription}
          goal={goal}
          onGoal={setGoal}
        />
      )}

      {step === 'what' && (
        <>
          <EngineCards provider={provider} accent={accent} onPick={pickProvider} />
          {preset.supportsModel && (
            <ModelCards
              options={withExtraModel(modelsForProvider(provider), model, (m) => t('editAgent.modelCurrent', { model: m }))}
              model={model}
              accent={accent}
              onPick={pickModel}
            />
          )}
          <OssQuickPicks provider={provider} model={model} accent={accent} onPick={pickModel} />
          <ModelSummary provider={provider} model={model} />
          {engineEdited && <p data-edit-agent-engine-note style={NOTE}>{t('hireSheet.engineNote')}</p>}

          <Advanced open={advanced} onToggle={() => setAdvanced((v) => !v)}>
            <label style={S.FIELD}>
              <span style={S.LABEL}>{config.autoMode && preset.autoFlag ? t('addAgent.commandAuto') : t('addAgent.command')}</span>
              <input
                dir="ltr"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder={preset.defaultCommand || 'claude'}
                style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)' }}
              />
            </label>
          </Advanced>
        </>
      )}

      {error && <div role="alert" style={ERROR}>{error}</div>}
    </SheetFrame>
  );
}

/* ---- parts ---------------------------------------------------------------- */

/** What Esc does while a hire/edit sheet is up: 'skip' when something drawn
 *  above the sheet owns it (the palette, a confirm) or a handler already took
 *  it; 'blur' when the person is in a field, so a first Esc leaves the field
 *  rather than throwing the whole edit away; 'close' otherwise. Shared with
 *  useHireForm (AddAgentModal), which closes the hire form the same way. */
export function sheetEscapeAction(e: KeyboardEvent): 'skip' | 'blur' | 'close' {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return 'skip';
  const top = useStore.getState().nav.overlays.at(-1)?.kind;
  if (top && top !== 'edit' && top !== 'hire' && top !== 'task') return 'skip';
  const el = e.target instanceof HTMLElement ? e.target : null;
  if (el && el.closest('[role="dialog"],[role="alertdialog"]') && !el.closest('[data-hire-sheet]')) return 'skip';
  if (el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return 'blur';
  return 'close';
}

function useEscape(onClose: () => void): void {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const act = sheetEscapeAction(e);
      if (act === 'skip') return;
      // Capture phase, and the key stops here, so the fullscreen terminal's
      // window handler does not also close the view underneath.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (act === 'blur') { (e.target as HTMLElement).blur(); return; }
      ref.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

function SheetFrame({ title, onClose, bar, rail, foot, children }: {
  title: string;
  onClose: () => void;
  bar?: AccentColorName;
  rail?: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div style={S.SCRIM} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} data-hire-sheet style={sheetBox()} onClick={(e) => e.stopPropagation()}>
        <div style={S.SHEET_HEAD}>
          {bar && <span aria-hidden style={{ width: 6, alignSelf: 'stretch', background: `var(--cth-${bar})` }} />}
          <h3 style={{ ...S.CARD_TITLE, flex: 1 }}>{title}</h3>
          <button type="button" onClick={onClose} aria-label={t('common.close')} style={S.LINK_BUTTON}>✕</button>
        </div>
        {rail}
        <div style={BODY}>{children}</div>
        {foot && <div style={{ ...S.SHEET_FOOT, alignItems: 'center', flexWrap: 'wrap' }}>{foot}</div>}
      </div>
    </div>
  );
}

function StepRail({ steps, step, canGo, onPick }: {
  steps: readonly HireStep[];
  step: HireStep;
  canGo: (s: HireStep) => boolean;
  onPick: (s: HireStep) => void;
}) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  return (
    <nav
      aria-label={t('hireSheet.stepsLabel')}
      style={{ display: 'flex', gap: 6, paddingInline: 16, paddingBlock: 10, borderBlockEnd: '1px solid var(--mc-divider)' }}
    >
      {steps.map((s, i) => {
        const active = s === step;
        const reachable = active || canGo(s);
        return (
          <button
            key={s}
            type="button"
            aria-current={active ? 'step' : undefined}
            disabled={!reachable}
            onClick={() => onPick(s)}
            style={{
              flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'start',
              paddingInline: 10, paddingBlock: 6, border: 'none', font: 'inherit',
              cursor: reachable ? 'pointer' : 'not-allowed', opacity: reachable ? 1 : 0.55,
              background: active ? 'var(--mc-bg-stage)' : 'transparent',
              boxShadow: active ? 'inset 0 -2px 0 var(--mc-focus)' : 'var(--mc-elev-0)',
              color: 'var(--mc-text-1)'
            }}
          >
            <span style={{ display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 'var(--mc-fs-body)', fontWeight: 600 }}>
              <bdi style={{ fontFamily: 'var(--mc-font-mono)', color: active ? 'var(--mc-text-1)' : 'var(--mc-text-3)' }}>{fmt(i + 1)}</bdi>
              {t(`hireSheet.steps.${s}`)}
            </span>
            <span style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {t(`hireSheet.stepHints.${s}`)}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

function WhoStep({
  name, onName, character, onCharacter, accent, onAccent, description, onDescription, goal, onGoal, roleLocked = false
}: {
  name: string;
  onName: (next: string) => void;
  character: OfficeCharacterName;
  onCharacter: (c: OfficeCharacterName, displayName?: string) => void;
  accent: AccentColorName;
  onAccent: (a: AccentColorName) => void;
  description: string;
  onDescription: (v: string) => void;
  goal: string;
  onGoal: (v: string) => void;
  /** The secretary's role line is fixed: shown, not edited; no templates, no goal. */
  roleLocked?: boolean;
}) {
  const { t } = useTranslation();
  // Content direction is gated on the app language, never sniffed (test/arabic-ui).
  const rtl = useRtl();
  return (
    <>
      <label style={S.FIELD}>
        <span style={S.LABEL}>{t('addAgent.name')}</span>
        <input
          dir={rtl ? 'auto' : undefined}
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder={t('addAgent.namePlaceholder')}
          style={S.INPUT}
          autoFocus
        />
      </label>

      <div style={S.FIELD}>
        <span style={S.LABEL}>{t('addAgent.character')}</span>
        <CharacterPicker value={character} accent={accent} scale={1.5} onPick={onCharacter} />
      </div>

      <div style={S.FIELD}>
        <span style={S.LABEL}>{t('addAgent.color')}</span>
        <div role="radiogroup" aria-label={t('addAgent.color')} style={{ display: 'flex', gap: 6 }}>
          {ACCENTS.map((a) => (
            <button
              key={a}
              type="button"
              role="radio"
              aria-checked={accent === a}
              aria-label={t(`editAgent.accent.${a}`)}
              title={t(`editAgent.accent.${a}`)}
              onClick={() => onAccent(a)}
              style={{
                width: 28, height: 28, border: 'none', cursor: 'pointer',
                background: `var(--cth-${a})`,
                boxShadow: accent === a
                  ? 'inset 0 0 0 1.5px var(--cth-ink-500), 0 0 0 2px var(--cth-ink-900)'
                  : 'inset 0 0 0 1px var(--cth-ink-300)'
              }}
            />
          ))}
        </div>
      </div>

      {roleLocked && (
        <div style={S.FIELD}>
          <span style={S.LABEL}>{t('addAgent.description')}</span>
          <input value={description} readOnly aria-readonly="true" style={{ ...S.INPUT, color: 'var(--mc-text-2)' }} />
          <p style={NOTE}>{t('hireSheet.secretaryRole')}</p>
        </div>
      )}

      {!roleLocked && (
      <>
      <div style={S.FIELD}>
        <span style={S.LABEL}>{t('hireSheet.role')}</span>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {DESCRIPTION_TEMPLATES.map((tpl) => {
            const on = description === tpl.description && goal === tpl.goal;
            return (
              <button
                key={tpl.labelKey}
                type="button"
                aria-pressed={on}
                title={tpl.goal}
                onClick={() => { onDescription(tpl.description); onGoal(tpl.goal); }}
                style={chip(on, accent)}
              >
                {t(tpl.labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      <label style={S.FIELD}>
        <span style={S.LABEL}>{t('addAgent.description')}</span>
        <input
          dir={rtl ? 'auto' : undefined}
          value={description}
          onChange={(e) => onDescription(e.target.value)}
          placeholder={t('addAgent.descriptionPlaceholder')}
          style={S.INPUT}
        />
      </label>

      <label style={S.FIELD}>
        <span style={S.LABEL}>{t('addAgent.goal')}</span>
        <textarea
          dir={rtl ? 'auto' : undefined}
          value={goal}
          onChange={(e) => onGoal(e.target.value)}
          placeholder={t('addAgent.goalPlaceholder')}
          rows={3}
          style={{ ...S.INPUT, resize: 'vertical', lineHeight: 1.6 }}
        />
      </label>
      </>
      )}
    </>
  );
}

function EngineCards({ provider, accent, onPick }: { provider: AgentProvider; accent: AccentColorName; onPick: (id: AgentProvider) => void }) {
  const { t } = useTranslation();
  return (
    <div style={S.FIELD}>
      <span style={S.LABEL}>{t('addAgent.provider')}</span>
      <div role="radiogroup" aria-label={t('addAgent.provider')} style={CARD_GRID}>
        {AGENT_PROVIDER_PRESETS.map((p) => {
          const active = provider === p.id;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onPick(p.id)}
              title={
                p.id === 'antigravity' ? t('addAgent.providerAntigravity')
                  : p.id === 'codex' ? t('addAgent.providerCodex')
                    : p.id === 'custom' ? t('addAgent.providerCustom')
                      : p.label
              }
              style={card(active, accent)}
            >
              <ProviderLogo provider={p.id} size={18} />
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ModelCards({ options, model, accent, onPick }: {
  options: ModelOption[];
  model: string | undefined;
  accent: AccentColorName;
  onPick: (id?: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={S.FIELD}>
      <span style={S.LABEL}>{t('addAgent.model')}</span>
      <div role="radiogroup" aria-label={t('addAgent.model')} style={CARD_GRID}>
        {options.map((m) => {
          const active = (model ?? '') === (m.id ?? '');
          return (
            <button
              key={`${m.id ?? ''}|${m.label}`}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onPick(m.id)}
              title={m.id ?? t('addAgent.cliDefaultModel')}
              style={card(active, accent)}
            >
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The ModelFacts line for the picked engine and model. */
function ModelSummary({ provider, model }: { provider: AgentProvider; model: string | undefined }) {
  const { t } = useTranslation();
  return (
    <div style={{ ...S.FIELD, paddingInline: 10, paddingBlock: 8, background: 'var(--mc-bg-inbox)', boxShadow: 'var(--mc-elev-0)' }}>
      <span style={S.LABEL}>{t('hireSheet.modelSummary')}</span>
      <ModelFacts provider={provider} model={model} />
    </div>
  );
}

function Advanced({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const rtl = useRtl();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, boxShadow: 'var(--mc-elev-0)' }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        style={{
          display: 'flex', alignItems: 'baseline', gap: 8, textAlign: 'start', border: 'none', font: 'inherit', cursor: 'pointer',
          paddingInline: 10, paddingBlock: 8, background: 'transparent', color: 'var(--mc-text-1)'
        }}
      >
        <span aria-hidden style={{ color: 'var(--mc-text-3)' }}>{open ? '▾' : rtl ? '◂' : '▸'}</span>
        <span style={{ fontWeight: 600, fontSize: 'var(--mc-fs-small)' }}>{t('hireSheet.advanced')}</span>
        <span style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' }}>{t('hireSheet.advancedHint')}</span>
      </button>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingInline: 10, paddingBlockEnd: 10 }}>
          {children}
        </div>
      )}
    </div>
  );
}

function ChoiceRow({ active, onClick, accent, children }: { active: boolean; onClick: () => void; accent: AccentColorName; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      style={{ ...card(active, accent), justifyContent: 'flex-start', width: '100%' }}
    >
      {children}
    </button>
  );
}

/** The picker's list plus the model in hand when the list does not know it
 *  (a newer model from a hire, or the twin's / the agent's current one). */
function withExtraModel(known: ModelOption[], model: string | undefined, label: (m: string) => string): ModelOption[] {
  return model && !known.some((m) => m.id === model) ? [...known, { id: model, label: label(model) }] : known;
}

/* ---- styles (tokens only) ------------------------------------------------- */

/** A function, not a const: ProjectsView → ProjectRail → EditAgentModal → this
 *  file is an import cycle, so nothing from ProjectsView is read at load time. */
const sheetBox = (): CSSProperties => ({ ...S.SHEET, width: 760, height: 'min(680px, 90vh)' });
const BODY: CSSProperties = {
  flex: 1, minHeight: 0, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14
};
const NOTE: CSSProperties = { margin: 0, fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)', textAlign: 'start' };
const ERROR: CSSProperties = {
  paddingInline: 10, paddingBlock: 6, fontSize: 'var(--mc-fs-small)', color: 'var(--mc-danger-ink)',
  background: 'var(--cth-coral-light)', boxShadow: 'inset 0 0 0 1px var(--cth-coral)'
};
const CARD_GRID: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 6 };

function card(active: boolean, accent: AccentColorName): CSSProperties {
  return {
    display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, textAlign: 'start',
    paddingInline: 10, paddingBlock: 8, border: 'none', font: 'inherit', fontSize: 'var(--mc-fs-small)', cursor: 'pointer',
    color: 'var(--mc-text-1)',
    background: active ? `var(--cth-${accent}-light)` : 'var(--mc-bg-stage)',
    boxShadow: active ? 'inset 0 0 0 1.5px var(--cth-ink-500)' : 'var(--mc-elev-0)'
  };
}

function chip(active: boolean, accent: AccentColorName): CSSProperties {
  return {
    paddingInline: 8, paddingBlock: 2, border: 'none', font: 'inherit', fontSize: 'var(--mc-fs-caption)', cursor: 'pointer',
    color: 'var(--mc-text-1)',
    background: active ? `var(--cth-${accent}-light)` : 'var(--mc-bg-stage)',
    boxShadow: active ? 'inset 0 0 0 1.5px var(--cth-ink-500)' : 'var(--mc-elev-0)'
  };
}
