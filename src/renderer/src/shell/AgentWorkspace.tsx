import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useStore, type Agent } from '@/store/store';
import { clearOpensOnTraces, opensOnTraces, workspaceTab, type NavSub } from '@/store/nav';
import { modelWord } from '@/store/config';
import { useTaskLedger, ticketOf } from '@/store/taskLedger';
import { ENGINE_NAME } from '@shared/engine';
import { SpritePortrait } from '@/components/SpritePortrait';
import { PixelBadge } from '@/components/PixelBadge';
import { AgentStatusBadge } from '@/components/AgentStatusBadge';
import { Icon, type IconName } from '@/components/Icon';
import { EngineMark } from '@/components/EngineMark';
import { ModelFacts } from '@/components/ModelFacts';
import { ContextGauge, contextPercent, percentColor, segmentsOf } from '@/components/agentRow/ContextGauge';
import { Ago } from '@/components/agentRow/Ago';
import { PtyTerminalView } from '@/components/PtyTerminalView';
import { terminalInstanceKey } from '@/components/terminalRecovery';
import { useHasTerminalDraft } from '@/components/terminalPool';
import { MessageQueueComposer, FOCUS_COMPOSER_EVENT } from '@/components/MessageQueueComposer';
import { HistoryView } from '@/components/HistoryView';
import { ChatPane, ChatSplit } from '@/components/ChatPane';
import { FullBuildBar } from '@/components/FullBuildBar';
import { setChatPaneOn, useChatPaneOn } from '@/terminal/chatPaneSetting';
import { ToolWaterfall } from '@/components/ToolWaterfall';
import { GitTab } from '@/components/GitTab';
import { AgentToolsTab } from '@/components/AgentToolsTab';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { pixelAction } from '@/components/classicAction';
import { restartAgent } from '@/components/restartAgent';
import { showToast } from '@/components/toast';
import i18n from '@/i18n';
import { Tabs, tabPanelProps, type TabItem } from '@/components/ui/Tabs';
import { usePtyParser } from '@/hooks/usePtyParser';
import {
  AGENT_ACTIONS, STEER_BOX_EVENT, actionIcon, actionLabelKey, actionState, actionsIn, hasAgentRestart, provideAgentRestart,
  requestFocusMode, subscribeAgentRestart, type AgentAction, type AgentActionState, type AgentRestartOptions
} from './agentActions';
import { miniAnchorRef } from './miniAnchor';
import { PlanPage } from './PlanPage';
import './workspace.css';

/* Under this stage width the header's action buttons drop their words and
   keep their icons; the tooltip and aria-label carry the name (blueprint 3.4). */
const COMPACT_BELOW = 900;

/** Icon names the pixel Icon draws; anything else is skipped, never drawn blank. */
const KNOWN_ICONS: ReadonlySet<string> = new Set<IconName>([
  'gear', 'plus', 'x', 'check', 'arrow-right', 'pause', 'play', 'bell', 'folder', 'terminal', 'code', 'web',
  'mcp', 'sparkle', 'expand', 'minimize', 'clock', 'mic', 'ledger', 'info', 'sidebar', 'image', 'edit', 'git',
  'chat', 'person'
]);

/** A registry action as this header draws it: label and icon already resolved
 *  for the agent's state (Pause/Resume tools, Hold/Release 1:1). */
interface WorkspaceAction {
  id: string;
  labelKey: string;
  icon: string;
  danger: boolean;
  enabled: boolean;
  run: () => void;
}

type ControlSnapshot = { paused?: boolean } | null;

/** The registry's Restart (⋯ menu): the same steps as the Command Center's
 *  Restart & Continue (components/restartAgent). A failure is told in a toast,
 *  as there is no restart banner here. */
