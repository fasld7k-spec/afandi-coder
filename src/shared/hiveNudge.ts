/**
 * The inbox wake: the text typed into an agent that has unread hive mail, and
 * the predicate the message queue uses to keep only one of them pending.
 *
 * 0.5.6: the wake carries the messages themselves. Before it, a wake named ids
 * and the agent spent a turn opening its inbox, reading each file and moving
 * it to `inbox/.done/`. Now the id, sender, type, work id, subject and body
 * are typed with the wake, and the app files the mail when the turn that read
 * it ends (main/wakeFiling.ts). A message too long to type is named by its
 * file path, and that one stays the agent's to read and file.
 *
 * The wake is QUEUED the moment fresh mail is seen but TYPED only once the
 * agent is idle and off cooldown, and it survives a renderer reload in the
 * persisted queue. So the text that is typed is written again at that moment,
 * from the mail pending then (main's `hive:wakeText`), and the queued copy is
 * only what the queue shows meanwhile.
 */
import { workIdOf } from './workId';
import { isTempAgentId } from './tempAgent';
import { isPersonAddress } from './inboxThread';
import { isQuietNote } from './broadcast';

/** The fixed head of every wake; what follows differs per wake. */
const NUDGE_HEAD = 'You have new hive inbox message(s)';

/** A body longer than this is not typed: the wake names its file instead. */
export const WAKE_BODY_MAX = 4_000;
/** No body is typed past this many characters of wake in all. */
export const WAKE_TOTAL_MAX = 12_000;
/** The longest one of the app's own notes about a temp (heldNote) waits for
 *  another wake before it gets one of its own. */
export const NOTE_HOLD_MS = 30 * 60_000;

/** The closing lines. They sit at the very end of the wake, after every
 *  body, and `wakeIds` reads them from the end backwards, so nothing a sender
 *  writes in a subject or a body can add an id to either list. */
const FILED_LEAD = 'These messages are filed for you when your turn ends: ';
const FILED_TAIL = '. Do not open or move the inbox files for them.';
const YOURS_LEAD = 'Yours to file: ';
const YOURS_TAIL = '. Move each of those files from your inbox to inbox/.done/ when handled.';
const WAKE_END = 'Open a file only where a path is given. Do not send a reply that only acknowledges. Act autonomously. Ask the colleague who knows directly (god gets a copy); message god only when it changes scope, needs a decision, or needs the person.';

/** The short wake (pointer, below): its head and its closing lines, read back by wakeIds like the long wake's. */
const POINTER_HEAD = '[mail] from ';
const POINTER_IDS_LEAD = ' Files: ';
const POINTER_END = '. Read each, act on it, then move it to inbox/.done/.';
/** In the short wake, when the person wrote any of it. */
const POINTER_PERSON = ' The person wrote one: answer on your screen (they read it in the chat); the app\'s own mail from "human" (a meeting, Full Build) says what it wants: do that.';
/** A STOP with a body this short keeps the long wake: it is short anyway, and read without opening a file. */
export const POINTER_KEEP_STOP_MAX = 300;

/** Under a message from the person. They read the agent's screen in the chat, so the answer goes on the screen
 *  (chat channel: no mail back; the md-send fallback for an engine whose screen the app cannot read is in the
 *  standing prompt, not here). Mail "from": "human" is now the app's own (a meeting, Full Build) and says what it
 *  wants. Mail between agents gets no such line. */
export const PERSON_LINE = 'who: the person, who reads your screen in the chat. Write your answer to them in English (whatever language they wrote in), in full here on your screen. Mail "from": "human" that is the app\'s own (a meeting, Full Build) says what it wants: do that.';

/** A message id is an inbox file name (main/hive.ts SAFE_MESSAGE_ID). */
const SAFE_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

/** The fields of a hive message the wake reads. Structural, so main's
 *  HiveMessage and the renderer's copy of it both fit. */
export interface WakeMessage {
  id: string;
  from?: string;
  act?: string;
  subject?: string;
  body?: string;
  work?: string;
  conversation?: string;
  requires_reply?: boolean;
  created_at?: string;
}

export interface InboxWake {
  text: string;
  /** Printed in full: the app files these when the turn ends. */
  filed: string[];
  /** The agent files these itself: the ones named by path only, and every
   *  one of them for an engine whose turn end the app cannot hear. */
  yours: string[];
}

