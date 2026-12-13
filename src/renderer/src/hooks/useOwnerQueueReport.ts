/**
 * FULL BUILD PER AGENT: tell main which agents the owner has a message of his own queued for in this window
 * (main/ownerQueue.ts). An agent kept going by its switch is never idle, so the queue would never type into it; at
 * its Stop a queued owner message wins instead of the next continuation.
 *
 * Main keeps each window's list and does not clear it when the renderer reloads, so the list goes once on mount
 * (an empty one too, which clears what a page before the reload left) and again whenever it changes.
 */
import { useEffect } from 'react';
import { useStore } from '@/store/store';
import { ownerQueuedAgents } from '@/components/agentBuildView';

export function useOwnerQueueReport(): void {
  useEffect(() => {
    let last: string | null = null;
    const send = (queues: Record<string, Array<{ person?: boolean }>>): void => {
      const ids = ownerQueuedAgents(queues);
      const key = ids.join('\n');
      if (key === last) return;
      last = key;
      try { void window.cth.agentBuildOwnerQueued?.(ids)?.catch(() => { /* main gone */ }); } catch { /* main gone */ }
    };
    send(useStore.getState().messageQueues);
    return useStore.subscribe((s, prev) => { if (s.messageQueues !== prev.messageQueues) send(s.messageQueues); });
  }, []);
}
