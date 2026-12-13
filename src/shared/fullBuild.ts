/**
 * FULL BUILD (وضع البناء الشامل), owner 2026-12-09.
 *
 * Two phases for one project:
 *   discuss   the owner turns Full Build on; the manager (god) talks the idea through with them in the
 *             chat (and may ask 1 to 3 agents for their view), asks the questions that matter, writes the
 *             agreed spec into the project's brief.md and decisions.md, and the goal checklist with
 *             acceptance criteria into build.json. When the owner agrees he sets "agreed": true and the
 *             chat shows a "Build it" button.
 *   building  the owner pressed Build it. The manager works turn after turn until every checklist item
 *             is done with evidence (tests pass, review done, deployed or checked where the spec says),
 *             never asking the owner. When his turn ends with items open and no work in flight, the app
 *             prompts him again with the next open items (the Stop hook, main/fullBuildStore.ts).
 *   done      every item done (or blocked on something only the owner can give); the manager reports once.
 *   stopped   the owner pressed Stop.
 *
 * State: `<hive>/projects/<id>/build.json`. The manager writes "spec", "agreed", "checklist" and "staff"; the app
 * writes the phase and the counters. Both read, change and write the whole file; the app only writes
 * between the manager's turns (at Stop) or on the owner's buttons, so they do not collide.
 *
 * Pure: no fs, no clock (times come in). test/full-build.test.cjs.
 */

export const BUILD_FILE = 'build.json';

export type BuildPhase = 'discuss' | 'building' | 'done' | 'stopped';
export const BUILD_PHASES: readonly BuildPhase[] = ['discuss', 'building', 'done', 'stopped'];

export type ItemStatus = 'todo' | 'doing' | 'done' | 'blocked';
export const ITEM_STATUSES: readonly ItemStatus[] = ['todo', 'doing', 'done', 'blocked'];

export interface BuildItem {
  /** Short stable id the manager picks ("c1", "login"); made from the place in the list when missing. */
  id: string;
  /** What must exist when it is done. */
  title: string;
  /** How we know it is done (the acceptance criteria). */
  accept: string;
  status: ItemStatus;
  /** What proves it: test run, review, PR, URL checked. A done item without it counts as open. */
  evidence: string;
  /** For a blocked item: what only the owner can give (a password, a payment). */
  blocker?: string;
}

export interface BuildState {
  projectId: string;
  phase: BuildPhase;
  /** The goal the owner gave when turning Full Build on. */
  goal: string;
  /** A short draft or summary of the agreed spec (the whole spec lives in brief.md). */
  spec: string;
  /** Set by the manager when the owner agreed the spec; shows the Build it button. */
  agreed: boolean;
  checklist: BuildItem[];
  /** G4: the writers, their cards and reviewers, as md-estimate takes them ("pam:3/omar hoda:2/pam"). Written by the manager;
   *  the app shows the owner the estimate for it (main/modelCostStore.ts planSummary). */
  staff?: string;
  /** ISO times. */
  createdAt: string;
  started?: string;
  finished?: string;
  stoppedAt?: string;
  /** The manager's turns while building. */
  turns: number;
  /** Re-prompts sent by the app. */
  prompts: number;
  /** Turns in a row that ended with no item newly done. */
  noProgress: number;
  /** How many items were done after the last counted turn. */
  lastDone: number;
  /** How many times the loop guard asked for another approach. */
  approachChanges: number;
  /** Set when the app stopped re-prompting (loop guard or turn cap); the header shows it. */
  paused?: 'stalled' | 'turnCap';
  /** The final report was asked for. */
  reportAsked?: boolean;
}

/** Turns in a row without a newly done item before the manager must change approach. */
export const NO_PROGRESS_TURNS = 3;
/** Turns in a row without progress after which the app stops re-prompting (the build pauses as stalled). */
export const STALL_TURNS = 9;
/** Hard cap on the manager's turns in one build. */
export const MAX_BUILD_TURNS = 300;
/** At most this many open items are named in one re-prompt. */
export const NEXT_ITEMS = 3;
export const MAX_ITEMS = 60;
const MAX_TEXT = 600;
const MAX_SPEC = 4000;
const MAX_STAFF = 300;

const str = (v: unknown, max = MAX_TEXT): string => {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
const nonNeg = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const iso = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : undefined);

/** The manager's "staff" line, its terms one space apart, cut at a term boundary to MAX_STAFF characters
 *  (a term is never cut in half: a cut one would read as another agent or another count). */
export function staffLine(v: unknown): string {
  if (typeof v !== 'string') return '';
  let out = '';
  // eslint-disable-next-line no-control-regex
  for (const term of v.replace(/[\x00-\x1f\x7f]+/g, ' ').split(/[\s,]+/)) {
    if (!term) continue;
    const next = out ? `${out} ${term}` : term;
    if (next.length > MAX_STAFF) break;
    out = next;
  }
  return out;
}

