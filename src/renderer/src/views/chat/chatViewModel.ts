/**
 * The chat view's pure decisions (ChatView, Task 6 draws them): the tick
 * beside each of the owner's messages, the header's status word, the i18n key
 * of a start message, the grey tool-facts line under a finish, the day lines
 * between messages, whether to say «replies show in its terminal», when the
 * agent reads as typing, when a message is marked read, and how pages of the
 * log merge.
 * No React, no store, no window; test/chat-view-model.test.cjs pins them.
 *
 * Relative import for the renderer module on purpose: the test loader
 * resolves './', '@shared/' and '@/' only, and chatStatus.ts uses the same style.
 */
import type { ChatEntry, ToolFacts } from '@shared/chatLog';
import type { SentEntry } from '@shared/inboxThread';
import type { HeaderStatus } from '../../components/chatStatus';

/**
 * The tick beside an owner's message, WhatsApp's way:
 *   clock    queued, waiting for the agent to be free
 *   one      sent: typed into the session, nothing has said it arrived
 *   two      delivered (or typed straight into the terminal, or too old to know)
 *   blue     delivered, and the agent's first output after it left exists: it read it (readAfterLeft)
 *   failed   the session would not take it
 *   dropped  the owner took it back out of the queue
 *   none     no tick (not returned by tickFor; for bubbles that carry none)
 */
export type Tick = 'clock' | 'one' | 'two' | 'blue' | 'failed' | 'dropped' | 'none';

/**
 * `send`: the message's entry in the sent log, when it is still there.
 * `typed`: the message came from the command-history ledger (typed in the terminal).
 * `readAfter`: the agent's output after the message left exists (readAfterLeft).
 */
export function tickFor(send: SentEntry | undefined, typed: boolean, readAfter: boolean): Tick {
  if (typed || !send) return 'two';
  switch (send.status) {
    case 'queued': return 'clock';
    case 'sent': return 'one';
    case 'delivered': return readAfter ? 'blue' : 'two';
    case 'failed': return 'failed';
    case 'dropped': return 'dropped';
    default: return 'two';
  }
}

export type StatusWordKey =
  | 'chat.status.online'
  | 'chat.status.typing'
  | 'chat.status.blocked'
  | 'chat.status.asleep';

/** The word under the agent's name. agentHeaderStatus (the one status word) already lets asleep win over working. */
export function statusWord(s: HeaderStatus): StatusWordKey {
  switch (s) {
    case 'working':
    case 'thinking': return 'chat.status.typing';
    case 'blocked': return 'chat.status.blocked';
    case 'asleep': return 'chat.status.asleep';
    default: return 'chat.status.online';
  }
}

/** The i18n key of a start message: who gave the work (mail, a work order, a card). */
export function startKey(o: { kind: 'mail' | 'order' | 'card' }): string {
  return `chat.start.${o.kind}`;
}

const FACT_PARTS = ['edits', 'commands', 'reads', 'other'] as const;

/** The grey line under a finish: its non-zero tool counts, in a fixed order, joined with ' · '; '' when none. */
export function toolFactsText(f: ToolFacts, t: (k: string, v?: object) => string): string {
  return FACT_PARTS.filter((k) => f[k] > 0)
    .map((k) => t(`chat.facts.${k}`, { count: f[k] }))
    .join(' · ');
}

/** Midnight that starts `ms`'s local calendar day, as a day number that ignores DST hours. */
function localDay(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
}

/**
 * The day line before a message at `at`: none when the message before it
 * (`prevAt`) fell on the same local day, else today / yesterday / its date,
 * counted in local calendar days from `now` (the local time zone, as clockHM).
 */
export function daySeparator(prevAt: number | null, at: number, now: number): 'today' | 'yesterday' | { date: number } | null {
  const day = localDay(at);
  if (prevAt !== null && localDay(prevAt) === day) return null;
  const diff = localDay(now) - day;
  if (diff === 0) return 'today';
  if (diff === 1) return 'yesterday';
  return { date: at };
}

/**
 * True when the log has no message of the agent's (no start, finish, steered reply or mail) and its transcript
 * cannot be read: the view then says «ردوده بتظهر في الـterminal بتاعه».
 */
export function noTurnsNote(entries: readonly ChatEntry[], transcript: boolean): boolean {
  if (transcript) return false;
  return !entries.some((e) => e.kind === 'start' || e.kind === 'finish' || e.kind === 'reply' || e.kind === 'mail');
}

/**
 * The entries in drawing order: each steered reply right after the owner's bubble it answers (same `sendId`), in
 * their order, though the recorder writes it at the turn's close. A reply whose bubble is not shown (an older page
 * not read) stays where it is. A new array.
 */
export function placeReplies(entries: readonly ChatEntry[]): ChatEntry[] {
  const sends = new Set<string>();
  for (const e of entries) if (e.kind === 'owner' && e.sendId) sends.add(e.sendId);
  const replies = new Map<string, ChatEntry[]>();
  for (const e of entries) {
    if (e.kind === 'reply' && sends.has(e.sendId)) replies.set(e.sendId, [...(replies.get(e.sendId) ?? []), e]);
  }
  if (!replies.size) return [...entries];
  const out: ChatEntry[] = [];
  for (const e of entries) {
    if (e.kind === 'reply' && replies.has(e.sendId)) continue;
    out.push(e);
    if (e.kind === 'owner' && e.sendId) out.push(...(replies.get(e.sendId) ?? []));
  }
  return out;
}

