/**
 * Open ASK ME questions in the chat (chat channel, spec section 3b). An open
 * `humanQA` entry shows in the chat of the agent it belongs to (answerRecipient)
 * and, when that is someone else, in the manager's too; it sits at its
 * `askedAt` among the messages. Answered or dismissed entries of the last 7
 * days stay, with their answer and no buttons. Drawn from the task ledger at
 * render time, never stored in the chat log. Pure: no React, no store, no
 * window; test/chat-ask-in-chat.test.cjs pins it.
 *
 * Type imports only from renderer modules (the test loader drops them).
 */
import type { HiveTask, HumanQA } from '../../store/taskLedger';
import type { AnswerOutcome } from '../../components/askMeActions';
import type { AskNotSent } from '../../components/AskChoices';
import { askClosed, openQuestion } from '@shared/humanAsk';
import { answerRecipient, type AnswerRoster } from '@shared/askMeBadge';

/** An answered or dismissed ask stays in the chat this long after it closed. */
export const ASK_HISTORY_MS = 7 * 86_400_000;

/** One ask as the chat draws it: the card, its entry (the stored object), and when it was asked (0: not known). */
export interface ChatAsk { task: HiveTask; open: HumanQA; at: number }

/** An ISO time as ms; NaN when it is not one. */
const ms = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);

/**
 * The asks shown in `agentId`'s chat: each card's open entry (openQuestion) and
 * its entries answered or dismissed in the last 7 days (by when they closed,
 * else when they were asked; an entry with neither date is not shown), for the
 * agent each belongs to (answerRecipient on that entry, 'god' → `godId`), and
 * every one of them for `godId`. Dated asks first, oldest first; undated ones
 * (`at` 0) after, in ledger order.
 */
export function asksForAgent(tasks: readonly HiveTask[], agentId: string, godId: string, roster: AnswerRoster | null, now = Date.now()): ChatAsk[] {
  const out: ChatAsk[] = [];
  for (const task of tasks) {
    const open = openQuestion<HumanQA>(task);
    const qa = Array.isArray(task.humanQA) ? task.humanQA : [];
    for (const e of qa) {
      if (!e || typeof e.q !== 'string') continue;
      if (e !== open) {
        if (!askClosed(e)) continue;
        const closedAt = [e.answeredAt, e.dismissedAt, e.askedAt].map(ms).find(Number.isFinite);
        if (closedAt === undefined || closedAt < now - ASK_HISTORY_MS) continue;
      }
      // The entry's own asker (its `from`, else the card's assignee), as if it were the open one.
      const to = answerRecipient({ assignee: task.assignee, humanQA: [{ q: e.q, from: e.from }] }, roster);
      if (agentId !== godId && (to === 'god' ? godId : to) !== agentId) continue;
      const at = ms(e.askedAt);
      out.push({ task, open: e, at: Number.isFinite(at) ? at : 0 });
    }
  }
  const dated = out.filter((a) => a.at > 0).sort((a, b) => a.at - b.at);
  return [...dated, ...out.filter((a) => a.at <= 0)];
}

/** A row of the conversation: a chat log entry, or an ask from the ledger. */
export type ChatRow<E> = { kind: 'entry'; entry: E } | { kind: 'ask'; ask: ChatAsk };

/** The entries in their order with the asks merged in: each before the first entry newer than it, undated ones last. */
export function withAsks<E extends { at: number }>(entries: readonly E[], asks: readonly ChatAsk[]): Array<ChatRow<E>> {
  const dated = asks.filter((a) => a.at > 0).sort((a, b) => a.at - b.at);
  const out: Array<ChatRow<E>> = [];
  let i = 0;
  for (const entry of entries) {
    while (i < dated.length && dated[i].at < entry.at) out.push({ kind: 'ask', ask: dated[i++] });
    out.push({ kind: 'entry', entry });
  }
  for (; i < dated.length; i++) out.push({ kind: 'ask', ask: dated[i] });
  for (const a of asks) if (a.at <= 0) out.push({ kind: 'ask', ask: a });
  return out;
}

/**
 * What an answer's outcome leaves in the bubble, as the board does it: sent, the
 * box empties; `gone` (the question changed or closed on disk while he wrote),
 * the box empties and what he typed stays shown under «لم يُرسل», to copy;
 * `failed`, the box keeps it to try again.
 */
export function askOutcome(outcome: AnswerOutcome, typed: string, failed: AskNotSent = { why: 'failed' }): { clear: boolean; notSent: AskNotSent | undefined } {
  if (outcome === 'sent') return { clear: true, notSent: undefined };
  if (outcome === 'gone') return { clear: true, notSent: { why: 'gone', kept: typed } };
  return { clear: false, notSent: failed };
}

/** What the chat answers for a bare Approve / No, the words the Inbox's card sends (InboxItem): the protocol is
 *  English, whatever the person's language. */
export const APPROVE_TEXT = 'Approved. Go ahead and continue.';
export const DECLINE_REASON = 'Rejected by the person.';
