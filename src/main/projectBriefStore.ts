/**
 * The project brief and decision log on disk (shared/projectBrief.ts says what they are):
 * `<hive>/projects/<id>/brief.md` and `<hive>/projects/<id>/decisions.md`. Both live in the hive,
 * never in the project's own folder or worktree.
 *
 *  - ensureProjectFiles: seed both files from projects.json when they are missing (never overwrite).
 *  - recordMailDecisions: a routed mail's "decision" field and its `DECISION:` lines (the manager's),
 *    appended to the project's decisions.md (the project from the mail's "work", else the sender's).
 *  - projectBriefContext: the block for an agent's turn context, for the project it is working on.
 *
 * Best effort throughout: nothing here may throw into routing or a hook reply.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HiveManager } from './hive';
import { readMachines } from './machines';
import { machineBriefLine } from '../shared/machines';
import { isLive } from '../shared/agentLive';
import { isOfficeStaff } from '../shared/officeStaff';
import { parseProjects, projectForTask, type Project } from '../shared/projects';
import { parseSolveTwice, writersBeforePick } from '../shared/solveTwice';
import {
  BRIEF_FILE, DECISIONS_FILE, agentProjectFromCards, briefContextBlock, briefSeed,
  cleanDecision, decisionLine, decisionLinesOf, decisionsSeed,
} from '../shared/projectBrief';

type HiveLike = Pick<HiveManager, 'root' | 'registry' | 'tasks' | 'appendLog'>;

/** projects.json, read here so projectsStore.ts can seed the files without an import cycle. */
function readProjects(root: string): Project[] {
  try { return parseProjects(JSON.parse(readFileSync(join(root, 'projects.json'), 'utf8'))); } catch { return []; }
}

export function projectDir(root: string, id: string): string { return join(root, 'projects', id); }
export function briefPath(root: string, id: string): string { return join(projectDir(root, id), BRIEF_FILE); }
export function decisionsPath(root: string, id: string): string { return join(projectDir(root, id), DECISIONS_FILE); }

/** A project id that is safe as one folder name (projectIdFor makes them so; a hand edit may not). */
function safeId(id: string): boolean { return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id) && !id.includes('..'); }

/** Create brief.md and decisions.md when missing. `wx`: an existing file is never written over. */
export function ensureProjectFiles(root: string, p: Pick<Project, 'id' | 'name' | 'goal' | 'cwd'>): boolean {
  if (!safeId(p.id)) return false;
  try {
    mkdirSync(projectDir(root, p.id), { recursive: true });
    try { writeFileSync(briefPath(root, p.id), briefSeed(p), { encoding: 'utf8', flag: 'wx' }); } catch { /* there already */ }
    try { writeFileSync(decisionsPath(root, p.id), decisionsSeed(p.name), { encoding: 'utf8', flag: 'wx' }); } catch { /* there already */ }
    return true;
  } catch { return false; }
}

function readText(path: string): string {
  try { return readFileSync(path, 'utf8'); } catch { return ''; }
}

/** Append decisions to a project's log. One already among its last 20 lines (any author) is skipped,
 *  so the same DECISION line in mail to several agents is logged once. Returns how many were added. */
export function appendDecisions(root: string, p: Pick<Project, 'id' | 'name' | 'goal' | 'cwd'>, who: string, decisions: string[], isoTime: string): number {
  if (!decisions.length || !ensureProjectFiles(root, p)) return 0;
  const path = decisionsPath(root, p.id);
  const recent = readText(path).split(/\r?\n/).slice(-20).map((l) => l.split(' | ').slice(2).join(' | ').trim());
  const fresh = [...new Set(decisions.map(cleanDecision).filter((d) => d && !recent.includes(d)))];
  if (!fresh.length) return 0;
  appendFileSync(path, fresh.map((d) => `${decisionLine(isoTime, who, d)}\n`).join(''), 'utf8');
  return fresh.length;
}

