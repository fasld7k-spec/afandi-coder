/**
 * The chat view's model: one conversation per agent seat, built from turns.
 *
 * A turn is one prompt into the agent's session and everything it does until
 * it stops. It yields the owner's bubble when he started it, else a start
 * message saying who gave the work (mail, a work order, a card), and a finish
 * message with the agent's own words and the facts of its tool runs. Prompts
 * with nothing to tell (an empty wake, /compact, the roster) make no message.
 *
 * Entries are stored as data and phrased at render time (the renderer writes
 * «منى بعتتلي رسالة: …»), so a language change re-phrases the whole log.
 * The main process records them (chat/<agentId>.jsonl, at most CHAT_LOG_CAP
 * entries); the renderer draws them. Pure: no electron, no renderer code.
 */
import { isAgentBrief } from './agentBrief';
import type { ChatChoice } from './chatChoices';
import { isInboxNudge } from './hiveNudge';
import { isPersonAddress } from './inboxThread';
import { isCompactionCommand } from './providerAutomation';
import { parseStatusLine } from './statusLine';
import { WORK_ORDER_HEAD } from './terminalWorkOrder';

/** Where a turn's prompt came from. */
export type TurnOrigin =
  // a person's send (queue `person`, or a wake carrying 'human' mail that is not a meeting ask); a group send names
  // its group, a steered send its queue id
  | { kind: 'owner'; groupId?: string; sendId?: string }
  | { kind: 'mail'; from: string; subject: string }     // a wake carrying agents' mail (first message's sender/subject, +N)
  | { kind: 'order'; from: string; subject: string }    // 'WORK ORDER FROM HIVE' text (From:/Subject: lines)
  | { kind: 'card'; ticket: string; title: string }     // a card dispatch / seed naming a ticket
  | { kind: 'quiet' };                                  // nothing to tell: inbox nudge with no mail, /compact, roster, remote-control

/** How many tool runs of each kind a turn made (the grey fact line under a finish). */
export interface ToolFacts { edits: number; commands: number; reads: number; other: number }

/** Where a turn's items are in its transcript, so «التفاصيل» can open them while the file exists. */
export interface TurnLocator { fileId: string; start: number; end: number }

export type ChatEntry =
  | { kind: 'owner'; id: string; at: number; text: string; sendId?: string; typed?: boolean; groupId?: string }
  | { kind: 'start'; id: string; at: number; origin: Exclude<TurnOrigin, { kind: 'owner' | 'quiet' }> }
  /**
   * `outputAt`: when the turn first put something out (its first tool run, else its first reply the transcript
   * dates, else its Stop), never when the entry was written; none when it put out nothing. Logs written before
   * it existed have none: the blue ✓✓ (chatViewModel.readAfterLeft) reads only this.
   */
  | {
      kind: 'finish'; id: string; at: number; words: string; tools: ToolFacts; locator?: TurnLocator; outputAt?: number;
      /** The agent's whole last reply (at most CHAT_TEXT_MAX), and the group send it answers. */
      text?: string; groupId?: string; groupSendId?: string;
    }
  /** The agent's answer to a message steered into a turn that was already running. */
  | { kind: 'reply'; id: string; at: number; text: string; sendId: string; groupId?: string }
  /** Mail from the agent to the owner, with the options he can tap. */
  | {
      kind: 'mail'; id: string; at: number; text: string; subject: string; options?: ChatChoice[]; mailId: string;
      groupId?: string; groupSendId?: string;
    }
  | { kind: 'system'; id: string; at: number; what: 'compacted' | 'new-session' | 'background-done' };

/** A chat group's id (chat groups): `GR-` and four of 0-9 A-Z. One pattern for every check. */
export const GROUP_ID_RE = /^GR-[0-9A-Z]{4}$/;
/** The agent's words in a finish message are cut to this many characters, «…» included. */
export const CHAT_FINISH_MAX = 280;
/** A reply's or mail's whole text in a chat entry is cut to this many characters. */
export const CHAT_TEXT_MAX = 20_000;
/** A seat's chat log keeps at most this many entries. */
export const CHAT_LOG_CAP = 2000;