export function isBuildPhase(v: unknown): v is BuildPhase {
  return typeof v === 'string' && (BUILD_PHASES as readonly string[]).includes(v);
}

function itemStatus(v: unknown): ItemStatus {
  if (typeof v !== 'string') return 'todo';
  const s = v.trim().toLowerCase();
  if ((ITEM_STATUSES as readonly string[]).includes(s)) return s as ItemStatus;
  if (s === 'in-progress' || s === 'in_progress' || s === 'wip') return 'doing';
  if (s === 'verified' || s === 'complete' || s === 'completed' || s === 'passed') return 'done';
  return 'todo';
}

/** One checklist entry from whatever the file holds; a bare string is a title. Null when unusable. */
export function parseItem(raw: unknown, index: number): BuildItem | null {
  const r = typeof raw === 'string' ? { title: raw } : raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!r) return null;
  const title = str(r.title ?? r.item ?? r.text);
  if (!title) return null;
  const id = str(r.id, 40).replace(/\s+/g, '-') || `c${index + 1}`;
  const blocker = str(r.blocker);
  return {
    id,
    title,
    accept: str(r.accept ?? r.acceptance ?? r.criteria),
    status: itemStatus(r.status),
    evidence: str(r.evidence),
    ...(blocker ? { blocker } : {}),
  };
}

/** A fresh state for a project. */
export function newBuildState(projectId: string, goal: string, nowIso: string): BuildState {
  return {
    projectId, phase: 'discuss', goal: str(goal, 1200), spec: '', agreed: false, checklist: [],
    createdAt: nowIso, turns: 0, prompts: 0, noProgress: 0, lastDone: 0, approachChanges: 0,
  };
}

/** Read build.json's content into a clean state; null when it is not a build state at all. Never throws. */
export function parseBuildState(raw: unknown, projectId: string): BuildState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const list = Array.isArray(r.checklist) ? r.checklist : [];
  const seen = new Set<string>();
  const checklist: BuildItem[] = [];
  for (let i = 0; i < list.length && checklist.length < MAX_ITEMS; i++) {
    const it = parseItem(list[i], i);
    if (!it) continue;
    let id = it.id;
    for (let n = 2; seen.has(id); n++) id = `${it.id}-${n}`;
    seen.add(id);
    checklist.push({ ...it, id });
  }
  const paused = r.paused === 'stalled' || r.paused === 'turnCap' ? r.paused : undefined;
  return {
    projectId,
    phase: isBuildPhase(r.phase) ? r.phase : 'discuss',
    goal: str(r.goal, 1200),
    spec: str(r.spec, MAX_SPEC),
    agreed: r.agreed === true,
    checklist,
    ...(staffLine(r.staff) ? { staff: staffLine(r.staff) } : {}),
    createdAt: iso(r.createdAt) ?? new Date(0).toISOString(),
    ...(iso(r.started) ? { started: iso(r.started) } : {}),
    ...(iso(r.finished) ? { finished: iso(r.finished) } : {}),
    ...(iso(r.stoppedAt) ? { stoppedAt: iso(r.stoppedAt) } : {}),
    turns: nonNeg(r.turns),
    prompts: nonNeg(r.prompts),
    noProgress: nonNeg(r.noProgress),
    lastDone: nonNeg(r.lastDone),
    approachChanges: nonNeg(r.approachChanges),
    ...(paused ? { paused } : {}),
    ...(r.reportAsked === true ? { reportAsked: true } : {}),
  };
}

/** Done means done with evidence: a "done" with nothing to show for it is still open. */
export function itemDone(it: BuildItem): boolean {
  return it.status === 'done' && !!it.evidence.trim();
}

/** Items that still need work: not done (with evidence) and not blocked on the owner. */
export function openItems(s: BuildState): BuildItem[] {
  return s.checklist.filter((it) => !itemDone(it) && it.status !== 'blocked');
}

export interface BuildProgress { done: number; total: number; blocked: number; open: number; pct: number }

export function buildProgress(s: BuildState): BuildProgress {
  const total = s.checklist.length;
  const done = s.checklist.filter(itemDone).length;
  const blocked = s.checklist.filter((it) => !itemDone(it) && it.status === 'blocked').length;
  return { done, total, blocked, open: total - done - blocked, pct: total ? Math.round((done / total) * 100) : 0 };
}

/** The whole build is over: a non-empty list, nothing open (blocked items are reported at the end). */
export function buildComplete(s: BuildState): boolean {
  return s.checklist.length > 0 && openItems(s).length === 0;
}

/** The build the Full Build bar shows, and the only one the manager's Plan tab lists: one running (building,
 *  else discussing; the newest first, by start, else creation), else the newest finished; null for none
 *  (stopped builds are never shown). */
