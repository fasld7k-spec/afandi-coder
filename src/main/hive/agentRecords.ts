/**
 * Edits to an agent's registry row: role, sleep, archive, stop, hold, rename, sessions, exits.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pushRefusedSession, pushSessionHistory } from '../../shared/resumeKey';
import { isDurableRole } from '../../shared/agentRole';
import { sessionIdFits } from '../../shared/resumeStore';
import { holdsRestore, nextQuickExits, sweptByOldStartup, type RestoreHold } from '../../shared/agentLive';
import type { AgentMeta, SettledInbox, HiveMessage } from './types';
import { stamp, pruneCrashLogs } from './helpers';
import type { HiveManager } from '../hive';
import { noteFailure } from '../../core/failureLog';

/** Update the durable job string (hire role) without respawning. Refreshes
 *  registry.json + identity.md so the floor editor and the hive stay aligned. */
export function patchAgentRole(this: HiveManager, id: string, role: string): { ok: boolean; error?: string } {
  const root = this.root();
  if (!root) return { ok: false, error: 'hive disabled' };
  const next = role.trim();
  if (!next) return { ok: false, error: 'empty role' };
  try {
    const reg = this.registry();
    const agent = reg.agents[id];
    if (!agent) return { ok: false, error: 'unknown agent' };
    if (agent.role === next) return { ok: true };
    agent.role = next;
    agent.lastSeen = Date.now();
    this.writeJson(join(root, 'registry.json'), reg);
    writeFileSync(join(this.agentDir(id), 'identity.md'), this.identityText(agent), 'utf8');
    this.appendLog({ kind: 'role', agentId: id, role: next });
    this.commit(`hive: role ${id}`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Flip an agent's archived flag and persist the registry. Closing a terminal
 * tab archives the agent (retained + flagged, NOT deleted); a (re)spawn clears
 * it. No-op if the agent isn't registered or the flag is already set the way
 * asked. Best-effort — never throws, so a dying PTY/kill handler can't crash.
 */
/** Sleep keeps identity, conversation and workspace; it is never an archive. */
export function setSleeping(this: HiveManager, id: string, sleeping: boolean): void {
  const root = this.root();
  if (!root) return;
  const reg = this.registry();
  const a = reg.agents[id];
  if (!a || a.sleeping === sleeping) return;
  a.sleeping = sleeping;
  if (sleeping) { a.stopped = false; a.status = 'idle'; }
  this.atomicWriteJson(join(root, 'registry.json'), reg);
  this.appendLog({ kind: 'agent-sleep', agentId: id, sleeping });
}

/**
 * A roster employee who has never started here has no registry row (ensureAgent writes it at the first start), and
 * mail to an id with no row is dropped and bounced to god (router routeMessage/deliver), nor may it wake anyone
 * (localDemandAllowed). This writes the row as a sleeping employee's, with the inbox and outbox, so mail to it is
 * filed and wakes it through the normal demand start, which then upserts the row as any start does. Called by the
 * router for mail to such an employee (routeMessage, through the app's rosterEnroll) and for a meeting member seated
 * from the roster (main/meetingStore.ts). False, and nothing written, when a row exists already,
 * the hive is off or the write failed. Never throws.
 */
export function enrollSleeping(this: HiveManager, meta: AgentMeta): boolean {
  const root = this.root();
  if (!root || !meta?.id) return false;
  try {
    const reg = this.registry();
    if (reg.agents[meta.id]) return false;
    const dir = this.agentDir(meta.id);
    mkdirSync(join(dir, 'inbox', '.done'), { recursive: true });
    mkdirSync(join(dir, 'outbox', '.sent'), { recursive: true });
    reg.agents[meta.id] = {
      id: meta.id, name: meta.name || meta.id, cwd: meta.cwd ?? '', capabilities: meta.capabilities ?? [],
      ...(meta.provider ? { provider: meta.provider } : {}),
      // Only a lasting role: a caption («on standby») is a status, and the row's role outlives it.
      ...(meta.role && isDurableRole(meta.role) ? { role: meta.role } : {}),
      status: 'idle', sleeping: true, archived: false, stopped: false, lastSeen: Date.now()
    };
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    this.appendLog({ kind: 'agent-enrolled', agentId: meta.id, name: meta.name, sleeping: true });
    return true;
  } catch (e) {
    noteFailure('agentRecords.enrollSleeping', e);
    return false;
  }
}

export function setArchived(this: HiveManager, id: string, archived: boolean): void {
  const root = this.root();
  if (!root) return;
  try {
    const reg = this.registry();
    const agent = reg.agents[id];
    if (!agent || agent.archived === archived) return;
    agent.archived = archived;
    agent.lastSeen = Date.now();
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    this.appendLog({ kind: 'archive', agentId: id, archived });
    this.commit(`hive: ${archived ? 'archive' : 'unarchive'} ${id}`);
  } catch (e) { noteFailure('agentRecords.setArchived', e); /* best-effort — never crash a lifecycle handler */ }
}

/**
 * Mark an agent stopped (no terminal, nobody chose it) or not, and optionally
 * hold it back from the next automatic restore. Same contract as setArchived:
 * best effort, never throws. See src/shared/agentLive.ts.
 */
export function setStopped(this: HiveManager, id: string, stopped: boolean, hold?: RestoreHold): void {
  const root = this.root();
  if (!root) return;
  try {
    const reg = this.registry();
    const agent = reg.agents[id];
    if (!agent) return;
    if (!!agent.stopped === stopped && (hold === undefined || agent.restoreHold === hold)) return;
    agent.stopped = stopped;
    if (hold !== undefined) agent.restoreHold = hold;
    agent.lastSeen = Date.now();
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    this.appendLog({ kind: 'stopped', agentId: id, stopped, ...(hold ? { hold } : {}) });
    this.commit(`hive: ${stopped ? 'stopped' : 'unstopped'} ${id}`);
  } catch (e) { noteFailure('agentRecords.setStopped', e); /* best-effort — never crash a lifecycle handler */ }
}

/**
 * Count a run that ended on its own, and hold the agent back from the next
 * automatic restore once QUICK_EXITS_TO_HOLD short runs come in a row (a
 * crash loop). `null` clears the count (a person's Stop, or a run that has
 * lasted). Returns whether the agent is now held.
 */
export function noteEndedOnItsOwn(this: HiveManager, id: string, ranMs: number | null): boolean {
  const root = this.root();
  if (!root) return false;
  try {
    const reg = this.registry();
    const agent = reg.agents[id];
    if (!agent) return false;
    const next = ranMs === null ? 0 : nextQuickExits(agent.quickExits, ranMs);
    const hold = holdsRestore(next);
    if ((agent.quickExits ?? 0) === next && (!hold || agent.restoreHold === 'crash-loop')) return hold;
    agent.quickExits = next;
    if (hold) agent.restoreHold = 'crash-loop';
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    if (hold) this.appendLog({ kind: 'restore-hold', agentId: id, hold: 'crash-loop', quickExits: next });
    return hold;
  } catch { return false; }
}

/**
 * The one time move of 0.5.7 archived flags to the 0.5.8 meaning (see
 * sweptByOldStartup). `endedIn057` is what 0.5.7's restore-gate.json held;
 * `onFloor` is the cards on the floor in roster.json (floorCardIds).
 * Runs once per registry, before the startup marks stopped agents. Returns how
 * many agents moved; 0 on a registry already moved.
 */
export function migrateArchivedMeaning(this: HiveManager, endedIn057: readonly string[], onFloor: readonly string[] = []): number {
  const root = this.root();
  if (!root) return 0;
  try {
    const reg = this.registry();
    if (reg.archivedMeaning === 'person') return 0;
    const ids = sweptByOldStartup(reg.agents, reg.godId, endedIn057, onFloor);
    for (const id of ids) { reg.agents[id].archived = false; reg.agents[id].stopped = true; }
    reg.archivedMeaning = 'person';
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    this.appendLog({ kind: 'archived-meaning-migrated', stopped: ids.length });
    this.commit(`hive: ${ids.length} swept agent(s) marked stopped, not archived (0.5.8)`);
    return ids.length;
  } catch { return 0; }
}

/**
 * Move every unread message in an agent's inbox to inbox/.done — the agent has
 * finished with the whole mailbox (an ephemeral worker that signaled done), so
 * nothing left in it is pending any more. Workers rarely file their own work
 * order before signaling done, and a worker id is reused on every re-hire of
 * the same name (`worker-<request name>`), so without this each new incarnation
 * boots into its predecessors' stale orders: it is told to "work everything
 * still pending", spends its first turns re-triaging tasks its memory says are
 * finished, and the inbox-wake watchdog reads the oldest of those as mail that
 * has been unanswered for days.
 *
 * Only mail that was already there when the worker signaled done is finished
 * with: `before` is that signal's timestamp, and a message created after it
 * (a follow-up question from god that crossed the worker's done) is left in
 * place, still pending, for whoever picks the mailbox up next. Without the
 * cut-off such a message was filed as read and nobody ever saw it. Messages
 * whose `created_at` is unreadable fall back to the file's mtime.
 *
 * Returns what happened — how many were filed, how many were kept, and the
 * filed messages that asked for something (`request` / `query`), so the
 * caller can tell their sender that no answer is coming. Best-effort — never
 * throws, so the release path that calls it can't be crashed by a
 * half-written file.
 *
 * `only` (0.5.6) narrows it to the named message ids: the app files the
 * mail a wake printed in full when that turn ends (main/wakeFiling.ts), and
 * everything else in the inbox is left where it is.
 */
export function settleInbox(this: HiveManager, id: string, before = Number.POSITIVE_INFINITY, only?: ReadonlySet<string>): SettledInbox {
  const out: SettledInbox = { moved: 0, kept: 0, unanswered: [] };
  const root = this.root();
  if (!root) return out;
  const inbox = join(root, 'agents', id, 'inbox');
  if (!existsSync(inbox)) return out;
  let files: string[];
  try { files = readdirSync(inbox).filter((f) => f.endsWith('.json')); } catch { return out; }
  if (files.length === 0) return out;
  const done = join(inbox, '.done');
  try { mkdirSync(done, { recursive: true }); } catch { return out; }
  for (const f of files) {
    // An inbox file is `<message id>.json` (deliver).
    if (only && !only.has(f.slice(0, -'.json'.length))) continue;
    const fp = join(inbox, f);
    let msg: Partial<HiveMessage> = {};
    try { msg = JSON.parse(readFileSync(fp, 'utf8')) as Partial<HiveMessage>; } catch { /* half-written: file it by mtime */ }
    let at = Date.parse(msg.created_at ?? '');
    if (!Number.isFinite(at)) { try { at = statSync(fp).mtimeMs; } catch { at = 0; } }
    if (at > before) { out.kept++; continue; }
    // A rename that fails (EPERM on a file another process holds) leaves the
    // message where it was — still pending, exactly the pre-settle state.
    try { renameSync(fp, join(done, f)); out.moved++; } catch { continue; }
    if (msg.act === 'request' || msg.act === 'query') {
      out.unanswered.push({
        id: msg.id ?? f, act: msg.act, from: msg.from ?? 'unknown', subject: msg.subject ?? '',
        conversation: msg.conversation ?? ''
      });
    }
  }
  if (out.moved > 0) {
    try {
      this.appendLog({ kind: 'inbox-settled', agentId: id, count: out.moved, ...(only ? { why: 'turn-end' } : {}) });
      this.commit(only ? `hive: file ${out.moved} message(s) of ${id} at its turn end` : `hive: settle inbox of ${id} (${out.moved} unread)`);
    } catch { /* best-effort */ }
  }
  return out;
}

/**
 * Change an agent's display name without changing its durable identity.
 * The registry key, agent directory, session id, and every mailbox path remain
 * keyed by `id`; only the human-facing name is updated.
 *
 * `fleet.json` is patched in the same operation so god's next prompt receives
 * the new name immediately rather than waiting for the periodic fleet refresh.
 */
/**
 * Put an agent on hold, or take it off, and tell Michael immediately.
 *
 * `fleet.json` is patched in the same operation for the same reason
 * `renameAgent` does it: god's roster is injected from that file on its next
 * prompt, and waiting up to 8s for the periodic refresh means one more
 * dispatch can still land on someone the human has just claimed.
 */
export function setAgentHold(this: HiveManager, id: string, hold: boolean): { ok: boolean; onHold?: boolean; error?: string } {
  const root = this.root();
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  try {
    const reg = this.registry();
    const agent = reg.agents[id];
    if (!agent) return { ok: false, error: 'Agent not found' };
    if (!!agent.onHold === hold) return { ok: true, onHold: hold };

    agent.onHold = hold;
    this.writeJson(join(root, 'registry.json'), reg);
    // The rail draws the 1:1 chip from the store's copy; a hold set from the
    // agent screen or the menu reaches every surface
    // through this push, not only the screen that is open (Pam's audit 4).
    this.emit?.('hive:agentHold', { agentId: id, onHold: hold });

    const fleetPath = join(root, 'fleet.json');
    if (existsSync(fleetPath)) {
      try {
        const fleet = this.readJson<{ agents?: Array<{ id?: string; onHold?: boolean }> }>(fleetPath, {});
        if (Array.isArray(fleet.agents)) {
          const row = fleet.agents.find((candidate) => candidate.id === id);
          if (row) { row.onHold = hold; this.writeJson(fleetPath, fleet); }
        }
      } catch { /* fleet is a cache — the registry above is the record */ }
    }
    this.appendLog({ kind: 'agent-hold', id, onHold: hold });
    return { ok: true, onHold: hold };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function renameAgent(this: HiveManager, id: string, name: string): { ok: boolean; name?: string; error?: string } {
  const root = this.root();
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };

  const nextName = name.trim();
  if (!nextName) return { ok: false, error: 'Name is required' };

  try {
    const reg = this.registry();
    const agent = reg.agents[id];
    if (!agent) return { ok: false, error: 'Agent not found' };
    if (agent.name === nextName) return { ok: true, name: nextName };

    const previousName = agent.name;
    agent.name = nextName;
    this.writeJson(join(root, 'registry.json'), reg);

    // fleet.json is ephemeral and may not exist yet. When it does, keep its
    // display name in lockstep with the registry so rosterContext() is fresh.
    const fleetPath = join(root, 'fleet.json');
    if (existsSync(fleetPath)) {
      try {
        const fleet = this.readJson<{ agents?: Array<{ id?: string; name?: string }> }>(fleetPath, {});
        if (Array.isArray(fleet.agents)) {
          const row = fleet.agents.find((candidate) => candidate.id === id);
          if (row) {
            row.name = nextName;
            this.writeJson(fleetPath, fleet);
          }
        }
      } catch { /* periodic snapshot will repair a malformed/stale fleet file */ }
    }

    this.appendLog({ kind: 'rename', agentId: id, previousName, name: nextName });
    this.commit(`hive: rename ${id}`);
    return { ok: true, name: nextName };
  } catch {
    return { ok: false, error: 'Could not rename agent' };
  }
}

/**
 * Persist the agent's Claude Code session_id (Lane A #6.6a). Captured from hook
 * payloads; written only when it actually changes (a new session), so this is a
 * no-op on the vast majority of hook events. The id is the `--resume` key for
 * idempotent resume after a crash/restart AND the accounting/dedup key for cost
 * samples. Best-effort — never throws into a hook handler.
 */
export function recordSession(this: HiveManager, agentId: string, sessionId: string): void {
  const root = this.root();
  if (!root || !sessionId) return;
  try {
    const reg = this.registry();
    // Own entries only: the id comes from a hook payload, and '__proto__' must not reach Object.prototype.
    const agent = Object.hasOwn(reg.agents, agentId) ? reg.agents[agentId] : undefined;
    if (!agent || agent.sessionId === sessionId) return; // unknown agent or unchanged → no write
    // Never a key the agent's engine refuses on sight (a Claude child's hook under an OpenCode agent).
    if (!sessionIdFits(agent.provider, sessionId)) return;
    agent.sessionHistory = pushSessionHistory(agent.sessionHistory, agent.sessionId);
    agent.sessionId = sessionId;
    agent.lastSeen = Date.now();
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    this.appendLog({ kind: 'session', agentId, sessionId });
    this.commit(`hive: session ${agentId}`);
  } catch (e) { noteFailure('agentRecords.recordSession', e); /* best-effort — never crash a hook handler */ }
}

/**
 * The CLI refused to reopen this session (shared/resumeRetry.ts): never offer
 * it to a restart again, so the next wake, restart or restore starts fresh or
 * resumes a session that still opens, instead of the same refusal. Best
 * effort, never throws.
 */
export function refuseSession(this: HiveManager, agentId: string, sessionId: string): void {
  const root = this.root();
  if (!root || !sessionId) return;
  try {
    const reg = this.registry();
    const agent = Object.hasOwn(reg.agents, agentId) ? reg.agents[agentId] : undefined;
    if (!agent || agent.refusedSessions?.[0] === sessionId) return;
    agent.refusedSessions = pushRefusedSession(agent.refusedSessions, sessionId);
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    this.appendLog({ kind: 'session-refused', agentId, sessionId });
  } catch (e) { noteFailure('agentRecords.refuseSession', e); /* best-effort */ }
}

/**
 * Record an agent's process exit so a death has a durable cause.
 *
 * Before this, an agent killed by its provider crashing was archived with
 * `{kind:'archive', agentId, archived:true}` and NOTHING else — no exit code,
 * no signal, no output. A two-second SIGILL death and a completed agent were
 * indistinguishable in the only record the hive keeps, and the crash banner
 * lived solely in a UI terminal pane. Observed live 2026-08-24: Michael's
 * `claude` CLI panicked 923ms into startup and left no trace on disk.
 *
 * Split by design:
 *   - log.jsonl  gets structured, non-sensitive fields (code, signal, path).
 *   - crashes/   gets the raw tail, and is gitignored — see ensureHive.
 * A normal exit writes nothing at all; this is a diagnostic, not an audit log.
 * The tail file is written 0600 and crashes/ is capped at MAX_CRASH_LOGS
 * files, oldest dropped first (public #458).
 */
export function recordAgentExit(this: HiveManager,
  agentId: string,
  info: { exitCode?: number; signal?: number; tail?: string; command?: string }
): void {
  const root = this.root();
  if (!root) return;
  const { exitCode, signal, tail, command } = info;
  // A signal means killed (SIGILL/SIGSEGV/SIGKILL); node-pty reports exitCode 0
  // in that case, so signal must be checked independently of the code.
  const abnormal = (typeof signal === 'number' && signal !== 0) || (typeof exitCode === 'number' && exitCode !== 0);
  if (!abnormal) return;

  let tailPath: string | null = null;
  if (tail && tail.length) {
    try {
      const dir = join(root, 'crashes');
      mkdirSync(dir, { recursive: true });
      // Colons are illegal in filenames on Windows and awkward everywhere.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safeId = agentId.replace(/[^A-Za-z0-9._-]/g, '_');
      const p = join(dir, `${stamp}-${safeId}.log`);
      const header = [
        `agent:    ${agentId}`,
        `exitCode: ${String(exitCode)}`,
        `signal:   ${String(signal)}`,
        command ? `command:  ${command}` : null,
        `captured: ${new Date().toISOString()}`,
        `--- last ${tail.length} bytes of pty output ---`,
        ''
      ].filter(Boolean).join('\n');
      // 0600 explicitly: the tail holds paths, prompt fragments and whatever
      // a provider printed as it died, and the default umask leaves it
      // world readable. A packaged app does not inherit the shell's umask.
      writeFileSync(p, header + tail, { encoding: 'utf8', mode: 0o600 });
      tailPath = p;
      pruneCrashLogs(dir);
    } catch { /* a diagnostic must never break teardown */ }
  }

  this.appendLog({
    kind: 'agent-exit',
    agentId,
    exitCode: exitCode ?? null,
    signal: signal ?? null,
    abnormal: true,
    tailPath
  });
}
