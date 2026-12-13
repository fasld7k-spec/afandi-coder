/**
 * The chat view's recorder: each agent turn (one prompt into its session,
 * from UserPromptSubmit to Stop) becomes entries in the seat's chat log.
 *
 * - Every submit notes what it types and where it came from, at its first
 *   byte (PtySubmitter's noteTyped dep → noteTyped, the last TYPED_KEPT per
 *   agent, by promptTail); the renderer's person send is an `owner` entry at
 *   once (noteSend).
 * - At Stop the transcript's tail is read: the turn is the items after the
 *   last `user` item (not in the tail: up to OLDER_PAGES older pages are
 *   read). When its last item is not the agent's reply yet, it is read once
 *   more after REPLY_WAIT_MS, then closed anyway. Its prompt is matched to
 *   the newest note at or before the turn opened: owner → nothing more (the
 *   bubble is there, or the wake was a person's mail), quiet → nothing unless
 *   the agent replied or ran tools, any other origin → a `start` entry, no
 *   match → the owner typed it in the terminal (an `owner` entry, `typed`),
 *   unless it is plainly the app's text (looksAppTyped: told by what it says).
 *   Claude's interrupt line ("[Request interrupted…") is never a prompt.
 *   Then a `finish` with the agent's words, its whole last reply (`text`, at most CHAT_TEXT_MAX), its tool facts
 *   and where the turn is; a turn a group send opened (owner origin with `groupId`) tags it with the group and send.
 * - A turn a finished background task's notice opened (its first item normalizeClaude's `Background command…` /
 *   `Background task finished` system line) gets a `system 'background-done'` line before its finish.
 * - A person's send steered into the running turn (noteSteerLanded) keeps where the transcript ended as it landed;
 *   at the close, the agent's first reply after that and before its next tool run is a `reply` entry for that send,
 *   told before the finish.
 * - Mail from an agent to the owner (noteMail, from hive.onRouted) is a `mail` entry, once per mail id. A group send
 *   (noteSend with a group, noteGroupSend) waits per agent until a finish, reply or mail answers it; a mail answers
 *   the agent's newest unanswered one only when its transcript cannot be read (such an engine answers by mail).
 *   A finish whose last reply a steered reply already carries has no `text` of its own.
 * - A new transcript file since the last told turn: `system 'new-session'`
 *   first. A prompt while a turn is open closes that turn first, with no
 *   words; when the new prompt is already in the transcript it ends the old turn.
 * - A Stop with no turn open (a restart mid-turn, a Stop hook's continuation,
 *   a missed UserPromptSubmit) records a finish only.
 * - A turn no Stop will close (terminal torn down or exited, SessionEnd, a new
 *   session) is closed by endTurn as a Stop would close it.
 * - The open turn's first PostToolUse is its first output (firstOutputAt). A
 *   finish carries when its turn first put something out (`outputAt`: that,
 *   or its first reply the transcript dates, else its Stop hook's time; none
 *   when it put out nothing), never its write time: a finish written late (a
 *   waiting one flushed, a dead turn closed) does not turn a later ✓✓ blue.
 * - A SessionStart of the open turn's own session (Codex and Grok fire it
 *   with their launch prompt, in either order) does not end that turn.
 * - Items an earlier close already covered (same file, before its end; after
 *   a restart, the log's newest finish) are never told again: a turn whose
 *   prompt never reached the transcript (a slash command) does not repeat the last one.
 * - Every entry's `at` is now, never lower than the seat's last one (the
 *   store pages by `at` in file order). Every append emits, then is told (`told`: the notifier).
 *
 * Kept in memory: notes, the open turn, what the last close covered.
 */
import { randomUUID } from 'node:crypto';
import type { ChatLogStore } from './chatLogStore';
import { CHOICES_MAX, splitChoices, type ChatChoice } from '../shared/chatChoices';
import {
  CHAT_TEXT_MAX, classifyTyped, finishWords, isInterruptLine, looksAppTyped, toolFacts,
  type ChatEntry, type TurnLocator, type TurnOrigin
} from '../shared/chatLog';
import type { HistoryItem, HistoryPage } from '../shared/history';
import { mailOptions } from '../shared/mailChoices';
import { PROMPT_TAIL_CHARS, promptTail, tailMatches } from '../shared/providerAutomation';

