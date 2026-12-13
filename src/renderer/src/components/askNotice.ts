/**
 * The notice an answered or declined ask sends to the agent that asked (or the
 * god), and how it is queued (chat channel, spec section 2). Two texts for one
 * send: what the person sees as his bubble in the agent's chat, a short line
 * in his language («ردّيت على سؤال HAG-3: …», chat.ask.*), and what is typed
 * into the agent's session, the English protocol notice (subject first, then
 * the body), as the queue's `instruction`.
 *
 * Pure apart from the queue (sendToAgent): no React, no i18n instance (the
 * caller passes `t`), types only from TasksKanban, so tests load it directly.
 */
import type { HiveTask, HumanQA } from './TasksKanban';
import { chosenLine } from './humanQuestion';
import { sendToAgent } from '@/views/chat/sendToAgent';

/** A translate function, as i18n.t is called with values. */
export type NoticeT = (key: string, vars: Record<string, string>) => string;

/** What one notice queues: `text` is the person's bubble, `instruction` what is typed. */
export interface NoticeSend { text: string; instruction: string }

/** The notice that carries the answer to the agent that asked (or the god)
 *  so it picks the answer up and unblocks the card. `chosen`: the options
 *  picked, as the card showed them (humanQuestion.ts). */
export function answerNotice(task: HiveTask, open: HumanQA, text: string, chosen?: number[], to = 'god'): { to: string; act: 'inform'; subject: string; body: string } {
  const chose = chosenLine(open, chosen);
  return {
    to,
    act: 'inform',
    subject: `HUMAN ANSWER on task "${task.title}"`,
    body: [
      `The human answered the open question on task ${task.id} ("${task.title}"):`,
      `Q: ${open.q}`,
      ...(chose ? [chose] : []),
      `A: ${text}`,
      'The answer is also recorded in the card\'s humanQA. Act on it, unblock the card, and continue the work.'
    ].join('\n')
  };
}

/** The notice that tells the agent that asked its question was declined, with
 *  the person's reason (Decline is the dismissal plus this notice). */
export function declineNotice(task: HiveTask, open: HumanQA, reason: string, to = 'god'): { to: string; act: 'inform'; subject: string; body: string } {
  return {
    to,
    act: 'inform',
    subject: `HUMAN DECLINED on task "${task.title}"`,
    body: [
      `The human declined the open question on task ${task.id} ("${task.title}"):`,
      `Q: ${open.q}`,
      `Reason: ${reason}`,
      'The question is closed on the card\'s humanQA (dismissedAt). Do not wait for an answer: act on the reason and continue the work.'
    ].join('\n')
  };
}

/** The notice as the asker's session receives it: the subject as its first
 *  line, then the body (it is typed into the session, no mail). */
export function noticeText(n: { subject: string; body: string }): string {
  return `${n.subject}\n${n.body}`;
}

/** An answer: his line «ردّيت على سؤال <card>: <answer>», the protocol notice typed.
 *  The ticket is the card's id, as the board shows it. */
export function answerNoticeSend(t: NoticeT, task: HiveTask, open: HumanQA, text: string, chosen?: number[], to = 'god'): NoticeSend {
  return {
    text: t('chat.ask.answered', { ticket: task.id, answer: text }),
    instruction: noticeText(answerNotice(task, open, text, chosen, to))
  };
}

/** A decline: his line «رفضت سؤال <card>: <reason>», the protocol notice typed. */
export function declineNoticeSend(t: NoticeT, task: HiveTask, open: HumanQA, reason: string, to = 'god'): NoticeSend {
  return {
    text: t('chat.ask.declined', { ticket: task.id, reason }),
    instruction: noticeText(declineNotice(task, open, reason, to))
  };
}

/** Queue a notice into `to`'s session; the id it went to, or '' when nothing was queued. */
export function queueNotice(to: string, send: NoticeSend): string {
  return sendToAgent(to, send.text, { instruction: send.instruction });
}
