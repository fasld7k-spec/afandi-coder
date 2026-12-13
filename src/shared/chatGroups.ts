/**
 * General chat groups, the pure part: a group the owner makes of chosen agents and writes to all at once.
 *
 * - Main keeps the groups (main/chatGroupStore.ts); the renderer sends: per live member it builds that member's
 *   prompt with `groupPrompt` and queues it through the normal person path, tagged with the group.
 * - Nothing is forwarded on its own: each next group message carries, per member, the OTHER members' replies to the
 *   previous group message (`digest`), each cut to DIGEST_EACH characters, at most DIGEST_TOTAL together, the
 *   oldest dropped first. A member's own reply is never sent back to him.
 * - A member's reply is a finish/reply/mail entry in his own chat log that the recorder tagged with the group
 *   (`groupReplies` reads them back).
 * Pure: no electron, no renderer code.
 */
import { GROUP_ID_RE, type ChatEntry } from './chatLog';

export interface ChatGroup {
  id: string;
  name: string;
  /** Agent ids. In list results only members live in the registry; the stored list keeps the rest. */
  members: string[];
  createdAt: number;
  /** The last change: made, renamed, a member in or out, a message sent. */
  updatedAt: number;
  /** When the owner last read the group, if ever. */
  readAt?: number;
}

/** One of the owner's group messages: his text once, and per member the id of the queued send that carried it. */
export interface GroupSend { id: string; at: number; text: string; sends: Record<string, string> }

export const GROUP_NAME_MAX = 60, DIGEST_EACH = 600, DIGEST_TOTAL = 2400;

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** `GR-` and four of 0-9 A-Z (GROUP_ID_RE), from `rand` (Math.random's range; anything else is clamped). */
export function newGroupId(rand: () => number): string {
  let out = 'GR-';
  for (let i = 0; i < 4; i++) {
    const r = rand();
    const n = Number.isFinite(r) ? Math.floor(r * ID_CHARS.length) : 0;
    out += ID_CHARS[Math.min(ID_CHARS.length - 1, Math.max(0, n))];
  }
  return GROUP_ID_RE.test(out) ? out : 'GR-0000';
}

/** Why a group cannot be made as asked (an i18n key), or null: a name of 1..GROUP_NAME_MAX characters (trimmed)
 *  and at least two different members. */
export function validGroup(name: string, members: string[]): string | null {
  const n = name.trim();
  if (!n || n.length > GROUP_NAME_MAX) return 'chat.group.err.name';
  if (new Set(members).size < 2) return 'chat.group.err.members';
  return null;
}

/** One line: runs of white space (a newline in a name) become one space. */
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** `s` cut to `max` characters, «…» included, when longer. */
function cut(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/**
 * The prompt a member gets for a group message:
 *
 *   [Group "<name>" · from the owner · also sent to: A, B]           (+ " · answer with md-send --to human")
 *   What the others replied to my last group message:                 (only when `digest` is not empty)
 *   - A: <reply, cut to DIGEST_EACH>   /   - B: (no reply yet)
 *   <blank line>
 *   <text>
 *
 * `others`: the other members' names; `digest`: their replies to the previous group message, oldest first (null:
 * no reply yet). The lines together are at most DIGEST_TOTAL characters: the oldest replies are dropped first.
 * `to` (the member himself) is never listed, even if the caller slips him into `others` or `digest`.
 * `mailFallback`: his engine's screen cannot be read, so he is told to answer by mail.
 */
export function groupPrompt(o: {
  name: string; to: string; others: string[]; digest: Array<{ name: string; reply: string | null }>; text: string;
  mailFallback: boolean;
}): string {
  const others = o.others.filter((n) => n !== o.to);
  const parts = [`Group "${oneLine(o.name)}"`, 'from the owner'];
  if (others.length) parts.push(`also sent to: ${others.join(', ')}`);
  if (o.mailFallback) parts.push('answer with md-send --to human');
  const header = `[${parts.join(' · ')}]`;

  const rows = o.digest
    .filter((d) => d.name !== o.to)
    .map((d) => ({ replied: d.reply !== null, line: `- ${d.name}: ${d.reply === null ? '(no reply yet)' : cut(d.reply, DIGEST_EACH)}` }));
  const size = (): number => rows.reduce((n, r) => n + r.line.length, 0) + Math.max(0, rows.length - 1);
  while (rows.length && size() > DIGEST_TOTAL) {
    // The oldest reply goes first; a short «(no reply yet)» line only when no reply is left.
    const oldest = rows.findIndex((r) => r.replied);
    rows.splice(oldest === -1 ? 0 : oldest, 1);
  }
  if (!rows.length) return `${header}\n${o.text}`;
  return [header, 'What the others replied to my last group message:', ...rows.map((r) => r.line), '', o.text].join('\n');
}

/** The members' replies to a group: their finish, reply and mail entries tagged with `groupId`, oldest first. */
export function groupReplies(groupId: string, logs: Record<string, ChatEntry[]>): Array<{ agentId: string; entry: ChatEntry }> {
  const out: Array<{ agentId: string; entry: ChatEntry }> = [];
  for (const [agentId, entries] of Object.entries(logs)) {
    for (const entry of entries) {
      if ((entry.kind === 'finish' || entry.kind === 'reply' || entry.kind === 'mail') && entry.groupId === groupId) {
        out.push({ agentId, entry });
      }
    }
  }
  // Array.prototype.sort is stable: equal times keep the order they were read in.
  return out.sort((a, b) => a.entry.at - b.entry.at);
}