export interface ChatRecorderDeps {
  store: ChatLogStore;
  /** historyService.page({ agentId, limit: 150 }) */
  readTail: (agentId: string) => HistoryPage;
  /** historyService.page({ agentId, before, limit: 400 }) */
  readOlder: (agentId: string, before: number) => HistoryPage;
  /** Sends 'chat:changed' to every window. */
  emit: (agentId: string) => void;
  now: () => number;
  /** setTimeout in the app, immediate in tests. */
  later: (fn: () => void, ms: number) => void;
  /** Every entry as written (`at` stamped), after it is in the log: the notifier reads it (attentionFromChat). */
  told?: (agentId: string, entry: ChatEntry) => void;
}

/** Typed texts kept per agent, newest last. */
const TYPED_KEPT = 8;
/** A Stop whose turn does not end in a reply yet is read again this much later. */
const REPLY_WAIT_MS = 600;
/** An owner's text typed in the terminal is cut to this many characters, «…» included. */
const OWNER_TEXT_MAX = 4000;
/** Older pages read, at most, to find a long turn's prompt. */
const OLDER_PAGES = 3;
/** Unanswered group sends kept per agent, newest last. */
const GROUP_SENDS_KEPT = 8;
/** The system items normalizeClaude makes of a finished background task's notice (historyNormalize.ts). */
const BACKGROUND_HEAD = 'Background command';
const BACKGROUND_DONE = 'Background task finished';

interface Typed { at: number; tail: string; head: string; origin: TurnOrigin }
/**
 * `orphan`: closed by a Stop with no UserPromptSubmit seen; it tells a finish only.
 * `firstOutputAt`: the turn's first tool run (PostToolUse), for the blue ✓✓.
 * `stopAt`: when its Stop hook came; none when no Stop closed it (replaced, endTurn).
 * `sessionId`: the hook payload's session_id, when its hooks carried one.
 */
interface Turn { openAt: number; orphan?: boolean; firstOutputAt?: number; stopAt?: number; sessionId?: string }
/**
 * A person's send steered into a running turn (noteSteerLanded): where the transcript ended when it landed
 * (`fileId`, `end`; none when it could not be read), so the close finds the agent's text written after it.
 */
interface Steer { sendId: string; groupId?: string; fileId?: string; end?: number }
interface GroupSend { groupId: string; sendId: string }
/**
 * `stop`: the Stop (a turn not ending in a reply waits and reads again: `retry`).
 * `flush`: a waiting turn closed by the next prompt or send. `replaced`: a new
 * prompt came while the turn was open; no words. In these two the next prompt
 * may already be in the transcript.
 */
type CloseHow = 'stop' | 'retry' | 'flush' | 'replaced';
type Covered = { fileId: string; end: number } | null;

/** The first characters of a prompt, spaces dropped: matches a prompt the transcript cut short. */
const promptHead = (text: string): string => promptTail(text, text.length).slice(0, PROMPT_TAIL_CHARS);

const capOwner = (text: string): string =>
  text.length > OWNER_TEXT_MAX ? `${text.slice(0, OWNER_TEXT_MAX - 1)}…` : text;

/** A reply's or mail's whole text: at most CHAT_TEXT_MAX characters, «…» included. */
const capText = (text: string): string =>
  text.length > CHAT_TEXT_MAX ? `${text.slice(0, CHAT_TEXT_MAX - 1)}…` : text;

/** A finished background task's notice (normalizeClaude's system item), which opens a turn no one typed. */
const isBackgroundItem = (i: HistoryItem | undefined): boolean =>
  !!i && i.kind === 'system' && (i.text.startsWith(BACKGROUND_HEAD) || i.text.trim() === BACKGROUND_DONE);

