/**
 * RIGHT CLICK ON AN AGENT, CLASSIC (0.5.3, F25, Pam's Classic cards). One
 * menu for the roster row and the strip card: Open, Message, Pause or
 * Resume tools, Hold or Release 1:1, Rename, Add or Edit note, Archive.
 * The same doors the agent controls take (controlPause,
 * controlResume, hiveSetAgentHold) and the same store actions the Classic
 * surfaces already call; nothing here is a new capability, only a shorter
 * way to the ones that existed.
 *
 * The menu reads its agent through `useAgent`, so the label it draws (Hold
 * or Release, Add or Edit) is the record's, not a copy the row passed.
 * Pause or Resume asks the control snapshot when the menu opens, because
 * the store does not hold that flag; until it answers the row says Pause.
 *
 * Mission Control (phase 2): the agent items (Pause or Resume tools, Hold or
 * Release 1:1, Edit, Archive) come from the one registry, shell/agentActions.ts,
 * so this menu, the workspace header and its ⋯ can never drift apart. Open,
 * Message, Move, Rename and the note stay the surface's own. Edit… is new
 * here: the mission shell opens its editor overlay, a classic surface draws
 * EditAgentModal from this hook (it has no overlay host).
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useAgent } from '@/store/useAgent';
import {
  actionLabelKey, actionState, contextMenuActions, hasAgentRestart, isMissionLayout,
  type AgentAction, type AgentActionContext, type ContextMenuSection
} from '@/shell/agentActions';
import { EditAgentModal } from '../EditAgentModal';

type AgentControlSnapshot = NonNullable<Awaited<ReturnType<typeof window.cth.controlSnapshot>>>;

export interface AgentMenuHandlers {
  onOpen: (id: string) => void;
  onMessage: (id: string) => void;
  onRename: (id: string) => void;
  /** A surface with its own agent editor. Absent: the mission shell's editor
   *  overlay, or (classic, no overlay host) EditAgentModal drawn by this hook. */
  onEdit?: (id: string) => void;
  /** Absent for a surface with no note editor (the orchestrator has none). */
  onEditNote?: (id: string) => void;
  /** A surface whose order the person sets (the agent strip): moves the card. Absent: no Move items. */
  onMove?: (id: string, where: 'left' | 'right' | 'first' | 'last') => void;
  /** Where the card stands, so a move that has nowhere to go is not offered. */
  placeOf?: (id: string) => { index: number; count: number };
}

interface Target { id: string; x: number; y: number }

/** Wire a surface: `open` goes on each row's onContextMenu, `element` is
 *  drawn once by the surface (a portal, so a clipped strip cannot cut it). */
export function useAgentMenu(handlers: AgentMenuHandlers): { open: (e: React.MouseEvent, id: string) => void; element: ReactNode } {
  const [target, setTarget] = useState<Target | null>(null);
  const open = useCallback((e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    setTarget({ id, x: e.clientX, y: e.clientY });
  }, []);
  const close = useCallback(() => setTarget(null), []);
  // Edit… on a classic surface: the editor outlives the menu, so it is held here.
  const [editId, setEditId] = useState<string | null>(null);
  const closeEditor = useCallback(() => setEditId(null), []);
  const openEditor = handlers.onEdit ?? (isMissionLayout() ? undefined : setEditId);
  const element = (
    <>
      {target && <AgentMenu target={target} handlers={handlers} openEditor={openEditor} onClose={close} />}
      {editId && <MenuEditor id={editId} onClose={closeEditor} />}
    </>
  );
  return { open, element };
}

function MenuEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const agent = useAgent(id);
  // The agent left the floor while its editor was open: nothing to edit.
  useEffect(() => { if (!agent) onClose(); }, [agent, onClose]);
  if (!agent) return null;
  return <EditAgentModal agent={agent} onClose={onClose} />;
}

const MENU_W = 200;