export function shownBuild<T extends Pick<BuildState, 'phase' | 'createdAt' | 'started'>>(list: readonly T[]): T | null {
  const byNew = [...list].sort((x, y) => (y.started ?? y.createdAt).localeCompare(x.started ?? x.createdAt));
  return byNew.find((s) => s.phase === 'building') ?? byNew.find((s) => s.phase === 'discuss') ?? byNew.find((s) => s.phase === 'done') ?? null;
}

/** The Build it button shows: discussing, the manager marked it agreed, and there is a checklist. */
export function canStartBuild(s: BuildState | null | undefined): boolean {
  return !!s && s.phase === 'discuss' && s.agreed && s.checklist.length > 0;
}

/** Keep the manager's fields (spec, agreed, checklist, staff) from the file on disk and the app's from `app`. */
export function withAppFields(disk: BuildState, app: Partial<BuildState>): BuildState {
  const out: BuildState = { ...disk, ...app, spec: disk.spec, agreed: disk.agreed, checklist: disk.checklist };
  if (disk.staff) out.staff = disk.staff;
  else delete out.staff;
  return out;
}

function itemLine(it: BuildItem): string {
  return `- [${it.id}] ${it.title}${it.accept ? ` (accept: ${it.accept})` : ''}${it.status === 'doing' ? ' [doing]' : ''}${it.status === 'done' && !it.evidence ? ' [marked done without evidence]' : ''}`;
}

/** The mail that opens the discussion. `buildPath`, `briefPath`, `decisionsPath` are absolute, forward slashes. */
export function discussRequest(input: {
  projectId: string; projectName: string; goal: string; buildPath: string; briefPath: string; decisionsPath: string;
}): { subject: string; body: string } {
  const body = [
    `FULL BUILD, discuss phase. The owner turned on Full Build for project "${input.projectName}" (${input.projectId}).`,
    input.goal ? `Goal: ${input.goal}` : '',
    '',
    '1. Discuss the idea with the owner in the chat. Look first (rule 16), then ask only the questions that matter (scope, audience, must haves, where it runs, what may be spent or deployed); a few at a time, each with your recommended answer.',
    '2. You may ask 1 to 3 agents for their view (one short request each, "work" the project id); no work starts yet.',
    `3. Write the agreed spec into ${input.briefPath} (keep its lines; add a "## Spec" section) and each decision as a "DECISION: <text>" line in your mail with "work": "${input.projectId}" (they land in ${input.decisionsPath}). Say in the spec whether spending money or a production deploy is allowed; if it does not say so, neither is.`,
    `4. Write the goal checklist into ${input.buildPath}: "spec" (a short summary, under 1500 characters) and "checklist": [{"id":"c1","title":"...","accept":"how we know it is done","status":"todo","evidence":""}]. Keep "phase" and the counters as they are. Small, checkable items; tests, review and the deploy or check the spec asks for are items too. Also "staff": each writer, its cards and its reviewer as md-estimate takes them ("pam:3/omar hoda:2/pam"); name every reviewer, or the estimate is writers + some reviewers (some named) or writers only (review not included). The app shows the owner its estimate beside the Build it button.`,
    '5. Show the owner the draft spec and checklist in the chat, with the agents, cards, expected turns and cost that `md-estimate <your staff line>` prints (writers + reviewers, writers + some reviewers, or writers only (review not included), as it says; never guessed; "no estimate yet" when it says so). When they agree, set "agreed": true in build.json and tell them to press "Build it" in the chat. Do not start building before that.',
  ];
  return { subject: `Full Build: ${input.projectName}`, body: body.filter((l, i) => l !== '' || i === 2).join('\n') };
}

/** The mail sent when the owner presses Build it. */
export function buildStartRequest(s: BuildState, input: { projectName: string; buildPath: string }): { subject: string; body: string } {
  const p = buildProgress(s);
  const next = openItems(s).slice(0, NEXT_ITEMS).map(itemLine);
  return {
    subject: `Full Build started: ${input.projectName}`,
    body: [
      `FULL BUILD, building phase: the owner pressed "Build it" for "${input.projectName}" (${s.projectId}). ${p.total} items in ${input.buildPath}.`,
      'Work until every item is done and verified. From now on do not ask the owner anything: make the best call yourself and record each one as a "DECISION: <text>" line in mail with the project id in "work".',
      'Follow your [MANAGER MODE] line for models, the number of agents and the method. Dispatch in parallel, have everything reviewed (rule 12), fix what fails, and replace an agent that is stuck or off the plan.',
      `As each item is finished and checked, set its "status" to "done" and its "evidence" (test run, reviewer, PR, URL checked) in ${input.buildPath}; set "doing" while it is in work. A done item without evidence counts as open.`,
      'Hard limits still hold: the office RULES.md and the owner\'s caps; no spending money and no production deploy unless the spec allows it; nothing destructive outside the project.',
      'If an item truly cannot be done without the owner (a missing password, a payment), set its "status" to "blocked" with a "blocker" saying what is needed, work around it, finish everything else, and name it only in the final report.',
      'Start with:',
      ...next,
    ].join('\n'),
  };
}

