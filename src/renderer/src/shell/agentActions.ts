/**
 * ONE REGISTRY OF AGENT ACTIONS (Mission Control, blueprint 3.2 / 3.4, phase 2).
 *
 * Every door that does something TO an agent (steer it, take its tools, a 1:1,
 * the IDE, its chat, edit, restart & continue, archive, end, its voice, its id) is
 * declared here once: the workspace header draws the 'primary' group as its
 * buttons and the 'menu' group behind its ⋯, and the right-click menu
 * (components/agentRow/AgentContextMenu.tsx) draws its agent items from the
 * same list. Each `run` makes exactly the calls the classic surfaces made
 * (AgentControlStrip, AgentHoldButton, AgentDetailPanel, FullscreenTerminal,
 * the context menu); nothing here is a new capability.
 *
 * What is new is where a confirmation is asked. In the mission shell a kill
 * and a model-changing restart open a 'confirm' overlay on the nav stack
 * (props: titleKey, bodyKey, confirmLabelKey, onConfirmActionId, agentId, plus
 * the resolved title / message / confirmLabel / onConfirm the current
 * OverlayHost draws); the classic shell keeps its window.confirm.
 *
 * The pure parts (who may do what, grouping, ordering, labels, the confirm
 * texts, the restart plan) need no React, store or window, so
 * test/agent-actions.test.cjs loads this file through load-ts. Everything that
 * touches the app is reached through `AgentActionDeps`, loaded lazily on the
 * first run (the same lazy import terminalPool uses for the store), and
 * replaceable in a test with `setAgentActionDeps`.
 */
import type { AgentProvider } from '@shared/agentProvider';
import { inferAgentProvider, providerPreset } from '@shared/agentProvider';
import { cloneableIdsOf } from '@shared/responder';
import { orchestratorEngineOptions } from '@shared/engineOptions';

/* ---- the shapes ----------------------------------------------------------- */

export type AgentActionId =
  | 'steer' | 'stopTools' | 'hold' | 'ide'
  | 'chat' | 'edit' | 'restart' | 'halt' | 'focus' | 'speak' | 'copyId' | 'makeManager' | 'archive' | 'end';

export type AgentActionGroup = 'primary' | 'menu';

/** A name from components/Icon.tsx (IconName); kept as a literal union here so
 *  this file stays free of React imports. test/agent-actions.test.cjs checks
 *  every one against Icon.tsx. */
export type AgentActionIcon =
  | 'arrow-right' | 'pause' | 'play' | 'code' | 'edit' | 'clock' | 'expand'
  | 'mic' | 'info' | 'folder' | 'x' | 'sparkle' | 'person' | 'crown' | 'chat';

/** The part of a roster Agent the rules read. Structural, so a test builds one. */
export interface ActionAgent {
  id: string;
  name: string;
  ptyId?: string;
  isGod?: boolean;
  onHold?: boolean;
  archived?: boolean;
  command?: string;
  provider?: AgentProvider;
  model?: string;
  isAssistant?: boolean;
  /** The office secretary: never the manager (cloneableIdsOf leaves it out); chat and restart work for it. */
  isSecretary?: boolean;
  /** Its job; 'temp' for a temp. */
  role?: string;
  /** 'working' while a turn runs (a swap waits for it). */
  status?: string;
}

/** What the rules know besides the agent. Built with `actionState()`. */
export interface AgentActionState {
  /** The control snapshot says its tools are blocked (asked when a surface opens). */
  paused: boolean;
  /** A surface that can restart an agent has registered (`provideAgentRestart`). */
  canRestart: boolean;
  /** The preload has the voice-clip door (hiveVoiceClip). */
  canSpeak: boolean;
  /** The preload has the clipboard door. */
  canCopy: boolean;
}

/** What a surface may hand a run. All optional: `run(agentId)` alone works. */
export interface AgentActionContext {
  /** stopTools: the surface already knows the snapshot; otherwise it is asked. */
  paused?: boolean;
  /** steer: the note to hand the agent. Without it the workspace is asked to open its steer box. */
  text?: string;
  /** edit: the surface draws its own editor (classic surfaces have no overlay host). */
  openEditor?: (agentId: string) => void;
  /** restart: the model / engine picked. Absent or unchanged: Restart & Continue on the same model. */
  restartTo?: { model?: string; provider?: AgentProvider };
}

