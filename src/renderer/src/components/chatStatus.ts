/**
 * The chat pane's status header (ChatStatusHeader.tsx): the pure decisions.
 * Which status pill an agent shows, its colour (the desk light's), the stage
 * ("step 3 of 7", else the card's status and age), the current tool in plain
 * words, and the bold status line agents open their updates with. No React,
 * no store, no window; test/chat-status.test.cjs pins them.
 *
 * Relative import on purpose: the test loader resolves './' and '@shared/' only.
 */
import { LED_COLORS } from '../scene/office/floorGlow';
import { agentStatusWord, type StatusFacts } from '../shell/agentStatusWord';

/** The five pills: the floor's statuses, with done folded into idle and sleeping named. agentHeaderStatus never
 *  says "waiting" (a teammate wait is at work here), so there is no waiting pill. */
export type HeaderStatus = 'working' | 'thinking' | 'blocked' | 'idle' | 'asleep';

/**
 * The pill for an agent, from the one status word every place shows
 * (shell/agentStatusWord.ts), so the chat never says «بيكتب…» for an agent the
 * rail calls asleep. Its colour stays the desk light's (floorGlow floorStatus):
 * needs you is the blocked pill (the light is red for "blocked"), a loop is
 * working (the floor keeps a looping agent green), and an ended run, crashed or
 * not, sleeps (its store status is idle, a grey light). The one exception: an
 * agent waiting on a teammate is at work here, while its desk light is amber
 * (a "waiting" pill would read "waiting for you", wrong for it, so there is none).
 */
export function agentHeaderStatus(a: Partial<StatusFacts>): HeaderStatus {
  switch (agentStatusWord(a)) {
    case 'needsYou': return 'blocked';
    case 'crashed':
    case 'stopped':
    case 'finished':
    case 'sleeping': return 'asleep';
    case 'thinking': return 'thinking';
    case 'available': return 'idle';
    default: return 'working';
  }
}

/** The pill's dot: the same colour the desk light shows (floorGlow LED_COLORS). */
export function statusColor(s: HeaderStatus): string {
  const n = s === 'working' || s === 'thinking' ? LED_COLORS.working
    : s === 'blocked' ? LED_COLORS.blocked
    : LED_COLORS.idle;
  return `#${n.toString(16).padStart(6, '0')}`;
}

/** A live status: the agent is doing something right now (pulse, tool word). */
export function isLive(s: HeaderStatus): boolean {
  return s === 'working' || s === 'thinking';
}

/** The current tool in plain words, as an i18n key suffix (chat.status.tool.<word>). */
export type ToolWord = 'edit' | 'command' | 'search' | 'web' | 'read' | 'plan' | 'mcp';

export function toolWord(tool: string | undefined | null): ToolWord | null {
  if (!tool) return null;
  const t = tool.trim();
  if (/^mcp(__|$)/i.test(t)) return 'mcp';
  switch (t.toLowerCase()) {
    case 'edit': case 'write': case 'multiedit': case 'notebookedit': case 'apply_patch':
      return 'edit';
    case 'bash': case 'shell': case 'exec_command': case 'powershell':
      return 'command';
    case 'grep': case 'glob':
      return 'search';
    case 'webfetch': case 'websearch': case 'web_search':
      return 'web';
    case 'read':
      return 'read';
    case 'todowrite': case 'update_plan':
      return 'plan';
    default:
      return null;
  }
}

export interface TodoProgress { done: number; total: number }
export interface StageCard { status: string; startedAt?: string; updatedAt?: string; createdAt?: string }

export type Stage =
  | { kind: 'steps'; step: number; total: number; allDone: boolean; pct: number }
  | { kind: 'card'; status: string; since: number | null }
  | null;

/** When the card started: its startedAt, else its last change, else its birth; null if none parses. */
export function cardSince(card: StageCard): number | null {
  for (const s of [card.startedAt, card.updatedAt, card.createdAt]) {
    if (!s) continue;
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * The stage: the todo list when there is one ("step done+1 of total", or all
 * done), else the card's status and how long since it started, else nothing.
 */
export function stageOf(todo: TodoProgress | null | undefined, card: StageCard | null | undefined): Stage {
  const total = todo && Number.isFinite(todo.total) ? Math.floor(todo.total) : 0;
  if (todo && total > 0) {
    const done = Math.max(0, Math.min(total, Math.floor(Number(todo.done) || 0)));
    const allDone = done >= total;
    return { kind: 'steps', step: allDone ? total : done + 1, total, allDone, pct: Math.round((done / total) * 100) };
  }
  if (card) return { kind: 'card', status: card.status, since: cardSince(card) };
  return null;
}

/** The status line agents open their updates with: moved to shared/statusLine.ts (the chat log reads it too). */
export { parseStatusLine } from '@shared/statusLine';
export type { StatusLine } from '@shared/statusLine';