export type StopDecision =
  | { kind: 'none' }
  | { kind: 'continue'; text: string; log: string; approach: boolean }
  | { kind: 'report'; text: string }
  | { kind: 'pause'; reason: 'stalled' | 'turnCap' };

/**
 * What to do when the manager's turn ends while building. Returns the decision and the state to write.
 * `inFlight` is true when agents are still on the project's work or mail is waiting for him: he then
 * idles until their reports wake him, and that turn neither counts against progress nor gets a prompt.
 */
export function onManagerStop(s: BuildState, input: { inFlight: boolean; buildPath: string; nowIso: string }): { decision: StopDecision; state: BuildState } {
  if (s.phase !== 'building') return { decision: { kind: 'none' }, state: s };
  const turns = s.turns + 1;
  const p = buildProgress(s);
  if (buildComplete(s)) {
    const state: BuildState = { ...s, turns, phase: 'done', finished: input.nowIso, reportAsked: true, lastDone: p.done, noProgress: 0 };
    const blocked = s.checklist.filter((it) => it.status === 'blocked');
    return {
      decision: {
        kind: 'report',
        text: [
          `[FULL BUILD] Every item of "${s.projectId}" is done (${p.done}/${p.total}). Send the owner the final report now, by REPLY FORMAT, on screen and as mail to "human": what was built, where it is, what was checked and how (per item, from the evidence in ${input.buildPath}), the decisions you made.`,
          ...(blocked.length ? ['Blocked on the owner, to name in the report:', ...blocked.map((it) => `- [${it.id}] ${it.title}: ${it.blocker || 'see the item'}`)] : []),
        ].join('\n'),
      },
      state,
    };
  }
  if (s.paused) return { decision: { kind: 'none' }, state: { ...s, turns } };
  if (input.inFlight) return { decision: { kind: 'none' }, state: { ...s, turns, lastDone: Math.max(s.lastDone, p.done) } };
  const progressed = p.done > s.lastDone;
  const noProgress = progressed ? 0 : s.noProgress + 1;
  if (turns >= MAX_BUILD_TURNS) {
    return { decision: { kind: 'pause', reason: 'turnCap' }, state: { ...s, turns, noProgress, lastDone: p.done, paused: 'turnCap' } };
  }
  if (noProgress >= STALL_TURNS) {
    return { decision: { kind: 'pause', reason: 'stalled' }, state: { ...s, turns, noProgress, lastDone: p.done, paused: 'stalled' } };
  }
  const approach = noProgress > 0 && noProgress % NO_PROGRESS_TURNS === 0;
  const next = openItems(s).slice(0, NEXT_ITEMS);
  const text = [
    `[FULL BUILD] "${s.projectId}" is at ${p.done}/${p.total}; keep going without asking the owner. Next open items in ${input.buildPath}:`,
    ...next.map(itemLine),
    ...(approach ? [`NO PROGRESS for ${noProgress} turns: change approach now. Use another model or engine, split the item into a smaller step, replace the agent on it, or mark it "blocked" with a "blocker" if only the owner can unblock it. Say what you changed as a DECISION line.`] : []),
    'Dispatch or finish these, update each item\'s status and evidence in build.json as it is checked, then end your turn.',
  ].join('\n');
  return {
    decision: { kind: 'continue', text, log: approach ? 'fullbuild-change-approach' : 'fullbuild-continue', approach },
    state: { ...s, turns, noProgress, lastDone: p.done, prompts: s.prompts + 1, approachChanges: s.approachChanges + (approach ? 1 : 0) },
  };
}

/** The mail sent when the owner stops the build. */
export function stopNotice(projectName: string, projectId: string): { subject: string; body: string } {
  return {
    subject: `Full Build stopped: ${projectName}`,
    body: `FULL BUILD STOPPED by the owner for "${projectName}" (${projectId}). Start no new checklist items. Let work in flight finish its current step, keep build.json accurate, and send the owner a short status of what is done and what is open.`,
  };
}

/** What the chat header shows. */
export function headerState(s: BuildState | null | undefined): { kind: 'off' } | { kind: BuildPhase; done: number; total: number; paused?: BuildState['paused']; canBuild: boolean } {
  if (!s) return { kind: 'off' };
  const p = buildProgress(s);
  return { kind: s.phase, done: p.done, total: p.total, ...(s.paused ? { paused: s.paused } : {}), canBuild: canStartBuild(s) };
}