export interface AgentAction {
  id: AgentActionId;
  labelKey: string;
  /** The label while `active` holds (Resume tools, Release 1:1). */
  activeLabelKey?: string;
  icon: AgentActionIcon;
  activeIcon?: AgentActionIcon;
  group: AgentActionGroup;
  danger?: boolean;
  /** The `data-menu-item` the context menu gives its row (kept from before the registry). */
  menuData?: string;
  active?: (agent: ActionAgent, state: AgentActionState) => boolean;
  enabled: (agent: ActionAgent, state: AgentActionState) => boolean;
  run: (agentId: string, ctx?: AgentActionContext) => void | Promise<void>;
}

/* ---- the app, reached lazily ---------------------------------------------- */

type ControlAnswer = { paused?: boolean } | null;

/** The window.cth doors the actions use (a structural subset of CthApi). */
export interface ActionBridge {
  controlSnapshot?(agentId: string): Promise<ControlAnswer>;
  controlPause(agentId: string, on: boolean): Promise<unknown>;
  controlResume(agentId: string): Promise<unknown>;
  controlHalt(agentId: string): Promise<unknown>;
  controlSteer(agentId: string, text: string): Promise<unknown>;
  hiveSetAgentHold?(agentId: string, hold: boolean): Promise<{ ok: boolean; error?: string }>;
  killPty(ptyId: string): Promise<{ ok: boolean; error?: string }>;
  copyToClipboard?(text: string): Promise<unknown>;
  hiveVoiceClip?(agentId: string): Promise<string | null>;
  hiveMakeManager?(agentId: string, req?: { model?: string; command?: string; dryRun?: boolean }): Promise<{ ok: boolean; error?: string; warnings?: string[] }>;
}

/** The store calls the actions use (a structural subset of the zustand state). */
export interface ActionStore {
  agents: readonly ActionAgent[];
  updateAgent(id: string, patch: { onHold: boolean }): void;
  archiveAgent(id: string): void;
  setIdeOpen(open: boolean, agentId?: string | null): void;
  setFullscreen(id: string | null): void;
  select(id: string): void;
  navigate(to: { view: 'workspace'; agentId: string; sub?: 'terminal' } | { view: 'chat'; agentId: string }): void;
  openOverlay(kind: 'confirm' | 'edit', props?: Record<string, unknown>): string;
}

export type ActionVars = Record<string, string | number>;

export interface AgentActionDeps {
  store(): ActionStore;
  cth: ActionBridge;
  t(key: string, vars?: ActionVars): string;
  disposeTerminal(ptyId: string): void;
  /** The card the agent is on now (doing before blocked before todo), or null. */
  runningTask(agentId: string): { id: string; title: string } | null;
  /** The mission shell (with its overlay host) is the one on screen. */
  isMission(): boolean;
  /** The classic shell's yes/no. */
  confirm(message: string): boolean;
  toast(text: string): void;
  /** Play the agent's recorded line, as a click on the floor does. */
  speak(agentId: string): void;
  /** Ask the open workspace to put the cursor in its steer box. */
  requestSteerBox(agentId: string): void;
  /** Mission only: toggle the shell's focus mode (F). Optional, so a fake may leave it out. */
  toggleFocusMode?(): void;
  /** The window's steps of a manager swap (managerSwapRun.ts), after the yes. */
  makeManager?(agentId: string, opts: { resumeOld: boolean }): Promise<unknown>;
}

let injected: AgentActionDeps | null = null;
let loading: Promise<AgentActionDeps> | null = null;

/** Test seam (and nothing else): replace the app with fakes. Null goes back to the app. */
export function setAgentActionDeps(deps: AgentActionDeps | null): void {
  injected = deps;
}

