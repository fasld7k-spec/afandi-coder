/**
 * Broadcast fan-out target selection.
 *
 * Kept as a pure function (and out of `hive.ts`) so the rule is testable on its
 * own, the way `queueDelivery` / `codexRemote` are.
 */

import { isLive } from './agentLive';

/** The subset of a registry agent that fan-out actually looks at. */
export interface BroadcastCandidate {
  /** Michael's prep assistant — send-only, drains no inbox. */
  isAssistant?: boolean;
  /** The office secretary: it takes mail from the manager and the owner only, never a broadcast. */
  isSecretary?: boolean;
  /** PTY tab closed; the record is retained but the agent is not live. */
  archived?: boolean;
  /** No terminal and nobody chose that (0.5.8, agentLive.ts): not live either. */
  stopped?: boolean;
  /** The operator has this agent 1:1 and god has been told to leave it alone —
   *  mail landing in its inbox is the dispatch the hold exists to stop. */
  onHold?: boolean;
}

/**
 * The agents a `to: 'broadcast'` message fans out to.
 *
 * Excluded: the sender itself, the send-only prep assistant (direct mail to it
 * would rot unread), the office secretary (it takes requests from the manager
 * and the owner only, secretary plan 2026-12-11), archived agents (no live PTY), and held agents (the
 * operator's "1:1 with the human" claim — routing around them is exactly what
 * setAgentHold patches fleet.json early to achieve).
 *
 * NOT excluded: providers without a hook/proxy bridge. Fan-out used to gate on
 * `canReceiveInbox`, which meant an agent on a hookless provider — `custom`,
 * i.e. any CLI the presets don't know — silently never heard a broadcast, even
 * though a DIRECT message to that same agent was delivered fine. That asymmetry
 * was the bug: `deliver` already routes a hookless target through
 * `emitTerminalHandoff` (a terminal work order) and only bounces to the god when
 * the renderer is unavailable. Fan-out now selects the same agents direct mail
 * can reach, and that existing per-target path decides HOW each one is served.
 *
 * The trade-off this accepts: with the renderer down, a broadcast to N hookless
 * agents produces N bounces to the god instead of silence. That is the same
 * behaviour N direct messages already produce, and it is the loud failure —
 * nothing is dropped without the god being told.
 */
export function selectBroadcastTargets(
  agents: Record<string, BroadcastCandidate | undefined>,
  fromId: string
): string[] {
  return Object.keys(agents).filter((id) => {
    const agent = agents[id];
    if (!agent) return false;
    if (id === fromId) return false;
    if (agent.isAssistant || agent.isSecretary) return false;
    if (!isLive(agent)) return false;
    if (agent.onHold) return false;
    return true;
  });
}

// ─── quiet mail (9 Dec 2026) ─────────────────────────────────────────────────
// Measured: one "stand by" broadcast woke 12 agents (24 turns for nothing), and
// replies to the manager that only said "status: idle" or "ack" woke him too.
// Both are now filed as notes that never wake on their own; they ride the
// receiver's next wake. Deliberately narrow: any word outside the small sets
// below, a question, an ask for a reply or the human, and the mail wakes as before.

/** Subject prefix of a stand-by broadcast filed quietly. */
export const STANDBY_PREFIX = '[standby]';
/** Subject prefix of a status-only reply to the manager filed quietly. */
export const STATUS_PREFIX = '[status]';

/** Does this note carry one of the quiet prefixes (never wakes on its own)? */
export function isQuietNote(msg: { act?: unknown; subject?: unknown }): boolean {
  if (msg.act !== 'note' || typeof msg.subject !== 'string') return false;
  return msg.subject.startsWith(STANDBY_PREFIX) || msg.subject.startsWith(STATUS_PREFIX);
}