function AgentMenu({ target, handlers, openEditor, onClose }: {
  target: Target;
  handlers: AgentMenuHandlers;
  openEditor?: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const agent = useAgent(target.id);
  const [snap, setSnap] = useState<AgentControlSnapshot | null>(null);
  // While the agent is being moved, Archive is left out: the main process would refuse it.

  useEffect(() => {
    let alive = true;
    window.cth.controlSnapshot?.(target.id).then((s) => { if (alive && s) setSnap(s); }).catch(() => { /* no snapshot: the row says Pause */ });
    return () => { alive = false; };
  }, [target.id]);

  // Outside click, Escape, or the agent leaving the floor all close it.
  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (!(e.target instanceof Element) || !e.target.closest('[data-agent-menu]')) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [onClose]);
  useEffect(() => { if (!agent) onClose(); }, [agent, onClose]);
  if (!agent) return null;

  const paused = !!snap?.paused;
  const run = (fn: () => void | Promise<unknown>) => { onClose(); void fn(); };
  // The registry's rules see what this menu knows: the snapshot it asked for.
  const state = actionState({
    paused,
    canRestart: hasAgentRestart(),
    canSpeak: typeof window.cth.hiveVoiceClip === 'function',
    canCopy: typeof window.cth.copyToClipboard === 'function'
  });
  const ctx: AgentActionContext = { paused, openEditor };
  // Archive kills and archives (confirmed, because it ends a running process),
  // the same steps as AgentDetailPanel and the fullscreen header. Not offered
  // for the orchestrator, whom the floor would respawn at once (the registry's rule).
  const items = (section: ContextMenuSection) => contextMenuActions(section, agent, state).map((a: AgentAction) => (
    <Item
      key={a.id}
      data={a.menuData ?? a.id}
      danger={a.danger}
      label={t(actionLabelKey(a, agent, state))}
      onClick={() => run(() => a.run(agent.id, ctx))}
    />
  ));
  const control = items('control');
  const identity = items('identity');
  const danger = items('danger');

  // Keep the menu on screen near the right and bottom edges.
  const left = Math.max(8, Math.min(target.x, window.innerWidth - MENU_W - 8));
  // Room for every row it can hold (the strip's Move items included): opened on a card at the
  // bottom of the window, the menu opens upward far enough to show all of them.
  const rows = handlers.onMove ? 14 : 9;
  const top = Math.max(8, Math.min(target.y, window.innerHeight - rows * 30));

  return createPortal(
    <div
      role="menu" data-agent-menu={agent.id} aria-label={agent.name}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: 'fixed', left, top, zIndex: 460, width: MENU_W, padding: 4,
        background: 'var(--cth-paper-100)', color: 'var(--cth-ink-900)',
        boxShadow: 'inset 0 0 0 1px var(--cth-ink-500), 3px 3px 0 rgba(26,19,32,0.14)',
        display: 'flex', flexDirection: 'column',
        fontFamily: 'var(--cth-font-ui)', fontSize: 12
      }}
    >
      <Item label={t('agentMenu.open')} onClick={() => run(() => handlers.onOpen(agent.id))} />
      <Item label={t('agentMenu.message')} onClick={() => run(() => handlers.onMessage(agent.id))} />
      <Rule />
      {control}
      {control.length > 0 && <Rule />}
      {handlers.onMove && (() => {
        const place = handlers.placeOf?.(agent.id) ?? { index: -1, count: 0 };
        const first = place.index <= 0;
        const last = place.index < 0 || place.index >= place.count - 1;
        if (first && last) return null;
        const move = (where: 'left' | 'right' | 'first' | 'last') => run(() => handlers.onMove!(agent.id, where));
        return (
          <>
            {!first && <Item data="move-first" label={t('agentMenu.moveFirst')} onClick={() => move('first')} />}
            {!first && <Item data="move-left" label={t('agentMenu.moveLeft')} onClick={() => move('left')} />}
            {!last && <Item data="move-right" label={t('agentMenu.moveRight')} onClick={() => move('right')} />}
            {!last && <Item data="move-last" label={t('agentMenu.moveLast')} onClick={() => move('last')} />}
            <Rule />
          </>
        );
      })()}
      <Item label={t('agentMenu.rename')} onClick={() => run(() => handlers.onRename(agent.id))} />
      {identity}
      {handlers.onEditNote && !agent.isGod && (
        <Item data="note" label={agent.note ? t('agentMenu.editNote') : t('agentMenu.addNote')} onClick={() => run(() => handlers.onEditNote!(agent.id))} />
      )}
      {danger.length > 0 && <Rule />}
      {danger}
    </div>,
    document.body
  );
}

function Rule() {
  return <div style={{ height: 1, background: 'var(--cth-ink-100)', margin: '3px 2px' }} />;
}

function Item({ label, onClick, danger, data }: { label: string; onClick: () => void; danger?: boolean; data?: string }) {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button" role="menuitem" data-menu-item={data ?? label}
      onClick={onClick}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      style={{
        padding: '6px 8px', border: 'none', textAlign: 'start', font: 'inherit', cursor: 'pointer',
        background: hover ? 'var(--cth-cream-200)' : 'transparent',
        color: danger ? 'var(--cth-coral)' : 'inherit'
      }}
    >{label}</button>
  );
}
