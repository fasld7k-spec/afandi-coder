/**
 * PersonSteer: a person's message to a BUSY agent reaches it at its next tool call, not after its turn.
 *
 * The chat queue (renderer) asks `offer` for each person message to an agent whose status shows it working. When the
 * agent's hooks show a turn open (WorkerWakeWatchdog.openTurn) and its engine reads a tool hook's additionalContext,
 * the message is queued as a steer (ControlRegistry.steer, the path MidTurnMail rides) and the queue holds its row:
 *  - The hook reply that carried it was written (HookServer steer landed): settled `landed`. The chat recorder marks it
 *    part of the open turn, and the queue drops the row as delivered.
 *  - The turn ended (or a new prompt or session came) before any tool hook took it: the steer is withdrawn and settled
 *    `withdrawn`, and the queue types it as a prompt as before. So it is never typed twice and never lost.
 *  - Taken by a hook whose reply never came back (a closed socket returns it to the control registry, which the next
 *    boundary withdraws): after INFLIGHT_MS it is settled `withdrawn` all the same, by the next hook or by a timer
 *    sweep (SWEEP_MS) when the agent has gone quiet. Better typed than lost.
 *  - The person edits or crosses out a held row (unsteer): taken back if no hook has it yet (the queue then edits or
 *    drops the row; nothing is settled), refused once a hook took it (the row stays held and lands).
 *  - The terminal went (forget): every held send is withdrawn and goes back to the queue.
 *  - A send that landed and is offered again (a window that reloaded before it heard `landed`) is answered 'steered'
 *    and settled `landed` again, so that window drops the row instead of typing it twice. Landed ids are kept per
 *    agent for LANDED_KEEP_MS, at most LANDED_KEEP_MAX of them.
 * At most PERSON_STEER_MAX_PER_TURN per agent per turn; the rest wait for the turn's end. Every step logs kind
 * 'person-steer'.
 *
 * No electron import: unit-testable.
 */
import { hasTranscript } from '../shared/history';

/** A person's messages handed to one agent mid-turn, per turn. */
export const PERSON_STEER_MAX_PER_TURN = 3;
/** A steer taken by a hook whose reply never landed is given back to the queue after this. */
const INFLIGHT_MS = 15 * 60_000;
/** How often held sends are checked against INFLIGHT_MS without a hook event. */
const SWEEP_MS = 60_000;
/** ControlRegistry.steer cuts a steer at this length (a hook's additionalContext cap): a longer one could never be
 *  matched when it lands, so it waits for the turn's end instead. */
const STEER_MAX_CHARS = 10_000;
/** How long a landed send's id is remembered, so a reloaded window offering it again is told it landed. */
const LANDED_KEEP_MS = 15 * 60_000;
/** At most this many landed ids per agent are remembered (the oldest go first). */
const LANDED_KEEP_MAX = 200;

/** Engines whose tool hook passes additionalContext to the model (as midTurnMail.ts STEERABLE). */
const STEERABLE = new Set(['claude', 'codex', 'gemini', 'grok']);

/** Hook events that end or replace a turn: a steer no tool hook took by then is taken back (as MidTurnMail). */
const BOUNDARY = new Set(['Stop', 'StopFailure', 'UserPromptSubmit', 'SessionStart', 'PostInvocation', 'PreInvocation']);

/**
 * What the agent reads: the owner's words under one fixed line, so it answers them before going on. An engine whose
 * screen the app cannot read (no transcript: Gemini, Grok) is told to send the answer by mail as well, as its
 * standing prompt says (agentPrompt.ts ANSWERING THE PERSON).
 */
export function personSteerText(text: string, provider?: string): string {
  const answer = hasTranscript(provider)
    ? 'answer it on your screen first'
    : 'answer it on your screen first and send the answer with md-send --to human --act inform';
  return `[The owner wrote to you in the chat, mid-turn. Read it, ${answer}, then go on.]\n${text}`;
}

export type PersonSteerOutcome = 'landed' | 'withdrawn';

