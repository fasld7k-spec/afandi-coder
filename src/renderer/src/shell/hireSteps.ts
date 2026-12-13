/**
 * THE HIRE SHEET'S STEPS (Mission Control redesign 2026-12, blueprint 3.13).
 *
 * Hiring in the mission layout is one sheet in three steps:
 *   1 'who'   name, character, colour, role template (description and goal);
 *   2 'where' the project (the lens by default) and so the working folder;
 *   3 'what'  engine and model cards, with the raw command under Advanced.
 * Editing an agent uses the same sheet without 'where' (an agent keeps its folder).
 *
 * Pure data and rules only, no React, store or window, so
 * test/hire-steps.test.cjs drives it through load-ts. The checks are the
 * classic Add Agent modal's own (name, then folder, then command, with the
 * same error keys), so both doors refuse the same things in the same order.
 */

export type HireStep = 'who' | 'where' | 'what';
export type HireMode = 'hire' | 'edit';
export type HireProblem = 'name' | 'folder' | 'command';

export const HIRE_STEPS: readonly HireStep[] = ['who', 'where', 'what'];
export const EDIT_STEPS: readonly HireStep[] = ['who', 'what'];

/** The step each missing field lives on: a refusal opens that step. */
export const PROBLEM_STEP: Readonly<Record<HireProblem, HireStep>> = {
  name: 'who',
  folder: 'where',
  command: 'what'
};

/** The i18n key of each refusal (the classic modal's). */
export const PROBLEM_KEY: Readonly<Record<HireProblem, string>> = {
  name: 'addAgent.errName',
  folder: 'addAgent.errFolder',
  command: 'addAgent.errCommand'
};

/** What the checks read from the form. */
export interface HireDraft {
  name: string;
  cwd: string;
  command: string;
}

export function stepsFor(mode: HireMode): readonly HireStep[] {
  return mode === 'edit' ? EDIT_STEPS : HIRE_STEPS;
}

export function isHireStep(v: unknown): v is HireStep {
  return v === 'who' || v === 'where' || v === 'what';
}

/** Every missing field, in the order the classic modal checks them.
 *  Editing keeps the agent's folder and falls back to its old name when the
 *  box is emptied, so only the command can be missing there. */
export function hireProblems(d: HireDraft, mode: HireMode = 'hire'): HireProblem[] {
  const out: HireProblem[] = [];
  if (mode === 'hire') {
    if (!d.name.trim()) out.push('name');
    // Not trimmed: the classic modal refuses only an empty folder.
    if (!d.cwd) out.push('folder');
  }
  if (!d.command.trim()) out.push('command');
  return out;
}

/** The first refusal, or null when the form can be sent. */
export function firstProblem(d: HireDraft, mode: HireMode = 'hire'): HireProblem | null {
  return hireProblems(d, mode)[0] ?? null;
}

/** The refusals that belong to one step. */
export function stepProblems(step: HireStep, d: HireDraft, mode: HireMode = 'hire'): HireProblem[] {
  return hireProblems(d, mode).filter((p) => PROBLEM_STEP[p] === step);
}

/** Next is offered only when this step's own fields are filled. */
export function canLeave(step: HireStep, d: HireDraft, mode: HireMode = 'hire'): boolean {
  return stepProblems(step, d, mode).length === 0;
}

export function stepIndex(step: HireStep, mode: HireMode = 'hire'): number {
  return stepsFor(mode).indexOf(step);
}

export function nextStep(step: HireStep, mode: HireMode = 'hire'): HireStep | null {
  const steps = stepsFor(mode);
  const i = steps.indexOf(step);
  return i >= 0 && i < steps.length - 1 ? steps[i + 1] : null;
}

export function prevStep(step: HireStep, mode: HireMode = 'hire'): HireStep | null {
  const steps = stepsFor(mode);
  const i = steps.indexOf(step);
  return i > 0 ? steps[i - 1] : null;
}

export function isLastStep(step: HireStep, mode: HireMode = 'hire'): boolean {
  const steps = stepsFor(mode);
  return steps.indexOf(step) === steps.length - 1;
}

/** The step rail: going back is always allowed; going forward only when every
 *  step before the target is filled (no skipping past a missing name). A step
 *  the mode does not have is never reachable. */
export function canJumpTo(to: HireStep, from: HireStep, d: HireDraft, mode: HireMode = 'hire'): boolean {
  const steps = stepsFor(mode);
  const ti = steps.indexOf(to);
  const fi = steps.indexOf(from);
  if (ti < 0) return false;
  if (fi < 0 || ti <= fi) return true;
  return steps.slice(0, ti).every((s) => canLeave(s, d, mode));
}

/** The step a send is refused on, or null when it can go. The sheet opens it. */
export function stepToFix(d: HireDraft, mode: HireMode = 'hire'): HireStep | null {
  const p = firstProblem(d, mode);
  return p ? PROBLEM_STEP[p] : null;
}

/* ---- a twin: same engine and model, a new name -------------------------- */

/** "Jim" → "Jim 2" (or the next free number); "Jim 2" → "Jim 3". Names are
 *  compared without case or outer spaces, as the floor tells agents apart. */
export function twinName(base: string, taken: readonly string[]): string {
  const trimmed = base.trim();
  const m = /^(.*\S)\s+(\d+)$/.exec(trimmed);
  const stem = m ? m[1] : trimmed || 'Agent';
  const start = m ? Number(m[2]) + 1 : 2;
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  for (let n = start; n < start + 1000; n++) {
    const candidate = `${stem} ${n}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem} ${Date.now().toString(36)}`;
}

/* ---- step 2: the project ------------------------------------------------- */

export interface HireProjectLike {
  id: string;
  cwd?: string;
  members: readonly string[];
  archived?: boolean;
}

/** Which project a new hire joins by default: the one the caller named, else
 *  the lens (the open project), else the team the twin's original is on. Null
 *  is "no project" (the folder alone). Archived projects are never picked. */
export function defaultHireProject(
  projects: readonly HireProjectLike[],
  opts: { preferId?: string; lensId?: string; cloneOfId?: string } = {}
): string | null {
  const active = projects.filter((p) => !p.archived);
  const has = (id: string | undefined): id is string => !!id && active.some((p) => p.id === id);
  if (has(opts.preferId)) return opts.preferId;
  if (has(opts.lensId)) return opts.lensId;
  if (opts.cloneOfId) {
    const team = active.find((p) => p.members.includes(opts.cloneOfId!));
    if (team) return team.id;
  }
  return null;
}

/** The working folder a project choice sets: the project's own folder, else
 *  what the form already had (a project with no folder leaves the folder alone). */
export function cwdForProject(projects: readonly HireProjectLike[], id: string | null, fallback: string): string {
  if (!id) return fallback;
  const cwd = projects.find((p) => p.id === id)?.cwd?.trim();
  return cwd || fallback;
}

/** The team with the new agent on it, once (order kept, the new one last). */
export function withMember(members: readonly string[], id: string): string[] {
  const out = [...new Set(members.filter((m) => typeof m === 'string' && m))];
  if (id && !out.includes(id)) out.push(id);
  return out;
}
