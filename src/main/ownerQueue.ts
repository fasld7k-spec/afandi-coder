/**
 * The agents the owner has a message queued for in a window (Full Build per agent, spec "Mail and the owner's
 * messages while it runs"). The Chat and workspace composers type a queued message only into an idle agent, and an
 * agent kept going by its switch is never idle: at its Stop, a queued owner message wins (no continuation that turn).
 *
 * Each window sends its whole list whenever it changes (`agentbuild:ownerQueued`); a closed window's list goes with
 * it (clearOwnerQueued). Memory only: nothing survives a restart, and nothing needs to. test/agent-build-wiring.test.cjs.
 */

const MAX_IDS = 500;
const bySource = new Map<string, Set<string>>();

/** Replace one window's list (`source`). Non-string or empty ids are ignored; anything but an array clears it. */
export function setOwnerQueued(agentIds: unknown, source = 'default'): void {
  const ids = Array.isArray(agentIds)
    ? agentIds.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 80).slice(0, MAX_IDS)
    : [];
  if (ids.length) bySource.set(source, new Set(ids));
  else bySource.delete(source);
}

/** Forget one window's list (the window closed). */
export function clearOwnerQueued(source: string): void {
  bySource.delete(source);
}

/** Some window holds a message from the owner for this agent. */
export function ownerQueued(agentId: string): boolean {
  for (const ids of bySource.values()) if (ids.has(agentId)) return true;
  return false;
}
