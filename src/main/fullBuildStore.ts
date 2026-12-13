/**
 * Full Build on disk and its keep-going engine (shared/fullBuild.ts says what it is).
 *
 *  - fullBuildList / fullBuildGet: the states for the chat header.
 *  - fullBuildStart: the owner turns it on for a project (or a new goal, which becomes a project);
 *    build.json in discuss, and the manager gets the discussion request.
 *  - fullBuildBuild: the owner pressed Build it (or Resume after a pause): building, and the manager
 *    gets the build-to-done request.
 *  - fullBuildStop: the owner pressed Stop.
 *  - fullBuildOnStop: the Stop hook of the manager's turn (core/hookServer.ts setStopContinuation). It
 *    returns the text that makes him go on with the next open items, or null to let him idle.
 *
 * Best effort: nothing here throws into a hook reply or an IPC answer.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HiveManager } from './hive';
import { readProjects, saveProject } from './projectsStore';
import { briefPath, decisionsPath, ensureProjectFiles, projectDir } from './projectBriefStore';
import { projectForTask, type Project } from '../shared/projects';
import { writersBeforePick } from '../shared/solveTwice';
import {
  BUILD_FILE, buildStartRequest, canStartBuild, discussRequest, newBuildState, onManagerStop,
  parseBuildState, stopNotice, withAppFields, type BuildState,
} from '../shared/fullBuild';

type HiveLike = Pick<HiveManager, 'root' | 'registry' | 'tasks' | 'appendLog' | 'send' | 'inbox'>;

const fwd = (p: string): string => p.replace(/\\/g, '/');
function safeId(id: unknown): id is string { return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id) && !id.includes('..'); }

export function buildPath(root: string, id: string): string { return join(projectDir(root, id), BUILD_FILE); }

export function readBuild(root: string, id: string): BuildState | null {
  if (!safeId(id)) return null;
  try { return parseBuildState(JSON.parse(readFileSync(buildPath(root, id), 'utf8')), id); } catch { return null; }
}

function writeBuild(root: string, s: BuildState): void {
  mkdirSync(projectDir(root, s.projectId), { recursive: true });
  const path = buildPath(root, s.projectId);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

/** Every project's build state (archived projects left out). */
export function fullBuildList(hive: HiveManager): BuildState[] {
  const root = hive.root();
  if (!root) return [];
  const out: BuildState[] = [];
  for (const p of readProjects(hive)) {
    if (p.archived) continue;
    const s = readBuild(root, p.id);
    if (s) out.push(s);
  }
  return out;
}

const godOf = (hive: HiveLike): string => hive.registry().godId ?? 'god';

type Fail = { ok: false; error: string };

/** Turn Full Build on: an existing project (`projectId`) or a new one named from `goal`. */
export function fullBuildStart(hive: HiveManager, input: unknown, nowIso = new Date().toISOString()): { ok: true; state: BuildState } | Fail {
  const root = hive.root();
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  const r = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const goal = typeof r.goal === 'string' ? r.goal.trim().slice(0, 1200) : '';
  let p: Project | undefined;
  if (typeof r.projectId === 'string' && r.projectId) {
    p = readProjects(hive).find((x) => x.id === r.projectId);
    if (!p) return { ok: false, error: 'no such project' };
  } else {
    if (!goal) return { ok: false, error: 'a project or a goal is needed' };
    const name = (typeof r.name === 'string' && r.name.trim()) ? r.name.trim() : goal.split(/[\n.!?؟]/)[0].slice(0, 60);
    const saved = saveProject(hive, { name, goal, members: [] });
    if (!saved.ok) return saved;
    p = saved.project;
  }
  if (!safeId(p.id)) return { ok: false, error: 'invalid project id' };
  const old = readBuild(root, p.id);
  if (old && (old.phase === 'discuss' || old.phase === 'building')) return { ok: false, error: 'Full Build is already on for this project' };
  ensureProjectFiles(root, p);
  const state = newBuildState(p.id, goal || p.goal, nowIso);
  try { writeBuild(root, state); } catch (e) { return { ok: false, error: String(e) }; }
  const msg = discussRequest({
    projectId: p.id, projectName: p.name, goal: state.goal,
    buildPath: fwd(buildPath(root, p.id)), briefPath: fwd(briefPath(root, p.id)), decisionsPath: fwd(decisionsPath(root, p.id)),
  });
  hive.send({ to: 'god', act: 'request', subject: msg.subject, body: msg.body, work: p.id }, 'human');
  hive.appendLog({ kind: 'fullbuild-start', project: p.id });
  return { ok: true, state };
}

/** Build it (from discuss), or Resume a build the loop guard paused. */
export function fullBuildBuild(hive: HiveManager, projectId: unknown, nowIso = new Date().toISOString()): { ok: true; state: BuildState } | Fail {
  const root = hive.root();
  if (!root || !safeId(projectId)) return { ok: false, error: 'invalid' };
  const s = readBuild(root, projectId);
  if (!s) return { ok: false, error: 'Full Build is not on for this project' };
  const name = readProjects(hive).find((x) => x.id === projectId)?.name ?? projectId;
  const path = fwd(buildPath(root, projectId));
  if (s.phase === 'building' && s.paused) {
    const state: BuildState = { ...s, paused: undefined, noProgress: 0 };
    delete state.paused;
    writeBuild(root, state);
    hive.send({ to: 'god', act: 'request', subject: `Full Build resumed: ${name}`, body: buildStartRequest(state, { projectName: name, buildPath: path }).body, work: projectId }, 'human');
    hive.appendLog({ kind: 'fullbuild-resume', project: projectId });
    return { ok: true, state };
  }
  if (!canStartBuild(s)) return { ok: false, error: 'the spec is not agreed yet' };
  const state: BuildState = { ...s, phase: 'building', started: nowIso, turns: 0, prompts: 0, noProgress: 0, lastDone: 0 };
  writeBuild(root, state);
  const msg = buildStartRequest(state, { projectName: name, buildPath: path });
  hive.send({ to: 'god', act: 'request', subject: msg.subject, body: msg.body, work: projectId }, 'human');
  hive.appendLog({ kind: 'fullbuild-building', project: projectId, items: state.checklist.length });
  return { ok: true, state };
}

