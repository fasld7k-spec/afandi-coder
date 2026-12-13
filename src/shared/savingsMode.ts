/**
 * Savings mode (docs/superpowers/specs/2026-12-09-savings-mode-design.md): the
 * owner's switch Off · Savings · Super savings, stored as `config.savingsMode`.
 *
 * Nothing here writes the owner's settings. Each read site passes the owner's
 * value through one of these overlays and uses what comes back:
 *  - at 'off' every overlay returns its input unchanged (the same reference), so
 *    off is today's behaviour byte for byte;
 *  - on, a number only gets more frugal than the owner's (min for caps and bars,
 *    max for intervals), and a rule the owner switched off stays off;
 *  - the WASTE levers (compact bar, heartbeat) apply in every manager mode; the
 *    SPENDING levers (temp caps, models) only when the manager mode is Normal:
 *    any other manager mode wins (owner, 2026-12-09).
 *
 * Pure: no electron, no fs, no clock. Main, the window and the tests read the
 * same numbers.
 */
import { normalizeManagerMode } from './managerMode';
import type { ContextRule } from './triggers';

export type SavingsMode = 'off' | 'save' | 'super';

export const SAVINGS_MODES: readonly SavingsMode[] = ['off', 'save', 'super'];

/** Compact bars while savings is on: percent of a small / a ~1M window. */
export const SAVINGS_COMPACT_PCT = 35;
export const SAVINGS_COMPACT_PCT_LARGE = 15;
/** Temp caps while the spending levers are on. */
export const SAVINGS_MAX_CONCURRENT = 2;
export const SAVINGS_MAX_PER_AGENT = 1;
/** The heartbeat's interval and quiet threshold are multiplied by this. */
export const SAVINGS_HEARTBEAT_FACTOR = 2;
/** The heartbeat's quiet threshold when the mission sets none (main/floorBeats.ts). */
export const HEARTBEAT_QUIET_DEFAULT_MS = 300_000;
/** The model routine Claude work moves to under Super savings. */
export const SUPER_SAVINGS_MODEL = 'claude-sonnet-5-5';

/** A stored value as a level: anything unknown (absent, hand edited) reads as off. */
export function normalizeSavingsMode(v: unknown): SavingsMode {
  return typeof v === 'string' && (SAVINGS_MODES as readonly string[]).includes(v) ? (v as SavingsMode) : 'off';
}

export function savingsOn(v: unknown): boolean {
  return normalizeSavingsMode(v) !== 'off';
}

/** Temp caps and models move only when savings is on AND the manager mode is Normal. */
export function spendingLeversOn(savingsMode: unknown, managerMode: unknown): boolean {
  return savingsOn(savingsMode) && normalizeManagerMode(managerMode) === 'normal';
}

/** The compact rule with its bars lowered to 35 % / 15 % (never raised). The
 *  clear rule never goes through here. A missing or disabled rule comes back as is. */
export function savingsCompactRule<R extends ContextRule | undefined>(rule: R, savingsMode: unknown): R {
  if (!rule || !rule.enabled || !savingsOn(savingsMode)) return rule;
  const minContextPct = Math.min(rule.minContextPct, SAVINGS_COMPACT_PCT);
  const minContextPctLargeWindow = Math.min(rule.minContextPctLargeWindow, SAVINGS_COMPACT_PCT_LARGE);
  if (minContextPct === rule.minContextPct && minContextPctLargeWindow === rule.minContextPctLargeWindow) return rule;
  return { ...rule, minContextPct, minContextPctLargeWindow };
}

/** How many temps may run at once (the owner's value already resolved). */
export function savingsMaxWorkers(owner: number, savingsMode: unknown, managerMode: unknown): number {
  return spendingLeversOn(savingsMode, managerMode) ? Math.min(owner, SAVINGS_MAX_CONCURRENT) : owner;
}

/** How many temps one lasting agent may run (the owner's value already resolved; 0 stays 0). */
export function savingsMaxTempsPerAgent(owner: number, savingsMode: unknown, managerMode: unknown): number {
  return spendingLeversOn(savingsMode, managerMode) ? Math.min(owner, SAVINGS_MAX_PER_AGENT) : owner;
}

/** The missions as armed: a heartbeat beats half as often while savings is on.
 *  Other missions are the same objects. */
export function savingsMissions<M extends { kind?: string; intervalMs: number; quietThresholdMs?: number }>(
  missions: readonly M[],
  savingsMode: unknown
): readonly M[] {
  if (!savingsOn(savingsMode)) return missions;
  return missions.map((m) => (m.kind === 'heartbeat'
    ? {
        ...m,
        intervalMs: m.intervalMs * SAVINGS_HEARTBEAT_FACTOR,
        quietThresholdMs: (m.quietThresholdMs ?? HEARTBEAT_QUIET_DEFAULT_MS) * SAVINGS_HEARTBEAT_FACTOR
      }
    : m));
}

const isOpus = (model: string): boolean => /opus/i.test(model);
/** A 1M-window model (the app's rule, shared/contextBar.ts: a name with `1m` in it).
 *  Sonnet has no 1M window, so a long resumed session would not fit (review finding 4). */
const isLargeWindow = (model: string): boolean => /1m/i.test(model);
const swappable = (model: string): boolean => isOpus(model) && !isLargeWindow(model);

/** The model a Claude temp gets when its request names none: Sonnet under Super
 *  savings in Normal mode, unless the owner already set a non-Opus one. */
export function savingsTempFallbackModel(ownerFallback: string | undefined, savingsMode: unknown, managerMode: unknown): string | undefined {
  if (normalizeSavingsMode(savingsMode) !== 'super' || !spendingLeversOn(savingsMode, managerMode)) return ownerFallback;
  return ownerFallback && ownerFallback.trim() && !isOpus(ownerFallback) ? ownerFallback : SUPER_SAVINGS_MODEL;
}

/** A lasting Claude agent's launch args: under Super savings in Normal mode an
 *  Opus `--model` becomes Sonnet. The god and temps are never touched. Returns
 *  the same array when nothing changes, and never mutates its input. */
export function superSavingsLaunchArgs(
  args: readonly string[],
  ctx: { savingsMode: unknown; managerMode: unknown; isGod: boolean; isTemp: boolean }
): readonly string[] {
  if (ctx.isGod || ctx.isTemp) return args;
  if (normalizeSavingsMode(ctx.savingsMode) !== 'super' || !spendingLeversOn(ctx.savingsMode, ctx.managerMode)) return args;
  let changed = false;
  const out = args.map((a, i) => {
    if (a.startsWith('--model=') && swappable(a.slice('--model='.length))) { changed = true; return `--model=${SUPER_SAVINGS_MODEL}`; }
    if (i > 0 && args[i - 1] === '--model' && swappable(a)) { changed = true; return SUPER_SAVINGS_MODEL; }
    return a;
  });
  return changed ? out : args;
}
