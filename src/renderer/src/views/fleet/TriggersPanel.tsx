import { TriggersTab } from '@/components/triggers/TriggersTab';

/**
 * The Fleet view's Timers tab (blueprint 3.7). The triggers surface itself
 * (schedules and event triggers, src/shared/triggers.ts) lives in
 * components/triggers and is the same one the Command Center's Triggers tab
 * shows; this is the one place the Fleet view and the Command Center both
 * take it from, so the two never drift apart.
 */
export function TriggersPanel() {
  return <TriggersTab />;
}
