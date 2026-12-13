/**
 * Direct peer threads (9 Dec 2026; widened the same day).
 *
 * Every exchange used to go through the manager: worker → god → worker, each
 * hop a whole manager turn (19 to 105 s). Two workers who share a CARD (both
 * among its assignee, coder and reviewer, with the card's key or alias in
 * `work`) or a PROJECT (both in one active project's members, projects.json)
 * now mail each other directly: questions, handoffs, review findings, fixes.
 * The router copies each such message to god as a non-waking note whose
 * subject starts "[cc]" (shared/hiveNudge.ts heldNote).
 *
 * God is woken (a copy that is not held, subject "[peer <reason>]") only when
 * the mail needs him (peerEscalation): it asks for the person, records a
 * decision, reports a blocker, or reports the work done. The peer still gets it.
 *
 * A pair that keeps going past PEER_ROUND_CAP messages on one thread is stuck:
 * from then on their mail on it goes to god instead, with a `peer-round-cap`
 * log line. God mailing either of them starts that agent's counts again. The
 * count lives in memory: a restart starts it again too.
 */
import { resolveTask } from '../../shared/ticketKeys';
import { cleanWorkId } from '../../shared/workId';
import type { HiveMessage } from './types';

/** Messages one pair may exchange on one thread before god takes over. */
export const PEER_ROUND_CAP = 6;

/** The subject prefix of god's copy of peer mail. A note with it never wakes (hiveNudge heldNote). */
export const CC_PREFIX = '[cc]';

/** Why god's copy of peer mail wakes him. */
export type PeerEscalation = 'person' | 'decision' | 'blocker' | 'done';

export interface PeerThread {
  /** The thread: the card's key, or the shared project's id. */
  card: string;
  via: 'card' | 'project';
  /** The pair as this message has it: sender, then recipient. */
  pair: [string, string];
  /** This message's place in the pair's count on the thread, from 1. */
  round: number;
  /** Past the cap: route to god, not to the peer. */
  capped: boolean;
}

type Card = { id?: unknown; alias?: unknown; assignee?: unknown; coder?: unknown; reviewer?: unknown };
type ProjectRow = { id?: unknown; members?: unknown; archived?: unknown };

const id = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const rows = <T>(list: readonly unknown[]): T[] => list.filter((c): c is T => !!c && typeof c === 'object' && !Array.isArray(c));

/** The agents a card names: its assignee, coder and reviewer. */
function cardPeople(card: Card): Set<string> {
  return new Set([id(card.assignee), id(card.coder), id(card.reviewer)].filter(Boolean));
}

/** The card `work` names, when it names a coder and a different reviewer. */
export function peerCard(cards: readonly unknown[], work: unknown): { card: string; coder: string; reviewer: string } | null {
  const ref = cleanWorkId(work);
  if (!ref) return null;
  const hit = resolveTask(rows<Card>(cards), ref);
  if (!hit) return null;
  const coder = id(hit.coder);
  const reviewer = id(hit.reviewer);
  if (!coder || !reviewer || coder === reviewer) return null;
  return { card: id(hit.id) || ref, coder, reviewer };
}

/**
 * The thread two workers share, or null: the card `work` names when both are on
 * it, else the first active project both are members of (the one `work` names
 * first, when it names one of theirs).
 */
export function sharedThread(cards: readonly unknown[], projects: readonly unknown[], work: unknown, a: string, b: string): { card: string; via: 'card' | 'project' } | null {
  if (!a || !b || a === b) return null;
  const ref = cleanWorkId(work);
  if (ref) {
    const hit = resolveTask(rows<Card>(cards), ref);
    if (hit) {
      const people = cardPeople(hit);
      if (people.has(a) && people.has(b)) return { card: id(hit.id) || ref, via: 'card' };
    }
  }
  const shared = rows<ProjectRow>(projects).filter((p) => {
    if (p.archived === true || !id(p.id) || !Array.isArray(p.members)) return false;
    const m = p.members.map(id);
    return m.includes(a) && m.includes(b);
  });
  if (!shared.length) return null;
  const named = ref ? shared.find((p) => id(p.id) === ref) : undefined;
  return { card: id((named ?? shared[0]).id), via: 'project' };
}

/** A blocker named in the subject: "blocked", "blocker", "blocking", "[blocked]". */
const BLOCKER = /\bblock(?:ed|er|ing)\b/i;

/**
 * Does this peer mail need god now? Only for the person (needs_human), a
 * decision it records, a blocker its subject names, or work reported done.
 * Everything else between the pair is theirs to settle.
 */
export function peerEscalation(msg: Pick<HiveMessage, 'act' | 'subject'> & Partial<Pick<HiveMessage, 'needs_human' | 'decision'>>): PeerEscalation | null {
  if (msg.needs_human === true) return 'person';
  if (typeof msg.decision === 'string' && msg.decision.trim()) return 'decision';
  if (typeof msg.subject === 'string' && BLOCKER.test(msg.subject)) return 'blocker';
  if (msg.act === 'done') return 'done';
  return null;
}

/** Per manager: messages counted per thread and pair. */
const rounds = new WeakMap<object, Map<string, number>>();

const keyOf = (card: string, a: string, b: string): string => {
  const [x, y] = a < b ? [a, b] : [b, a];
  return `${card}\u0000${x}\u0000${y}`;
};

export interface PeerContext {
  cards: readonly unknown[];
  projects: readonly unknown[];
  /** A worker of this floor: on the roster, not office staff (god, the prep assistant, the secretary), not a temp. */
  isWorker: (agentId: string) => boolean;
}

/**
 * Classify one message for the router and count it. Null when it is not mail
 * between two workers who share a card or a project. God's own mail to a
 * worker resets every count that worker is in and is otherwise left alone.
 */
export function peerThread(owner: object, ctx: PeerContext, msg: Pick<HiveMessage, 'from' | 'to' | 'work'>, godId: string): PeerThread | null {
  let seen = rounds.get(owner);
  if (!seen) { seen = new Map(); rounds.set(owner, seen); }
  if (msg.from === godId) {
    for (const key of [...seen.keys()]) {
      const [, x, y] = key.split('\u0000');
      if (x === msg.to || y === msg.to) seen.delete(key);
    }
    return null;
  }
  if (msg.from === msg.to || !ctx.isWorker(msg.from) || !ctx.isWorker(msg.to)) return null;
  const thread = sharedThread(ctx.cards, ctx.projects, msg.work, msg.from, msg.to);
  if (!thread) return null;
  const key = keyOf(thread.card, msg.from, msg.to);
  const round = (seen.get(key) ?? 0) + 1;
  seen.set(key, round);
  return { ...thread, pair: [msg.from, msg.to], round, capped: round > PEER_ROUND_CAP };
}