function deps(): Promise<AgentActionDeps> {
  if (injected) return Promise.resolve(injected);
  if (!loading) loading = loadAppDeps().catch((e: unknown) => { loading = null; throw e; });
  return loading;
}

async function loadAppDeps(): Promise<AgentActionDeps> {
  const [storeMod, poolMod, i18nMod, ledgerMod, toastMod, voiceMod] = await Promise.all([
    import('@/store/store'),
    import('@/components/terminalPool'),
    import('@/i18n'),
    import('@/store/taskLedger'),
    import('@/components/toast'),
    import('./agentVoice')
  ]);
  const i18n = i18nMod.default;
  return {
    store: () => storeMod.useStore.getState(),
    cth: window.cth,
    t: (key, vars) => String(vars ? i18n.t(key, vars) : i18n.t(key)),
    disposeTerminal: poolMod.disposeTerminal,
    runningTask: (agentId) => {
      const card = ledgerMod.ticketOf(ledgerMod.readTaskLedger(), agentId);
      return card ? { id: card.id, title: card.title } : null;
    },
    isMission: isMissionLayout,
    confirm: (message) => window.confirm(message),
    toast: (text) => { toastMod.showToast(text); },
    speak: (agentId) => voiceMod.speakAgent(agentId),
    requestSteerBox: (agentId) => {
      window.dispatchEvent(new CustomEvent(STEER_BOX_EVENT, { detail: { agentId } }));
    },
    toggleFocusMode: requestFocusMode,
    makeManager: async (agentId, opts) => (await import('./managerSwapRun')).runManagerSwap(agentId, opts)
  };
}

/** The event a workspace listens to for "open the steer box" ({ agentId }). */
export const STEER_BOX_EVENT = 'cth:agent-steer';

/** The event the mission shell listens to for "toggle focus mode" (F): the
 *  workspace's own focus replaces the old full-screen terminal (blueprint 3.4). */
export const FOCUS_MODE_EVENT = 'cth:focus-mode';
export function requestFocusMode(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(FOCUS_MODE_EVENT));
}

/** App.tsx marks the mission shell's root with data-layout="mission"; its
 *  overlay host is drawn only there. */
export function isMissionLayout(): boolean {
  return typeof document !== 'undefined' && !!document.querySelector('[data-layout="mission"]');
}

/* ---- restart: a port the surface that owns restartWithModel fills -------- */

export interface AgentRestartOptions {
  model?: string;
  provider?: AgentProvider;
  resume: boolean;
  resumeOptional?: boolean;
}
export type AgentRestartImpl = (agentId: string, opts: AgentRestartOptions) => Promise<void>;

let restartImpl: AgentRestartImpl | null = null;
const restartListeners = new Set<() => void>();

/** The restart sequence lives in components/restartAgent (kill, respawn on
 *  the same pty id, resume, remount the terminal). The surface that
 *  holds it registers it here; until one does, Restart is not offered.
 *  Returns the unregister. */
export function provideAgentRestart(impl: AgentRestartImpl): () => void {
  restartImpl = impl;
  restartListeners.forEach((f) => f());
  return () => {
    if (restartImpl !== impl) return;
    restartImpl = null;
    restartListeners.forEach((f) => f());
  };
}
export function hasAgentRestart(): boolean { return restartImpl !== null; }
/** For a hook that wants to re-render when Restart becomes available. */
export function subscribeAgentRestart(cb: () => void): () => void {
  restartListeners.add(cb);
  return () => { restartListeners.delete(cb); };
}

/* ---- pure rules ----------------------------------------------------------- */

export function actionState(p: Partial<AgentActionState> = {}): AgentActionState {
  return {
    paused: p.paused === true,
    canRestart: p.canRestart === true,
    canSpeak: p.canSpeak === true,
    canCopy: p.canCopy === true
  };
}

/** A running process this app can talk to. */
function live(a: ActionAgent): boolean {
  return !!a.ptyId && !a.archived;
}

/** May this agent take the manager's seat: a live, lasting employee (not the
 *  manager, the assistant, a temp) on an engine that can run the manager. */
