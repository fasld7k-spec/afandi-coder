/**
 * Savings mode: which lasting agents this app launched on a Super-savings model
 * (shared/savingsMode.ts superSavingsLaunchArgs), in main memory only.
 *
 * The swap changes one launch, never the saved agent: when that agent reports
 * the swapped model as its live model, hookServer does not forward it to the
 * window, because the window would write it into the agent's saved model and
 * command, and turning Super savings off would then not bring the old model
 * back (review of 2026-12-09, finding 1). A `/model` the agent runs itself
 * reports another model and flows as before.
 */
const swaps = new Map<string, string>();

/** Record this launch: the swapped-in model, or null when the launch was not swapped. */
export function noteSavingsSwap(agentId: string, to: string | null): void {
  if (to) swaps.set(agentId, to);
  else swaps.delete(agentId);
}

/** True when this live model is only the Super-savings swap for this agent. */
export function isSavingsSwapModel(agentId: string, model: string): boolean {
  return swaps.get(agentId) === model;
}