/**
 * For each entry, by id, the owner's first words drawn after it: a bubble's choices turn inactive once he wrote
 * after it, and the one he sent is marked (pickedChoice). No owner entry after it: not in the map.
 */
export function nextOwnerText(entries: readonly ChatEntry[]): Map<string, string> {
  const out = new Map<string, string>();
  let next: string | undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (next !== undefined) out.set(e.id, next);
    if (e.kind === 'owner') next = e.text;
  }
  return out;
}

/**
 * Finishes whose answer a steered reply already shows: the recorder leaves out a finish's `text` when the reply
 * written just before it carries the same words, so its short `words` are not drawn under it again. A finish of a
 * log from before full replies has no reply before it and keeps its words.
 */
export function carriedFinishes(entries: readonly ChatEntry[]): Set<string> {
  const out = new Set<string>();
  entries.forEach((e, i) => {
    if (e.kind === 'finish' && e.text === undefined && entries[i - 1]?.kind === 'reply') out.add(e.id);
  });
  return out;
}

/** A reply longer than about this many lines folds under «اقرا الباقي». */
export const FOLD_LINES = 18;
/** A line of a bubble holds about this many characters: a long paragraph counts as the lines it wraps to. */
const LINE_CHARS = 90;

/** Whether a reply's text folds: past FOLD_LINES lines, counting a long line as the lines it wraps to. */
export function foldsLong(text: string): boolean {
  let lines = 0;
  for (const line of text.split('\n')) {
    lines += Math.max(1, Math.ceil(line.length / LINE_CHARS));
    if (lines > FOLD_LINES) return true;
  }
  return false;
}

/**
 * The newest time a closed turn put something out (a finish's `outputAt`); -Infinity when none says. When an
 * entry was written is never it: a finish written late (a waiting one flushed by the next prompt, a dead turn
 * closed) says nothing of output after a message left. A log from before `outputAt` has none: never blue by it.
 */
export function lastOutputAt(entries: readonly ChatEntry[]): number {
  let at = -Infinity;
  for (const e of entries) {
    if (e.kind === 'finish' && typeof e.outputAt === 'number' && Number.isFinite(e.outputAt) && e.outputAt > at) at = e.outputAt;
  }
  return at;
}

/**
 * Blue ✓✓ (spec, «Tick mapping»): the agent's first output after the message
 * left exists. That is a closed turn whose output came after it left
 * (`lastOutputAt`), or the open turn's first tool run after it (`firstOutputAt`,
 * the recorder's). A turn that opened and has put out nothing yet is not it.
 * Never without a readable transcript, never for a message with no leave time.
 */
export function readAfterLeft(o: { transcript: boolean; lastOutputAt: number; firstOutputAt: number | null; leftAt: number | undefined }): boolean {
  if (!o.transcript || o.leftAt === undefined) return false;
  return o.lastOutputAt > o.leftAt || (o.firstOutputAt ?? -Infinity) > o.leftAt;
}

/**
 * «بيكتب…»: a turn is open AND the agent is at work. A turn no Stop closed (a
 * kill, a crash, an interrupt) does not leave him typing once his status says
 * he is idle or asleep.
 */
export function isTyping(turnOpenAt: number | null, status: HeaderStatus | null): boolean {
  return turnOpenAt !== null && (status === 'working' || status === 'thinking');
}

/** What the conversation shows of a seat's log: the pages read so far, oldest first. */
export interface ChatLogView { entries: ChatEntry[]; atStart: boolean; transcript: boolean; loaded: boolean }
/** One page from main (chat:list). */
export interface ChatLogPage { entries: ChatEntry[]; atStart: boolean; transcript: boolean }

export const EMPTY_LOG: ChatLogView = { entries: [], atStart: false, transcript: false, loaded: false };

/** The newest page over what is shown: older pages already read stay before it, every entry once. */
export function withTail(prev: ChatLogView, page: ChatLogPage): ChatLogView {
  const first = page.entries[0]?.at;
  const ids = new Set(page.entries.map((e) => e.id));
  const older = first === undefined ? [] : prev.entries.filter((e) => e.at < first && !ids.has(e.id));
  return { entries: [...older, ...page.entries], atStart: older.length ? prev.atStart : page.atStart, transcript: page.transcript, loaded: true };
}

/** An older page in front of what is shown, every entry once. */
export function withOlder(prev: ChatLogView, page: ChatLogPage): ChatLogView {
  const ids = new Set(prev.entries.map((e) => e.id));
  return { ...prev, entries: [...page.entries.filter((e) => !ids.has(e.id)), ...prev.entries], atStart: page.atStart };
}

/**
 * Mark the conversation read up to `latestAt`: only while it is seen (the
 * window visible and focused), scrolled to the bottom, and newer than what
 * main already has.
 */
export function shouldMarkRead(o: { seen: boolean; atBottom: boolean; latestAt: number; readAt: number }): boolean {
  return o.seen && o.atBottom && o.latestAt > 0 && o.latestAt > o.readAt;
}