/** The turn's last reply, or undefined when it made none. */
function lastReply(items: readonly HistoryItem[]): HistoryItem | undefined {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === 'assistant') return items[i];
  return undefined;
}

/**
 * The agent's text right after a steered send landed: the first reply written after the transcript's end at landing
 * and before its next tool run; undefined when there is none (or the file changed since).
 */
function steerReply(steer: Steer, fileId: string, items: readonly HistoryItem[]): HistoryItem | undefined {
  if (steer.fileId !== fileId || steer.end === undefined) return undefined;
  for (const i of items) {
    if (i.offset < steer.end) continue;
    if (i.kind === 'tool') return undefined;
    if (i.kind === 'assistant') return i;
  }
  return undefined;
}

/**
 * The agent a message's sender is, for its mail to the owner: a registry agent's id (the literal 'god' is the
 * registry's manager); null for 'human', 'system' or an id not on the floor.
 */
export function mailSender(from: string, reg: { godId?: string | null; agents: Record<string, unknown> }): string | null {
  if (!from || from === 'human' || from === 'system') return null;
  const id = from === 'god' ? reg.godId : from;
  return id && id !== 'human' && id !== 'system' && Object.prototype.hasOwnProperty.call(reg.agents, id) ? id : null;
}

/** A prompt line: a user line that is not Claude's interrupt line (Esc), which no one typed. */
const isPromptItem = (i: HistoryItem): boolean => i.kind === 'user' && !isInterruptLine(i.text);

/**
 * The last prompt's items (a message of several text blocks is several items of one offset) and where they start;
 * null: none. Interrupt lines are not prompts: skipped, they stay among the turn's items.
 */
function lastPrompt(items: readonly HistoryItem[]): { at: number; prompt: HistoryItem[] } | null {
  let u = -1;
  for (let i = items.length - 1; i >= 0; i--) if (isPromptItem(items[i])) { u = i; break; }
  if (u < 0) return null;
  let at = u;
  while (at > 0 && isPromptItem(items[at - 1]) && items[at - 1].offset === items[u].offset) at--;
  return { at, prompt: items.slice(at, u + 1) };
}

/**
 * When a turn that put something out first did: the earlier of its first tool run (PostToolUse) and its first
 * reply or tool item the transcript dates, else its Stop hook's time; undefined when none of these is known.
 */
function firstOutput(turn: Turn, items: readonly HistoryItem[]): number | undefined {
  let at = turn.firstOutputAt;
  const dated = items.find((i) => (i.kind === 'assistant' || i.kind === 'tool') && typeof i.at === 'number' && Number.isFinite(i.at));
  if (dated && (at === undefined || dated.at! < at)) at = dated.at!;
  return at ?? turn.stopAt;
}

export class ChatRecorder {
  private readonly typed = new Map<string, Typed[]>();
  private readonly open = new Map<string, Turn>();
  /** A closed turn waiting to read its reply again. */
  private readonly waiting = new Map<string, Turn>();
  /** What the last close read: no item before `end` of that file is told again. Seeded from the log. */
  private readonly covered = new Map<string, Covered>();
  /** The transcript file of the last turn told, null when none is known. Seeded from the log. */
  private readonly toldFile = new Map<string, string | null>();
  private readonly lastAt = new Map<string, number>();
  /** Steered sends that landed in the open turn, told with its close. */
  private readonly steers = new Map<string, Steer[]>();
  /** Group sends no finish, reply or mail answered yet, newest last. */
  private readonly groupSends = new Map<string, GroupSend[]>();
  /** Mail ids already in the log. Seeded from the log. */
  private readonly mailIds = new Map<string, Set<string>>();
  /** Group send ids a mail answered, per agent. */
  private readonly byMail = new Map<string, Set<string>>();

  constructor(private readonly deps: ChatRecorderDeps) {}