export interface PersonSteerDeps {
  steer(id: string, text: string): void;
  withdrawSteer(id: string, text: string): boolean;
  /** The agent's hooks show a turn in progress. */
  busy(id: string): boolean;
  /** The agent's engine, as the registry has it (undefined reads as Claude). */
  provider(id: string): string | undefined;
  /** Already stopped by the operator: nothing is cut into it. */
  halted(id: string): boolean;
  /** A held send is done: `landed` (it is the agent's now) or `withdrawn` (the queue types it). Once per send, but for
   *  `again`: a landed send offered again (a reloaded window), whose window is only to be told it landed. */
  settled(agentId: string, sendId: string, outcome: PersonSteerOutcome, groupId?: string, again?: boolean): void;
  log(e: Record<string, unknown>): void;
  now?: () => number;
  /** Runs `fn` every `ms` (tests drive it by hand). Default: an unref'd setInterval. */
  every?: (fn: () => void, ms: number) => void;
}

interface Held { sendId: string; text: string; groupId?: string; at: number }
interface Landed { groupId?: string; at: number }

export class PersonSteer {
  /** agentId → sends steered (queued, or taken and not yet landed). */
  private out = new Map<string, Held[]>();
  /** agentId → sends handed to it this turn. */
  private count = new Map<string, number>();
  /** agentId → sendId → when it landed (oldest first), for a reloaded window that offers it again. */
  private landed = new Map<string, Map<string, Landed>>();
  private now: () => number;

  constructor(private deps: PersonSteerDeps) {
    this.now = deps.now ?? Date.now;
    const sweep = () => { try { this.sweep(); } catch { /* the next sweep or hook tries again */ } };
    if (deps.every) deps.every(sweep, SWEEP_MS);
    else setInterval(sweep, SWEEP_MS).unref?.();
  }

  /** A person's queued message to `agentId`. 'steered': main holds it, the queue must not type it until settled. */
  offer(agentId: string, sendId: string, text: string, groupId?: string): 'steered' | 'not-now' {
    if (!agentId || !sendId) return 'not-now';
    // Already landed (a window reloaded before it heard so): told again, never steered or typed a second time.
    if (this.relanded(agentId, sendId)) return 'steered';
    const list = this.out.get(agentId) ?? [];
    // The same send again (a window that reloaded asks afresh): still held, one steer.
    if (list.some((h) => h.sendId === sendId)) return 'steered';
    const words = text.trim();
    if (!words) return 'not-now';
    const provider = this.deps.provider(agentId) ?? 'claude';
    if (!STEERABLE.has(provider) || this.deps.halted(agentId) || !this.deps.busy(agentId)) return 'not-now';
    const steer = personSteerText(words, provider);
    if (steer.length > STEER_MAX_CHARS) return 'not-now';
    const base = { kind: 'person-steer', agentId, sendId, ...(groupId ? { groupId } : {}) };
    const n = this.count.get(agentId) ?? 0;
    if (n >= PERSON_STEER_MAX_PER_TURN) {
      this.deps.log({ ...base, outcome: 'capped' });
      return 'not-now';
    }
    this.deps.steer(agentId, steer);
    list.push({ sendId, text: steer, ...(groupId ? { groupId } : {}), at: this.now() });
    this.out.set(agentId, list);
    this.count.set(agentId, n + 1);
    this.deps.log({ ...base, outcome: 'queued', chars: steer.length });
    return 'steered';
  }

  /** A steer's hook reply was written to the CLI (HookServer). True when it carried one of ours. */
  noteLanded(agentId: string, text: string): boolean {
    const list = this.out.get(agentId);
    const t = text.trim();
    const at = list ? list.findIndex((h) => h.text === t) : -1;
    if (!list || at < 0) return false;
    const [held] = list.splice(at, 1);
    if (!list.length) this.out.delete(agentId);
    this.settle(agentId, held, 'landed');
    return true;
  }

