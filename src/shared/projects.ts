/**
 * PROJECTS AND THEIR TEAMS, and the meeting god runs for one (owner, 2026-12-08).
 *
 * `<hive>/projects.json` holds the projects: a name, a goal, an optional folder and the agents on
 * its team. An agent may be on several teams. The human edits them from the meeting room on the
 * floor; god may add an agent to a team when it gives that agent work on the project, and says so.
 *
 * Clicking the meeting room starts a meeting for one project: the team walks to the boardroom, and
 * god gets the request below. It asks each member for one short status, writes the minutes into the
 * project's folder and sends the human a summary.
 *
 * One concept (Mission Control, blueprint 3.6): each project also has a colour (one of the six agent
 * accents, picked from its place in the list when the file has none) and may be archived. Which
 * project a card belongs to is answered in one place, projectForTask, and a project with open work
 * and nothing moving for 48 hours reads as stalled (isProjectStalled).
 *
 * Pure: no fs. test/projects.test.cjs.
 */

/** Project colours are the six agent accents only (blueprint 4.1: no new hues), in the rail's order. */
export const PROJECT_COLORS = ['sky', 'mint', 'lilac', 'peach', 'lemon', 'coral'] as const;
export type ProjectColor = typeof PROJECT_COLORS[number];

export function isProjectColor(v: unknown): v is ProjectColor {
  return typeof v === 'string' && (PROJECT_COLORS as readonly string[]).includes(v);
}

/** The colour for the project at `index` when it has none of its own (the rail's projectAccent order). */
export function defaultProjectColor(index: number): ProjectColor {
  const n = PROJECT_COLORS.length;
  return PROJECT_COLORS[((Math.trunc(index) % n) + n) % n];
}