export function fullBuildStop(hive: HiveManager, projectId: unknown, nowIso = new Date().toISOString()): { ok: true; state: BuildState } | Fail {
  const root = hive.root();
  if (!root || !safeId(projectId)) return { ok: false, error: 'invalid' };
  const s = readBuild(root, projectId);
  if (!s || (s.phase !== 'discuss' && s.phase !== 'building')) return { ok: false, error: 'Full Build is not running for this project' };
  const state: BuildState = { ...s, phase: 'stopped', stoppedAt: nowIso };
  writeBuild(root, state);
  const name = readProjects(hive).find((x) => x.id === projectId)?.name ?? projectId;
  const msg = stopNotice(name, projectId);
  hive.send({ to: 'god', act: 'request', subject: msg.subject, body: msg.body, work: projectId }, 'human');
  hive.appendLog({ kind: 'fullbuild-stop', project: projectId, phase: s.phase });
  return { ok: true, state };
}

/** Work still moving on the project: an open "doing" card held by another agent (its assignee, or either writer
 *  of a card solved twice before the pick), a temp waiting to start, or mail waiting for the manager (it wakes him
 *  anyway). */
export function workInFlight(hive: HiveLike, projectId: string, projects: Project[]): boolean {
  const god = godOf(hive);
  try { if (hive.inbox(god).length > 0) return true; } catch { /* unreadable inbox: decide on the rest */ }
  try {
    const t = hive.tasks() as { tasks?: unknown } | null;
    const cards = Array.isArray(t?.tasks) ? t.tasks as Array<Record<string, unknown>> : [];
    const s = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
    for (const c of cards) {
      if (!c || c.status !== 'doing' || c.archived === true) continue;
      const holders = [s(c.assignee), ...writersBeforePick(c)].filter((who): who is string => !!who && who !== god);
      for (const who of new Set(holders)) {
        const pid = projectForTask({ id: s(c.id) ?? '', assignee: who, cwd: s(c.cwd), work: s(c.work), project: s(c.project) ?? s(c.projectId) }, projects);
        if (pid === projectId) return true;
      }
    }
  } catch { /* no board: decide on the rest */ }
  const root = hive.root();
  if (root) {
    try {
      const dir = join(root, 'spawn-requests');
      if (existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.json'))) return true;
    } catch { /* ignore */ }
  }
  return false;
}

/**
 * The manager's turn ended. For the one project in building (the oldest started, when several), say
 * what the app does: the text that makes him continue, or null. `viaMail`: his engine has no Stop
 * hook that can continue a turn, so the text goes to him as mail instead (returned null).
 */
export function fullBuildOnStop(hive: HiveLike, agentId: string, opts: { viaMail?: boolean; onReport?: (projectId: string) => void } = {}, nowIso = new Date().toISOString()): string | null {
  try {
    const root = hive.root();
    if (!root) return null;
    const reg = hive.registry();
    if (agentId !== (reg.godId ?? 'god') && !reg.agents[agentId]?.isGod) return null;
    const projects = readProjects(hive as HiveManager);
    const live = projects.map((p) => readBuild(root, p.id)).filter((s): s is BuildState => !!s && s.phase === 'building')
      .sort((a, b) => (a.started ?? '').localeCompare(b.started ?? ''));
    const s = live[0];
    if (!s) return null;
    const { decision, state } = onManagerStop(s, { inFlight: workInFlight(hive, s.projectId, projects), buildPath: fwd(buildPath(root, s.projectId)), nowIso });
    // Write only the app's fields over what is on disk now, so the manager's checklist is never lost.
    const disk = readBuild(root, s.projectId) ?? s;
    writeBuild(root, withAppFields(disk, {
      phase: state.phase, turns: state.turns, prompts: state.prompts, noProgress: state.noProgress, lastDone: state.lastDone,
      approachChanges: state.approachChanges, paused: state.paused, reportAsked: state.reportAsked, finished: state.finished,
    }));
    let text: string | null = null;
    if (decision.kind === 'continue') {
      hive.appendLog({ kind: decision.log, project: s.projectId, turn: state.turns, noProgress: state.noProgress });
      text = decision.text;
    } else if (decision.kind === 'report') {
      hive.appendLog({ kind: 'fullbuild-done', project: s.projectId, turn: state.turns });
      text = decision.text;
      // The owner's phone (main/ipc/phoneAlertsIpc.ts): the final report is being written.
      try { opts.onReport?.(s.projectId); } catch { /* best-effort */ }
    } else if (decision.kind === 'pause') {
      hive.appendLog({ kind: 'fullbuild-paused', project: s.projectId, reason: decision.reason, turn: state.turns });
    }
    if (text && opts.viaMail) {
      hive.send({ to: 'god', act: 'request', subject: `Full Build: keep going (${s.projectId})`, body: text, work: s.projectId }, 'system');
      return null;
    }
    return text;
  } catch { return null; }
}