/** The subject of an opinion meeting's ask (shared/meetingMail.ts meetingSubject): the app's mail, sent as the owner's. */
const MEETING_SUBJECT = /^Meeting MT-[0-9A-Z]{4,8}\b/;

/** A ticket id on a seed's or dispatch's first line: HMO-3, MD-12. */
const TICKET = /\b[A-Z]{2,6}-\d+\b/;

/** The line Claude Code writes as a user line when Esc stops a turn ("[Request interrupted by user…]"). */
const INTERRUPT_HEAD = '[Request interrupted';
/** The head of the app's own recovery re-prompts and escalations (shared/recovery.ts). */
const RECOVER_HEAD = '[recover]';
/** Text the app types that has nothing to tell (the compaction verbs are isCompactionCommand's). */
const QUIET_HEADS = ['[LIVE ROSTER', '/remote-control', RECOVER_HEAD, INTERRUPT_HEAD];

/** Claude's interrupt line: a user line in the transcript that no one typed. */
export function isInterruptLine(text: string): boolean {
  return text.trim().startsWith(INTERRUPT_HEAD);
}

/**
 * Text the APP typed into the agent, not the person: the inbox wake (its head
 * may follow a standing goal typed in front of it) and the live roster line.
 * The chat pane (HistoryView) folds these to one line until opened.
 */
export function isAppPrompt(text: string): boolean {
  const t = text.trim();
  if (t.startsWith('[LIVE ROSTER')) return true;
  // A wake with a standing goal in front of it starts its own paragraph further in.
  return t.split(/\n\s*\n/).some(isInboxNudge);
}

/**
 * A prompt no person typed, even when no door noted it: isAppPrompt's, a work
 * order, the app's recovery lines, Claude's interrupt line and an agent's
 * brief (a non-Claude engine's first prompt, given at its spawn: no door types
 * it). The recorder never makes such a prompt the owner's bubble.
 */
export function looksAppTyped(text: string): boolean {
  const t = text.trim();
  return isAppPrompt(t) || t.startsWith(RECOVER_HEAD) || t.startsWith(INTERRUPT_HEAD)
    || t.split(/\r?\n/)[0].trim() === WORK_ORDER_HEAD || isAgentBrief(t);
}

/**
 * Where a typed prompt came from. `ctx.person`: the person sent it (queue
 * `person`). `ctx.mail`: the mail a wake carried, as the door that typed it
 * passed it; a wake's sender and subject come from here, never from its text.
 * `ctx.groupId` / `ctx.sendId`: a person's send to a group, and its queue id;
 * the owner origin carries the ones given.
 */