  /** A submit door is about to type `text` into this agent. */
  noteTyped(agentId: string, text: string, origin: TurnOrigin): void {
    const tail = promptTail(text);
    if (!agentId || !tail) return;
    const list = this.typed.get(agentId) ?? [];
    list.push({ at: this.deps.now(), tail, head: promptHead(text), origin });
    if (list.length > TYPED_KEPT) list.shift();
    this.typed.set(agentId, list);
  }

  /** The person sent a message from the chat: their bubble, now. A group send is remembered until answered. */
  noteSend(agentId: string, send: { id: string; text: string; at: number; groupId?: string }): void {
    if (!agentId) return;
    this.flush(agentId);
    this.append(agentId, {
      kind: 'owner', id: randomUUID(), at: 0, text: send.text, sendId: send.id, ...(send.groupId ? { groupId: send.groupId } : {})
    });
    if (send.groupId) this.noteGroupSend(agentId, send.groupId, send.id);
  }

  /** A group send to this agent, unanswered until the agent's finish, reply or mail answers it. */
  noteGroupSend(agentId: string, groupId: string, sendId: string): void {
    if (!agentId || !groupId || !sendId) return;
    const list = (this.groupSends.get(agentId) ?? []).filter((g) => g.sendId !== sendId);
    list.push({ groupId, sendId });
    if (list.length > GROUP_SENDS_KEPT) list.shift();
    this.groupSends.set(agentId, list);
  }

  /**
   * A person's send was steered into the agent's running turn (the hook reply carried it). Where the transcript
   * ends now is kept: at the turn's close, the agent's first reply after it and before its next tool run is that
   * send's `reply` entry.
   */
  noteSteerLanded(agentId: string, sendId: string, groupId?: string): void {
    if (!agentId || !sendId) return;
    const page = this.deps.readTail(agentId);
    const steer: Steer = { sendId, ...(groupId ? { groupId } : {}), ...(page.ok ? { fileId: page.fileId, end: page.end } : {}) };
    this.steers.set(agentId, [...(this.steers.get(agentId) ?? []), steer]);
  }

  /**
   * Mail from this agent to the owner: one `mail` entry (its body; its options and a choices block at the body's
   * end as buttons). From an agent whose transcript cannot be read, it is the answer to its newest unanswered group
   * send. The same mail twice is one entry.
   */
  noteMail(agentId: string, msg: { id: string; subject?: string; body?: string; options?: unknown; created_at?: string }): void {
    if (!agentId || !msg?.id) return;
    const seen = this.seenMail(agentId);
    if (seen.has(msg.id)) return;
    seen.add(msg.id);
    const split = splitChoices(typeof msg.body === 'string' ? msg.body : '');
    const options: ChatChoice[] = (mailOptions(msg.options) ?? []).map((o) => ({ label: o.label, ...(o.detail ? { detail: o.detail } : {}) }));
    for (const c of split.choices ?? []) if (!options.some((o) => o.label === c.label)) options.push(c);
    // Only a member whose screen cannot be read answers a group by mail; a transcript engine's mail is about
    // something else (its reply is its finish or steered reply).
    const pending = this.groupSends.get(agentId);
    const group = pending?.length && !this.deps.readTail(agentId).ok ? pending.pop() : undefined;
    if (group) this.mailAnswered(agentId).add(group.sendId);
    this.append(agentId, {
      kind: 'mail', id: randomUUID(), at: 0,
      text: capText(split.body), subject: typeof msg.subject === 'string' ? msg.subject : '', mailId: msg.id,
      ...(options.length ? { options: options.slice(0, CHOICES_MAX) } : {}),
      ...(group ? { groupId: group.groupId, groupSendId: group.sendId } : {})
    });
  }