async function restartFromRegistry(agentId: string, opts: AgentRestartOptions): Promise<void> {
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

/** The registry's view of this agent: the control snapshot (asked when the
 *  workspace opens and after each tools toggle) and whether Restart has an owner. */
function useActionState(agent: Agent): { state: AgentActionState; refresh: () => void } {
  const [snap, setSnap] = useState<ControlSnapshot>(null);
  const [tick, setTick] = useState(0);
  const [canRestart, setCanRestart] = useState(hasAgentRestart());
  useEffect(() => subscribeAgentRestart(() => setCanRestart(hasAgentRestart())), []);
  useEffect(() => {
    let alive = true;
    window.cth.controlSnapshot?.(agent.id)
      .then((s) => { if (alive) setSnap(s ?? null); })
      .catch(() => { /* no snapshot: the button says Pause */ });
    return () => { alive = false; };
  }, [agent.id, agent.ptyId, tick]);
  const state = actionState({
    paused: !!snap?.paused,
    canRestart,
    canSpeak: typeof window.cth.hiveVoiceClip === 'function',
    canCopy: typeof window.cth.copyToClipboard === 'function'
  });
  return { state, refresh: () => setTick((n) => n + 1) };
}

function toWorkspaceAction(a: AgentAction, agent: Agent, state: AgentActionState, after: () => void): WorkspaceAction {
  return {
    id: a.id,
    labelKey: actionLabelKey(a, agent, state),
    icon: actionIcon(a, agent, state),
    danger: !!a.danger,
    enabled: a.enabled(agent, state),
    run: () => { void Promise.resolve(a.run(agent.id, { paused: state.paused })).finally(after); }
  };
}

function ActionIcon({ icon }: { icon?: string }) {
  if (!icon || !KNOWN_ICONS.has(icon)) return null;
  return <span className="mc-ws-act-icon" aria-hidden="true"><Icon name={icon as IconName} /></span>;
}

/**
 * ONE WORKSPACE FOR EVERY AGENT, Eng. Sayed included (blueprint 3.4).
 *
 *   header (56px): portrait, name, status, project, engine/model (ModelFacts on
 *                  hover), context meter; actions at the end side and a ⋯ menu,
 *                  all from the agentActions registry, plus Open chat (the
 *                  chat view on this agent)
 *   now    (28px): ticket id, what the agent is doing, how long
 *   tabs   (36px): Terminal · History (its traces behind a toggle) · Skills &
 *                  MCP · Git, and Plan for the orchestrator: his plan with each
 *                  step's card and what waits for the owner's approval (office
 *                  cleanup 2026-12-10: Messages is the chat, Open chat goes
 *                  there; the private notes open from the ⋯ menu)
 *   body          : the panel of the selected tab
 *
 * The tab is per agent, in nav.subByAgent (navigate({ sub })). The terminal is
 * the pooled xterm (terminalPool): one per pty for the app's life. It stays
 * mounted (hidden) under the other tabs so its stream taps keep running, and
 * it is unmounted only where another view must own the pty: the old
 * full-screen overlay (FullscreenTerminal, if something still opens it). The
 * terminal's expand button asks the shell for focus mode (F), which
 * folds the rail and the inbox around this same view.
 */
export function AgentWorkspace({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const selectedId = useStore((s) => s.selectedId);
  const navigate = useStore((s) => s.navigate);
  const storedSub = useStore((s) => (s.nav.view === 'workspace' && s.nav.agentId === agentId ? s.nav.sub : s.nav.subByAgent[agentId]));
  const isGod = !!agent?.isGod;

  // While a workspace is open, the registry's Restart has its owner.
  useEffect(() => provideAgentRestart((id, opts) => restartFromRegistry(id, opts)), []);

  // Steer with no note yet (the registry's Steer): the registry has already
  // switched to the Terminal tab; put the caret in the message box under it.
  useEffect(() => {
    const onSteer = (e: Event) => {
      if ((e as CustomEvent<{ agentId?: string }>).detail?.agentId !== agentId) return;
      requestAnimationFrame(() => {
        window.dispatchEvent(new CustomEvent(FOCUS_COMPOSER_EVENT, { detail: { id: agentId } }));
      });
    };
    window.addEventListener(STEER_BOX_EVENT, onSteer);
    return () => window.removeEventListener(STEER_BOX_EVENT, onSteer);
  }, [agentId]);

  // The workspace is the agent's: keep the selection on it, so everything
  // that reads the selected agent (IDE, the command line's scope) means the same person.
  useLayoutEffect(() => {
    if (agent && selectedId !== agent.id) useStore.getState().select(agent.id);
  }, [agent, selectedId]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setCompact(w < COMPACT_BELOW);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [agent !== undefined]);

  if (!agent) return null;

  const sub: NavSub = workspaceTab(storedSub, isGod);

  const idBase = `mc-ws-${agent.id}`;
  const items: TabItem<NavSub>[] = [
    { key: 'terminal', label: t('shell.workspace.tabs.terminal'), icon: <Icon name="terminal" /> },
    ...(isGod ? [{ key: 'plan' as const, label: t('shell.workspace.tabs.plan'), icon: <Icon name="ledger" /> }] : []),
    { key: 'history', label: t('shell.workspace.tabs.history'), icon: <Icon name="clock" /> },
    { key: 'tools', label: t('shell.workspace.tabs.tools', 'Skills & MCP'), icon: <Icon name="mcp" /> },
    { key: 'git', label: t('shell.workspace.tabs.git'), icon: <Icon name="git" /> }
  ];

  return (
    <div ref={rootRef} className="mc-ws" data-agent={agent.id}>
      <WorkspaceHeader agent={agent} compact={compact} />
      <NowLine agent={agent} />
      <Tabs
        items={items}
        value={sub}
        onChange={(next) => navigate({ view: 'workspace', agentId: agent.id, sub: next })}
        label={t('shell.workspace.tabsLabel', { name: agent.name })}
        idBase={idBase}
      />
      <div className="mc-ws-body">
        <TerminalPanel agent={agent} shown={sub === 'terminal'} idBase={idBase} compact={compact} />
        {sub === 'plan' && isGod && (
          <div className="mc-ws-panel" {...tabPanelProps(idBase, 'plan')}>
            <PlanPage god={agent} />
          </div>
        )}
        {sub === 'history' && (
          <div className="mc-ws-panel" {...tabPanelProps(idBase, 'history')}>
            <HistoryPanel agent={agent} />
          </div>
        )}
        {sub === 'tools' && (
          <div className="mc-ws-panel" {...tabPanelProps(idBase, 'tools')}>
            <ErrorBoundary key={agent.id} where={t('shell.workspace.tabs.tools', 'Skills & MCP')} recover="remount" button={pixelAction}>
              <AgentToolsTab agentId={agent.id} agentName={agent.name} />
            </ErrorBoundary>
          </div>
        )}
        {sub === 'git' && (
          <div className="mc-ws-panel" {...tabPanelProps(idBase, 'git')}>
            <GitTab cwd={agent.worktreePath || agent.cwd} />
          </div>
        )}
      </div>
    </div>
  );
}

/* ---- header ---------------------------------------------------------------- */

function WorkspaceHeader({ agent, compact }: { agent: Agent; compact: boolean }) {
  const { t } = useTranslation();
  const typing = useHasTerminalDraft(agent.ptyId);
  const pct = contextPercent(agent.contextTokens, agent.contextLimit);

  const navigate = useStore((s) => s.navigate);
  const { state, refresh } = useActionState(agent);
  // The private notes (a tab before the office cleanup) open over the body from the ⋯ menu.
  const actsRef = useRef<HTMLDivElement | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  // Header: the primary group in registry order (Steer, Stop tools, 1:1, IDE),
  // drawn disabled when the rule says no, except 1:1, which the orchestrator
  // never has; then Open chat, this agent's conversation in the chat view.
  // The ⋯ menu: the enabled menu actions, the dangerous ones last.
  const header = AGENT_ACTIONS
    .filter((a) => a.group === 'primary' && !(a.id === 'hold' && agent.isGod))
    .map((a) => toWorkspaceAction(a, agent, state, refresh));
  header.push({
    id: 'openChat',
    labelKey: 'chat.view.openChat',
    icon: 'chat',
    danger: false,
    // The chat lists no archived agent.
    enabled: !agent.archived,
    run: () => navigate({ view: 'chat', agentId: agent.id })
  });
  const menu = actionsIn('menu', agent, state).map((a) => toWorkspaceAction(a, agent, state, refresh));
  menu.unshift({
    id: 'notes',
    labelKey: 'shell.workspace.notesAction',
    icon: 'edit',
    danger: false,
    enabled: true,
    run: () => setNotesOpen(true)
  });

  return (
    <header className="mc-ws-head">
      <div className="mc-ws-portrait" style={{ background: `var(--cth-${agent.accent}-light)` }}>
        <SpritePortrait character={agent.character} size={40} />
      </div>
      <div className="mc-ws-id">
        <div className="mc-ws-line1">
          <span className="mc-ws-name">{agent.name}</span>
          {/* The word every place shows (agentStatusWord); the owner's own draft,
              which holds the queue, is a marker of its own beside it. */}
          <AgentStatusBadge agent={agent} />
          {typing && <PixelBadge status="typing" />}
          {agent.project && <span className="mc-ws-project" title={agent.project}>{agent.project}</span>}
        </div>
        <div className="mc-ws-meta">
          <EngineModel agent={agent} />
          {pct !== null && (
            <>
              <span className="mc-ws-sep" aria-hidden="true" />
              <span className="mc-ws-context" title={t('shell.workspace.contextTitle', { pct })}>
                <span style={{ color: percentColor(pct) }}>{t('shell.workspace.contextPct', { pct })}</span>
                <ContextGauge segments={segmentsOf(pct)} accent={agent.accent} height={10} style={{ flex: 'none', width: 72 }} />
              </span>
            </>
          )}
        </div>
      </div>
      <div ref={actsRef} className="mc-ws-acts" role="toolbar" aria-label={t('shell.workspace.actionsLabel', { name: agent.name })}>
        {header.map((a) => {
          const label = t(a.labelKey);
          const iconOnly = compact && KNOWN_ICONS.has(a.icon);
          return (
            <button
              key={a.id}
              type="button"
              className={iconOnly ? 'mc-ws-act cth-tip' : 'mc-ws-act'}
              data-tip={iconOnly ? label : undefined}
              data-compact={iconOnly ? 'true' : undefined}
              data-danger={a.danger ? 'true' : undefined}
              data-action={a.id}
              aria-label={label}
              disabled={!a.enabled}
              onClick={a.run}
            >
              <ActionIcon icon={a.icon} />
              {!iconOnly && <span>{label}</span>}
            </button>
          );
        })}
        <MoreMenu agent={agent} actions={menu} />
      </div>
      {notesOpen && <NotesPopover agent={agent} anchorRef={actsRef} onClose={() => setNotesOpen(false)} />}
    </header>
  );
}

/** Engine and model in words; the full ModelFacts card on hover or focus. */
function EngineModel({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [at, setAt] = useState<{ top: number; start: number } | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const word = modelWord(agent.provider, agent.model);

  const cancelClose = () => {
    if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; }
  };
  const open = () => {
    cancelClose();
    const el = anchorRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === 'rtl';
    setAt({ top: r.bottom + 6, start: rtl ? window.innerWidth - r.right : r.left }); // rtl-ok: screen coordinates
  };
  const closeSoon = () => {
    cancelClose();
    closeTimer.current = setTimeout(() => setAt(null), 160);
  };
  useEffect(() => cancelClose, []);

  return (
    <span onMouseEnter={open} onMouseLeave={closeSoon}>
      <button
        ref={anchorRef}
        type="button"
        className="mc-ws-engine"
        aria-expanded={at !== null}
        aria-label={t('shell.workspace.modelFactsLabel')}
        onFocus={open}
        onBlur={closeSoon}
        onKeyDown={(e) => { if (e.key === 'Escape' && at) { e.stopPropagation(); setAt(null); } }}
      >
        <EngineMark provider={agent.provider} size={14} />
        <span>{ENGINE_NAME[agent.provider ?? 'claude']}</span>
        {word && (
          <>
            <span className="mc-ws-sep" aria-hidden="true" />
            <bdi>{word}</bdi>
          </>
        )}
      </button>
      {at && createPortal(
        <div
          className="mc-ws-float mc-ws-facts"
          style={{ top: at.top, insetInlineStart: Math.max(8, at.start) }}
          onMouseEnter={cancelClose}
          onMouseLeave={closeSoon}
        >
          <ModelFacts provider={agent.provider} model={agent.model} />
        </div>,
        document.body
      )}
    </span>
  );
}

/** The ⋯ menu: Edit, Restart & resume, Archive, End (whatever the registry holds). */
function MoreMenu({ agent, actions }: { agent: Agent; actions: WorkspaceAction[] }) {
  const { t } = useTranslation();
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [at, setAt] = useState<{ top: number; end: number } | null>(null);

  const close = (refocus: boolean) => {
    setAt(null);
    if (refocus) btnRef.current?.focus();
  };
  const toggle = () => {
    if (at) { close(false); return; }
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === 'rtl';
    setAt({ top: r.bottom + 4, end: rtl ? r.left : window.innerWidth - r.right }); // rtl-ok: screen coordinates
  };

  // Focus the first item on open; a press outside closes.
  useLayoutEffect(() => {
    if (!at) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (menuRef.current?.contains(target) || btnRef.current?.contains(target))) return;
      setAt(null);
    };
    const onResize = () => setAt(null);
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [at !== null]);

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === 'Tab') { close(false); return; }
    let next: number | null = null;
    if (e.key === 'ArrowDown') next = i + 1;
    else if (e.key === 'ArrowUp') next = i - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next === null || items.length === 0) return;
    e.preventDefault();
    items[((next % items.length) + items.length) % items.length].focus();
  };

  const label = t('shell.workspace.more');
  const firstDanger = actions.findIndex((a) => a.danger);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="mc-ws-act cth-tip"
        data-compact="true"
        data-tip={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={toggle}
      >
        <MoreGlyph />
      </button>
      {at && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          className="mc-ws-float mc-ws-menu"
          style={{ top: at.top, insetInlineEnd: Math.max(8, at.end) }}
          onKeyDown={onMenuKey}
        >
          {actions.map((a, i) => (
            <MenuRow key={a.id} sep={i > 0 && i === firstDanger}>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="mc-ws-menu-item"
                data-danger={a.danger ? 'true' : undefined}
                data-action={a.id}
                disabled={!a.enabled}
                onClick={() => { close(true); a.run(); }}
              >
                <ActionIcon icon={a.icon} />
                <span>{t(a.labelKey)}</span>
              </button>
            </MenuRow>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}

function MenuRow({ sep, children }: { sep: boolean; children: ReactNode }) {
  return (
    <>
      {sep && <div className="mc-ws-menu-sep" role="separator" />}
      {children}
    </>
  );
}

function MoreGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <rect x="2" y="7" width="2" height="2" />
      <rect x="7" y="7" width="2" height="2" />
      <rect x="12" y="7" width="2" height="2" />
    </svg>
  );
}

/* ---- the "now" line -------------------------------------------------------- */

function NowLine({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { tasks } = useTaskLedger(5000);
  const ticket = ticketOf(tasks, agent.id);
  const started = ticket ? Date.parse(ticket.startedAt ?? ticket.updatedAt ?? ticket.createdAt) : NaN;
  const since = Number.isFinite(started) ? started : agent.recentTextTs;
  const doing = agent.action?.trim() || ticket?.title || '';
  return (
    <div className="mc-ws-now" aria-label={t('shell.workspace.nowLabel')} role="status">
      {ticket && (
        <bdi className="mc-ws-ticket" title={t('shell.workspace.ticketTitle', { id: ticket.id, title: ticket.title })}>
          {ticket.id}
        </bdi>
      )}
      <span className="mc-ws-now-text" dir="auto">{doing || t('shell.workspace.nowIdle')}</span>
      {since !== undefined && (doing || ticket) && (
        <span className="mc-ws-now-age"><Ago ts={since} /></span>
      )}
    </div>
  );
}

/* ---- panels ---------------------------------------------------------------- */

function TerminalPanel({ agent, shown, idBase, compact }: { agent: Agent; shown: boolean; idBase: string; compact: boolean }) {
  const { t } = useTranslation();
  // The readable chat beside the terminal; «ع» shows or hides it.
  const chatOn = useChatPaneOn();
  const updateAgent = useStore((s) => s.updateAgent);
  const fullscreenAgentId = useStore((s) => s.fullscreenAgentId);
  const onPtyStream = usePtyParser(agent.id);
  // While the focus-mode overlay holds this agent it owns the pty: two views on
  // one pooled xterm fight over its size, so this one steps aside.
  const elsewhere = fullscreenAgentId === agent.id;
  // The terminal area the live floor tile sits in (Stage measures it): the
  // terminal itself, beside the chat pane and above the message box; with no
  // session, the whole panel. One ref each, so neither clears the other.
  const [termAnchor] = useState(miniAnchorRef);
  const [panelAnchor] = useState(miniAnchorRef);
  const live = !!agent.ptyId && !elsewhere;

  let body: ReactNode;
  if (!agent.ptyId) {
    body = <EmptyPanel title={t('agentDetail.noPty')} body={t('agentDetail.noPtyDesc')} />;
  } else if (elsewhere) {
    body = <EmptyPanel title={t('agentDetail.inFullscreen')} body={t('agentDetail.fullscreenDesc')} />;
  } else {
    const term = (
      <div ref={termAnchor} className="mc-ws-term">
        <PtyTerminalView
          key={terminalInstanceKey(agent.ptyId, agent.terminalGeneration)}
          ptyId={agent.ptyId}
          provider={agent.provider}
          onStreamData={onPtyStream}
          onUserPrompt={(text) => {
            updateAgent(agent.id, { lastPrompt: text });
            if (text.trim().toLowerCase() === '/clear') {
              updateAgent(agent.id, { contextTokens: 0, contextLimit: undefined, progress: 0 });
            }
            void window.cth.historyAdd({ agentId: agent.id, cwd: agent.cwd, text });
          }}
          onToggleFullscreen={requestFocusMode}
          fullscreen={false}
          embedded
          shown={shown}
          onToggleChat={() => setChatPaneOn(!chatOn)}
          chatOn={chatOn}
        />
      </div>
    );
    body = (
      <>
        {/* Owner, 2026-12-09: Full Build was only in the «ع» chat pane, so with it closed the owner
            could not find it. With the pane closed it sits above the manager's terminal. */}
        {!chatOn && agent.isGod && <div className="mc-chat-status" style={{ paddingInline: 8, paddingBlock: 4 }}><FullBuildBar /></div>}
        {/* Always the split, so opening the pane never remounts the terminal. */}
        <ChatSplit compact={compact}>
          {term}
          {chatOn && shown && <ChatPane agentId={agent.id} />}
        </ChatSplit>
        <MessageQueueComposer agent={agent} />
      </>
    );
  }

  return (
    <div ref={live ? undefined : panelAnchor} className="mc-ws-panel mc-ws-panel-term" hidden={!shown} {...tabPanelProps(idBase, 'terminal')}>
      {body}
    </div>
  );
}

type HistoryMode = 'conversation' | 'traces';

/** History: the agent's conversation from its engine's own record, and behind
 *  a toggle the tool-call traces (a tab of their own before the office cleanup). */
function HistoryPanel({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  // A saved Traces tab (before the office cleanup) opens here on the traces, once.
  const [mode, setMode] = useState<HistoryMode>(() => (opensOnTraces(agent.id) ? 'traces' : 'conversation'));
  useEffect(() => { clearOpensOnTraces(agent.id); }, [agent.id]);
  const modes: HistoryMode[] = ['conversation', 'traces'];
  return (
    <>
      <div className="mc-ws-histmode" role="group" aria-label={t('shell.workspace.historyMode.label')}>
        {modes.map((m) => (
          <button
            key={m}
            type="button"
            className="mc-ws-histmode-btn"
            aria-pressed={mode === m}
            onClick={() => setMode(m)}
          >
            {m === 'conversation' ? t('shell.workspace.historyMode.conversation') : t('shell.workspace.historyMode.traces')}
          </button>
        ))}
      </div>
      {mode === 'conversation' ? (
        /* A history that cannot be drawn stays in its own box (P7). */
        <ErrorBoundary key={agent.id} where={t('where.history')} recover="remount" button={pixelAction}>
          <HistoryView agentId={agent.id} />
        </ErrorBoundary>
      ) : (
        <ToolWaterfall agentId={agent.id} />
      )}
    </>
  );
}

/** The owner's private notes on this agent, from the header's ⋯: a small sheet
 *  under the header's end. Esc or a press outside closes it; the note saves as typed. */
function NotesPopover({ agent, anchorRef, onClose }: {
  agent: Agent;
  anchorRef: { current: HTMLElement | null };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const setAgentNote = useStore((s) => s.setAgentNote);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [at] = useState<{ top: number; end: number }>(() => {
    const el = anchorRef.current;
    if (!el) return { top: 120, end: 16 };
    const r = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === 'rtl';
    return { top: r.bottom + 4, end: rtl ? r.left : window.innerWidth - r.right }; // rtl-ok: screen coordinates
  });
  const id = `mc-ws-note-${agent.id}`;

  const close = () => {
    onClose();
    anchorRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')?.focus();
  };

  useLayoutEffect(() => {
    boxRef.current?.querySelector('textarea')?.focus();
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && boxRef.current?.contains(target)) return;
      onClose();
    };
    const onResize = () => onClose();
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return createPortal(
    <div
      ref={boxRef}
      role="dialog"
      aria-labelledby={`${id}-title`}
      className="mc-ws-float mc-ws-notes"
      style={{ top: at.top, insetInlineEnd: Math.max(8, at.end) }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }}
    >
      <div className="mc-ws-notes-head">
        <h3 id={`${id}-title`}><label htmlFor={id}>{t('shell.workspace.notesTitle')}</label></h3>
        <button type="button" className="mc-ws-act cth-tip" data-compact="true" data-tip={t('common.close')} aria-label={t('common.close')} onClick={close}>
          <Icon name="x" />
        </button>
      </div>
      <textarea
        id={id}
        dir="auto"
        value={agent.note ?? ''}
        onChange={(e) => setAgentNote(agent.id, e.target.value)}
        placeholder={t('agentStrip.notePlaceholder')}
        aria-label={t('agentCard.noteAria', { name: agent.name })}
      />
      <p>{t('shell.workspace.notesHint')}</p>
    </div>,
    document.body
  );
}

function EmptyPanel({ title, body }: { title: string; body: string }) {
  return (
    <div className="mc-view-empty">
      <p className="mc-view-empty-title">{title}</p>
      <p>{body}</p>
    </div>
  );
}