export function canBeManager(a: ActionAgent): boolean {
  if (!live(a) || a.isGod) return false;
  if (cloneableIdsOf([a]).length !== 1) return false;
  const provider = inferAgentProvider(a.command, a.provider);
  return orchestratorEngineOptions('').some((o) => o.value === provider && !o.disabled);
}

/** The warning lines a swap shows, as i18n keys (main/managerSwap.ts swapWarnings). */
export const MANAGER_WARNING_KEYS: Record<string, string> = {
  'no-remote-control': 'makeManager.warn.noRemoteControl',
  'no-live-roster': 'makeManager.warn.noLiveRoster',
  'type-into-tui': 'makeManager.warn.typeIntoTui'
};

/** The plan for Restart & Continue, mirroring the Command Center's callers:
 *  - nothing picked, or the same model: Restart & Continue on the same model
 *    ({ resume: true }, the hard resume, as the button always asked);
 *  - a new model: the model picker's call ({ resume: same engine, resumeOptional }),
 *    which costs or loses something, so it is confirmed first. */
export interface RestartPlan {
  opts: AgentRestartOptions;
  confirm: null | { titleKey: string; bodyKey: string; confirmLabelKey: string; vars: ActionVars };
}

export function restartPlan(agent: ActionAgent, to?: { model?: string; provider?: AgentProvider }): RestartPlan {
  const current = inferAgentProvider(agent.command, agent.provider);
  const next = to?.provider ?? current;
  const modelChanged = !!to && (next !== current || (to.model ?? undefined) !== (agent.model ?? undefined));
  if (!modelChanged) return { opts: { model: agent.model, resume: true }, confirm: null };
  const resume = next === current;
  const word = (provider: AgentProvider, model: string | undefined) =>
    model ? model : providerPreset(provider).label;
  return {
    opts: { model: to!.model, provider: next, resume, resumeOptional: true },
    confirm: {
      titleKey: 'agentActions.restartTitle',
      bodyKey: resume ? 'agentActions.restartBodyResume' : 'agentActions.restartBodyFresh',
      confirmLabelKey: 'agentActions.restartConfirm',
      vars: { name: agent.name, from: word(current, agent.model), to: word(next, to!.model) }
    }
  };
}

/** The words of the confirm before a kill: it names the card the agent is on. */
export function endConfirmSpec(
  agent: ActionAgent,
  task: { id: string; title: string } | null,
  kind: 'end' | 'archive' = 'end'
): { titleKey: string; bodyKey: string; confirmLabelKey: string; vars: ActionVars } {
  return {
    titleKey: kind === 'end' ? 'agentActions.endTitle' : 'agentActions.archiveTitle',
    bodyKey: task ? 'agentActions.endBodyTask' : 'agentDetail.killConfirm',
    confirmLabelKey: kind === 'end' ? 'agentActions.endConfirm' : 'agentMenu.archive',
    vars: task ? { name: agent.name, task: `${task.id} · ${task.title}` } : { name: agent.name }
  };
}

/* ---- the runs ------------------------------------------------------------- */

function agentOf(d: AgentActionDeps, id: string): ActionAgent | undefined {
  return d.store().agents.find((a) => a.id === id);
}

/** Kill + archive: AgentDetailPanel.onKill / FullscreenTerminal's ✕ / the menu's Archive, after their confirm. */
async function killAndArchive(d: AgentActionDeps, agent: ActionAgent): Promise<void> {
  if (agent.ptyId) {
    await d.cth.killPty(agent.ptyId);
    d.disposeTerminal(agent.ptyId);
  }
  d.store().archiveAgent(agent.id);
}