  /**
   * The person edits or crosses out a held row. True: the queue may go on (taken back before any hook had it, or not
   * held here at all); nothing is settled, the row is the queue's again. False: a hook already took it, so it lands
   * (or it landed lately: settled `landed` again, so the window drops the row).
   */
  unsteer(agentId: string, sendId: string): boolean {
    // Already landed: the row is the agent's, not the queue's; the window is told so again and drops it.
    if (this.relanded(agentId, sendId)) return false;
    const list = this.out.get(agentId);
    const at = list ? list.findIndex((h) => h.sendId === sendId) : -1;
    if (!list || at < 0) return true;
    const held = list[at];
    if (!this.deps.withdrawSteer(agentId, held.text)) {
      this.deps.log({ kind: 'person-steer', agentId, sendId, outcome: 'unsteer-refused' });
      return false;
    }
    list.splice(at, 1);
    if (!list.length) this.out.delete(agentId);
    this.deps.log({ kind: 'person-steer', agentId, sendId, outcome: 'unsteered', ms: this.now() - held.at });
    return true;
  }

  /** Held sends past INFLIGHT_MS go back to the queue, hook or no hook (the agent may have gone quiet). */
  sweep(): void {
    for (const agentId of [...this.out.keys()]) this.expire(agentId, 'sweep');
  }

  /** Every hook event. A turn boundary takes back what no tool hook carried, so the queue types it instead. */
  noteHook(agentId: string | undefined, event: string | undefined): void {
    if (!agentId || !event) return;
    const boundary = BOUNDARY.has(event);
    if (boundary) this.count.delete(agentId);
    const list = this.out.get(agentId);
    if (!list?.length) return;
    if (boundary) {
      const kept = list.filter((held) => {
        if (!this.deps.withdrawSteer(agentId, held.text)) return true;
        this.settle(agentId, held, 'withdrawn', event);
        return false;
      });
      if (kept.length) this.out.set(agentId, kept); else this.out.delete(agentId);
    }
    // Taken by a hook whose reply is still being written: left to land, until it plainly never will.
    this.expire(agentId, event);
  }

  private expire(agentId: string, event: string): void {
    const list = this.out.get(agentId);
    if (!list?.length) return;
    const now = this.now();
    const kept = list.filter((held) => {
      if (now - held.at < INFLIGHT_MS) return true;
      this.deps.withdrawSteer(agentId, held.text);
      this.settle(agentId, held, 'withdrawn', event);
      return false;
    });
    if (kept.length) this.out.set(agentId, kept); else this.out.delete(agentId);
  }

  /** The agent's terminal went: every held send goes back to the queue. */
  forget(agentId: string): void {
    const list = this.out.get(agentId) ?? [];
    this.out.delete(agentId);
    this.count.delete(agentId);
    for (const held of list) {
      this.deps.withdrawSteer(agentId, held.text);
      this.settle(agentId, held, 'withdrawn', 'forget');
    }
  }

  /** True when `sendId` landed lately: it is settled `landed` again (`again`), for the window only. */
  private relanded(agentId: string, sendId: string): boolean {
    const seen = this.landed.get(agentId);
    if (!seen) return false;
    this.pruneLanded(agentId, seen);
    const hit = seen.get(sendId);
    if (!hit) return false;
    try { this.deps.settled(agentId, sendId, 'landed', hit.groupId, true); } catch { /* an observer never affects the steer */ }
    this.deps.log({ kind: 'person-steer', agentId, sendId, outcome: 'landed-again' });
    return true;
  }

  private pruneLanded(agentId: string, seen: Map<string, Landed>): void {
    const now = this.now();
    for (const [id, l] of seen) {
      // Oldest first: the first one still young enough (and within the cap) ends the pruning.
      if (now - l.at < LANDED_KEEP_MS && seen.size <= LANDED_KEEP_MAX) break;
      seen.delete(id);
    }
    if (!seen.size) this.landed.delete(agentId);
  }

  private settle(agentId: string, held: Held, outcome: PersonSteerOutcome, event?: string): void {
    if (outcome === 'landed') {
      const seen = this.landed.get(agentId) ?? new Map<string, Landed>();
      seen.delete(held.sendId);
      seen.set(held.sendId, { ...(held.groupId ? { groupId: held.groupId } : {}), at: this.now() });
      this.landed.set(agentId, seen);
      this.pruneLanded(agentId, seen);
    }
    try { this.deps.settled(agentId, held.sendId, outcome, held.groupId); } catch { /* an observer never affects the steer */ }
    this.deps.log({
      kind: 'person-steer', agentId, sendId: held.sendId, outcome, ms: this.now() - held.at, ...(event ? { event } : {})
    });
  }
}
