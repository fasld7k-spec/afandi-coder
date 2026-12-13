/**
 * MidTurnMail: urgent mail reaches a BUSY agent during its turn, not after it.
 *
 * Measured before this (9 Dec 2026): mail to a busy agent waited for the turn to end and a wake to be typed (Codex
 * median 149 s, max 736 s), and the owner's STOP reached an agent 54 s late. The operator steer path already puts
 * text into a running agent's context on its next tool hook (ControlRegistry.steer → HookServer additionalContext),
 * so urgent mail rides it:
 *  - deliver() (router.ts) calls `consider` after the inbox file is written. Mail that is urgent
 *    (shared/hiveNudge.ts midTurnUrgency), to an agent whose hooks show a turn open and whose engine reads a tool
 *    hook's additionalContext, is queued as a steer. A STOP from the manager, the person or the system also asks a
 *    one-shot halt (ControlRegistry.haltOnce) and is NOT steered: the stop cuts the turn at the next hook, and the
 *    turn-end wake then types the message as usual.
 *  - The hook reply that carried it was written (HookServer steer landed): WakeFiling.noteInjected names the id, so no
 *    wake prints it again, and files it when the turn ends.
 *  - The turn ended (or a new prompt or session came) before any tool hook took it: the steer is withdrawn and the
 *    mail stays on the normal wake path, so it is never typed twice.
 * At most MIDTURN_MAX_PER_TURN messages per agent per turn; the rest wait as before. Every step logs
 * kind 'mail-midturn'. Never the manager's mail from himself. Non-urgent mail is untouched.
 *
 * No electron import: unit-testable.
 */
import { midTurnMailText, midTurnUrgency, type WakeMessage } from '../shared/hiveNudge';

/** Messages handed to one agent mid-turn, per turn. */
export const MIDTURN_MAX_PER_TURN = 3;
/** Questions remembered to recognise a reply to one (oldest forgotten first). */
const ASKED_MAX = 1_000;
/** An injection whose hook reply never came back is forgotten after this. */
const INFLIGHT_MS = 15 * 60_000;

/** Engines whose tool hook (PostToolUse, through their shim) passes additionalContext to the model. Antigravity's
 *  shim injects only on PreInvocation/PostInvocation/SessionStart, and OpenCode, Pi and the proxy engines have no
 *  context return at all: their mail keeps the wake. */
const STEERABLE = new Set(['claude', 'codex', 'gemini', 'grok']);

export interface MidTurnMessage extends WakeMessage {
  to?: string;
  in_reply_to?: string | null;
}

export interface MidTurnDeps {
  steer: (agentId: string, text: string) => void;
  withdrawSteer: (agentId: string, text: string) => boolean;
  haltOnce: (agentId: string, reason: string) => void;
  /** Already stopped by the operator: nothing is cut into it. */
  halted: (agentId: string) => boolean;
  /** The agent's hooks show a turn in progress (WorkerWakeWatchdog.openTurn). */
  busy: (agentId: string) => boolean;
  /** The agent's engine, as the registry has it (undefined reads as Claude). */
  provider: (agentId: string) => string | undefined;
  godId: () => string;
  inboxPath: (agentId: string) => string | null;
  /** WakeFiling.noteInjected. */
  injected: (agentId: string, filed: string[], yours: string[]) => void;
  log: (event: Record<string, unknown>) => void;
  now?: () => number;
}

interface Injection { id: string; text: string; cut: boolean; at: number }

export class MidTurnMail {
  /** message id → the agent that asked it (request, query, or reply expected). */
  private asked = new Map<string, string>();
  /** agentId → steers queued (or taken and not yet landed) for mail. */
  private out = new Map<string, Injection[]>();
  /** agentId → messages handed to it this turn. */
  private count = new Map<string, number>();
  private now: () => number;

