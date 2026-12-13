/**
 * AGENTS SET UP SCHEDULED MISSIONS THEMSELVES (0.5.3 batch 3 #6, founder 25
 * Sep 2026: agents must be able to change these settings on their own).
 *
 * An agent writes one JSON request into its own folder,
 *   <hive>/agents/<its id>/connections/requests/<name>.json
 * and main applies it on its next pass through the same store the
 * Automations screen uses. The outcome lands in
 *   <hive>/agents/<its id>/connections/results/<request id>.json
 * and the current picture in
 *   <hive>/connections/state.json
 * next to a README that says all of this to the agents.
 *
 * The rules (Kevin, 25 Sep):
 *   - every request is checked against a strict shape: an unknown op or field
 *     is an error result and nothing is applied;
 *   - every result is removed after 24 hours;
 *   - the requesting agent's id (the folder the request was found in, never a
 *     field the request claims) is in the log line and the result;
 *   - a hostile request (a bad id, a symlink, an oversized file, bad JSON) is
 *     refused, answered with an error, and the file is removed.
 * The request file is always removed once read.
 *
 * SCHEDULED MISSIONS (0.5.5, founder 27 Sep 2026: "god and any agent
 * should be able to create, edit and delete Automations"). mission.add, .edit,
 * .remove and .list go through the same store the Automations screen uses. The guardrails:
 *   - nothing fires more often than every 15 minutes (MISSION_MIN_INTERVAL_MS);
 *   - at most AGENT_MISSION_CAP missions made by agents on a floor;
 *   - an agent changes only the missions it made; the founder's own and the
 *     built in ones are god's to change, nobody else's (MISSION_ADMIN);
 *   - an agent made mission is always a plain dispatch: no heartbeat, no
 *     compact, no autoCompact, and it names a real agent.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeWeekly } from '../shared/weeklySchedule';
import { isTempReceiver } from '../shared/responder';

export const REQUEST_MAX_BYTES = 16 * 1024;
export const RESULT_TTL_MS = 24 * 60 * 60 * 1000;
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const AGENT_ID = /^[A-Za-z0-9._-]{1,80}$/;
/** A receiver: an agent id, or `temp` / `temp:<agent id>` (0.5.6, shared/responder). */
const RECEIVER = /^(temp:)?[A-Za-z0-9._-]{1,80}$/;

export const OPS = ['mission.add', 'mission.edit', 'mission.remove', 'mission.list'] as const;

/** Nothing an agent schedules fires more often than this. */
export const MISSION_MIN_INTERVAL_MS = 15 * 60_000;
/** A week: the longest interval the Automations screen offers. */
export const MISSION_MAX_INTERVAL_MS = 7 * 24 * 60 * 60_000;
/** How many agent made missions a floor may hold. */
export const AGENT_MISSION_CAP = 20;
/** The one agent that may change any mission, the founder's included. */
export const MISSION_ADMIN = 'god';
export type ConnOp = (typeof OPS)[number];

/** The mission fields an agent may set, and each one's type check. The range
 *  of intervalMs and the target are checked in applyRequest, where the error
 *  can say what the floor is and which agents exist. */