/** The cards on the board, as plain records. */
function cardsOf(hive: HiveLike): Array<Record<string, unknown>> {
  try {
    const t = hive.tasks() as { tasks?: unknown } | null;
    return Array.isArray(t?.tasks) ? (t.tasks as unknown[]).filter((c): c is Record<string, unknown> => !!c && typeof c === 'object') : [];
  } catch { return []; }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** A card's project id: "project", else "projectId", else "work" (rule 15 puts the project id there). */
const cardProject = (c: Record<string, unknown>): string | undefined => str(c.project) ?? str(c.projectId) ?? str(c.work);

/** The project an agent is working on now (shared/projectBrief.ts agentProjectFromCards). */
export function agentProject(hive: HiveLike, agentId: string, projects: Project[]): Project | undefined {
  if (!projects.length) return undefined;
  const agentCwd = str(hive.registry().agents[agentId]?.cwd);
  const id = agentProjectFromCards(agentId, cardsOf(hive), (c) => projectForTask({
    id: str(c.id) ?? '',
    assignee: agentId,
    cwd: str(c.cwd) ?? agentCwd,
    work: str(c.work),
    project: str(c.project) ?? str(c.projectId),
  }, projects), () => projectForTask({ id: '', assignee: agentId, cwd: agentCwd }, projects));
  return id ? projects.find((p) => p.id === id) : undefined;
}

/**
 * Log the decisions a routed message carries: its "decision" field, and the `DECISION:` lines of its
 * body (the manager writes them; `md-send --decision` adds a `Decision:` line). The project is the message's "work" when that names one, else the
 * sender's. Without a project the decision is logged to log.jsonl only (`decision-no-project`).
 */
export function recordMailDecisions(hive: HiveLike, msg: { from: string; work?: string; body?: string; decision?: string; id?: string }, isoTime = new Date().toISOString()): number {
  try {
    const root = hive.root();
    if (!root) return 0;
    const reg = hive.registry();
    const fromGod = msg.from === reg.godId || !!reg.agents[msg.from]?.isGod;
    const decisions = [cleanDecision(msg.decision), ...decisionLinesOf(msg.body)].filter(Boolean);
    if (!decisions.length) return 0;
    const projects = readProjects(root);
    const p = (msg.work ? projects.find((x) => x.id === msg.work) : undefined) ?? (fromGod ? undefined : agentProject(hive, msg.from, projects));
    if (!p) {
      hive.appendLog({ kind: 'decision-no-project', from: msg.from, id: msg.id ?? null, count: decisions.length });
      return 0;
    }
    const who = reg.agents[msg.from]?.name ? `${reg.agents[msg.from].name} (${msg.from})` : msg.from;
    const n = appendDecisions(root, p, who, decisions, isoTime);
    if (n) hive.appendLog({ kind: 'decision-logged', project: p.id, from: msg.from, id: msg.id ?? null, count: n });
    return n;
  } catch { return 0; }
}

const OPEN_CARD = /^(todo|doing|blocked|review)$/i;

/**
 * Owner, 2026-12-09: in Super Plus the manager put 21 agents on a project and gave one of them a card;
 * the other 20 sat idle. The mode line only asks; this says who is idle. For the manager in the wide
 * modes (higherPlus, superPlus, speed): per active project with open work, the members with no open
 * card (as assignee, coder or reviewer). Null when nobody is idle. `sig` changes only when the idle set
 * does, so the caller can send it once per change.
 */
export function idleTeamContext(hive: HiveLike, mode: string): { sig: string; text: string } | null {
  if (mode !== 'superPlus' && mode !== 'higherPlus' && mode !== 'speed') return null;
  try {
    const root = hive.root();
    if (!root) return null;
    const reg = hive.registry();
    const cards = cardsOf(hive);
    const open = cards.filter((c) => OPEN_CARD.test(str(c.status) ?? ''));
    const busy = new Set<string>();
    for (const c of open) {
      for (const k of ['assignee', 'coder', 'reviewer']) { const v = str(c[k]); if (v) busy.add(v); }
      // A card solved twice (G3) has both writers on it until the pick, the one not in "assignee" too;
      // after it ("coder" set) only the winner, who is "coder" and "assignee".
      for (const v of writersBeforePick(c)) busy.add(v);
    }
    const lines: string[] = [];
    const sig: string[] = [];
    for (const p of readProjects(root)) {
      if (p.archived) continue;
      const projectOpen = open.filter((c) => cardProject(c) === p.id);
      if (!projectOpen.length) continue;
      // Archived and stopped members (finished temps stay in the registry archived) are not idle, only gone.
      const team = p.members.filter((id) => { const a = reg.agents[id]; return !!a && isLive(a) && !isOfficeStaff(a) && id !== reg.godId; });
      const idle = team.filter((id) => !busy.has(id));
      if (idle.length < 2) continue;
      const names = idle.map((id) => reg.agents[id]?.name ?? id);
      sig.push(`${p.id}:${idle.join(',')}`);
      lines.push(`- ${p.name} (${p.id}): ${team.length} members, ${team.length - idle.length} with an open card, ${projectOpen.length} open card(s). No card: ${names.join(', ')}.`);
    }
    if (!lines.length) return null;
    // Controller's ruling 7 (2026-12-10): Super Plus never has more writers than independent pieces
    // (managerMode.ts and the md-team-lead skill), so its "Now:" gives the rest of the team reading work.
    const now = mode === 'superPlus'
      ? 'Now: give each a card in tasks.json and mail them the key: a writer only for an independent piece that has none (own files, own branch, a reviewer on another engine); everyone else reads, gathers context, finds test cases, is named reviewer on an open card (rule 12) or its second reviewer. Skip anyone out of plan or limited. If nothing is left to give, say so in one line in board.md.'
      : 'Now: split the open work into small independent cards in tasks.json, one per idle member (assignee, plus a reviewer on another engine), and mail each one its card. Skip anyone out of plan or limited. If the work truly cannot be split further, say so in one line in board.md.';
    return {
      sig: sig.join('|'),
      text: `[IDLE TEAM] Your mode wants every member working. These members have no open card:\n${lines.join('\n')}\n${now}`
    };
  } catch { return null; }
}

const ACTIVE_CARD = /^(doing|review)$/i;

const TWICE_END = 'A card solved twice ("solveTwice") needs two writers on different engines in "coders" and one reviewer who is neither.';

/**
 * What is wrong with a card solved twice before its pick (G3): fewer than two writers named; both
 * writers on one engine while another is on the floor; no reviewer; a reviewer who is one of the
 * writers; a reviewer on a writer's engine while an engine neither writer uses is on the floor.
 * Each goes to `add` as a sig kind and a line, worded as the one-piece lines are where they match.
 */
function solveTwiceIssues(
  coders: readonly string[], reviewer: string | undefined,
  engineOf: (id: string) => string, nameOf: (id: string) => string, floor: ReadonlySet<string>,
  add: (kind: string, line: string) => void
): void {
  if (coders.length < 2) add('coders', 'solved twice, but "coders" does not name two writers.');
  else {
    const engine = engineOf(coders[0]);
    const others = [...floor].filter((e) => e !== engine).sort();
    if (engineOf(coders[1]) === engine && others.length) {
      add('twin', `both writers ${nameOf(coders[0])} and ${nameOf(coders[1])} are on ${engine}; another engine is on the floor (${others.join(', ')}).`);
    }
  }
  if (!reviewer) { add('none', 'no reviewer.'); return; }
  if (coders.includes(reviewer)) { add('self', `the reviewer is the writer ${nameOf(reviewer)}.`); return; }
  const engine = engineOf(reviewer);
  const writer = coders.find((w) => engineOf(w) === engine);
  if (!writer) return;
  const used = new Set(coders.map(engineOf));
  const others = [...floor].filter((e) => !used.has(e)).sort();
  if (others.length) add(`same:${reviewer}`, `reviewer ${nameOf(reviewer)} is on ${engine}, like the writer ${nameOf(writer)}; another engine is on the floor (${others.join(', ')}).`);
}

/**
 * Super Plus (plan 2026-12-10, Task 3): every piece is checked by a reviewer on another engine than
 * its writer's (managerMode.ts, md-team-lead). For the manager in Super Plus only: the cards being
 * worked on (doing, review) whose reviewer is their coder (rule 12: never the author), or whose
 * reviewer is on the writer's ("coder", else "assignee") own engine while a live agent on another
 * engine is on the floor, and the piece cards ("coder" set: the skill and rule 12 put it on every
 * piece) with no reviewer. An assignee-only card is reading, context, test cases or the final review:
 * no reviewer, or its assignee as reviewer, and it is left alone. A card solved twice (G3) is checked
 * by solveTwiceIssues until its pick sets "coder"; its lines add TWICE_END. Null when every card is fine. `sig` changes only when that set does, so the
 * caller can send it once per change.
 */
export function teamCheckContext(hive: HiveLike, mode: string): { sig: string; text: string } | null {
  if (mode !== 'superPlus') return null;
  try {
    const root = hive.root();
    if (!root) return null;
    const reg = hive.registry();
    const engineOf = (id: string): string => str(reg.agents[id]?.provider) ?? 'claude';
    const nameOf = (id: string): string => reg.agents[id]?.name ?? id;
    const floor = new Set<string>();
    for (const [id, a] of Object.entries(reg.agents)) {
      if (isLive(a) && !isOfficeStaff(a) && id !== reg.godId) floor.add(engineOf(id));
    }
    const projects = readProjects(root);
    const lines: string[] = [];
    const sig: string[] = [];
    let twice = false;
    for (const c of cardsOf(hive)) {
      if (!ACTIVE_CARD.test(str(c.status) ?? '')) continue;
      const coder = str(c.coder);
      const writer = coder ?? str(c.assignee);
      // Two solutions (G3, shared/solveTwice.ts), before the pick ("coder" not set yet): two writers on
      // different engines and one reviewer who is neither. After the pick it is one piece, as below.
      const two = coder ? null : parseSolveTwice(c);
      if (!writer && !two) continue;
      const id = str(c.id) ?? '?';
      const pid = cardProject(c);
      const where = (pid ? projects.find((p) => p.id === pid)?.name : undefined) ?? pid ?? 'no project';
      const reviewer = str(c.reviewer);
      if (two) {
        const before = lines.length;
        solveTwiceIssues(two.coders, reviewer, engineOf, nameOf, floor, (kind, line) => { sig.push(`${id}:${kind}`); lines.push(`- ${id} (${where}): ${line}`); });
        if (lines.length > before) twice = true;
        continue;
      }
      if (!writer) continue;
      if (!reviewer) {
        if (!coder) continue;
        sig.push(`${id}:none`);
        lines.push(`- ${id} (${where}): no reviewer.`);
        continue;
      }
      if (reviewer === writer) {
        // Only a piece card (with "coder") is self review; an assignee-only card (final review and
        // the like) names its own assignee as reviewer and is left alone, as with no reviewer.
        if (!coder) continue;
        sig.push(`${id}:self`);
        lines.push(`- ${id} (${where}): the reviewer is the writer ${nameOf(writer)}.`);
        continue;
      }
      const engine = engineOf(writer);
      if (engineOf(reviewer) !== engine) continue;
      const others = [...floor].filter((e) => e !== engine).sort();
      if (!others.length) continue;
      sig.push(`${id}:same:${reviewer}`);
      lines.push(`- ${id} (${where}): reviewer ${nameOf(reviewer)} is on ${engine}, like the writer ${nameOf(writer)}; another engine is on the floor (${others.join(', ')}).`);
    }
    if (!lines.length) return null;
    return {
      sig: sig.join('|'),
      text: `[TEAM CHECK] Super Plus wants each piece reviewed by an agent other than its writer, on another engine when one is free. These open cards are not:\n${lines.join('\n')}\nSet "reviewer" on each to an agent other than the writer, on another engine when one is free (L3-L4 for code), and tell both the card key; for risky pieces, after it passes, swap in a second reviewer on a third engine.${twice ? ` ${TWICE_END}` : ''}`
    };
  } catch { return null; }
}

/**
 * The brief block for an agent's turn context, with the project id; null when the agent is the
 * manager or the prep assistant (the manager keeps the briefs), works on no project, or the project
 * has nothing written yet. Seeds the files on first use.
 */
export function projectBriefContext(hive: HiveLike, agentId: string): { projectId: string; text: string } | null {
  try {
    const root = hive.root();
    if (!root) return null;
    const reg = hive.registry();
    const me = reg.agents[agentId];
    if (!me || isOfficeStaff(me) || agentId === reg.godId) return null;
    const projects = readProjects(root);
    const p = agentProject(hive, agentId, projects);
    if (!p || !ensureProjectFiles(root, p)) return null;
    const text = briefContextBlock({
      projectId: p.id,
      projectName: p.name,
      brief: readText(briefPath(root, p.id)),
      decisions: readText(decisionsPath(root, p.id)),
      briefPath: briefPath(root, p.id).replace(/\\/g, '/'),
      decisionsPath: decisionsPath(root, p.id).replace(/\\/g, '/'),
      // Test machines (shared/machines.ts): where the owner wants this project's tests, builds and renders run.
      machine: p.machine ? machineBriefLine(readMachines(root).find((m) => m.id === p.machine)) : '',
    });
    return text ? { projectId: p.id, text } : null;
  } catch { return null; }
}
