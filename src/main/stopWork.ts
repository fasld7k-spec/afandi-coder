/**
 * STOP BUTTONS (plan 2026-12-09, Phase 4): "Stop task" on a card, "Stop project" in the project
 * list, "Stop all" in the top bar, and the Resume that undoes each.
 *
 * What a stop does, for every agent in its reach (never the manager, never his prep assistant):
 *  - an agent whose engine honours a hook `continue:false` (Claude, Codex, Grok, Gemini,
 *    Antigravity) is HALTED: it stops at its next hook boundary, i.e. after the current step.
 *    With mode 'now' it also gets one Esc, so it stops at once.
 *  - an agent without such hooks (OpenCode and the rest) cannot stop "after this step": it gets
 *    Esc (twice for OpenCode, whose TUI asks for a second press) and its delivery is paused, so no
 *    new mail starts it again.
 *  - its automatic mail delivery is paused (kept in config like the per-agent switch).
 *  - a running temp in reach is halted (after this step) or killed (now).
 *  - a temp request still waiting in a spawn-requests queue is filed under `.failed` with
 *    `"error": "stopped by owner"`.
 *  - the open cards in reach (todo, doing) go to blocked with a `stopNote`.
 *  - the manager gets one inform from `system` saying what was stopped.
 *  - the Full Build switch of each agent it holds is paused (deps.onStopped); its Resume leaves that pause.
 *  - Stop all also ends the secretary's follow-up runs (deps.onStopAll): headless runs with no terminal to halt.
 *
 * Resume clears the halts and the delivery pauses THIS stop set (a delivery pause the owner had set
 * by hand before stays) and tells the manager. Cards stay blocked: the manager re-plans them.
 * Active stops live in `<hive>/stops.json`, so the buttons show Resume after a restart too.
 *
 * No electron import: the IPC layer (ipc/controlIpc.ts) hands in the live pieces. test/stop-work.test.cjs.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectForTask, type Project } from '../shared/projects';

export type StopMode = 'afterStep' | 'now';
/** `all`, `project:<id>` or `task:<card id>`. */
export type StopScope = string;

export interface StopRecord {
  scope: StopScope;
  mode: StopMode;
  at: string;
  /** Agents halted by this stop (resume unhalts them). */
  halted: string[];
  /** Agents whose delivery this stop paused and that were not paused before. */
  deliveryPaused: string[];
}

export interface StopResult {
  ok: boolean;
  error?: string;
  scope?: StopScope;
  halted: string[];
  escaped: string[];
  killedTemps: string[];
  cancelledRequests: string[];
  blockedCards: string[];
}

interface AgentLike {
  id: string;
  name?: string;
  provider?: string;
  cwd?: string;
  isGod?: boolean;
  isAssistant?: boolean;
  archived?: boolean;
  stopped?: boolean;
}

interface TempLike {
  workerId: string;
  from: string;
  releasing?: boolean;
  request?: Record<string, unknown> | object;
}

interface CardLike { id: string; alias?: string; title?: string; assignee?: string; status?: string; [k: string]: unknown }

export interface StopDeps {
  root(): string | null;
  registry(): { godId: string | null; agents: Record<string, AgentLike> };
  projects(): Project[];
  tasks(): unknown;
  liveWorkers(): Iterable<TempLike>;
  /** The live terminal of an agent, if it has one. */
  ptyForAgent(id: string): string | undefined;
  write(ptyId: string, data: string): void;
  /** Kill a live temp the way workers:stop does (releasing, result 'stopped', kill, teardown). */
  killTemp(workerId: string): void;
  control: {
    halt(id: string): void;
    unhalt(id: string): void;
    shouldHalt(id: string): boolean;
    pauseAutoDelivery(id: string, on: boolean): void;
    isAutoDeliveryPaused(id: string): boolean;
  };
  /** Keep the delivery pauses in config (autoDeliveryPausedAgents). */
  persistDeliveryPauses(add: string[], remove: string[]): void;
  patchTasks(patches: Array<{ id: string; patch: Record<string, unknown> }>): string[];
  send(msg: { to: string; act: 'inform'; subject: string; body: string; work?: string }, from: string): void;
  /** Told, once the stop is recorded, which agents it holds now (halted or delivery paused): Full Build per agent
   *  pauses their switches here (agentBuildStore.ts agentBuildOwnerStop, Ruling 18). */
  onStopped?(agentIds: string[]): void;
  /** Stop all only: what else runs on the owner's behalf ends too (the secretary's follow-up runs, index.ts). */
  onStopAll?(): void;
  /** Esc after a short wait (the second press OpenCode needs). Defaults to setTimeout. */
  later?(fn: () => void, ms: number): void;
  now?(): Date;
}

