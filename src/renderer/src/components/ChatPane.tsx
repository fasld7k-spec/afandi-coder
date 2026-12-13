import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary } from './ErrorBoundary';
import { HistoryView } from './HistoryView';
import { ChatStatusHeader } from './ChatStatusHeader';
import '@/shell/workspace.css';

/**
 * The readable chat beside an agent's terminal: its own transcript as HTML
 * (HistoryView, chat variant). Claude Code paints Arabic into the terminal
 * reversed and with spaces lost; the transcript has the true text, and the
 * browser shapes it. Read only; the terminal stays the place to type.
 */
export function ChatPane({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  return (
    <aside className="mc-chat-pane" aria-label={t('chat.title')}>
      {/* What the agent is on and how far along: pinned above the transcript. */}
      <ErrorBoundary key={`status-${agentId}`} where={t('where.history')} recover="remount">
        <ChatStatusHeader agentId={agentId} />
      </ErrorBoundary>
      {/* A chat that cannot be drawn stays in its own box; the terminal keeps working. */}
      <ErrorBoundary key={agentId} where={t('where.history')} recover="remount">
        <HistoryView agentId={agentId} variant="chat" />
      </ErrorBoundary>
    </aside>
  );
}

/** Below this width the pane goes under the terminal instead of beside it. */
const STACK_BELOW = 900;

/**
 * Terminal and chat side by side (stacked when narrow). Pass `compact` when the
 * host already knows; otherwise the split measures itself. xterm refits on its
 * own ResizeObserver, so nothing else is needed when the pane opens or closes.
 */
export function ChatSplit({ compact, children }: { compact?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  const measure = compact === undefined;
  useEffect(() => {
    const el = ref.current;
    if (!measure || !el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setNarrow(w < STACK_BELOW);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);
  return (
    <div ref={ref} className="mc-ws-split" data-compact={String(measure ? narrow : compact)}>
      {children}
    </div>
  );
}