  /**
   * A hook event of this agent's. `source`: SessionStart's (`compact` is a compaction in the same process, mid
   * turn). `sessionId`: the payload's session_id. SessionEnd, and a SessionStart of another session, end the open
   * turn; a SessionStart of the open turn's own session does not (Codex and Grok fire it with their launch prompt,
   * before or after its UserPromptSubmit). With no session ids to compare, a `startup` does not either: a new
   * process, whose old one's turn its teardown already ended (endTurn).
   */
  onHook(agentId: string | undefined, event: string, source?: string, sessionId?: string): void {
    if (!agentId) return;
    const sid = typeof sessionId === 'string' && sessionId ? sessionId : undefined;
    if (event === 'UserPromptSubmit') {
      this.flush(agentId);
      const old = this.open.get(agentId);
      if (old) this.close(agentId, old, 'replaced');
      this.open.set(agentId, { openAt: this.deps.now(), ...(sid ? { sessionId: sid } : {}) });
    } else if (event === 'Stop') {
      const turn = this.open.get(agentId) ?? { openAt: this.deps.now(), orphan: true };
      turn.stopAt = this.deps.now();
      this.open.delete(agentId);
      this.flush(agentId);
      this.close(agentId, turn, 'stop');
    } else if (event === 'PostToolUse') {
      const turn = this.open.get(agentId);
      if (turn && sid && !turn.sessionId) turn.sessionId = sid;
      if (turn && turn.firstOutputAt === undefined) {
        turn.firstOutputAt = this.deps.now();
        this.deps.emit(agentId);
      }
    } else if (event === 'SessionEnd') {
      this.endTurn(agentId);
    } else if (event === 'SessionStart' && source !== 'compact') {
      const turn = this.open.get(agentId);
      const known = !!(turn?.sessionId && sid);
      if (known ? turn!.sessionId !== sid : source !== 'startup') this.endTurn(agentId);
    } else if (event === 'PostCompact') {
      this.append(agentId, { kind: 'system', id: randomUUID(), at: 0, what: 'compacted' });
    }
  }

  /**
   * The agent's open turn ends with no Stop coming (its terminal was torn down or exited, the session ended or a
   * new one began): closed as a Stop closes it, reading its reply once more when there is none yet. Nothing open:
   * nothing happens.
   */
  endTurn(agentId: string): void {
    const turn = this.open.get(agentId);
    if (!turn) return;
    this.open.delete(agentId);
    this.flush(agentId);
    this.close(agentId, turn, 'stop');
    // The windows hear the turn closed even when it had nothing to tell.
    this.deps.emit(agentId);
  }

  /** When the agent's open turn began, or null when none is open. */
  turnOpenAt(agentId: string): number | null {
    return this.open.get(agentId)?.openAt ?? null;
  }

  /** When the open turn's first output (its first tool run) came, or null: none yet, or no turn open. */
  firstOutputAt(agentId: string): number | null {
    return this.open.get(agentId)?.firstOutputAt ?? null;
  }

  /** A turn still waiting for its reply is closed now, as it stands. */
  private flush(agentId: string): void {
    const turn = this.waiting.get(agentId);
    if (!turn) return;
    this.waiting.delete(agentId);
    this.close(agentId, turn, 'flush');
  }