/** Engines whose hook bridge passes `continue:false` back to the CLI (hookServer halt). */
const HALT_PROVIDERS = new Set(['claude', 'codex', 'grok', 'gemini', 'antigravity']);
export function haltsAtHook(provider: string | undefined): boolean {
  return HALT_PROVIDERS.has(provider ?? 'claude');
}

const STOP_ERROR = 'stopped by owner';
const ESC = '\x1b';

function pathKey(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
function inside(child: unknown, parent: string | undefined): boolean {
  if (typeof child !== 'string' || !parent) return false;
  const c = pathKey(child);
  const p = pathKey(parent);
  return !!c && !!p && (c === p || c.startsWith(`${p}/`));
}
function str(v: unknown): string | undefined { return typeof v === 'string' && v.trim() ? v : undefined; }

function cardList(raw: unknown): CardLike[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks) ? (raw as { tasks: unknown[] }).tasks : [];
  return list.filter((c): c is CardLike => !!c && typeof c === 'object' && typeof (c as CardLike).id === 'string');
}

/** Ids that are never stopped: the manager and his prep assistant. */
function protectedIds(reg: ReturnType<StopDeps['registry']>): Set<string> {
  const out = new Set<string>();
  if (reg.godId) out.add(reg.godId);
  for (const a of Object.values(reg.agents)) if (a.isGod || a.isAssistant) out.add(a.id);
  return out;
}

/** The project a card is on, fed the way the views feed it (projectOfCard). */
function cardProject(card: CardLike, projects: Project[], reg: ReturnType<StopDeps['registry']>): string | undefined {
  const assignee = str(card.assignee);
  return projectForTask({
    id: card.id,
    assignee,
    cwd: str(card.cwd) ?? (assignee ? str(reg.agents[assignee]?.cwd) : undefined),
    work: str(card.work),
    project: str(card.project) ?? str(card.projectId),
  }, projects);
}

/** Does a temp request (its raw JSON) belong to the scope? Who asked does not count: a team member
 *  may be on other projects too, so only the request's own project, folder or card place it. */
function requestInScope(req: Record<string, unknown>, scope: Target, cards: CardLike[], projects: Project[], reg: ReturnType<StopDeps['registry']>): boolean {
  if (scope.kind === 'all') return true;
  const taskId = str(req.taskId);
  if (scope.kind === 'task') {
    return !!taskId && (taskId === scope.card.id || taskId === scope.card.alias);
  }
  const p = scope.project;
  if (str(req.work) === p.id || str(req.project) === p.id || str(req.projectId) === p.id) return true;
  if (p.cwd && inside(req.cwd, p.cwd)) return true;
  if (taskId) {
    const card = cards.find((c) => c.id === taskId || c.alias === taskId);
    if (card && cardProject(card, projects, reg) === p.id) return true;
  }
  return false;
}

type Target =
  | { kind: 'all' }
  | { kind: 'project'; project: Project }
  | { kind: 'task'; card: CardLike };

function scopeKey(t: Target): StopScope {
  return t.kind === 'all' ? 'all' : t.kind === 'project' ? `project:${t.project.id}` : `task:${t.card.id}`;
}

// ─── stops.json ──────────────────────────────────────────────────────────────

function stopsFile(root: string): string { return join(root, 'stops.json'); }