export interface Project {
  id: string;
  name: string;
  goal: string;
  /** The repo or folder the work lives in, if any. */
  cwd?: string;
  /** Agent ids on the team. */
  members: string[];
  /** One of the six agent accents. Always set once read (parseProjects fills a missing one). */
  color: ProjectColor;
  /** Put away: kept with its minutes, off the active list. Absent means active. */
  archived?: boolean;
  /** The owner allows the app to push the authors' branches and open pull requests for this project
   *  (shared/prFlow.ts). Only the owner turns it on, in the project's settings. Absent means off. */
  allowPr?: boolean;
  /** The test machine its tests, builds and renders run on (shared/machines.ts, a machine id; `local`
   *  is This PC). Absent: the owner has not said, and agents are told nothing. */
  machine?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectsFile { projects: Project[] }

/** How long the team stays in the meeting room on the floor. */
export const MEETING_MS = 4 * 60_000;
/** The shortest and longest meeting the human can ask for (the meeting sheet's duration). */
export const MEETING_MIN_MS = 60_000;
export const MEETING_MAX_MS = 30 * 60_000;

/** A meeting length the human asked for, kept within bounds; anything else is the default. */
export function meetingDuration(ms: unknown): number {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return MEETING_MS;
  return Math.min(MEETING_MAX_MS, Math.max(MEETING_MIN_MS, Math.round(ms)));
}

/** No activity for this long on a project that still has open work: it reads as stalled. */
export const STALL_MS = 48 * 60 * 60_000;

const MAX_NAME = 80;
const MAX_GOAL = 1200;

/** A project id from its name: lower case words joined by dashes, ASCII when it can be, else a stamp. */
export function projectIdFor(name: string, taken: ReadonlySet<string>, now = Date.now()): string {
  let base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!base) base = `project-${now.toString(36)}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

/** Read whatever the file holds into clean projects; anything malformed is dropped, never thrown. */
export function parseProjects(raw: unknown): Project[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as ProjectsFile).projects) ? (raw as ProjectsFile).projects : [];
  const out: Project[] = [];
  const seen = new Set<string>();
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const index = out.length;
    const r = p as unknown as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id || seen.has(r.id) || typeof r.name !== 'string' || !r.name.trim()) continue;
    seen.add(r.id);
    out.push({
      id: r.id,
      name: r.name.trim().slice(0, MAX_NAME),
      goal: typeof r.goal === 'string' ? r.goal.trim().slice(0, MAX_GOAL) : '',
      ...(typeof r.cwd === 'string' && r.cwd.trim() ? { cwd: r.cwd.trim() } : {}),
      members: Array.isArray(r.members) ? [...new Set(r.members.filter((m): m is string => typeof m === 'string' && !!m))] : [],
      // An older file has no colour: the project's place in the list picks one, as the rail always did.
      color: isProjectColor(r.color) ? r.color : defaultProjectColor(index),
      ...(r.archived === true ? { archived: true } : {}),
      ...(r.allowPr === true ? { allowPr: true } : {}),
      ...(isMachineRef(r.machine) ? { machine: r.machine } : {}),
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(0).toISOString(),
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date(0).toISOString(),
    });
  }
  return out;
}

/** Add or replace one project from what the human typed. A new one gets an id. */
export function upsertProject(list: Project[], input: { id?: string; name: string; goal?: string; cwd?: string; members: string[]; color?: string; allowPr?: boolean; machine?: string }, nowIso: string): { list: Project[]; project: Project } | { error: string } {
  const name = (input.name ?? '').trim().slice(0, MAX_NAME);
  if (!name) return { error: 'name required' };
  const members = [...new Set((input.members ?? []).filter((m) => typeof m === 'string' && m))];
  const old = input.id ? list.find((p) => p.id === input.id) : undefined;
  const project: Project = {
    id: old?.id ?? projectIdFor(name, new Set(list.map((p) => p.id))),
    name,
    goal: (input.goal ?? '').trim().slice(0, MAX_GOAL),
    ...((input.cwd ?? '').trim() ? { cwd: (input.cwd ?? '').trim() } : {}),
    members,
    color: isProjectColor(input.color) ? input.color : old?.color ?? freeColor(list),
    ...(old?.archived ? { archived: true } : {}),
    // allowPr: a save that does not name it (the meeting sheet, a hire) keeps what the project had.
    ...((input.allowPr ?? old?.allowPr) === true ? { allowPr: true } : {}),
    // machine: '' clears it; a save that does not name it keeps what the project had.
    ...(() => { const m = input.machine === undefined ? old?.machine : input.machine; return isMachineRef(m) ? { machine: m } : {}; })(),
    createdAt: old?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };
  return { list: old ? list.map((p) => (p.id === old.id ? project : p)) : [...list, project], project };
}

/** A machine id as projects.json may hold it (shared/machines.ts machineIdFor makes them so). */
export function isMachineRef(v: unknown): v is string {
  return typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(v);
}

/** A new project's colour: the first accent no project uses yet, else the next in turn. */
function freeColor(list: Project[]): ProjectColor {
  const used = new Set(list.map((p) => p.color));
  return PROJECT_COLORS.find((c) => !used.has(c)) ?? defaultProjectColor(list.length);
}

/** Archive or bring back one project. An unknown id is an error; the rest of the list is untouched. */
export function setProjectArchived(list: Project[], id: string, archived: boolean, nowIso: string): { list: Project[]; project: Project } | { error: string } {
  const old = list.find((p) => p.id === id);
  if (!old) return { error: 'no such project' };
  const rest: Project = { ...old };
  delete rest.archived;
  const project: Project = { ...rest, ...(archived ? { archived: true } : {}), updatedAt: nowIso };
  return { list: list.map((p) => (p.id === id ? project : p)), project };
}

/** A folder path in one spelling for comparing: forward slashes, no trailing slash, lower case
 *  (the office runs on Windows, where I:\Acme and i:/acme/ are the same folder). */
function pathKey(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Is `child` the folder `parent` or inside it? */
function insideFolder(child: string, parent: string): boolean {
  const c = pathKey(child);
  const p = pathKey(parent);
  if (!c || !p) return false;
  return c === p || c.startsWith(`${p}/`);
}

/**
 * The project a task card belongs to, or undefined (the General pile). In order:
 *  1. the card names one: `project` or `work` is a project id (archived ones too);
 *  2. its folder (`cwd`; callers pass the assignee's folder when the card has none) is inside
 *     exactly one active project's folder, the deepest folder winning when projects nest;
 *  3. its assignee is on the team of exactly one active project.
 * Anything ambiguous falls through to the next rule and finally to undefined, never to a guess.
 */
export function projectForTask(
  task: { id: string; assignee?: string; cwd?: string; work?: string; project?: string },
  projects: readonly Project[],
): string | undefined {
  for (const key of [task.project, task.work]) {
    if (typeof key === 'string' && key && projects.some((p) => p.id === key)) return key;
  }
  const active = projects.filter((p) => !p.archived);
  if (typeof task.cwd === 'string' && task.cwd.trim()) {
    let best: Project[] = [];
    let depth = -1;
    for (const p of active) {
      if (!p.cwd || !insideFolder(task.cwd, p.cwd)) continue;
      const d = pathKey(p.cwd).length;
      if (d > depth) { depth = d; best = [p]; }
      else if (d === depth) best.push(p);
    }
    if (best.length === 1) return best[0].id;
  }
  const who = task.assignee;
  if (typeof who === 'string' && who) {
    const teams = active.filter((p) => p.members.includes(who));
    if (teams.length === 1) return teams[0].id;
  }
  return undefined;
}

/** The latest of a set of stamps (ISO strings or epoch ms), or undefined when none reads as a time. */
export function latestStamp(stamps: ReadonlyArray<string | number | undefined | null>): number | undefined {
  let best: number | undefined;
  for (const s of stamps) {
    const ms = typeof s === 'number' ? s : typeof s === 'string' ? Date.parse(s) : NaN;
    if (Number.isFinite(ms) && ms > 0 && (best === undefined || ms > best)) best = ms;
  }
  return best;
}

/**
 * Project pulse: stalled when it is active, still has open work, and nothing has moved on it for
 * STALL_MS (48 hours). A project with no open work is finished or waiting for a plan, not stalled;
 * one with no known activity at all is not judged.
 */
export function isProjectStalled(
  p: { archived?: boolean },
  lastActivityMs: number | undefined,
  openTasks: number,
  now = Date.now(),
): boolean {
  if (p.archived || openTasks <= 0 || lastActivityMs === undefined) return false;
  return now - lastActivityMs >= STALL_MS;
}

/** One line per project for god's roster: who is on which team. Empty with no active projects
 *  (archived ones are left out: god does not plan work for them). */
export function projectsLine(list: Project[], nameOf: (id: string) => string | undefined, machineTagOf?: (machineId: string) => string): string {
  const active = list.filter((p) => !p.archived);
  if (!active.length) return '';
  const rows = active.map((p) => {
    const tag = p.machine && machineTagOf ? machineTagOf(p.machine) : '';
    return `${p.id} "${p.name}": ${p.members.map((m) => nameOf(m) ?? m).join(', ') || 'no team yet'}${tag ? ` [${tag}]` : ''}`;
  });
  return `[PROJECTS] ${rows.join('; ')}.`;
}

/** The request god gets when the human starts a meeting. */
export function meetingRequest(p: Project, agenda: string, nameOf: (id: string) => string | undefined, minutesPath: string): { subject: string; body: string } {
  const team = p.members.map((m) => `${nameOf(m) ?? m} (${m})`).join(', ') || 'nobody yet';
  const lines = [
    `The human started a meeting for project "${p.name}" (${p.id}) in the meeting room.`,
    `Team: ${team}.`,
    p.goal ? `Goal: ${p.goal}` : '',
    p.cwd ? `Folder: ${p.cwd}` : '',
    agenda.trim() ? `Agenda from the human: ${agenda.trim()}` : 'No agenda given: review where the project stands and what comes next.',
    '',
    'Run it like this:',
    `1. Send each team member ONE message ("act":"request", "work":"${p.id}", subject "Meeting: ${p.name}") asking for one short status on this project: done, next, blocked, under 80 words. Members not on the floor or asleep are woken by it.`,
    `2. When the answers are in, write the minutes to ${minutesPath}: date, who attended, each member's status, decisions, and next steps with an owner and a card each. Create or update the cards in tasks.json.`,
    '3. Send the human a short summary in their language: where the project stands, the decisions, who does what next, and anything that needs the human.',
    'Do not hold a second round unless a decision really needs it. Do not do the members\' work yourself.',
  ];
  return { subject: `Meeting: ${p.name}`, body: lines.filter((l, i) => l !== '' || i === 5).join('\n') };
}