  constructor(private deps: MidTurnDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** A message was just written to `toId`'s inbox. Returns what was done, for tests and the log. */
  consider(msg: MidTurnMessage, toId: string): 'steer' | 'halt' | null {
    const from = typeof msg.from === 'string' ? msg.from : '';
    // Remember questions first, whether or not this one is urgent: the answer may come while the asker works.
    if (from && typeof msg.id === 'string' && (msg.act === 'request' || msg.act === 'query' || msg.requires_reply === true)) {
      this.asked.delete(msg.id);
      this.asked.set(msg.id, from);
      if (this.asked.size > ASKED_MAX) this.asked.delete(this.asked.keys().next().value as string);
    }
    const godId = this.deps.godId();
    const reply = typeof msg.in_reply_to === 'string' ? msg.in_reply_to : '';
    const why = midTurnUrgency(msg, { to: toId, godId, answersOwnQuestion: !!reply && this.asked.get(reply) === toId });
    if (!why) return null;
    const provider = this.deps.provider(toId) ?? 'claude';
    if (!STEERABLE.has(provider) || this.deps.halted(toId) || !this.deps.busy(toId)) return null;
    const base = { kind: 'mail-midturn', agentId: toId, id: msg.id, from, act: msg.act, why };
    if (why === 'stop' && (from === godId || from === 'god' || from === 'human' || from === 'system')) {
      this.deps.haltOnce(toId, `Stopped mid-turn by a STOP message from ${from} (${String(msg.id)}): it is in your inbox and comes next.`);
      this.deps.log({ ...base, outcome: 'halt' });
      return 'halt';
    }
    const n = this.count.get(toId) ?? 0;
    if (n >= MIDTURN_MAX_PER_TURN) {
      this.deps.log({ ...base, outcome: 'capped' });
      return null;
    }
    const { text, cut } = midTurnMailText(msg, this.deps.inboxPath(toId));
    const t = text.trim();
    // The same message twice (a broadcast copy, a retry): one steer.
    const list = (this.out.get(toId) ?? []).filter((i) => this.now() - i.at < INFLIGHT_MS);
    if (list.some((i) => i.id === msg.id)) return null;
    this.deps.steer(toId, t);
    list.push({ id: msg.id, text: t, cut, at: this.now() });
    this.out.set(toId, list);
    this.count.set(toId, n + 1);
    this.deps.log({ ...base, outcome: 'queued', chars: t.length, cut });
    return 'steer';
  }

  /** A steer's hook reply was written to the CLI (HookServer). The mail it carried is the agent's now. */
  noteLanded(agentId: string, text: string): void {
    const list = this.out.get(agentId);
    const at = list ? list.findIndex((i) => i.text === text.trim()) : -1;
    if (!list || at < 0) return;
    const [inj] = list.splice(at, 1);
    if (!list.length) this.out.delete(agentId);
    try { this.deps.injected(agentId, inj.cut ? [] : [inj.id], inj.cut ? [inj.id] : []); } catch { /* the mail stays pending for a wake */ }
    this.deps.log({ kind: 'mail-midturn', agentId, id: inj.id, outcome: 'landed', ms: this.now() - inj.at });
  }

  /** Every hook event. A turn boundary takes back mail no tool hook carried, so the wake types it instead. */
  noteHook(agentId: string | undefined, event: string | undefined): void {
    if (!agentId || !event) return;
    if (event !== 'Stop' && event !== 'StopFailure' && event !== 'UserPromptSubmit' && event !== 'SessionStart'
      && event !== 'PostInvocation' && event !== 'PreInvocation') return;
    this.count.delete(agentId);
    const list = this.out.get(agentId);
    if (!list?.length) return;
    // Taken by a hook whose reply is still being written: left to land (or to be forgotten after INFLIGHT_MS).
    const kept = list.filter((inj) => {
      if (this.deps.withdrawSteer(agentId, inj.text)) {
        this.deps.log({ kind: 'mail-midturn', agentId, id: inj.id, outcome: 'withdrawn', event });
        return false;
      }
      return this.now() - inj.at < INFLIGHT_MS;
    });
    if (kept.length) this.out.set(agentId, kept); else this.out.delete(agentId);
  }

  /** Forget an agent (its terminal closed). */
  forget(agentId: string): void {
    this.out.delete(agentId);
    this.count.delete(agentId);
  }
}