export function readStops(root: string | null): StopRecord[] {
  if (!root) return [];
  try {
    const raw = JSON.parse(readFileSync(stopsFile(root), 'utf8')) as { stops?: unknown };
    const list = Array.isArray(raw?.stops) ? raw.stops : [];
    return list.filter((s): s is StopRecord => !!s && typeof s === 'object' && typeof (s as StopRecord).scope === 'string')
      .map((s) => ({
        scope: s.scope,
        mode: s.mode === 'now' ? 'now' : 'afterStep',
        at: typeof s.at === 'string' ? s.at : '',
        halted: Array.isArray(s.halted) ? s.halted.filter((x): x is string => typeof x === 'string') : [],
        deliveryPaused: Array.isArray(s.deliveryPaused) ? s.deliveryPaused.filter((x): x is string => typeof x === 'string') : [],
      }));
  } catch { return []; }
}

function writeStops(root: string, list: StopRecord[]): void {
  const tmp = `${stopsFile(root)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ stops: list }, null, 2), 'utf8');
  renameSync(tmp, stopsFile(root));
}

// ─── pending temp requests ──────────────────────────────────────────────────

/** Every spawn-requests queue: the orchestrator's (from `god`) and each agent's own folder. */
function queues(root: string, reg: ReturnType<StopDeps['registry']>): Array<{ dir: string; from: string }> {
  const out = [{ dir: join(root, 'spawn-requests'), from: 'god' }];
  for (const id of Object.keys(reg.agents)) out.push({ dir: join(root, 'agents', id, 'spawn-requests'), from: id });
  return out;
}

/** File each waiting request in reach under `.failed` with the stop as its error. Returns the file names moved. */
function cancelRequests(root: string, target: Target, cards: CardLike[], projects: Project[], reg: ReturnType<StopDeps['registry']>, at: string): string[] {
  const moved: string[] = [];
  for (const q of queues(root, reg)) {
    if (!existsSync(q.dir)) continue;
    let files: string[] = [];
    try { files = readdirSync(q.dir).filter((f) => f.endsWith('.json')); } catch { continue; }
    for (const f of files) {
      const fp = join(q.dir, f);
      let raw: Record<string, unknown>;
      try {
        const parsed = JSON.parse(readFileSync(fp, 'utf8')) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        raw = parsed as Record<string, unknown>;
      } catch { continue; } // a torn file is the watcher's to file, not ours
      if (!requestInScope(raw, target, cards, projects, reg)) continue;
      try {
        const failed = join(q.dir, '.failed');
        mkdirSync(failed, { recursive: true });
        writeFileSync(join(failed, f), JSON.stringify({ ...raw, error: STOP_ERROR, stoppedAt: at }, null, 2), 'utf8');
        unlinkSync(fp);
        moved.push(f);
      } catch (e) { console.error('[stop] could not file request', fp, e); }
    }
  }
  return moved;
}

// ─── the stop itself ────────────────────────────────────────────────────────

function emptyResult(error?: string): StopResult {
  return { ok: !error, ...(error ? { error } : {}), halted: [], escaped: [], killedTemps: [], cancelledRequests: [], blockedCards: [] };
}

function run(deps: StopDeps, target: Target, mode: StopMode): StopResult {
  const root = deps.root();
  if (!root) return emptyResult('hive disabled');
  const reg = deps.registry();
  const projects = deps.projects();
  const cards = cardList(deps.tasks());
  const keep = protectedIds(reg);
  const at = (deps.now?.() ?? new Date()).toISOString();
  const later = deps.later ?? ((fn: () => void, ms: number): void => { setTimeout(fn, ms); });
  const res = emptyResult();
  res.scope = scopeKey(target);

  // Temps in reach: by their request (task, project, folder, who asked) or by being on the team.
  const temps = [...deps.liveWorkers()].filter((w) => {
    if (keep.has(w.workerId)) return false;
    if (target.kind === 'task' && target.card.assignee === w.workerId) return true;
    if (target.kind === 'project' && target.project.members.includes(w.workerId)) return true;
    return requestInScope((w.request ?? {}) as Record<string, unknown>, target, cards, projects, reg);
  });
  const tempIds = new Set(temps.map((w) => w.workerId));

  // Lasting agents in reach (temps are handled below).
  let agentIds: string[];
  if (target.kind === 'all') {
    agentIds = Object.values(reg.agents).filter((a) => !a.archived && !a.stopped).map((a) => a.id);
  } else if (target.kind === 'project') {
    agentIds = target.project.members.filter((id) => reg.agents[id]);
  } else {
    agentIds = target.card.assignee && reg.agents[target.card.assignee] ? [target.card.assignee] : [];
  }
  agentIds = agentIds.filter((id) => !keep.has(id) && !tempIds.has(id));

  // What other stops hold already: an agent they hold is this stop's to hold too (so resuming one of
  // them leaves it held), while a halt or pause the owner set by hand before any stop is not ours.
  const others = readStops(root).filter((s) => s.scope !== scopeKey(target));
  const heldHalt = new Set(others.flatMap((s) => s.halted));
  const heldPause = new Set(others.flatMap((s) => s.deliveryPaused));
  const halted: string[] = [];
  const pausedNow: string[] = [];
  const halt = (id: string): void => {
    if (deps.control.shouldHalt(id) && !heldHalt.has(id)) return; // halted by hand: leave it the owner's
    deps.control.halt(id);
    halted.push(id);
  };
  const pauseDelivery = (id: string): void => {
    if (deps.control.isAutoDeliveryPaused(id)) { if (heldPause.has(id)) pausedNow.push(id); return; }
    deps.control.pauseAutoDelivery(id, true);
    pausedNow.push(id);
  };
  const esc = (id: string, twice: boolean): void => {
    const pty = deps.ptyForAgent(id);
    if (!pty) return;
    try { deps.write(pty, ESC); } catch { /* terminal gone */ }
    if (twice) later(() => { try { deps.write(pty, ESC); } catch { /* gone */ } }, 300);
    res.escaped.push(id);
  };

  for (const id of agentIds) {
    const provider = reg.agents[id]?.provider;
    if (haltsAtHook(provider)) {
      halt(id);
      if (mode === 'now') esc(id, false);
    } else {
      // No hook to stop at: Esc now, whatever the mode.
      esc(id, provider === 'opencode');
    }
    // A stopped task leaves the assignee's mail alone: the manager may give it other work.
    if (target.kind !== 'task') pauseDelivery(id);
  }

  for (const w of temps) {
    if (w.releasing) continue;
    if (mode === 'now') {
      try { deps.killTemp(w.workerId); res.killedTemps.push(w.workerId); } catch (e) { console.error('[stop] kill temp failed', w.workerId, e); }
    } else {
      const provider = reg.agents[w.workerId]?.provider ?? str((w.request as Record<string, unknown> | undefined)?.provider);
      if (haltsAtHook(provider)) halt(w.workerId);
      else { esc(w.workerId, provider === 'opencode'); pauseDelivery(w.workerId); }
    }
  }
  if (pausedNow.length) deps.persistDeliveryPauses(pausedNow.filter((id) => !heldPause.has(id)), []);
  res.halted = halted;

  res.cancelledRequests = cancelRequests(root, target, cards, projects, reg, at);

  // Cards: the one card, or every open card in reach.
  const modeText = mode === 'now' ? 'at once' : 'after the current step';
  const note = `Stopped by the owner ${modeText} (${at}).`;
  const open = (c: CardLike) => c.status === 'todo' || c.status === 'doing';
  const hit = target.kind === 'task' ? [target.card].filter((c) => c.status !== 'done')
    : target.kind === 'project' ? cards.filter((c) => open(c) && cardProject(c, projects, reg) === target.project.id)
      : cards.filter(open);
  if (hit.length) {
    try { res.blockedCards = deps.patchTasks(hit.map((c) => ({ id: c.id, patch: { status: 'blocked', stopNote: note } }))); }
    catch (e) { console.error('[stop] could not block cards', e); }
  }

  // Remember it, merged with an earlier stop of the same scope.
  const stops = readStops(root);
  const key = scopeKey(target);
  const prev = stops.find((s) => s.scope === key);
  const rec: StopRecord = {
    scope: key, mode, at,
    halted: [...new Set([...(prev?.halted ?? []), ...halted])],
    deliveryPaused: [...new Set([...(prev?.deliveryPaused ?? []), ...pausedNow])],
  };
  try { writeStops(root, [...stops.filter((s) => s.scope !== key), rec]); } catch (e) { console.error('[stop] stops.json', e); }
  const held = [...new Set([...halted, ...pausedNow])];
  if (held.length) { try { deps.onStopped?.(held); } catch (e) { console.error('[stop] onStopped', e); } }
  if (target.kind === 'all') { try { deps.onStopAll?.(); } catch (e) { console.error('[stop] onStopAll', e); } }

  // Tell the manager.
  const nameOf = (id: string) => reg.agents[id]?.name ? `${reg.agents[id].name} (${id})` : id;
  const what = target.kind === 'all' ? 'every agent on the floor except you'
    : target.kind === 'project' ? `project "${target.project.name}" (${target.project.id})`
      : `task ${target.card.id}${target.card.title ? ` "${target.card.title}"` : ''}`;
  const lines = [
    `The owner stopped ${what}, ${modeText}. You keep running.`,
    halted.length ? `Halted: ${halted.map(nameOf).join(', ')}.` : '',
    res.escaped.length ? `Interrupted with Esc: ${res.escaped.map(nameOf).join(', ')}.` : '',
    res.killedTemps.length ? `Temps stopped: ${res.killedTemps.join(', ')}.` : '',
    res.cancelledRequests.length ? `Waiting temp requests cancelled (in .failed, "${STOP_ERROR}"): ${res.cancelledRequests.join(', ')}.` : '',
    res.blockedCards.length ? `Cards moved to blocked: ${res.blockedCards.join(', ')}.` : '',
    'Do not restart this work or hand it to someone else until the owner resumes it or tells you to.',
  ].filter(Boolean);
  try {
    deps.send({
      to: 'god', act: 'inform', subject: `Stopped by the owner: ${what}`, body: lines.join('\n'),
      ...(target.kind === 'project' ? { work: target.project.id } : target.kind === 'task' ? { work: target.card.id } : {}),
    }, 'system');
  } catch (e) { console.error('[stop] could not tell the manager', e); }
  return res;
}

function normMode(mode: unknown): StopMode { return mode === 'now' ? 'now' : 'afterStep'; }

/** Stop one project, or `'all'`: every agent but the manager. */
/** Whether `projectId` means every project: '*' always, 'all' unless a real project has that id. */
function meansAll(deps: StopDeps, projectId: unknown): boolean {
  return projectId === '*' || (projectId === 'all' && !deps.projects().some((p) => p.id === 'all'));
}

export function stopProject(deps: StopDeps, projectId: unknown, mode: unknown): StopResult {
  if (meansAll(deps, projectId)) return run(deps, { kind: 'all' }, normMode(mode));
  if (typeof projectId !== 'string' || !projectId) return emptyResult('invalid project');
  const project = deps.projects().find((p) => p.id === projectId);
  if (!project) return emptyResult('no such project');
  return run(deps, { kind: 'project', project }, normMode(mode));
}

/** Stop one card: halt its assignee, cancel the temps on it, block the card. */
export function stopTask(deps: StopDeps, taskId: unknown, mode: unknown): StopResult {
  if (typeof taskId !== 'string' || !taskId) return emptyResult('invalid task');
  const card = cardList(deps.tasks()).find((c) => c.id === taskId || c.alias === taskId);
  if (!card) return emptyResult('no such task');
  if (card.status === 'done') return emptyResult('task is done');
  return run(deps, { kind: 'task', card }, normMode(mode));
}

/** Undo a stop: unhalt what it halted, un-pause the delivery it paused, tell the manager. */
function resumeScope(deps: StopDeps, key: StopScope, what: string, work?: string): { ok: boolean; error?: string; resumed: string[] } {
  const root = deps.root();
  if (!root) return { ok: false, error: 'hive disabled', resumed: [] };
  const stops = readStops(root);
  // Resuming everything also lifts every narrower stop.
  const lifted = key === 'all' ? stops : stops.filter((s) => s.scope === key);
  if (!lifted.length) return { ok: true, resumed: [] };
  const rest = stops.filter((s) => !lifted.includes(s));
  // An agent still held by another stop stays held.
  const stillHalted = new Set(rest.flatMap((s) => s.halted));
  const stillPaused = new Set(rest.flatMap((s) => s.deliveryPaused));
  const resumed = new Set<string>();
  for (const id of new Set(lifted.flatMap((s) => s.halted))) {
    if (stillHalted.has(id)) continue;
    deps.control.unhalt(id);
    resumed.add(id);
  }
  const unpause: string[] = [];
  for (const id of new Set(lifted.flatMap((s) => s.deliveryPaused))) {
    if (stillPaused.has(id)) continue;
    deps.control.pauseAutoDelivery(id, false);
    unpause.push(id);
    resumed.add(id);
  }
  if (unpause.length) deps.persistDeliveryPauses([], unpause);
  try { writeStops(root, rest); } catch (e) { console.error('[stop] stops.json', e); }
  const reg = deps.registry();
  const names = [...resumed].map((id) => reg.agents[id]?.name ?? id);
  try {
    deps.send({
      to: 'god', act: 'inform', subject: `Resumed by the owner: ${what}`,
      body: [`The owner resumed ${what}.`, names.length ? `Free to work again: ${names.join(', ')}.` : '',
        'Cards the stop moved to blocked are still blocked: move them back when you hand the work out again.'].filter(Boolean).join('\n'),
      ...(work ? { work } : {}),
    }, 'system');
  } catch (e) { console.error('[stop] could not tell the manager', e); }
  return { ok: true, resumed: [...resumed] };
}

export function resumeProject(deps: StopDeps, projectId: unknown): { ok: boolean; error?: string; resumed: string[] } {
  if (meansAll(deps, projectId)) return resumeScope(deps, 'all', 'all work on the floor');
  if (typeof projectId !== 'string' || !projectId) return { ok: false, error: 'invalid project', resumed: [] };
  const p = deps.projects().find((x) => x.id === projectId);
  return resumeScope(deps, `project:${projectId}`, p ? `project "${p.name}" (${p.id})` : `project ${projectId}`, projectId);
}

export function resumeTask(deps: StopDeps, taskId: unknown): { ok: boolean; error?: string; resumed: string[] } {
  if (typeof taskId !== 'string' || !taskId) return { ok: false, error: 'invalid task', resumed: [] };
  return resumeScope(deps, `task:${taskId}`, `task ${taskId}`, taskId);
}

/** After a restart the halts and delivery pauses of the stops still in force are set again
 *  (control state lives in memory; delivery pauses are in config already, set here too to be sure). */
export function reapplyStops(deps: StopDeps): void {
  for (const s of readStops(deps.root())) {
    for (const id of s.halted) deps.control.halt(id);
    for (const id of s.deliveryPaused) deps.control.pauseAutoDelivery(id, true);
  }
}

/** Most agents one release takes, and the longest reason it carries. */
const RELEASE_MAX = 64;
const RELEASE_WHY_MAX = 200;

/** Every agent held now: by an active stop (halted or its delivery paused), or with its automatic delivery paused
 *  (the owner's own switch included). Sorted, once each. A meeting asks this before it starts (owner, 12 Dec 2026:
 *  a meeting opened under an old Stop all and most members never got the question). */
export function heldAgents(deps: StopDeps): string[] {
  const out = new Set<string>();
  for (const s of readStops(deps.root())) for (const id of [...s.halted, ...s.deliveryPaused]) out.add(id);
  for (const id of Object.keys(deps.registry().agents)) if (deps.control.isAutoDeliveryPaused(id)) out.add(id);
  return [...out].sort();
}

/**
 * Let some agents work while the rest of the floor stays stopped («ينبهني ويرفعه عن الأعضاء», owner, 12 Dec 2026):
 * each id leaves every stop's `halted` and `deliveryPaused` (the stops themselves stay), is unhalted if it was halted
 * and has its delivery switched back on (in config too) if it was paused. The manager is told once, with `why` (the
 * meeting's question, cut short by the renderer) as the meeting it is for. `released`: the ids that were held (an id
 * nobody held is no release and no mail).
 */
export function releaseAgents(deps: StopDeps, ids: unknown, why: unknown): { ok: boolean; error?: string; released: string[] } {
  if (!Array.isArray(ids) || !ids.length || ids.length > RELEASE_MAX || !ids.every((id) => typeof id === 'string' && !!id.trim())) {
    return { ok: false, error: 'invalid ids', released: [] };
  }
  if (why !== undefined && (typeof why !== 'string' || why.length > RELEASE_WHY_MAX)) return { ok: false, error: 'invalid reason', released: [] };
  const root = deps.root();
  if (!root) return { ok: false, error: 'hive disabled', released: [] };
  const want = [...new Set(ids as string[])];
  const stops = readStops(root);
  const inStopHalt = new Set(stops.flatMap((s) => s.halted));
  const inStopPause = new Set(stops.flatMap((s) => s.deliveryPaused));
  const released: string[] = [];
  const unpause: string[] = [];
  for (const id of want) {
    const halted = inStopHalt.has(id) || deps.control.shouldHalt(id);
    const paused = inStopPause.has(id) || deps.control.isAutoDeliveryPaused(id);
    if (!halted && !paused) continue;
    if (halted) deps.control.unhalt(id);
    if (paused) { deps.control.pauseAutoDelivery(id, false); unpause.push(id); }
    released.push(id);
  }
  if (!released.length) return { ok: true, released: [] };
  if (unpause.length) deps.persistDeliveryPauses([], unpause);
  const gone = new Set(released);
  const kept = stops.map((s) => ({
    ...s, halted: s.halted.filter((id) => !gone.has(id)), deliveryPaused: s.deliveryPaused.filter((id) => !gone.has(id)),
  }));
  if (stops.length) { try { writeStops(root, kept); } catch (e) { console.error('[stop] stops.json', e); } }
  const reg = deps.registry();
  const names = released.map((id) => reg.agents[id]?.name ?? id).join(', ');
  const reason = typeof why === 'string' && why.trim() ? `the meeting «${why.trim()}»` : 'a meeting';
  try {
    deps.send({
      to: 'god', act: 'inform', subject: `Released by the owner: ${names}`,
      body: [
        `The owner let these agents work for ${reason}: ${names}.`,
        stops.length ? 'The rest of the floor is still stopped: do not hand work to anyone the stop still holds.' : '',
      ].filter(Boolean).join('\n'),
    }, 'system');
  } catch (e) { console.error('[stop] could not tell the manager', e); }
  return { ok: true, released };
}

/** The owner's active stop that holds this agent (halted or its delivery paused), or null.
 *  The manager cannot lift it: only the owner's Resume does (9 Dec 2026, the manager kept
 *  writing to stopped agents and asking to resume them, and nothing told him why it did nothing). */
export function ownerStopOf(root: string | null, agentId: string): StopRecord | null {
  for (const s of readStops(root)) {
    if (s.halted.includes(agentId) || s.deliveryPaused.includes(agentId)) return s;
  }
  return null;
}

/** The words the manager reads when an agent he wrote to, or asked to resume, is under the owner's stop. */
export function ownerStopNote(s: StopRecord, agentName: string): string {
  const where = s.scope === 'all' ? 'Stop all' : s.scope.startsWith('project:') ? 'Stop project' : 'Stop task';
  return `${agentName} is stopped by the owner (${where}, ${s.at.slice(11, 16)} UTC). Mail waits and a resume from you does nothing: only the owner's Resume button lifts it. If the owner told you to continue, tell them in one line to press Resume (top bar, or on the project or card), and wait.`;
}
