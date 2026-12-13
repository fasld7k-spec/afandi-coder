/**
 * Where a clicked toast (or an Open on a notice in the inbox) takes the person, and what the
 * window tells main it is showing (so main skips a toast for the thing already on screen).
 * main/notifier.ts holds the rules; this maps its targets onto the window's own navigation.
 *
 * Import free on purpose, so test/load-ts.cjs can load and run it (test/notifier.test.cjs).
 */

export type NotifyView = 'agent' | 'approval' | 'card' | 'inbox' | 'board' | 'fleet' | 'floor' | 'projects' | 'chat';
export interface NotifyTarget { view: NotifyView; agentId?: string; taskId?: string }

export interface NotifyRouteActions {
  navigate(to: { view: string; agentId?: string; sub?: string }): void;
  openTaskDetail(id: string): void;
}

const PLAIN_VIEWS = new Set(['board', 'fleet', 'floor', 'projects', 'inbox']);

/** Go where the target points. Returns where it went ('workspace:<id>', 'card:<id>', a view). */
export function routeNotifyTarget(t: NotifyTarget | null | undefined, a: NotifyRouteActions): string {
  const view = t && typeof t.view === 'string' ? t.view : 'inbox';
  if ((view === 'agent' || view === 'approval') && t?.agentId) {
    // An approval is answered in the agent's own terminal.
    a.navigate(view === 'approval' ? { view: 'workspace', agentId: t.agentId, sub: 'terminal' } : { view: 'workspace', agentId: t.agentId });
    return `workspace:${t.agentId}`;
  }
  if (view === 'card' && t?.taskId) {
    a.openTaskDetail(t.taskId);
    return `card:${t.taskId}`;
  }
  // A chat message: its conversation (the chat alone when none is named).
  if (view === 'chat') {
    a.navigate(t?.agentId ? { view: 'chat', agentId: t.agentId } : { view: 'chat' });
    return t?.agentId ? `chat:${t.agentId}` : 'chat';
  }
  const to = PLAIN_VIEWS.has(view) ? view : 'inbox';
  a.navigate({ view: to });
  return to;
}

/** What the window shows, as main's notifier reads it (WindowView, focus aside). */
export function navReport(nav: {
  view?: string;
  agentId?: string;
  overlays?: ReadonlyArray<{ kind?: string; props?: Record<string, unknown> }>;
}, inboxRegionOpen: boolean): { view?: string; agentId?: string; taskId?: string; inboxOpen: boolean } {
  const task = [...(nav.overlays ?? [])].reverse().find((o) => o?.kind === 'task');
  const taskId = typeof task?.props?.taskId === 'string' ? task.props.taskId : undefined;
  return {
    ...(nav.view ? { view: nav.view } : {}),
    ...((nav.view === 'workspace' || nav.view === 'chat') && nav.agentId ? { agentId: nav.agentId } : {}),
    ...(taskId ? { taskId } : {}),
    // The inbox is the region (or the floor's drawer), never a view of its own.
    inboxOpen: inboxRegionOpen
  };
}