/** Ask, then run `actionId`'s confirmed step. Mission: an overlay. Classic: window.confirm. */
async function confirmThen(
  d: AgentActionDeps,
  actionId: AgentActionId,
  agent: ActionAgent,
  spec: { titleKey: string; bodyKey: string; confirmLabelKey: string; vars: ActionVars },
  classicMessage: string,
  extra?: Record<string, unknown>
): Promise<void> {
  if (d.isMission()) {
    d.store().openOverlay('confirm', {
      titleKey: spec.titleKey,
      bodyKey: spec.bodyKey,
      bodyVars: spec.vars,
      confirmLabelKey: spec.confirmLabelKey,
      onConfirmActionId: actionId,
      agentId: agent.id,
      ...(extra ? { extra } : {}),
      // What OverlayHost's ConfirmOverlay draws today.
      title: d.t(spec.titleKey, spec.vars),
      message: d.t(spec.bodyKey, spec.vars),
      confirmLabel: d.t(spec.confirmLabelKey, spec.vars),
      danger: AGENT_ACTIONS.find((a) => a.id === actionId)?.danger === true,
      onConfirm: () => { void runConfirmedAgentAction(actionId, agent.id, extra); }
    });
    return;
  }
  if (!d.confirm(classicMessage)) return;
  await runConfirmedAgentAction(actionId, agent.id, extra);
}

/** The step after a yes, by action id: what a confirm overlay runs (props.onConfirmActionId). */
export async function runConfirmedAgentAction(actionId: string, agentId: string, extra?: Record<string, unknown>): Promise<void> {
  const d = await deps();
  const agent = agentOf(d, agentId);
  if (!agent) return;
  if (actionId === 'archive' || actionId === 'end') {
    await killAndArchive(d, agent);
    return;
  }
  if (actionId === 'restart') {
    const opts = extra?.restart as AgentRestartOptions | undefined;
    if (opts && restartImpl) await restartImpl(agent.id, opts);
  }
  if (actionId === 'makeManager') {
    await d.makeManager?.(agent.id, { resumeOld: extra?.resumeOld === true });
  }
}

/** Make this agent the manager: check with main, ask (naming both people, the
 *  engine and the warnings), then the window's steps. */
async function runMakeManager(id: string): Promise<void> {
  const d = await deps();
  const agent = agentOf(d, id);
  const god = d.store().agents.find((a) => a.isGod);
  if (!agent || !god || !canBeManager(agent)) return;
  if (agent.status === 'working' || god.status === 'working') { d.toast(d.t('makeManager.busy')); return; }
  const check = await Promise.resolve()
    .then(() => d.cth.hiveMakeManager?.(id, { model: agent.model, command: agent.command, dryRun: true }) ?? { ok: false, error: 'unavailable', warnings: undefined })
    .catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e), warnings: undefined }));
  if (!check.ok) { d.toast(d.t('makeManager.refused', { error: check.error ?? '' })); return; }
  const vars = { name: agent.name, old: god.name, engine: providerPreset(inferAgentProvider(agent.command, agent.provider)).label };
  const warnings = (check.warnings ?? []).map((w) => MANAGER_WARNING_KEYS[w]).filter(Boolean).map((k) => d.t(k));
  const message = [d.t('agentMenu.makeManagerConfirm', vars), ...warnings].join('\n\n');
  const resumeLabel = d.t('makeManager.resumeOld', vars);
  if (d.isMission()) {
    d.store().openOverlay('confirm', {
      titleKey: 'agentMenu.makeManager',
      bodyKey: 'agentMenu.makeManagerConfirm',
      bodyVars: vars,
      confirmLabelKey: 'agentMenu.makeManager',
      onConfirmActionId: 'makeManager',
      agentId: id,
      title: d.t('agentMenu.makeManager'),
      message,
      confirmLabel: d.t('agentMenu.makeManager'),
      // ConfirmOverlay draws a tick box and hands its state to onConfirm.
      checkLabel: resumeLabel,
      onConfirm: (checked?: boolean) => { void runConfirmedAgentAction('makeManager', id, { resumeOld: checked === true }); }
    });
    return;
  }
  if (!d.confirm(message)) return;
  // Classic: the tick box is a second question, default no.
  const resumeOld = d.confirm(resumeLabel);
  await runConfirmedAgentAction('makeManager', id, { resumeOld });
}

async function runStopTools(id: string, ctx?: AgentActionContext): Promise<void> {
  const d = await deps();
  let paused = ctx?.paused;
  if (paused === undefined) {
    const snap = await d.cth.controlSnapshot?.(id).catch(() => null);
    paused = !!snap?.paused;
  }
  if (paused) await d.cth.controlResume(id);
  else await d.cth.controlPause(id, true);
}

