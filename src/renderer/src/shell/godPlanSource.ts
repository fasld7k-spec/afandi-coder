/**
 * Eng. Sayed's current plan, read once for everyone who shows it: the plan
 * ribbon and his Plan tab (PlanPage). One poll of his mail, his chat and board.md runs
 * while anybody listens (as views/chat/meetings.ts does for the meetings), and
 * a read that finds the same plan keeps the same object, so nobody renders for
 * a poll that changed nothing. The plan itself is planModel.pickPlan's: his
 * newest mail or chat answer (his screen, now that he answers the person there)
 * with a numbered list, else the plan section of board.md.
 */
import { useSyncExternalStore } from 'react';
import { useStore } from '@/store/store';
import { chatPlanMessages, pickPlan, planKey, type Plan, type PlanMessage } from './planModel';

/** How often Sayed's mail, his chat and the board are read again. */
const POLL_MS = 15_000;
/** How much of his recent mail is searched for the plan. */
const MESSAGE_LIMIT = 40;

let plan: Plan | null = null;
let lastKey = '';
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let stopRoster: (() => void) | null = null;
let reading = false;
let readAgain = false;

/** Who can own a step: every agent's id and name, and who the manager is. A change reads again at once. */
function rosterKey(agents: ReadonlyArray<{ id: string; name: string; isGod?: boolean }>): string {
  return agents.map((a) => `${a.id}\u0001${a.name}\u0001${a.isGod ? 1 : 0}`).join('\u0002');
}

async function read(): Promise<void> {
  if (reading) { readAgain = true; return; }
  reading = true;
  try {
    const agents = useStore.getState().agents;
    const god = agents.find((a) => a.isGod);
    let messages: PlanMessage[] = [];
    let board = '';
    try {
      if (god) {
        const raw = await window.cth.hiveMessages({ agentId: god.id, limit: MESSAGE_LIMIT, includeArchived: true });
        messages = Array.isArray(raw) ? raw : [];
      }
    } catch { /* keep what is shown */ }
    try {
      // His answers to the person: the finish and reply texts of his chat, as mail to the human.
      if (god) {
        const page = await window.cth.chatList(god.id);
        if (Array.isArray(page?.entries)) messages = [...messages, ...chatPlanMessages(page.entries, god.id)];
      }
    } catch { /* the mail alone */ }
    try { board = await window.cth.hiveBoard(); } catch { /* noop */ }
    const next = pickPlan({
      messages,
      godIds: god ? [god.id, 'god'] : ['god'],
      board,
      agents: agents.map((a) => ({ id: a.id, name: a.name })),
      now: Date.now()
    });
    const key = planKey(next);
    if (key !== lastKey && listeners.size) {
      lastKey = key;
      plan = next;
      for (const l of listeners) l();
    }
  } finally {
    reading = false;
    if (readAgain) { readAgain = false; void read(); }
  }
}

function start(): void {
  void read();
  timer = setInterval(() => { void read(); }, POLL_MS);
  let roster = rosterKey(useStore.getState().agents);
  stopRoster = useStore.subscribe((s) => {
    const next = rosterKey(s.agents);
    if (next === roster) return;
    roster = next;
    void read();
  });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(fn);
    if (listeners.size) return;
    if (timer) { clearInterval(timer); timer = null; }
    stopRoster?.();
    stopRoster = null;
  };
}

const snapshot = (): Plan | null => plan;

/** Sayed's current plan, live; null when there is none (or before the first read). */
export function useGodPlan(): Plan | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