/** How a wake is written for one engine (providerAutomation.wakeOptionsFor). */
export interface WakeOptions {
  /** The whole wake on one line: the engine is typed raw. */
  oneLine?: boolean;
  /** The agent files its own mail: the engine reports no turn end to the app. */
  selfFile?: boolean;
  /**
   * Type a one-line pointer to the inbox file instead of the mail (9 Dec 2026):
   * `[mail] from <who>: <subject> — read <file> (N more waiting there)`. For an
   * engine that draws a paste slowly (Codex, about 1 ms a character:
   * codexScreen.codexPasteDrawMs). `true` always; a number: only when the long
   * wake would be longer than that many characters. The agent reads each file
   * and moves it to inbox/.done/ itself (every id is "yours").
   */
  pointer?: boolean | number;
}

/** CRLF, a lone CR and the two Unicode line separators, each one line break. */
const LINE_BREAKS = new RegExp(`\\r\\n?|[${String.fromCharCode(0x2028, 0x2029)}]`, 'g');

/**
 * Text that is safe to type into a terminal. A message body is written by
 * another agent, and the terminal reads control characters as keys: an escape
 * starts a key sequence (or ends our own bracketed paste), a tab asks for a
 * completion, a carriage return is the submit key. Every line break becomes a
 * plain line feed, a tab becomes two spaces, and every other control character
 * (C0, DEL, C1) is taken out.
 */
