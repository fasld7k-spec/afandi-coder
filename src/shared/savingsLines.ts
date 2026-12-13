/**
 * Savings mode, the lines (docs/superpowers/specs/2026-12-09-savings-mode-design.md §5.4, §5.5).
 *
 * Agents get SAVINGS_LINE_AGENT inside the response-style brief, which every
 * engine receives at session start and again whenever its text changes. The god
 * gets its own line next to the manager-mode line: the spending advice only in
 * the Normal manager mode, otherwise the waste-only line (the manager mode wins,
 * owner 2026-12-09). A session that saw a savings line and is now off gets
 * SAVINGS_OFF_LINE once, so the old advice does not outlive the switch.
 *
 * Fixed English text with no clock, counter or id: byte identical turn after
 * turn, so the prompt cache holds.
 */
import { savingsOn, spendingLeversOn } from './savingsMode';

const WASTE_POINTS = 'Brief agents and temps with paths and line ranges, not pasted content. Do not ask agents for status; wait for their reports. Batch your messages.';

export const WASTE_LINE_GOD = `[SAVINGS MODE] Savings is on: the same work for fewer tokens, within your manager mode. ${WASTE_POINTS} Your manager mode decides team size, review rounds and models.`;

export const SAVINGS_LINE_GOD = `[SAVINGS MODE] Savings is on: the same work for fewer tokens. ${WASTE_POINTS} Give work to an agent that already knows the code before starting a temp. One review round unless the change is risky.`;

export const SUPER_LINE_GOD = `${SAVINGS_LINE_GOD} Super savings: routine pieces go to L1–L2 models (Haiku is fine for triage, formatting and summaries, never for review); L3–L4 only for design, hard bugs and the final review of risky work. No card is solved twice ("solveTwice").`;

/* G3 (office cleanup 2026-12-10): the ban on solving a card twice rides SUPER_LINE_GOD, so it holds only while
 * Super savings is in force (the Normal manager mode). Another manager mode wins over the spending levers
 * (owner, 2026-12-09; controller's ruling 13) and gets WASTE_LINE_GOD, which says nothing about it. */

export const SAVINGS_LINE_AGENT = '[SAVINGS MODE] Savings is on. Read only the parts of files you need (search, line ranges); do not re-read what is already in your context. Run the focused test that proves the change, not the full suite, unless you are asked to or are finishing. Write notes only agents read (memory.md, handoff.md, messages to agents) in caveman form (skill caveman-compression). Keep replies short.';

export const SAVINGS_OFF_LINE = '[SAVINGS MODE] Savings is off. Stop following the earlier savings instructions; work as usual.';

export interface SavingsContext {
  savingsMode: unknown;
  managerMode: unknown;
}

/** The line for this agent now, or null when savings is off. */
export function savingsLineFor(ctx: SavingsContext, isGod: boolean): string | null {
  if (!savingsOn(ctx.savingsMode)) return null;
  if (!isGod) return SAVINGS_LINE_AGENT;
  if (!spendingLeversOn(ctx.savingsMode, ctx.managerMode)) return WASTE_LINE_GOD;
  return ctx.savingsMode === 'super' ? SUPER_LINE_GOD : SAVINGS_LINE_GOD;
}

/** What to add this time, given whether this session has seen a savings line;
 *  `sawSavings` is what the caller keeps for the next time. */
export function savingsDelivery(ctx: SavingsContext, isGod: boolean, sawSavings: boolean): { line: string | null; sawSavings: boolean } {
  const line = savingsLineFor(ctx, isGod);
  if (line) return { line, sawSavings: true };
  return { line: sawSavings ? SAVINGS_OFF_LINE : null, sawSavings: false };
}