  private close(agentId: string, turn: Turn, how: CloseHow): void {
    const page = this.deps.readTail(agentId);
    if (!page.ok) {
      // Its steered sends go with it: never matched against a later turn's text.
      this.steers.delete(agentId);
      return;
    }
    const seen = this.seed(agentId).covered;
    const sameFile = !!seen && seen.fileId === page.fileId;
    const unseen = (items: readonly HistoryItem[]) => sameFile ? items.filter((i) => i.offset >= seen!.end) : [...items];
    let items = unseen(page.items);
    let end = page.end;

    // The next turn's prompt already in the transcript ends this turn there.
    if (how === 'flush' || how === 'replaced') {
      const last = lastPrompt(items);
      if (last && this.isNextPrompt(agentId, items, last, turn.openAt)) {
        end = last.prompt[0].offset;
        items = items.slice(0, last.at);
      }
    }
    // A long turn's prompt may be older than the tail.
    let start = page.start;
    let atStart = page.atStart;
    for (let n = 0; n < OLDER_PAGES && !lastPrompt(items) && !atStart && !(sameFile && seen!.end >= start); n++) {
      const older = this.deps.readOlder(agentId, start);
      if (!older.ok || older.fileId !== page.fileId || older.start >= start) break;
      items = [...unseen(older.items), ...items];
      start = older.start;
      atStart = older.atStart;
    }

    const last = lastPrompt(items);
    const turnItems = last ? items.slice(last.at + last.prompt.length) : items;
    const tail = turnItems[turnItems.length - 1];
    if (how === 'stop' && tail?.kind !== 'assistant') {
      this.waiting.set(agentId, turn);
      this.deps.later(() => {
        if (this.waiting.get(agentId) !== turn) return;
        this.waiting.delete(agentId);
        this.close(agentId, turn, 'retry');
      }, REPLY_WAIT_MS);
      return;
    }
    this.covered.set(agentId, { fileId: page.fileId, end });
    const steers = this.steers.get(agentId) ?? [];
    this.steers.delete(agentId);

    const prompt = last?.prompt ?? null;
    const tools = toolFacts(turnItems);
    const busy = turnItems.some((i) => i.kind === 'assistant') || tools.edits + tools.commands + tools.reads + tools.other > 0;
    const outputAt = busy || turn.firstOutputAt !== undefined ? firstOutput(turn, turnItems) : undefined;
    const told: ChatEntry[] = [];
    let quiet = !prompt || !!turn.orphan;
    let origin: TurnOrigin | null = null;
    if (prompt && !turn.orphan) {
      const text = prompt.map((i) => i.text).join('\n\n');
      // No door noted it: the owner typed it in the terminal, unless it is plainly the app's own text (a wake, the
      // roster, a work order, a recovery line), which is told by what it says and never as the owner's words.
      origin = this.originOf(agentId, prompt, (t) => t.at <= turn.openAt)
        ?? (looksAppTyped(text) ? classifyTyped(text, { person: false, mail: [] }) : null);
      if (!origin) {
        told.push({ kind: 'owner', id: randomUUID(), at: 0, text: capOwner(text), typed: true });
      } else if (origin.kind !== 'owner' && origin.kind !== 'quiet') {
        told.push({ kind: 'start', id: randomUUID(), at: 0, origin });
      }
      quiet = origin?.kind === 'quiet';
    }
    // A quiet turn, an orphan, or one whose prompt is not in the transcript is told only when the agent did something.
    if (!quiet || busy) {
      // A turn a finished background task's notice opened gets its grey line first.
      if (!prompt && isBackgroundItem(turnItems[0])) told.push({ kind: 'system', id: randomUUID(), at: 0, what: 'background-done' });
      // Each steered send's answer: the agent's text right after it landed.
      const replyTexts = new Set<string>();
      for (const s of steers) {
        const r = steerReply(s, page.fileId, turnItems);
        if (!r) continue;
        const text = capText(r.text);
        replyTexts.add(text);
        told.push({ kind: 'reply', id: randomUUID(), at: 0, text, sendId: s.sendId, ...(s.groupId ? { groupId: s.groupId } : {}) });
        this.answered(agentId, s.sendId);
      }
      const locator: TurnLocator = {
        fileId: page.fileId,
        start: prompt ? prompt[0].offset : (turnItems[0]?.offset ?? start),
        end
      };
      const reply = how === 'replaced' ? undefined : lastReply(turnItems);
      // The answer shows once: a last reply a steered reply above already carries is not repeated in the finish.
      const text = reply ? capText(reply.text) : undefined;
      // A group send a mail already answered is not tagged again.
      const group = origin?.kind === 'owner' && origin.groupId
        && !(origin.sendId && this.mailAnswered(agentId).has(origin.sendId)) ? origin : null;
      if (group?.sendId) this.answered(agentId, group.sendId);
      told.push({
        kind: 'finish', id: randomUUID(), at: 0,
        words: how === 'replaced' ? '' : finishWords(turnItems),
        tools,
        locator,
        ...(outputAt !== undefined ? { outputAt } : {}),
        ...(text !== undefined && !replyTexts.has(text) ? { text } : {}),
        ...(group ? { groupId: group.groupId, ...(group.sendId ? { groupSendId: group.sendId } : {}) } : {})
      });
    }
    if (!told.length) return;
    const before = this.seed(agentId).file;
    if (before !== null && before !== page.fileId) {
      this.append(agentId, { kind: 'system', id: randomUUID(), at: 0, what: 'new-session' });
    }
    this.toldFile.set(agentId, page.fileId);
    for (const e of told) this.append(agentId, e);
  }

