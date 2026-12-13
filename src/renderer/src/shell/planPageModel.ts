// The manager's Plan tab, as data (office cleanup 2026-12-10, spec goal 14,
// audit F4). The plan's steps come from planModel (what the ribbon draws); each
// step is joined to its card on the board, which is the record of who owns it,
// who reviews it, where it stands and how many "done when" checks it carries.
// Then what waits for the owner's approval: opinion meetings whose
// recommendation is at the owner, and the Full Build plan the bar shows while
// it is still in discussion.
// Pure: no React, no store, no window. test/plan-page-model.test.cjs.

import type { HiveTask } from '@/store/taskLedger';
import type { MeetingSummary } from '@shared/meeting';
import type { BuildState } from '@shared/fullBuild';
import type { Plan, PlanStep } from './planModel';
import { writersBeforePick } from '@shared/solveTwice';

/** A card's column, or 'planned' for a step with no card that is not done. */
export type StepState = HiveTask['status'] | 'planned';

export interface PlanRow {
  n: number;
  text: string;
  state: StepState;
  /** The card the step names (by key or alias, else by its whole title). */
  cardId?: string;
  cardTitle?: string;
  /** The card's assignee, else the agent the plan names. */
  ownerId?: string;
  reviewerId?: string;
  /** The card's writer ("coder"), named only when it is not the owner. */
  coderId?: string;
  /** The two writers of a card solved twice (G3) until the pick; empty after it and otherwise. */
  writers: string[];
  /** The card's "done when" checks (G2). */
  checks: number;
}

/** A title shorter than this (letters and digits) never matches by title: "Fix" is in too many steps. */
export const TITLE_MIN = 6;

type Card = Pick<HiveTask, 'id' | 'title' | 'status' | 'createdAt'> &
  Partial<Pick<HiveTask, 'alias' | 'assignee' | 'coder' | 'reviewer' | 'doneWhen' | 'solveTwice' | 'coders'>>;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Does `key` stand in `text` as a whole token (a longer key like V53-2990 does not hold V53-299)? */
function hasToken(text: string, key: string): boolean {
  const k = key.trim();
  if (!k) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}_-])${escapeRe(k)}(?=$|[^\\p{L}\\p{N}_-])`, 'iu').test(text);
}

/** Lower case, letters and digits only, one space between words. */
function norm(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** The better of two candidates for a step: the step owner's card, then the newest. */
function better<T extends Card>(a: T, b: T, ownerId: string | undefined): T {
  if (ownerId) {
    const ao = a.assignee === ownerId, bo = b.assignee === ownerId;
    if (ao !== bo) return ao ? a : b;
  }
  return Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a;
}

/**
 * The card a step is about: one whose key or alias it names (the manager's
 * rule 7 says to refer to cards by key), else one whose whole title it holds
 * (the longest such title). Ties go to the card the step's owner holds, then
 * to the newest card.
 */
export function stepCard<T extends Card>(step: Pick<PlanStep, 'text' | 'ownerId'>, tasks: readonly T[] | null | undefined): T | undefined {
  if (!tasks?.length) return undefined;
  let byKey: T | undefined;
  for (const c of tasks) {
    if (!hasToken(step.text, c.id) && !(c.alias && hasToken(step.text, c.alias))) continue;
    byKey = byKey ? better(byKey, c, step.ownerId) : c;
  }
  if (byKey) return byKey;
  const text = ` ${norm(step.text)} `;
  let best: { card: T; len: number } | undefined;
  for (const c of tasks) {
    const title = norm(c.title);
    if (title.replace(/ /g, '').length < TITLE_MIN || !text.includes(` ${title} `)) continue;
    if (!best || title.length > best.len) best = { card: c, len: title.length };
    else if (title.length === best.len) best = { card: better(best.card, c, step.ownerId), len: best.len };
  }
  return best?.card;
}

/** Each step of the plan with its card's owner, writer, reviewer, two writers, state and checks. */
export function planRows(plan: Pick<Plan, 'steps'>, tasks: readonly Card[] | null | undefined): PlanRow[] {
  return plan.steps.map((s): PlanRow => {
    const card = stepCard(s, tasks);
    const owner = card?.assignee || s.ownerId;
    // A card solved twice names its two writers until the pick (G3, no "coder" yet); after it "coder" is the winner.
    const coder = card?.coder && card.coder !== owner ? card.coder : undefined;
    // Absent fields stay absent (no key holding undefined).
    return {
      n: s.n,
      text: s.text,
      state: card ? card.status : s.done ? 'done' : 'planned',
      ...(card ? { cardId: card.id, cardTitle: card.title } : {}),
      ...(owner ? { ownerId: owner } : {}),
      ...(card?.reviewer ? { reviewerId: card.reviewer } : {}),
      ...(coder ? { coderId: coder } : {}),
      // Both writers until the pick; after it the owner (the assignee) is the winner alone.
      writers: card ? writersBeforePick(card) : [],
      checks: card?.doneWhen?.length ?? 0
    };
  });
}

export type WaitingItem =
  | { kind: 'meeting'; id: string; question: string; projectName: string }
  /** `ready`: the manager marked the spec agreed, so the bar shows Build it; else the draft waits for the owner's OK. */
  | { kind: 'build'; projectId: string; projectName: string; items: number; ready: boolean };

/**
 * What waits for the owner: meetings whose recommendation is with them (newest
 * first), then the Full Build plan the bar shows (fullBuild.shownBuild) when it
 * is being discussed and already carries a checklist. The approving itself
 * stays where it is (the meeting's group, the Build it bar).
 */
export function waitingForOwner(
  meetings: ReadonlyArray<Pick<MeetingSummary, 'id' | 'question' | 'projectName' | 'step' | 'latestAt'>> | null | undefined,
  build: Pick<BuildState, 'projectId' | 'phase' | 'agreed' | 'checklist'> | null | undefined,
  projectName: (id: string) => string
): WaitingItem[] {
  const out: WaitingItem[] = (meetings ?? [])
    .filter((m) => m.step === 'awaiting-owner')
    .sort((a, b) => b.latestAt - a.latestAt)
    .map((m) => ({ kind: 'meeting' as const, id: m.id, question: m.question, projectName: m.projectName }));
  if (build && build.phase === 'discuss' && build.checklist.length > 0) {
    out.push({ kind: 'build', projectId: build.projectId, projectName: projectName(build.projectId), items: build.checklist.length, ready: build.agreed });
  }
  return out;
}
