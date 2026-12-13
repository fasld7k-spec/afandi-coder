import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { modelWord } from '@/store/config';
import { useTaskLedger, ticketOf } from '@/store/taskLedger';
import { useFmtNum } from '@/design/digits';
import { useAgoClock } from '@/components/agentRow/Ago';
import { formatAgo } from '@shared/ago';
import { agentHeaderStatus, isLive, stageOf, statusColor, toolWord } from './chatStatus';
import { FullBuildBar } from './FullBuildBar';
import { AgentBuildSwitch } from './AgentBuildSwitch';
import { ChangesButton } from './ChangesPanel';
import { PrChip } from './PrChip';

/**
 * Pinned at the top of the chat pane: who this is, what state they are in (the
 * one status word, agentHeaderStatus, in the desk light's colour; an agent
 * waiting on a teammate is the one exception, working here, amber on the
 * floor), the card they hold (click opens it), the stage they are
 * at (todo steps, else the card's status and age), the tool in use in plain
 * words, and why they are stuck when they are. The manager also gets how many
 * agents are working and how many cards are open. Decisions live in chatStatus.ts.
 */
export function ChatStatusHeader({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const todo = useStore((s) => s.todoProgress[agentId]);
  const openTaskDetail = useStore((s) => s.openTaskDetail);
  const isGod = !!agent?.isGod;
  const working = useStore((s) => (isGod
    ? s.agents.filter((a) => !a.isGod && !a.isAssistant && isLive(agentHeaderStatus(a))).length
    : 0));
  const { tasks } = useTaskLedger(5000);
  const clock = useAgoClock();
  if (!agent) return null;

  const status = agentHeaderStatus(agent);
  const card = ticketOf(tasks, agent.id);
  const stage = stageOf(todo, card);
  const model = modelWord(agent.provider, agent.model) ?? agent.model ?? '';
  const tool = isLive(status) ? toolWord(agent.carrying) : null;
  const reason = status === 'blocked' ? agent.blockReason?.summary?.trim() : '';
  const openCards = isGod && tasks ? tasks.filter((c) => c.status !== 'done').length : 0;
  const ago = stage?.kind === 'card' ? formatAgo(stage.since, Math.max(clock, Date.now())) : '';

  return (
    <header className="mc-chat-status" role="status" aria-label={t('chat.status.label')} data-status={status}>
      <div className="mc-chat-status-row">
        <span className="mc-chat-pill" data-status={status}>
          <span className="mc-chat-pill-dot" style={{ background: statusColor(status) }} aria-hidden />
          {t(`chat.status.${status}`)}
        </span>
        <bdi className="mc-chat-status-name">{agent.name}</bdi>
        {model && <bdi className="mc-chat-status-model" dir="ltr">{model}</bdi>}
        {tool && <span className="mc-chat-status-tool">{t(`chat.status.tool.${tool}`)}</span>}
        {/* The Changes pane and Rewind (ChangesPanel.tsx), at the row's end. */}
        <span style={{ marginInlineStart: 'auto' }}><ChangesButton agentId={agent.id} /></span>
      </div>
      {(card || stage) && (
        <div className="mc-chat-status-row">
          {card && (
            <button
              type="button"
              className="mc-chat-status-card"
              onClick={() => openTaskDetail(card.id)}
              title={t('shell.workspace.ticketTitle', { id: card.id, title: card.title })}
            >
              <bdi className="mc-chat-status-key" dir="ltr">{card.id}</bdi>
              <span className="mc-chat-status-title" dir="auto">{card.title}</span>
            </button>
          )}
          {card && <PrChip card={card.id} />}
          {stage?.kind === 'steps' && (
            <span className="mc-chat-status-stage">
              <span>{stage.allDone
                ? t('chat.status.allDone', { total: fmt(stage.total) })
                : t('chat.status.step', { step: fmt(stage.step), total: fmt(stage.total) })}</span>
              <span className="mc-chat-status-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={stage.pct}>
                <span style={{ inlineSize: `${stage.pct}%` }} />
              </span>
            </span>
          )}
          {stage?.kind === 'card' && (
            <span className="mc-chat-status-stage">
              {t(`board.col.${stage.status}`, { defaultValue: stage.status })}
              {ago && <span className="mc-chat-status-ago"> · {fmt(ago)}</span>}
            </span>
          )}
        </div>
      )}
      {reason && <div className="mc-chat-status-reason" dir="auto">{reason}</div>}
      {isGod && (
        <div className="mc-chat-status-team">
          {t('chat.status.team', { working: fmt(working), open: fmt(openCards) })}
        </div>
      )}
      {/* Full Build: the manager's project build (shared/fullBuild.ts: turn it on, Build it, "Building · 7/12 items",
          Stop); every other agent's own switch (shared/agentBuild.ts). */}
      {isGod ? <FullBuildBar /> : <AgentBuildSwitch agentId={agentId} />}
    </header>
  );
}
