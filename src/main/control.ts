/**
 * ControlRegistry — operator control over running agents (#7C.1–7C.3).
 *
 * Holds per-agent control state that the HookServer reads when deciding what to
 * return from a hook. This is how the floor exerts control WITHOUT typing into
 * the PTY: the decision rides Claude Code's own hook-return protocol.
 *
 *   - pause / gateTool (#7C.1) → PreToolUse returns permissionDecision:'deny'
 *     (race-free, immediate — no renderer round-trip, so it can't hit the shim
 *     timeout). Slow human APPROVAL deliberately rides Claude's native prompt
 *     instead, per the spec's latency mitigation.
 *   - steer (#7C.2) → the next UserPromptSubmit/PostToolUse returns
 *     additionalContext, injecting guidance into the agent's context once.
 *   - halt (#7C.3) → the next hook boundary returns { continue:false } so the
 *     agent stops CLEANLY (vs killing the PTY). Overrides the inbox-drain.
 *
 * Runs in the Electron main process; no electron import (unit-testable).
 */

/** Max steer notes queued per agent before the OLDEST is dropped. Each note
 *  rides the next hook's additionalContext; a stalled/halted agent never drains
 *  the queue, so without a cap a burst of steers (a looping caller, a stuck
 *  one) would grow memory forever. The latest instruction wins: when full we
 *  drop from the front (FIFO) so a busy agent still hears the most recent note. */
const MAX_PENDING_STEERS = 20;

export interface AgentControlSnapshot {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  gatedTools: string[];
  pendingSteers: number;
}

interface AgentControl {
  paused: boolean;
  halted: boolean;
  /** A one-shot stop asked by urgent mail (main/midTurnMail.ts): the next hook boundary stops the turn and clears
   *  it, so the wake that then types the mail is not refused too. The reason is shown as the stop reason. Kept apart
   *  from `halted`, the operator's own standing stop, which only resume/unhalt clears. */
  haltOnce: string | null;
  autoDeliveryPaused: boolean;
  gatedTools: Set<string>;
  steerQueue: string[];
}

export class ControlRegistry {
  private readonly map = new Map<string, AgentControl>();

  private ensure(id: string): AgentControl {
    let c = this.map.get(id);
    if (!c) {
      c = {
        paused: false,
        halted: false,
        haltOnce: null,
        autoDeliveryPaused: false,
        gatedTools: new Set(),
        steerQueue: []
      };
      this.map.set(id, c);
    }
    return c;
  }

  // ─── Operator actions (wired to IPC) ───────────────────────────────────────

  pause(id: string, on: boolean): void { this.ensure(id).paused = on; }
  pauseAutoDelivery(id: string, on: boolean): void {
    this.ensure(id).autoDeliveryPaused = on;
  }
  replaceAutoDeliveryPauses(ids: Iterable<string>): void {
    const paused = new Set(ids);
    for (const [id, control] of this.map) {
      control.autoDeliveryPaused = paused.has(id);
    }
    for (const id of paused) this.ensure(id).autoDeliveryPaused = true;
  }
  gateTool(id: string, tool: string, on: boolean): void {
    const c = this.ensure(id);
    if (on) c.gatedTools.add(tool); else c.gatedTools.delete(tool);
  }
  steer(id: string, text: string): void {
    const t = text.trim();
    if (!t) return;
    const q = this.ensure(id).steerQueue;
    if (q.length >= MAX_PENDING_STEERS) {
      // Drop the oldest so the newest instruction still reaches the next hook
      // boundary. Log a breadcrumb so a note silently falling off the front is
      // diagnosable — a full queue means the agent has been unreachable for a long time.
      console.warn(`[control] ${id}: steer queue full (${MAX_PENDING_STEERS}) — dropping oldest note`);
      q.shift(); // keep the newest note, drop the oldest
    }
    q.push(t.slice(0, 10000)); // hook additionalContext cap
  }
  /** Request a graceful stop at the next hook boundary. */
  halt(id: string): void { this.ensure(id).halted = true; }
  /** Cancel a pending halt before a hook boundary consumed it. The stop-after
   *  control is a toggle, and the second click means "keep going" — this
   *  touches ONLY the halt flag: pause, gated tools and queued steers stay
   *  exactly as they are (resume() is the broader clear). */
  unhalt(id: string): void { const c = this.map.get(id); if (c) { c.halted = false; c.haltOnce = null; } }
  /** Stop the turn at the next hook boundary, once (urgent STOP mail). `reason` is the stop reason shown. */
  haltOnce(id: string, reason: string): void { this.ensure(id).haltOnce = reason.trim().slice(0, 500) || 'Stopped by a STOP message.'; }
  /** The hook boundary that halts calls this: clears a one-shot stop and returns its reason (undefined when there is
   *  none). The operator's standing halt is untouched. */
  consumeHalt(id: string): string | undefined {
    const c = this.map.get(id);
    if (!c?.haltOnce) return undefined;
    const reason = c.haltOnce;
    c.haltOnce = null;
    return reason;
  }
  /** Take one queued steer back out, by its exact text, before a hook carried it. False when it is no longer
   *  queued (it went out, or was never there). */
  withdrawSteer(id: string, text: string): boolean {
    const q = this.map.get(id)?.steerQueue;
    const at = q ? q.indexOf(text) : -1;
    if (!q || at < 0) return false;
    q.splice(at, 1);
    return true;
  }
  /** Drop all queued-but-undelivered steer notes (e.g. a steer withdrawn
   *  before a busy agent's next hook boundary consumed the instruction). */
  clearSteers(id: string): void { const c = this.map.get(id); if (c) c.steerQueue.length = 0; }
  /** Clear pause + halt (lets a paused/halted agent run again). Keeps gates. */
  resume(id: string): void { const c = this.ensure(id); c.paused = false; c.halted = false; c.haltOnce = null; }

  // ─── Reads (used by HookServer) ────────────────────────────────────────────

  shouldHalt(id: string): boolean { return this.map.get(id)?.halted ?? false; }
  /** A one-shot stop from urgent mail waits for the next hook boundary (haltOnce). Separate from shouldHalt, which
   *  stays the operator's standing halt (stopWork leaves an agent halted by hand alone). */
  haltPending(id: string): boolean { return !!this.map.get(id)?.haltOnce; }
  isAutoDeliveryPaused(id: string): boolean {
    return this.map.get(id)?.autoDeliveryPaused ?? false;
  }

  /** Whether a tool call should be denied (paused agent, or this tool gated). */
  toolDecision(id: string, tool: string): { deny: boolean; reason?: string } {
    const c = this.map.get(id);
    if (!c) return { deny: false };
    if (c.paused) return { deny: true, reason: 'Paused by operator — resume from the floor to continue.' };
    if (tool && c.gatedTools.has(tool)) return { deny: true, reason: `Tool ${tool} is gated by the operator.` };
    return { deny: false };
  }

  /** Put back a steer whose hook reply could not be written, first in line again. */
  returnSteer(id: string, text: string): void { this.ensure(id).steerQueue.unshift(text); }

  /** Dequeue one pending steer note for delivery, or undefined. */
  takeSteer(id: string): string | undefined { return this.map.get(id)?.steerQueue.shift(); }

  snapshot(id: string): AgentControlSnapshot {
    const c = this.map.get(id);
    return {
      paused: c?.paused ?? false,
      halted: c?.halted ?? false,
      autoDeliveryPaused: c?.autoDeliveryPaused ?? false,
      gatedTools: c ? Array.from(c.gatedTools) : [],
      pendingSteers: c?.steerQueue.length ?? 0
    };
  }
}