/** Lower case words of subject + body, punctuation dropped. Null when long or a question. */
function quietWords(msg: { subject?: unknown; body?: unknown }, max: number): string[] | null {
  const text = `${typeof msg.subject === 'string' ? msg.subject : ''} ${typeof msg.body === 'string' ? msg.body : ''}`.trim();
  if (!text || text.length > max || text.includes('?')) return null;
  return text.toLowerCase().replace(/[^a-z0-9'\s]+/g, ' ').split(/\s+/).filter(Boolean);
}

/** Mail that asks something of its receiver never goes quiet. */
function asksSomething(msg: { act?: unknown; requires_reply?: unknown; needs_human?: unknown; options?: unknown }): boolean {
  return msg.requires_reply === true || msg.needs_human === true || Array.isArray(msg.options)
    || msg.act === 'request' || msg.act === 'query' || msg.act === 'propose';
}

const STANDBY_CORE = new Set(['standby', 'stand', 'hold', 'wait']);
const STANDBY_WORDS = new Set([
  ...STANDBY_CORE, 'by', 'on', 'off', 'position', 'tight', 'stay', 'idle', 'please', 'all', 'everyone', 'team',
  'agents', 'for', 'now', 'further', 'instructions', 'orders', 'notice', 'next', 'steps', 'until', 'my', 'the',
  'new', 'work', 'tasks', 'assignments', 'and', 'broadcast', 'floor', 'pls', 'thanks'
]);

/** A broadcast whose whole text is "stand by" / "hold" / "wait (for
 *  instructions)": nothing for anyone to do, so it is filed, not a wake. "Stop",
 *  "pause" and "stand down" are left out on purpose: they ask for an action. */
export function isStandByBroadcast(msg: { to?: unknown; act?: unknown; subject?: unknown; body?: unknown; requires_reply?: unknown; needs_human?: unknown; options?: unknown }): boolean {
  if (msg.to !== 'broadcast' || asksSomething(msg)) return false;
  const words = quietWords(msg, 200);
  if (!words || !words.length) return false;
  return words.some((w) => STANDBY_CORE.has(w)) && words.every((w) => STANDBY_WORDS.has(w));
}

const STATUS_CORE = new Set(['ack', 'acked', 'acknowledged', 'noted', 'roger', 'received', 'understood', 'idle', 'standby', 'standing', 'copy', 'ok', 'okay']);
const STATUS_WORDS = new Set([
  ...STATUS_CORE, 'status', 'by', 'stand', 'i', 'am', "i'm", 'im', 'still', 'now', 'currently', 'and', 'all', 'for', 'next',
  'task', 'instructions', 'orders', 'work', 'the', 'your', 'message', 'thanks', 'thank', 'you', 'got', 'it', 'on',
  'waiting', 'will', 'do', 'nothing', 'to', 'report', 'no', 'updates', 'update', 'here', 're'
]);

/** A reply to the manager that only reports a state or acknowledges ("status:
 *  idle", "ack", "noted, standing by"). It is filed as a note for the manager's
 *  next wake. A done, a ready, any work content or any ask keeps waking. */
export function isStatusOnlyReply(msg: { act?: unknown; subject?: unknown; body?: unknown; requires_reply?: unknown; needs_human?: unknown; options?: unknown; in_reply_to?: unknown }): boolean {
  if (asksSomething(msg)) return false;
  // An answer to a message (in_reply_to set) still wakes: the manager may be waiting on it. Only unsolicited chatter is quiet.
  if (typeof msg.in_reply_to === 'string' && msg.in_reply_to.trim()) return false;
  if (msg.act !== 'inform' && msg.act !== 'note') return false;
  const words = quietWords(msg, 120);
  if (!words || !words.length) return false;
  return words.some((w) => STATUS_CORE.has(w)) && words.every((w) => STATUS_WORDS.has(w));
}

/**
 * The agents a broadcast skipped ONLY because the operator holds them. Held
 * agents are left out rather than queued: queued mail would reach them mid 1:1
 * through the Stop hook drain. So nothing is dropped in silence, the router
 * writes one log.jsonl line per such broadcast (kind 'broadcast-skip-held',
 * the message id and these ids, never the text).
 */
export function heldBroadcastSkips(
  agents: Record<string, BroadcastCandidate | undefined>,
  fromId: string
): string[] {
  return Object.keys(agents).filter((id) => {
    const agent = agents[id];
    return !!agent && id !== fromId && !agent.isAssistant && !agent.isSecretary && isLive(agent) && !!agent.onHold;
  });
}
