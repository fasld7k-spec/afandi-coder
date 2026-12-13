/**
 * The window's half of the manager's view and control (plan 9 Dec, Phase 3):
 *  - it reports how many queued messages are stuck in each agent's box (only the window holds that), so the
 *    manager's [ATTENTION] line can name them (main/agentProblems.ts);
 *  - it runs a restart the manager asked for (control-requests/, shared/controlRequest.ts): the same
 *    Restart & Continue as the agent's own button, its session resumed when it can be, fresh otherwise
 *    (or fresh on purpose when main/autoRecover.ts asks for a new session).
 */
import { useEffect } from 'react';
import { useStore } from '@/store/store';
import { restartAgent } from '@/components/restartAgent';
import { showToast } from '@/components/toast';
import i18n from '@/i18n';

/** The stuck counts as one comparable string. */
function stuckCounts(queues: Record<string, Array<{ stuck?: unknown }>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [agentId, list] of Object.entries(queues)) {
    const n = list.filter((m) => !!m.stuck).length;
    if (n) out[agentId] = n;
  }
  return out;
}

export function useManagerControl(): void {
  useEffect(() => {
    let last = '';
    const send = (queues: Record<string, Array<{ stuck?: unknown }>>): void => {
      const counts = stuckCounts(queues);
      const key = JSON.stringify(counts);
      if (key === last) return;
      last = key;
      try { window.cth.reportStuckQueues?.(counts); } catch { /* main gone */ }
    };
    send(useStore.getState().messageQueues);
    return useStore.subscribe((s, prev) => { if (s.messageQueues !== prev.messageQueues) send(s.messageQueues); });
  }, []);

  useEffect(() => {
    const busy = new Set<string>();
    return window.cth.onRestartAsked?.(({ agentId, fresh }) => {
      if (typeof agentId !== 'string' || !agentId || busy.has(agentId)) return;
      const agent = useStore.getState().agents.find((a) => a.id === agentId);
      if (!agent) return;
      busy.add(agentId);
      // `fresh` (main/autoRecover.ts): the session hung even after a resume, so a new one starts; its first
      // prompt (read the handoff, continue the card) is already in its inbox.
      void restartAgent(agent, agent.model, fresh === true ? {} : { resume: true, resumeOptional: true })
        .catch((error: unknown) => {
          showToast(String(i18n.t('agentActions.restartFailed', {
            name: agent.name,
            error: error instanceof Error ? error.message : String(error)
          })), { tone: 'bad', wrap: true });
        })
        .finally(() => { busy.delete(agentId); });
    });
  }, []);
}