async function runHold(id: string): Promise<void> {
  const d = await deps();
  const agent = agentOf(d, id);
  if (!agent || agent.isGod) return;
  const held = !!agent.onHold;
  // Mirror locally only after main confirms the write (AgentHoldButton).
  const res = await Promise.resolve()
    .then(() => d.cth.hiveSetAgentHold?.(id, !held) ?? { ok: false })
    .catch(() => ({ ok: false }));
  if (res.ok) d.store().updateAgent(id, { onHold: !held });
}

async function runSteer(id: string, ctx?: AgentActionContext): Promise<void> {
  const d = await deps();
  const text = ctx?.text?.trim();
  if (text) { await d.cth.controlSteer(id, text); return; }
  // No note yet: open the place that takes one.
  if (d.isMission()) d.store().navigate({ view: 'workspace', agentId: id, sub: 'terminal' });
  else d.store().select(id);
  d.requestSteerBox(id);
}

async function runEdit(id: string, ctx?: AgentActionContext): Promise<void> {
  if (ctx?.openEditor) { ctx.openEditor(id); return; }
  const d = await deps();
  d.store().openOverlay('edit', { agentId: id });
}

async function runRestart(id: string, ctx?: AgentActionContext): Promise<void> {
  const d = await deps();
  const agent = agentOf(d, id);
  if (!agent || !agent.ptyId || !restartImpl) return;
  const plan = restartPlan(agent, ctx?.restartTo);
  if (!plan.confirm) { await restartImpl(agent.id, plan.opts); return; }
  await confirmThen(d, 'restart', agent, plan.confirm, d.t(plan.confirm.bodyKey, plan.confirm.vars), { restart: plan.opts });
}

async function runKill(id: string, kind: 'end' | 'archive'): Promise<void> {
  const d = await deps();
  const agent = agentOf(d, id);
  // Never the orchestrator: the floor would respawn him at once.
  if (!agent || agent.isGod) return;
  if (!agent.ptyId) { d.store().archiveAgent(agent.id); return; }
  const spec = endConfirmSpec(agent, d.runningTask(agent.id), kind);
  // Classic keeps its exact words.
  await confirmThen(d, kind, agent, spec, d.t('agentDetail.killConfirm', { name: agent.name }));
}

/* ---- the registry ------------------------------------------------------- */