  /**
   * Is the user line `last` the NEXT turn's prompt? It matches a note taken
   * after this turn opened, and either another prompt comes before it or no
   * older note matches it (the same text typed twice is this turn's).
   */
  private isNextPrompt(agentId: string, items: readonly HistoryItem[], last: { at: number; prompt: HistoryItem[] }, openAt: number): boolean {
    if (!this.originOf(agentId, last.prompt, (t) => t.at > openAt)) return false;
    return items.slice(0, last.at).some(isPromptItem) || !this.originOf(agentId, last.prompt, (t) => t.at <= openAt);
  }

  /** A group send was answered: no later mail is its answer. */
  private answered(agentId: string, sendId: string): void {
    const list = this.groupSends.get(agentId);
    if (list) this.groupSends.set(agentId, list.filter((g) => g.sendId !== sendId));
  }

  /** The group sends a mail of this agent's answered (a finish never tags them again). */
  private mailAnswered(agentId: string): Set<string> {
    let set = this.byMail.get(agentId);
    if (!set) { set = new Set(); this.byMail.set(agentId, set); }
    return set;
  }

  /** The mail ids already in this seat's log: in memory, seeded once from the log's newest page. */
  private seenMail(agentId: string): Set<string> {
    let seen = this.mailIds.get(agentId);
    if (!seen) {
      seen = new Set(this.deps.store.page(agentId).entries.flatMap((e) => (e.kind === 'mail' ? [e.mailId] : [])));
      this.mailIds.set(agentId, seen);
    }
    return seen;
  }

  /** The newest note `pick` allows that this prompt matches; null: none. */
  private originOf(agentId: string, prompt: readonly HistoryItem[], pick: (t: Typed) => boolean): TurnOrigin | null {
    const text = prompt.map((i) => i.text).join('\n\n');
    // A prompt the transcript cut short ends in «…», not in what was typed: match its start instead.
    const cut = prompt.some((i) => i.truncated);
    const tail = promptTail(text);
    const head = promptHead(text);
    const list = this.typed.get(agentId) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i];
      if (!pick(t)) continue;
      if (cut ? t.head.length > 0 && head === t.head : tailMatches(tail, t.tail)) return t.origin;
    }
    return null;
  }

  /** What the last told turn covered and its file: in memory, else from the log's newest finish. */
  private seed(agentId: string): { covered: Covered; file: string | null } {
    if (!this.toldFile.has(agentId)) {
      const entries = this.deps.store.page(agentId).entries;
      let locator: TurnLocator | null = null;
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (e.kind === 'finish' && e.locator) { locator = e.locator; break; }
      }
      this.toldFile.set(agentId, locator?.fileId ?? null);
      if (!this.covered.has(agentId)) this.covered.set(agentId, locator ? { fileId: locator.fileId, end: locator.end } : null);
    }
    return { covered: this.covered.get(agentId) ?? null, file: this.toldFile.get(agentId) ?? null };
  }

  /** Stamp `at` (now, never before the seat's last entry), append, emit, tell. */
  private append(agentId: string, entry: ChatEntry): void {
    const last = this.lastAt.get(agentId) ?? this.deps.store.latest(agentId)?.at ?? 0;
    const at = Math.max(this.deps.now(), last);
    this.lastAt.set(agentId, at);
    const written: ChatEntry = { ...entry, at };
    this.deps.store.append(agentId, written);
    this.deps.emit(agentId);
    this.deps.told?.(agentId, written);
  }
}