const MISSION_FIELDS: Record<string, (v: unknown) => boolean> = {
  label: (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 120,
  body: (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 4000,
  to: (v) => typeof v === 'string' && RECEIVER.test(v),
  intervalMs: (v) => typeof v === 'number' && Number.isInteger(v),
  weekly: (v) => normalizeWeekly(v) !== null,
  enabled: (v) => typeof v === 'boolean'
};

/** Which top level keys each op takes, beside `id` and `op`. */
const OP_KEYS: Record<ConnOp, { required: string[]; optional: string[] }> = {
  'mission.add': { required: ['mission'], optional: [] },
  'mission.edit': { required: ['missionId', 'mission'], optional: [] },
  'mission.remove': { required: ['missionId'], optional: [] },
  'mission.list': { required: [], optional: [] }
};

export type ConnRequest =
  | { id: string; op: 'mission.add'; mission: Record<string, unknown> }
  | { id: string; op: 'mission.edit'; missionId: string; mission: Record<string, unknown> }
  | { id: string; op: 'mission.remove'; missionId: string }
  | { id: string; op: 'mission.list' };

/** A scheduled mission as the store holds it (main/config ScheduledMission),
 *  declared here so this file stays free of Electron for its tests. */
export interface StoredMission {
  id: string;
  label: string;
  intervalMs: number;
  weekly?: { days: number[]; minute: number; zone?: string };
  to: string;
  body: string;
  enabled: boolean;
  autoCompact?: boolean;
  lastFiredAt?: number;
  kind?: 'dispatch' | 'heartbeat' | 'compact';
  quietThresholdMs?: number;
  /** The agent that made it through a request. Absent: the founder's, or built in. */
  createdBy?: string;
}

/** What mission.list and state.json show: no prompt text is withheld, since
 *  missions hold no secret, but the scheduler's internals are left out. */
export function missionSummary(m: StoredMission, from?: string): Record<string, unknown> {
  return {
    id: m.id, label: m.label, to: m.to, body: m.body, enabled: m.enabled,
    ...(m.weekly ? { weekly: m.weekly } : { intervalMs: m.intervalMs }),
    kind: m.kind ?? 'dispatch',
    createdBy: m.createdBy ?? '',
    ...(m.lastFiredAt ? { lastFiredAt: new Date(m.lastFiredAt).toISOString() } : {}),
    ...(from !== undefined ? { canChange: canChangeMission(m, from) } : {})
  };
}

/** god changes any mission; any other agent only the ones it made. */
export function canChangeMission(m: StoredMission, from: string): boolean {
  return from === MISSION_ADMIN || (!!m.createdBy && m.createdBy === from);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function checkFields(o: unknown, allowed: Record<string, (v: unknown) => boolean>, what: string): string | null {
  if (!isObj(o)) return `${what} must be an object`;
  const keys = Object.keys(o);
  if (keys.length === 0) return `${what} is empty`;
  for (const k of keys) {
    if (!(k in allowed)) return `unknown field ${what}.${k}`;
    if (!allowed[k](o[k])) return `bad value for ${what}.${k}`;
  }
  return null;
}

/** Check one parsed request against the strict shape. */
export function validateRequest(raw: unknown): { ok: true; req: ConnRequest } | { ok: false; error: string } {
  if (!isObj(raw)) return { ok: false, error: 'the request must be a JSON object' };
  if (typeof raw.id !== 'string' || !SAFE_ID.test(raw.id)) return { ok: false, error: 'id must match ^[A-Za-z0-9._-]{1,64}$' };
  if (typeof raw.op !== 'string' || !(OPS as readonly string[]).includes(raw.op)) return { ok: false, error: `unknown op; one of ${OPS.join(', ')}` };
  const op = raw.op as ConnOp;
  const spec = OP_KEYS[op];
  for (const k of Object.keys(raw)) {
    if (k === 'id' || k === 'op') continue;
    if (!spec.required.includes(k) && !spec.optional.includes(k)) return { ok: false, error: `unknown field ${k} for ${op}` };
  }
  for (const k of spec.required) if (!(k in raw)) return { ok: false, error: `${op} needs ${k}` };
  if ('missionId' in raw && (typeof raw.missionId !== 'string' || !AGENT_ID.test(raw.missionId))) return { ok: false, error: 'bad missionId' };
  let err: string | null = null;
  if (op === 'mission.add') {
    err = checkFields(raw.mission, MISSION_FIELDS, 'mission');
    const m = raw.mission as Record<string, unknown>;
    if (!err && !('label' in m)) err = 'mission.add needs mission.label';
    if (!err && !('body' in m)) err = 'mission.add needs mission.body';
    if (!err && !('to' in m)) err = 'mission.add needs mission.to';
    if (!err && !('intervalMs' in m) && !('weekly' in m)) err = 'mission.add needs mission.intervalMs or mission.weekly';
  }
  if (op === 'mission.edit') err = checkFields(raw.mission, MISSION_FIELDS, 'mission');
  if (err) return { ok: false, error: err };
  return { ok: true, req: raw as unknown as ConnRequest };
}

export interface ConnResult {
  id: string;
  op: string;
  from: string;
  at: string;
  ok: boolean;
  error?: string;
  missionId?: string;
  /** mission.list: every mission, each saying whether the caller may change it. */
  missions?: Record<string, unknown>[];
}

/** What main does for a request. Injected so a test drives it without Electron. */
export interface ConnDeps {
  hiveRoot: () => string | null;
  /** The state.json body. */
  snapshot: () => Record<string, unknown>;
  log: (event: Record<string, unknown>) => void;
  now: () => number;
  /** Something was applied: tell the open windows. */
  onChanged?: () => void;
  /** The scheduled missions, and the Automations store they are saved through
   *  (merge lastFiredAt, re-arm the scheduler, tell the window). Absent in a
   *  build without the scheduler: every mission op then answers an error. */
  listMissions?: () => StoredMission[];
  saveMissions?: (list: StoredMission[]) => void;
  /** Agent ids a mission may be sent to. Absent: any well formed id. */
  agentIds?: () => string[];
}

function checkMissionSchedule(m: Record<string, unknown>): void {
  if ('intervalMs' in m) {
    const ms = m.intervalMs as number;
    if (ms < MISSION_MIN_INTERVAL_MS) throw new Error(`intervalMs must be at least ${MISSION_MIN_INTERVAL_MS} (15 minutes)`);
    if (ms > MISSION_MAX_INTERVAL_MS) throw new Error(`intervalMs must be at most ${MISSION_MAX_INTERVAL_MS} (7 days)`);
  }
}

function checkMissionTarget(to: string, deps: ConnDeps): void {
  // A temp is hired when the mission fires; a clone of a gone agent is a plain temp.
  if (isTempReceiver(to)) return;
  const ids = deps.agentIds?.();
  if (ids && !ids.includes(to)) throw new Error(`no agent ${to}`);
}

/** The mission ops. */
function applyMissionRequest(
  req: Extract<ConnRequest, { op: 'mission.add' | 'mission.edit' | 'mission.remove' | 'mission.list' }>,
  deps: ConnDeps,
  from: string
): Omit<ConnResult, 'id' | 'op' | 'from' | 'at' | 'ok'> {
  if (!deps.listMissions || !deps.saveMissions) throw new Error('scheduled missions are not available in this build');
  const list = deps.listMissions();
  const mine = (id: string): StoredMission => {
    const m = list.find((x) => x.id === id);
    if (!m) throw new Error(`no mission ${id}`);
    if (!canChangeMission(m, from)) throw new Error(m.createdBy ? `mission ${id} belongs to ${m.createdBy}` : `mission ${id} is the founder's; only ${MISSION_ADMIN} may change it`);
    return m;
  };
  switch (req.op) {
    case 'mission.list':
      return { missions: list.map((m) => missionSummary(m, from)) };
    case 'mission.add': {
      if (list.filter((m) => m.createdBy).length >= AGENT_MISSION_CAP) throw new Error(`agents already hold ${AGENT_MISSION_CAP} missions on this floor; remove one first`);
      checkMissionSchedule(req.mission);
      const f = req.mission as { label: string; body: string; to: string; intervalMs?: number; weekly?: unknown; enabled?: boolean };
      checkMissionTarget(f.to, deps);
      const weekly = f.weekly !== undefined ? normalizeWeekly(f.weekly) ?? undefined : undefined;
      const m: StoredMission = {
        id: `m_${from.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}_${deps.now().toString(36)}`,
        label: f.label.trim(),
        // A weekly mission keeps a day as its interval, like the screen's new one.
        intervalMs: f.intervalMs ?? 86_400_000,
        ...(weekly ? { weekly } : {}),
        to: f.to,
        body: f.body,
        enabled: f.enabled ?? true,
        kind: 'dispatch',
        createdBy: from
      };
      while (list.some((x) => x.id === m.id)) m.id += 'x';
      deps.saveMissions([...list, m]);
      return { missionId: m.id };
    }
    case 'mission.edit': {
      const prior = mine(req.missionId);
      checkMissionSchedule(req.mission);
      if (typeof req.mission.to === 'string') checkMissionTarget(req.mission.to, deps);
      const next: StoredMission = { ...prior, ...(req.mission as Partial<StoredMission>), id: prior.id };
      if (req.mission.weekly !== undefined) next.weekly = normalizeWeekly(req.mission.weekly) ?? undefined;
      // Setting an interval switches a weekly mission back to it, as the screen does.
      else if (req.mission.intervalMs !== undefined) delete next.weekly;
      if (typeof req.mission.label === 'string') next.label = req.mission.label.trim();
      deps.saveMissions(list.map((x) => (x.id === prior.id ? next : x)));
      return { missionId: prior.id };
    }
    case 'mission.remove': {
      mine(req.missionId);
      deps.saveMissions(list.filter((x) => x.id !== req.missionId));
      return { missionId: req.missionId };
    }
  }
}

/** Apply one valid request. Throws with a short reason when it cannot. `from`
 *  is the folder the request was found in, never a field it claims. */
export function applyRequest(req: ConnRequest, deps: ConnDeps, from = ''): Omit<ConnResult, 'id' | 'op' | 'from' | 'at' | 'ok'> {
  return applyMissionRequest(req, deps, from);
}

function writeResult(dir: string, r: ConnResult): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${r.id}.json`);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(r, null, 2) + '\n', { mode: 0o644 });
  renameSync(tmp, file);
}

/** Drop results older than the TTL. */
function sweepResults(dir: string, now: number): void {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    try { if (now - statSync(p).mtimeMs > RESULT_TTL_MS) unlinkSync(p); } catch { /* gone */ }
  }
}

const README = `# Connections: set them up yourself

Afandi Coder applies requests that an agent writes into its OWN folder:

    $AGENT_DIR/connections/requests/<anything>.json

One request per file, at most 16 KB. The app reads it within a few seconds,
removes it, and writes the outcome to

    $AGENT_DIR/connections/results/<request id>.json

Results are removed after 24 hours. The current picture is in
connections/state.json next to this file.

Every request has "id" (letters, digits, dot, dash, underscore; up to 64) and
"op". Any other field, or an unknown op, is refused and nothing is applied.

SCHEDULED MISSIONS (Automations > Schedules): a message sent to an agent on a timer.

  {"id":"r1","op":"mission.add","mission":{"label":"Board update","to":"<agent id>","body":"Run your board update.","intervalMs":43200000}}
      mission fields: label (required), body (required, what the agent is told),
      to (required: an agent id, "temp", or "temp:<agent id>"), intervalMs (at least 900000 = 15 minutes, at most 7 days)
      or weekly {"days":[1,2,3,4,5],"minute":540,"zone":"Asia/Kolkata"} (0 = Sunday; minute of the day, 540 = 09:00; zone is the person's IANA time zone, without it the time is this machine's clock),
      enabled (bool, default true)
      result: missionId
  {"id":"r2","op":"mission.edit","missionId":"m_...","mission":{"enabled":false}}
      the same fields; setting intervalMs switches a weekly mission back to an interval
  {"id":"r3","op":"mission.remove","missionId":"m_..."}
  {"id":"r4","op":"mission.list"}
      result: missions, each with canChange (whether you may edit or remove it)

  Rules: you may change only the missions you made. The founder's own and the
  built in ones are god's to change. At most 20 agent made missions per floor.
  The current list is also in state.json under "missions".

Everything you do here is logged with your agent id, and shows in Automations
(a mission you made says so on its row).
`;

function writeIfChanged(file: string, body: string): void {
  try { if (existsSync(file) && readFileSync(file, 'utf8') === body) return; } catch { /* rewrite */ }
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, body);
  renameSync(tmp, file);
}

/** Write connections/README.md and state.json. Safe to call often. */
export function publishConnectionState(deps: ConnDeps): void {
  const root = deps.hiveRoot();
  if (!root) return;
  const dir = join(root, 'connections');
  writeIfChanged(join(dir, 'README.md'), README);
  writeIfChanged(join(dir, 'state.json'), JSON.stringify(deps.snapshot(), null, 2) + '\n');
}

/** One pass over every agent's requests folder. Returns how many it handled. */
export function processConnectionRequests(deps: ConnDeps): number {
  const root = deps.hiveRoot();
  if (!root) return 0;
  const agentsDir = join(root, 'agents');
  if (!existsSync(agentsDir)) return 0;
  let handled = 0;
  let changed = false;
  for (const from of readdirSync(agentsDir)) {
    if (!AGENT_ID.test(from)) continue;
    const base = join(agentsDir, from, 'connections');
    const reqDir = join(base, 'requests');
    const resDir = join(base, 'results');
    sweepResults(resDir, deps.now());
    if (!existsSync(reqDir)) continue;
    for (const f of readdirSync(reqDir)) {
      if (!f.endsWith('.json')) continue;
      const p = join(reqDir, f);
      const stem = f.slice(0, -5);
      const fallbackId = SAFE_ID.test(stem) ? stem : `bad-${deps.now()}`;
      const at = new Date(deps.now()).toISOString();
      let result: ConnResult;
      // What the request says about itself, once it is known to be a small
      // plain file that parses; a refusal before that names the file only.
      let claimed: { id?: unknown; op?: unknown } = {};
      try {
        const st = lstatSync(p);
        if (!st.isFile()) throw new Error('not a plain file');
        if (st.size > REQUEST_MAX_BYTES) throw new Error(`larger than ${REQUEST_MAX_BYTES} bytes`);
        let parsed: unknown;
        try { parsed = JSON.parse(readFileSync(p, 'utf8')); } catch { throw new Error('not valid JSON'); }
        if (isObj(parsed)) claimed = parsed;
        const v = validateRequest(parsed);
        if (!v.ok) throw new Error(v.error);
        const out = applyRequest(v.req, deps, from);
        result = { id: v.req.id, op: v.req.op, from, at, ok: true, ...out };
        if (v.req.op !== 'mission.list') changed = true;
      } catch (e) {
        const id = typeof claimed.id === 'string' && SAFE_ID.test(claimed.id) ? claimed.id : fallbackId;
        const op = typeof claimed.op === 'string' && (OPS as readonly string[]).includes(claimed.op) ? claimed.op : '';
        result = { id, op, from, at, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      try { unlinkSync(p); } catch { /* already gone */ }
      try { writeResult(resDir, result); } catch { /* the log still says it */ }
      deps.log({ kind: 'connections', from, request: result.id, op: result.op, ok: result.ok, ...(result.error ? { error: result.error } : {}), ...(result.missionId ? { missionId: result.missionId } : {}) });
      handled++;
    }
  }
  if (changed) deps.onChanged?.();
  publishConnectionState(deps);
  return handled;
}