export const AGENT_ACTIONS: readonly AgentAction[] = [
  {
    id: 'steer', labelKey: 'agentActions.steer', icon: 'arrow-right', group: 'primary',
    enabled: (a) => live(a),
    run: runSteer
  },
  {
    id: 'stopTools', labelKey: 'agentMenu.pauseTools', activeLabelKey: 'agentMenu.resumeTools',
    icon: 'pause', activeIcon: 'play', group: 'primary', menuData: 'pause',
    active: (_a, s) => s.paused,
    enabled: (a) => live(a),
    run: runStopTools
  },
  {
    id: 'hold', labelKey: 'agentMenu.hold', activeLabelKey: 'agentMenu.release',
    icon: 'person', group: 'primary', menuData: 'hold',
    active: (a) => !!a.onHold,
    enabled: (a) => !a.isGod && !a.archived,
    run: runHold
  },
  {
    id: 'ide', labelKey: 'agentDetail.ide', icon: 'code', group: 'primary',
    enabled: (a) => !a.archived,
    run: async (id) => { (await deps()).store().setIdeOpen(true, id); }
  },
  {
    // The chat view on this agent's conversation. The chat lists no archived
    // agent, so an archived one has no chat to open.
    id: 'chat', labelKey: 'chat.view.openChat', icon: 'chat', group: 'menu',
    enabled: (a) => !a.archived,
    run: async (id) => { (await deps()).store().navigate({ view: 'chat', agentId: id }); }
  },
  {
    id: 'edit', labelKey: 'agentMenu.edit', icon: 'edit', group: 'menu', menuData: 'edit',
    enabled: (a) => !a.isGod && !a.archived,
    run: runEdit
  },
  {
    id: 'restart', labelKey: 'agentActions.restart', icon: 'sparkle', group: 'menu',
    enabled: (a, s) => live(a) && s.canRestart,
    run: runRestart
  },
  {
    id: 'halt', labelKey: 'agentControl.stopAfterStep', icon: 'clock', group: 'menu',
    enabled: (a) => live(a),
    run: async (id) => { await (await deps()).cth.controlHalt(id); }
  },
  {
    id: 'focus', labelKey: 'agentActions.focus', icon: 'expand', group: 'menu',
    enabled: (a) => live(a),
    run: async (id) => {
      const d = await deps();
      // Mission: the agent's workspace, then the shell's focus mode (F), not
      // the old full-screen terminal with its second header.
      if (d.isMission()) { d.store().navigate({ view: 'workspace', agentId: id }); d.toggleFocusMode?.(); }
      else d.store().setFullscreen(id);
    }
  },
  {
    id: 'speak', labelKey: 'agentActions.speak', icon: 'mic', group: 'menu',
    enabled: (a, s) => s.canSpeak && !a.archived,
    run: async (id) => { (await deps()).speak(id); }
  },
  {
    id: 'copyId', labelKey: 'agentActions.copyId', icon: 'info', group: 'menu',
    enabled: (_a, s) => s.canCopy,
    run: async (id) => {
      const d = await deps();
      await d.cth.copyToClipboard?.(id);
      d.toast(d.t('agentActions.copied', { id }));
    }
  },
  {
    id: 'makeManager', labelKey: 'agentMenu.makeManager', icon: 'crown', group: 'menu',
    enabled: (a) => canBeManager(a),
    run: runMakeManager
  },
  {
    id: 'archive', labelKey: 'agentMenu.archive', icon: 'folder', group: 'menu', danger: true, menuData: 'archive',
    enabled: (a) => !a.isGod && !a.archived,
    run: (id) => runKill(id, 'archive')
  },
  {
    id: 'end', labelKey: 'agentActions.end', icon: 'x', group: 'menu', danger: true,
    enabled: (a) => !a.isGod && live(a),
    run: (id) => runKill(id, 'end')
  }
];

export function agentAction(id: AgentActionId): AgentAction {
  const found = AGENT_ACTIONS.find((a) => a.id === id);
  if (!found) throw new Error(`no agent action ${id}`);
  return found;
}

/** The enabled actions of a group, in registry order, the dangerous ones last. */
export function actionsIn(group: AgentActionGroup, agent: ActionAgent, state: AgentActionState): AgentAction[] {
  const list = AGENT_ACTIONS.filter((a) => a.group === group && a.enabled(agent, state));
  return [...list.filter((a) => !a.danger), ...list.filter((a) => a.danger)];
}

export function actionLabelKey(action: AgentAction, agent: ActionAgent, state: AgentActionState): string {
  return action.activeLabelKey && action.active?.(agent, state) ? action.activeLabelKey : action.labelKey;
}

export function actionIcon(action: AgentAction, agent: ActionAgent, state: AgentActionState): AgentActionIcon {
  return action.activeIcon && action.active?.(agent, state) ? action.activeIcon : action.icon;
}

/** The right-click menu's agent items, by section. Open, Message, Move, Rename
 *  and the note are the surface's own (AgentMenuHandlers) and stay there. */
export const CONTEXT_MENU_SECTIONS = {
  control: ['stopTools', 'hold'],
  identity: ['edit'],
  danger: ['archive']
} as const satisfies Record<string, readonly AgentActionId[]>;

export type ContextMenuSection = keyof typeof CONTEXT_MENU_SECTIONS;

export function contextMenuActions(section: ContextMenuSection, agent: ActionAgent, state: AgentActionState): AgentAction[] {
  const ids: readonly AgentActionId[] = CONTEXT_MENU_SECTIONS[section];
  return ids.map(agentAction).filter((a) => a.enabled(agent, state));
}