export function classifyTyped(
  text: string,
  ctx: { person: boolean; mail: ReadonlyArray<{ from?: string; subject?: string }>; groupId?: string; sendId?: string }
): TurnOrigin {
  if (ctx.person) {
    return { kind: 'owner', ...(ctx.groupId ? { groupId: ctx.groupId } : {}), ...(ctx.sendId ? { sendId: ctx.sendId } : {}) };
  }
  const t = text.trim();
  // An agent's brief may carry a ticket-like id on its first line (temp-HMO-3): still nothing to tell.
  if (isCompactionCommand(t) || QUIET_HEADS.some((h) => t.startsWith(h)) || isAgentBrief(t)) return { kind: 'quiet' };
  const lines = t.split(/\r?\n/);
  // Anchored on the first line, so checked before the wake scan: an order quoting a wake is still an order.
  if (lines[0].trim() === WORK_ORDER_HEAD) {
    // The head ends at the first blank line; the body below may hold its own "From:".
    const blank = lines.findIndex((l) => l.trim() === '');
    const head = lines.slice(1, blank < 0 ? undefined : blank);
    const field = (name: string) => head.find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2).trim() ?? '';
    return { kind: 'order', from: field('From'), subject: field('Subject') };
  }
  // A wake may follow a standing goal typed in front of it: its head starts a paragraph further in.
  if (t.split(/\n\s*\n/).some(isInboxNudge)) {
    if (!ctx.mail.length) return { kind: 'quiet' };
    const person = ctx.mail.filter((x) => isPersonAddress(x.from));
    // An opinion meeting's ask is the app's mail from 'human': a start message naming it, not an owner bubble
    // with no words of his. Any other mail of the person's in the wake makes it his.
    const meetingAsks = person.length > 0 && person.every((x) => MEETING_SUBJECT.test((x.subject ?? '').trim()));
    if (person.length && !meetingAsks) return { kind: 'owner' };
    const first = meetingAsks ? person[0] : ctx.mail[0];
    const more = ctx.mail.length - 1;
    const subject = (first.subject ?? '').trim();
    return {
      kind: 'mail',
      from: (first.from ?? '').trim(),
      subject: more ? (subject ? `${subject} (+${more})` : `(+${more})`) : subject
    };
  }
  const m = TICKET.exec(lines[0]);
  if (m) {
    const rest = lines[0].slice(m.index + m[0].length);
    const colon = rest.indexOf(':');
    return { kind: 'card', ticket: m[0], title: (colon >= 0 ? rest.slice(colon + 1) : rest).trim() };
  }
  return { kind: 'quiet' };
}

const EDITS = new Set(['edit', 'write', 'multiedit', 'apply_patch', 'notebookedit']);
const COMMANDS = new Set(['bash', 'shell', 'powershell', 'run_command', 'exec_command']);
const READS = new Set(['read', 'grep', 'glob', 'ls', 'view_file', 'list_dir', 'search']);

/** A turn's tool items counted by the tool name before ":" (`Edit: a.ts`), case-insensitive. */
export function toolFacts(items: ReadonlyArray<{ kind: string; text: string }>): ToolFacts {
  const facts: ToolFacts = { edits: 0, commands: 0, reads: 0, other: 0 };
  for (const item of items) {
    if (item.kind !== 'tool') continue;
    const at = item.text.indexOf(':');
    const name = (at >= 0 ? item.text.slice(0, at) : item.text).trim().toLowerCase();
    if (EDITS.has(name)) facts.edits++;
    else if (COMMANDS.has(name)) facts.commands++;
    else if (READS.has(name)) facts.reads++;
    else facts.other++;
  }
  return facts;
}

/**
 * The agent's words for a finish message, from its LAST reply of the turn:
 * its bold status line (stage and parts, `Done · HMO-1 · 3/3`) when it opened
 * with one, else its first paragraph; at most CHAT_FINISH_MAX characters with
 * «…». '' when the turn had no reply.
 */
export function finishWords(items: ReadonlyArray<{ kind: string; text: string }>): string {
  let last: string | null = null;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === 'assistant') { last = items[i].text; break; }
  }
  if (last === null) return '';
  const status = parseStatusLine(last);
  const words = status
    ? [status.stage, ...status.parts].join(' · ')
    : (last.trim().split(/\n\s*\n/)[0] ?? '').trim();
  return words.length > CHAT_FINISH_MAX ? `${words.slice(0, CHAT_FINISH_MAX - 1)}…` : words;
}

/** The employee's messages (start, finish, reply, mail) newer than the last read; owner and system lines never count. */
export function unreadCount(entries: readonly ChatEntry[], lastRead: number): number {
  let n = 0;
  for (const e of entries) {
    if ((e.kind === 'start' || e.kind === 'finish' || e.kind === 'reply' || e.kind === 'mail') && e.at > lastRead) n++;
  }
  return n;
}

/** The contact list's order: the manager first, then the newest conversation, then by id. A new array. */
export function orderContacts<T extends { id: string; isGod?: boolean; lastAt: number }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) =>
    (a.isGod ? 0 : 1) - (b.isGod ? 0 : 1)
    || b.lastAt - a.lastAt
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