export function typeable(text: unknown): string {
  if (typeof text !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return text.replace(LINE_BREAKS, '\n').replace(/\t/g, '  ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '');
}

function oneLine(text: unknown, max: number): string {
  return typeable(text).replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Where a message's file is, for a body the wake does not print. */
function fileOf(inboxPath: string | null | undefined, id: string): string {
  if (!inboxPath) return `inbox/${id}.json in your agent folder`;
  const sep = inboxPath.includes('\\') && !inboxPath.includes('/') ? '\\' : '/';
  return `${inboxPath}${inboxPath.endsWith(sep) ? '' : sep}${id}.json`;
}

/** The app's own notes about a temp, all of them to god: the harness speaking
 *  for one ("temps": a message handed to a temp) and a temp's done that
 *  god files as a note (HiveManager.setQuietDone). They tell, they ask
 *  nothing, and they would wake god once per temp. A clone that finished tells
 *  its source by inform, so that one wakes. */
function heldNote(msg: { act?: unknown; from?: unknown; subject?: unknown }): boolean {
  if (msg.act !== 'note') return false;
  // 9 Dec 2026: god's "[cc]" copy of mail between two workers on one card or
  // project (main/hive/peerThreads.ts) is held the same way: god steps in only
  // when needed. A copy that needs him is an inform ("[peer <reason>]") and wakes.
  if (typeof msg.subject === 'string' && msg.subject.startsWith('[cc]')) return true;
  return typeof msg.from === 'string' && (msg.from === 'temps' || isTempAgentId(msg.from));
}

/**
 * Does this message wake its receiver now? Every message does, a note too
 * (founder, 26 Oct 2026: a note god sent Andy waited and was never read). The
 * wake is typed only at an idle prompt, so a busy agent reads it when its turn
 * ends, never mid turn. The one exception is heldNote: it waits in the inbox
 * and rides the next wake, and one that has waited NOTE_HOLD_MS with no wake
 * gets a wake of its own. One whose `created_at` cannot be read counts as due,
 * so it is never stranded.
 */
export function wakesReceiver(msg: { act?: unknown; from?: unknown; subject?: unknown; created_at?: unknown }, now = Date.now()): boolean {
  // 9 Dec 2026: a stand-by broadcast or a status-only reply (shared/broadcast.ts
  // isQuietNote) has nothing to act on: it never wakes, it rides the next wake.
  if (isQuietNote(msg)) return false;
  if (!heldNote(msg)) return true;
  const at = typeof msg.created_at === 'string' ? Date.parse(msg.created_at) : NaN;
  return !Number.isFinite(at) || now - at >= NOTE_HOLD_MS;
}

/**
 * Build the wake for these messages, oldest first as given.
 *
 * Each message is printed as id, from, type, work id, subject and body, and
 * one from the person gets PERSON_LINE after its subject. A
 * body over WAKE_BODY_MAX characters, or one that would take the wake past
 * WAKE_TOTAL_MAX in all, is not printed: its line gives the absolute file
 * path, and its id goes in the "yours to file" list.
 *
 * LINE BREAKS. A body keeps its line breaks, each line behind `> ` so no line
 * of a body can read as a line of the wake. That is safe where the text is
 * typed as a bracketed paste (Claude, and every engine given one paste for a
 * text with line breaks). `oneLine` is for an engine typed raw (Antigravity
 * prints the paste markers as text), where a line break could submit half the
 * wake: the whole wake is then one line, and a message whose body has a line
 * break is named by its path instead of being flattened.
 *
 * WHO FILES. The app files what it printed in full, when the agent's turn
 * ends, and it learns of a turn end from the engine's hooks. `selfFile` is for
 * an engine with none (Cursor): the bodies are still printed, and every id
 * goes in the "yours to file" list, with the inbox directory named.
 *
 * `inboxPath` is the agent's absolute inbox directory (public #559).
 */
export function buildInboxWake(
  messages: readonly WakeMessage[],
  inboxPath?: string | null,
  opts: WakeOptions = {}
): InboxWake {
  const long = buildLongWake(messages, inboxPath, opts);
  if (!opts.pointer) return long;
  if (typeof opts.pointer === 'number' && long.text.length <= opts.pointer) return long;
  return buildPointerWake(messages, inboxPath) ?? long;
}

/**
 * The short wake: one line that points at the oldest message's file and
 * counts the rest, then lists every id as the agent's to file. Null (the long
 * wake is typed) when there is no inbox path to point at, an id is not a safe
 * file name, or the mail is a short STOP (POINTER_KEEP_STOP_MAX), which stays
 * as it is today.
 */
export function buildPointerWake(messages: readonly WakeMessage[], inboxPath?: string | null): InboxWake | null {
  if (!inboxPath || !messages.length) return null;
  const ids = messages.map((m) => (typeof m.id === 'string' ? m.id : ''));
  if (!ids.every((id) => SAFE_ID.test(id))) return null;
  if (messages.some((m) => isStopMail(m)) && messages.every((m) => typeable(m.body).trim().length <= POINTER_KEEP_STOP_MAX)) return null;
  const first = messages[0];
  const kind = oneLine(first.act, 32) || 'inform';
  const more = messages.length - 1;
  const text = POINTER_HEAD
    + `${oneLine(first.from, 64) || 'unknown'} (${kind}${first.requires_reply === true ? ', reply expected' : ''}): `
    + `${oneLine(first.subject, 160) || '(no subject)'} — read ${fileOf(inboxPath, ids[0])}`
    + (more ? ` (${more} more waiting there)` : '')
    + '.'
    + (messages.some((m) => isPersonAddress(m.from)) ? POINTER_PERSON : '')
    + `${POINTER_IDS_LEAD}${ids.join(', ')}${POINTER_END}`;
  return { text, filed: [], yours: ids };
}

function buildLongWake(
  messages: readonly WakeMessage[],
  inboxPath?: string | null,
  opts: WakeOptions = {}
): InboxWake {
  const filed: string[] = [];
  const yours: string[] = [];
  const blocks: string[] = [];
  const join = opts.oneLine ? ' | ' : '\n';
  const head = `${NUDGE_HEAD}: ${messages.length}${messages.length ? ', printed below' : ''}.`;
  // What the wake comes to so far: the head and the closing lines now, then
  // each block with its separator and its id in a closing list.
  let used = head.length + FILED_LEAD.length + FILED_TAIL.length + YOURS_LEAD.length + YOURS_TAIL.length + WAKE_END.length
    + (inboxPath ? inboxPath.length : 0) + 24;
  messages.forEach((m, i) => {
    const id = typeof m.id === 'string' ? m.id : '';
    const safe = SAFE_ID.test(id);
    const work = oneLine(workIdOf(m), 128);
    const thread = oneLine(m.conversation, 128);
    const lines = [
      `[${i + 1} of ${messages.length}]`,
      `id: ${safe ? id : oneLine(id, 128) || '(none)'}`,
      `from: ${oneLine(m.from, 128) || 'unknown'}`,
      `type: ${oneLine(m.act, 32) || 'inform'}${m.requires_reply === true ? ' (reply expected)' : ''}`,
      `work: ${work}`,
      // The thread id, where a `work` field took its place above: a reply
      // still needs it to stay in the thread.
      ...(thread && thread !== work ? [`thread: ${thread}`] : []),
      `subject: ${oneLine(m.subject, 300) || '(none)'}`,
      ...(isPersonAddress(m.from) ? [PERSON_LINE] : [])
    ];
    const body = typeable(m.body).trim();
    const printed = opts.oneLine
      ? [`body: ${body || '(empty)'}`]
      : body ? ['body:', ...body.split('\n').map((l) => `> ${l}`.trimEnd())] : ['body: (empty)'];
    const full = [...lines, ...printed].join(join);
    let why = '';
    if (!safe) why = 'its file name is not known';
    else if (body.length > WAKE_BODY_MAX) why = `it is over ${WAKE_BODY_MAX.toLocaleString('en-US')} characters`;
    else if (opts.oneLine && body.includes('\n')) why = 'it has line breaks this terminal cannot take';
    else if (used + full.length + id.length + 6 > WAKE_TOTAL_MAX) why = 'this wake is full';
    const block = !why ? full : [
      ...lines,
      safe
        ? `body: not printed, ${why}. Read ${fileOf(inboxPath, id)}`
        : `body: not printed, ${why}. Find it in ${inboxPath || 'your inbox'} and move it to inbox/.done/ when handled.`
    ].join(join);
    if (safe) (why || opts.selfFile ? yours : filed).push(id);
    blocks.push(block);
    used += block.length + id.length + 6;
  });
  const closing = [
    ...(opts.selfFile && inboxPath && yours.length ? [`Your inbox is ${inboxPath}.`] : []),
    ...(filed.length ? [`${FILED_LEAD}${filed.join(', ')}${FILED_TAIL}`] : []),
    ...(yours.length ? [`${YOURS_LEAD}${yours.join(', ')}${YOURS_TAIL}`] : []),
    WAKE_END
  ].join(' ');
  const text = [head, ...blocks, closing].join(opts.oneLine ? ' || ' : '\n\n');
  return { text, filed, yours };
}

/** The wake text alone (see buildInboxWake). Both wake sites call this. */
export function inboxNudgeText(
  messages: readonly WakeMessage[],
  inboxPath?: string | null,
  opts: WakeOptions = {}
): string {
  return buildInboxWake(messages, inboxPath, opts).text;
}

/**
 * The ids a typed wake named, read back from its closing lines: the ones the
 * app files (printed in full) and the ones the agent files. Read from the text that was TYPED, so the filing can never
 * cover a message the agent was not shown. Both lists are empty for a text
 * that is not a whole wake (a person edited it in the queue, say). The wake
 * may have text in front of it (an engine with no hooks gets its standing
 * goal typed first); it is the end that is read.
 */
export function wakeIds(text: string): { filed: string[]; yours: string[] } {
  // The short wake (buildPointerWake): every id is the agent's to file.
  const short = text.trimEnd();
  if (short.includes(POINTER_HEAD) && short.endsWith(POINTER_END)) {
    const body = short.slice(0, short.length - POINTER_END.length);
    const at = body.lastIndexOf(POINTER_IDS_LEAD);
    if (at < 0) return { filed: [], yours: [] };
    const ids = body.slice(at + POINTER_IDS_LEAD.length).split(', ');
    return ids.every((id) => SAFE_ID.test(id)) ? { filed: [], yours: ids } : { filed: [], yours: [] };
  }
  let rest = text.trimEnd();
  if (!rest.includes(NUDGE_HEAD) || !rest.endsWith(WAKE_END)) return { filed: [], yours: [] };
  rest = rest.slice(0, rest.length - WAKE_END.length).trimEnd();
  const take = (lead: string, tail: string): string[] => {
    if (!rest.endsWith(tail)) return [];
    const at = rest.lastIndexOf(lead);
    if (at < 0) return [];
    const ids = rest.slice(at + lead.length, rest.length - tail.length).split(', ');
    if (!ids.every((id) => SAFE_ID.test(id))) return [];
    rest = rest.slice(0, at).trimEnd();
    return ids;
  };
  const yours = take(YOURS_LEAD, YOURS_TAIL);
  const filed = take(FILED_LEAD, FILED_TAIL);
  return { filed, yours };
}

/**
 * Is this queued text an inbox wake?
 *
 * Matches the fixed head only, since every wake carries different mail: the
 * point is to recognise the COMMAND, not one instance of it. Mirrors
 * `isCompactionCommand`, and the queue's one pending rule leans on it the same way.
 */
export function isInboxNudge(text: string): boolean {
  const t = text.trim();
  return t.startsWith(NUDGE_HEAD) || (t.startsWith(POINTER_HEAD) && t.endsWith(POINTER_END));
}

// ─── Mid-turn mail (main/midTurnMail.ts) ─────────────────────────────────────
// Urgent mail to a BUSY agent rides the next tool hook's additionalContext (the
// operator steer path) instead of waiting for the turn to end and a wake to be
// typed. The text is written here, beside the wake it stands in for.

/** The longest body a mid-turn note carries; past it the note names the file. */
export const MIDTURN_BODY_MAX = 2_000;

/** The fixed head of every mid-turn note: never a wake (isInboxNudge stays false). */
const MIDTURN_HEAD = '[hive mail, delivered mid-turn: read it now]';

/** A STOP in capitals, or a subject that opens with "stop" in any case. */
export function isStopMail(msg: { subject?: unknown; body?: unknown }): boolean {
  const subject = typeof msg.subject === 'string' ? msg.subject : '';
  const body = typeof msg.body === 'string' ? msg.body : '';
  return /\bSTOP\b/.test(subject) || /\bSTOP\b/.test(body.slice(0, 500)) || /^\s*stop\b/i.test(subject);
}

/** Who may cut into a busy agent's turn, and when (the turn itself is the caller's). */
export interface MidTurnFacts {
  /** The recipient. */
  to: string;
  /** The manager's id. */
  godId: string;
  /** The recipient asked the message this one answers (request, query, or reply expected). */
  answersOwnQuestion?: boolean;
}

/**
 * Why this message may cut into its receiver's turn, or null when it waits for the turn end as before. Urgent:
 * anything with STOP; mail from the manager, the person or the system; a request or a query; a reply to the
 * receiver's own open question. Never the manager's own mail to himself, a message to its own sender, a note
 * (it asks nothing) unless it says STOP, nor god's "[cc]" copies of peer threads.
 */
export function midTurnUrgency(
  msg: { from?: unknown; act?: unknown; subject?: unknown; body?: unknown },
  facts: MidTurnFacts
): 'stop' | 'sender' | 'ask' | 'answer' | null {
  const from = typeof msg.from === 'string' ? msg.from : '';
  if (!from || from === facts.to) return null;
  if (from === facts.godId && facts.to === facts.godId) return null;
  if (typeof msg.subject === 'string' && msg.subject.startsWith('[cc]')) return null;
  if (isStopMail(msg)) return 'stop';
  if (msg.act === 'note') return null;
  if (from === facts.godId || from === 'god' || isPersonAddress(from) || from === 'system') return 'sender';
  if (msg.act === 'request' || msg.act === 'query') return 'ask';
  if (facts.answersOwnQuestion) return 'answer';
  return null;
}

/**
 * The note a busy agent is handed mid-turn: id, sender, type, work id, subject and the body (at most
 * MIDTURN_BODY_MAX characters; a longer one is cut and its file named, and is the agent's to file). `cut` says
 * which, so the caller files only what was shown in full.
 */
export function midTurnMailText(msg: WakeMessage, inboxPath?: string | null): { text: string; cut: boolean } {
  const id = typeof msg.id === 'string' && SAFE_ID.test(msg.id) ? msg.id : '';
  const work = oneLine(workIdOf(msg), 128);
  const thread = oneLine(msg.conversation, 128);
  const body = typeable(msg.body).trim();
  const cut = body.length > MIDTURN_BODY_MAX || !id;
  const shown = body.length > MIDTURN_BODY_MAX ? `${body.slice(0, MIDTURN_BODY_MAX)}…` : body;
  const lines = [
    MIDTURN_HEAD,
    `id: ${id || '(none)'}`,
    `from: ${oneLine(msg.from, 128) || 'unknown'}`,
    `type: ${oneLine(msg.act, 32) || 'inform'}${msg.requires_reply === true ? ' (reply expected)' : ''}`,
    `work: ${work}`,
    ...(thread && thread !== work ? [`thread: ${thread}`] : []),
    `subject: ${oneLine(msg.subject, 300) || '(none)'}`,
    ...(isPersonAddress(msg.from) ? [PERSON_LINE] : []),
    ...(shown ? ['body:', ...shown.split('\n').map((l) => `> ${l}`.trimEnd())] : ['body: (empty)']),
    cut
      ? (id ? `The body was cut short: read ${fileOf(inboxPath, id)} in full, and move it to inbox/.done/ when handled.` : 'Find it in your inbox and move it to inbox/.done/ when handled.')
      : 'It is filed for you when your turn ends: do not open or move its inbox file.',
    'Reply via your outbox as usual (in_reply_to this id) if it needs an answer. If it changes your work, finish the step you are on safely, then act on it.'
  ];
  return { text: lines.join('\n'), cut };
}
