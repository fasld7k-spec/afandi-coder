// The provider accounts the renderer knows about (config `limitAccounts`) and the colour
// each one's agents wear (shared/accountColors.ts). A tiny module like
// scene/office/avatarRegistry.ts: the floor (Pixi), the rail, the Employees table and the
// limits panel all read it without importing the store. App fills it from getConfig() and
// on every config change. Never persisted from here; roster `accent` is never touched.

import { useSyncExternalStore } from 'react';
import { limitAccountsOf } from '@shared/usageLimits';
import { accountSwatches, agentAccountSwatch, type AccountSwatch, type ColorAccount } from '@shared/accountColors';

let accounts: readonly ColorAccount[] = [];
let swatches: readonly AccountSwatch[] = accountSwatches([]);
let sig = '';
let version = 0;
const listeners = new Set<() => void>();

/** Replace the accounts from a config's raw `limitAccounts`. Listeners hear only a real change. */
export function setLimitAccounts(raw: unknown): void {
  const clean = limitAccountsOf(raw).map((a) => ({ id: a.id, engine: a.engine, label: a.label, agents: a.agents, default: a.default, color: a.color }));
  const next = JSON.stringify(clean);
  if (next === sig) return;
  sig = next;
  accounts = clean;
  swatches = accountSwatches(clean);
  version++;
  for (const l of listeners) l();
}

export function accountSwatchList(): readonly AccountSwatch[] { return swatches; }

/** The swatch of a limits row key (`claude`, `claude#claude2`). */
export function swatchForKey(key: string): AccountSwatch | null {
  return swatches.find((s) => s.key === key) ?? null;
}

/** The account an agent spends from, with its colour; null for an engine with no limits here. */
export function swatchForAgent(agent: { id: string; provider?: string; command?: string }): AccountSwatch | null {
  return agentAccountSwatch(agent, accounts, swatches);
}

export function accountsVersion(): number { return version; }

export function subscribeAccounts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Re-render when the accounts change; returns the version (use it as a memo key). */
export function useAccountsVersion(): number {
  return useSyncExternalStore(subscribeAccounts, accountsVersion, accountsVersion);
}
