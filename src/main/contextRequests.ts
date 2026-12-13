/** Clearing and compacting an agent's context: switch-clear, Codex size clears, asked clears and compacts, last-session saves (split out of main/index.ts). */
import { localDemandAllowed } from '../shared/localDemand';
import { ownerStopNote, ownerStopOf } from './stopWork';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { readConfig } from './config';
import type { HiveMessage } from './hive';
import { WORKER_WAKE_STALL_MS } from './workerWake';
import { isLive } from '../shared/agentLive';
import { inboxNudgeText } from '../shared/hiveNudge';
import { compactionCommandForProvider, switchClearCommand, wakeOptionsFor } from '../shared/providerAutomation';
import { DEFAULT_SWITCH_CLEAR, SwitchClear, askedHandoffRequestText, handoffRequestText, oldestWakingWork, sizeHandoffRequestText, withClearedLead, type WakeFacts } from '../shared/switchClear';
import { CodexSizeClear } from '../shared/codexSizeClear';
import { AskedClear, CLEAR_REQUESTS_DIR, CLEAR_REQUEST_MAX_BYTES, parseClearRequest } from '../shared/askedClear';
import { AskedCompact, COMPACT_REQUESTS_DIR } from '../shared/askedCompact';
import { ClearHistory, type PendingSave } from '../shared/lastSession';
import { handoffPathOf, lastSessionPathOf, saveLastSessionAt } from '../core/lastSessionSave';
import { stat as statFile } from 'node:fs/promises';
import { inferAgentProvider } from '../shared/agentProvider';
import { WORK_EVENTS } from './cliLoginWatcher';
import { allLiveWebContents, liveWebContents } from './windows';
import { ControlRequests, CONTROL_REQUESTS_DIR, CONTROL_REQUEST_MAX_BYTES, parseControlRequest } from '../shared/controlRequest';
import { mayTakeWork } from '../shared/recovery';
import { wakeDemand } from './agentStart';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type ContextRequestsDeps = Pick<MainContext, 'autoRecover' | 'control' | 'hive' | 'hookServer' | 'loginWatcher' | 'ptyToAgent' | 'roster' | 'wakeFiling'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: ContextRequestsDeps;
export function initContextRequests(main: ContextRequestsDeps): void {
  deps = main;
}

// 0.5.6: the clear on a switch of work (shared/switchClear.ts). The work each
// agent is on, when its session started, where its switch is, and its open sub
// agents, all in memory here: a window reload keeps them, an app restart does
// not (every agent is spawned again then, on no work, with a new session).
export const switchClear = new SwitchClear();
/** The agent's handoff.md, absolute. */
function handoffPathFor(agentId: string): string {
  return handoffPathOf(deps.hive.inboxPath(agentId));
}
/** What the switch rule is told about a wake for this mail (oldest first). */
function switchFactsFor(agentId: string, mail: readonly HiveMessage[]): WakeFacts {
  const provider = inferAgentProvider(undefined, deps.hive.registry().agents[agentId]?.provider);
  return {
    rule: readConfig().contextTrigger?.switchClear ?? DEFAULT_SWITCH_CLEAR,
    wakeWork: oldestWakingWork(mail),
    canClear: switchClearCommand(provider) !== null
  };
}
/** Does the worker watchdog leave this wake to the window? A wake that would
 *  start a switch, for WORKER_WAKE_STALL_MS from the mail's arrival, and a
 *  clear held on an open sub agent, with no ceiling (SwitchClear.leftToWindow). */
export function switchLeftToWindow(agentId: string, mail: readonly HiveMessage[]): boolean {
  const times = mail.map((m) => Date.parse(m.created_at ?? '')).filter((t) => Number.isFinite(t));
  return switchClear.leftToWindow(agentId, switchFactsFor(agentId, mail), times.length ? Math.min(...times) : 0, WORKER_WAKE_STALL_MS);
}
/** The wake for one agent, written when it is typed: every pending message no
 *  earlier wake has carried, notes included. Null when there is none.
 *  0.5.6: when the wake is for other work than the agent is on, and its
 *  session is old enough, the hand off request is returned in its place; the
 *  first wake after the clear opens with one line saying so. */
export function inboxWakeFor(agentId: string): string | null {
  const mail = deps.wakeFiling.pending(agentId, deps.hive.inbox(agentId));
  if (!mail.length) return null;
  const provider = inferAgentProvider(undefined, deps.hive.registry().agents[agentId]?.provider);
  const step = switchClear.wakeStep(agentId, switchFactsFor(agentId, mail));
  if (step.kind === 'handoff') return handoffRequestText(step.work, handoffPathFor(agentId));
  if (step.cleared) return withClearedLead(inboxNudgeText(mail, deps.hive.inboxPath(agentId), wakeOptionsFor(provider)), handoffPathFor(agentId), wakeOptionsFor(provider).oneLine, lastSessionKept(agentId));
  return inboxNudgeText(mail, deps.hive.inboxPath(agentId), wakeOptionsFor(provider));
}
/** 0.5.10 (founder on RC13): a hook that says the agent is at work (WORK_EVENTS) also closes a sign in sheet still
 *  up for it: an agent that works is signed in, whatever its terminal printed before (a token it refreshed by
 *  itself prints no word the outcome reads). Any other hook only ends the reading, as before. */
export function loginPastOnHook(agentId: string | undefined, event?: string): true {
  const working = typeof event === 'string' && WORK_EVENTS.has(event);
  if (agentId) for (const [pty, a] of deps.ptyToAgent) if (a === agentId) { if (working) deps.loginWatcher.agentWorking(pty); else deps.loginWatcher.pastLogin(pty); }
  return true;
}
// 0.5.6: a Codex agent's conversation file past 100 MB is cleared at its next
// idle moment, by the same hand off and clear as a switch of work, whether or
// not that rule is on (shared/codexSizeClear.ts). A beat over the live agents
// stats each Codex rollout, once a minute per agent at most, and tells every
// window of one that is too large. The window that owns the agent queues the
// hand off when it is idle with nothing queued; the clear behind it asks
// hive:switchClearGate like any other. The pty:submit door marks the file done.
export const codexSize = new CodexSizeClear();
export const CODEX_SIZE_BEAT_MS = 15_000;
/** The hand off request for a Codex agent whose file is too large, when main
 *  may hand it out now: no hand off already out, no sub agent open. Else null. */
export function codexSizeHandoffFor(agentId: string): string | null {
  const provider = inferAgentProvider(undefined, deps.hive.registry().agents[agentId]?.provider);
  if (provider !== 'codex') return null;
  const ok = codexSize.handoffDue(agentId, {
    phase: switchClear.phase(agentId),
    openBackground: switchClear.background.open(agentId),
    canClear: switchClearCommand(provider) !== null
  });
  return ok ? sizeHandoffRequestText(switchClear.state(agentId)?.onWork, handoffPathFor(agentId)) : null;
}
/** One pass over the live agents. Stat only, never a read of the file. */
export function runCodexSizeBeat(): void {
  if (!deps.hive.enabled()) return;
  let agents: ReturnType<typeof deps.hive.registry>['agents'] | undefined;
  for (const agentId of new Set(deps.ptyToAgent.values())) {
    void codexSize.check(
      agentId,
      deps.hookServer.transcriptPath(agentId),
      // Read once per beat, and only when some agent is due a look.
      () => inferAgentProvider(undefined, (agents ??= deps.hive.registry().agents)[agentId]?.provider),
      async (path) => (await statFile(path)).size
    ).then((due) => {
      if (!due) return;
      for (const wc of allLiveWebContents()) {
        try { wc.send('hive:codexSizeClear', { agentId }); } catch { /* window gone */ }
      }
    }).catch(() => { /* a size check never affects anything else */ });
  }
}
// 0.5.6: the orchestrator clears an agent, its last resort (shared/askedClear.ts).
// It writes one JSON file into HIVE_ROOT/clear-requests/. The beat below files
// each under .done/ or .failed/ (with the reason) and tells every window of an
// accepted one; from there it takes the road of a Codex file too large.
export const askedClear = new AskedClear();
/** HIVE_ROOT/clear-requests, or null with no hive. */
export function clearRequestsDir(): string | null {
  const root = deps.hive.root();
  return root ? join(root, CLEAR_REQUESTS_DIR) : null;
}
/** The hand off request for an agent the orchestrator asked to clear, when
 *  main may hand it out now: no hand off already out, no sub agent open. */
export function askedHandoffFor(agentId: string): string | null {
  const provider = inferAgentProvider(undefined, deps.hive.registry().agents[agentId]?.provider);
  const ok = askedClear.handoffDue(agentId, {
    phase: switchClear.phase(agentId),
    openBackground: switchClear.background.open(agentId),
    canClear: switchClearCommand(provider) !== null
  });
  return ok ? askedHandoffRequestText(switchClear.state(agentId)?.onWork, handoffPathFor(agentId)) : null;
}
/** One pass over the requests, then a word to the windows for each ask still
 *  waiting (a window that was reloading misses a send; each keeps one per agent). */
export function runClearRequests(): void {
  if (!deps.hive.enabled()) return;
  const dir = clearRequestsDir();
  if (!dir) return;
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { names = []; }
  if (names.length) {
    const reg = deps.hive.registry();
    const live = new Set(deps.ptyToAgent.values());
    for (const name of names) {
      const path = join(dir, name);
      let raw: unknown = null;
      let error: string | null = null;
      try {
        const st = statSync(path);
        // A file still being written is read on the next beat.
        if (Date.now() - st.mtimeMs < 1_000) continue;
        if (st.size > CLEAR_REQUEST_MAX_BYTES) error = 'The file is too large.';
        else raw = JSON.parse(readFileSync(path, 'utf8'));
      } catch { error = error ?? 'The file is not valid JSON.'; }
      const parsed = error ? { ok: false as const, error } : parseClearRequest(raw, name);
      let refusal: string | null = parsed.ok ? null : parsed.error;
      if (parsed.ok && reg.agents[parsed.agent]?.sleeping) refusal = 'agent is sleeping; its context is already released';
      if (parsed.ok && !refusal && localDemandAllowed(parsed.agent, reg.agents[parsed.agent], deps.roster.read(), reg.godId) && !live.has(parsed.agent)) {
        wakeDemand(parsed.agent);
        continue;
      }
      if (parsed.ok && !refusal) {
        const a = reg.agents[parsed.agent];
        refusal = askedClear.refusal(parsed.agent, {
          isGod: parsed.agent === reg.godId || !!a?.isGod,
          known: isLive(a),
          live: live.has(parsed.agent),
          canClear: switchClearCommand(inferAgentProvider(undefined, a?.provider)) !== null
        });
      }
      const kept = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const body = refusal ? { ...kept, error: refusal } : { ...kept, acceptedAt: new Date().toISOString() };
      try {
        const to = join(dir, refusal ? '.failed' : '.done');
        mkdirSync(to, { recursive: true });
        writeFileSync(join(to, `${Date.now()}-${name}`), JSON.stringify(body, null, 2));
        unlinkSync(path);
      } catch { continue; }
      if (refusal || !parsed.ok) {
        try { deps.hive.appendLog({ kind: 'clear-request-refused', agentId: parsed.ok ? parsed.agent : undefined, error: refusal }); } catch { /* best-effort */ }
        continue;
      }
      askedClear.ask(parsed.agent);
      try { deps.hive.appendLog({ kind: 'clear-requested', agentId: parsed.agent, reason: parsed.reason }); } catch { /* best-effort */ }
    }
  }
  for (const agentId of askedClear.waiting()) {
    for (const wc of allLiveWebContents()) {
      try { wc.send('hive:codexSizeClear', { agentId, asked: true }); } catch { /* window gone */ }
    }
  }
}
// Any agent asks the app to compact an agent (shared/askedCompact.ts).
// It writes one JSON file into HIVE_ROOT/compact-requests/, read on the same
// beat as clear-requests/ and filed the same way. Each ask still waiting goes
// to the windows every beat until the engine's compact is typed.
export const askedCompact = new AskedCompact();
/** HIVE_ROOT/compact-requests, or null with no hive. */
export function compactRequestsDir(): string | null {
  const root = deps.hive.root();
  return root ? join(root, COMPACT_REQUESTS_DIR) : null;
}
export function runCompactRequests(): void {
  if (!deps.hive.enabled()) return;
  const dir = compactRequestsDir();
  if (!dir) return;
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { names = []; }
  if (names.length) {
    const reg = deps.hive.registry();
    const live = new Set(deps.ptyToAgent.values());
    for (const name of names) {
      const path = join(dir, name);
      let raw: unknown = null;
      let error: string | null = null;
      try {
        const st = statSync(path);
        // A file still being written is read on the next beat.
        if (Date.now() - st.mtimeMs < 1_000) continue;
        if (st.size > CLEAR_REQUEST_MAX_BYTES) error = 'The file is too large.';
        else raw = JSON.parse(readFileSync(path, 'utf8'));
      } catch { error = error ?? 'The file is not valid JSON.'; }
      const parsed = error ? { ok: false as const, error } : parseClearRequest(raw, name);
      let refusal: string | null = parsed.ok ? null : parsed.error;
      if (parsed.ok && reg.agents[parsed.agent]?.sleeping) refusal = 'agent is sleeping; nothing to compact';
      if (parsed.ok && !refusal && localDemandAllowed(parsed.agent, reg.agents[parsed.agent], deps.roster.read(), reg.godId) && !live.has(parsed.agent)) {
        wakeDemand(parsed.agent);
        continue;
      }
      if (parsed.ok && !refusal) {
        const a = reg.agents[parsed.agent];
        refusal = askedCompact.refusal(parsed.agent, {
          known: isLive(a),
          live: live.has(parsed.agent),
          canCompact: compactionCommandForProvider(inferAgentProvider(undefined, a?.provider)) !== null
        });
      }
      const kept = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const body = refusal ? { ...kept, error: refusal } : { ...kept, acceptedAt: new Date().toISOString() };
      try {
        const to = join(dir, refusal ? '.failed' : '.done');
        mkdirSync(to, { recursive: true });
        writeFileSync(join(to, `${Date.now()}-${name}`), JSON.stringify(body, null, 2));
        unlinkSync(path);
      } catch { continue; }
      if (refusal || !parsed.ok) {
        try { deps.hive.appendLog({ kind: 'compact-request-refused', agentId: parsed.ok ? parsed.agent : undefined, error: refusal }); } catch { /* best-effort */ }
        continue;
      }
      askedCompact.ask(parsed.agent);
      try { deps.hive.appendLog({ kind: 'compact-requested', agentId: parsed.agent, reason: parsed.reason }); } catch { /* best-effort */ }
    }
  }
  for (const agentId of askedCompact.waiting()) {
    for (const wc of allLiveWebContents()) {
      try { wc.send('hive:compactAsked', { agentId }); } catch { /* window gone */ }
    }
  }
}
// Plan 9 Dec, Phase 3: the manager's control channel (shared/controlRequest.ts). One JSON file per ask in
// HIVE_ROOT/control-requests/, read on the same beat as clear-requests/ and filed the same way: halt, pause,
// resume and steer go to the ControlRegistry the hooks read; restart goes to the main window, which runs the
// agent's own Restart & Continue (hooks/managerControl.ts).
export const controlRequests = new ControlRequests();
/** HIVE_ROOT/control-requests, or null with no hive. */
export function controlRequestsDir(): string | null {
  const root = deps.hive.root();
  return root ? join(root, CONTROL_REQUESTS_DIR) : null;
}
/** The agent named in a handoff's "to" may take work: known, not the manager, a temp, an assistant, held or archived. */
function handoffTargetOk(reg: ReturnType<ContextRequestsDeps['hive']['registry']>, to: string, from: string): boolean {
  const t = to ? reg.agents[to] : undefined;
  return !!t && to !== reg.godId && mayTakeWork({ ...t, id: to }, from);
}
/** Who opens a PR on the manager's "pr" request (main/prWiring.ts sets it at start). */
let prRequestHandler: ((agentId: string, card: string, reason: string) => void) | null = null;
export function setPrRequestHandler(fn: ((agentId: string, card: string, reason: string) => void) | null): void {
  prRequestHandler = fn;
}
export function runControlRequests(): void {
  if (!deps.hive.enabled()) return;
  const dir = controlRequestsDir();
  if (!dir) return;
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return; }
  if (!names.length) return;
  const reg = deps.hive.registry();
  const live = new Set(deps.ptyToAgent.values());
  for (const name of names) {
    const path = join(dir, name);
    let raw: unknown = null;
    let error: string | null = null;
    try {
      const st = statSync(path);
      // A file still being written is read on the next beat.
      if (Date.now() - st.mtimeMs < 1_000) continue;
      if (st.size > CONTROL_REQUEST_MAX_BYTES) error = 'The file is too large.';
      else raw = JSON.parse(readFileSync(path, 'utf8'));
    } catch { error = error ?? 'The file is not valid JSON.'; }
    const parsed = error ? { ok: false as const, error } : parseControlRequest(raw, name);
    let refusal: string | null = parsed.ok ? null : parsed.error;
    if (parsed.ok) {
      const a = reg.agents[parsed.agent];
      refusal = controlRequests.refusal(parsed.agent, parsed.action, {
        isGod: parsed.agent === reg.godId || !!a?.isGod,
        known: !!a && !a.archived,
        sleeping: a?.sleeping === true,
        temp: a?.role === 'temp' || parsed.agent.startsWith('worker-'),
        live: live.has(parsed.agent),
        ...(parsed.action === 'handoff' ? { targetOk: handoffTargetOk(reg, parsed.to ?? '', parsed.agent) } : {})
      });
      // The owner's stop is the owner's: a resume, steer or restart from the manager cannot lift it.
      // It replaces the sleeping answer, which would send him off to mail an agent mail cannot wake.
      if (parsed.action === 'resume' || parsed.action === 'steer' || parsed.action === 'restart') {
        const stop = ownerStopOf(deps.hive.root(), parsed.agent);
        if (stop) {
          refusal = ownerStopNote(stop, a?.name ?? parsed.agent);
          try { deps.hive.send({ to: reg.godId ?? 'god', act: 'inform', requires_reply: false, subject: `[stopped] ${a?.name ?? parsed.agent}: your ${parsed.action} was not applied`, body: refusal }, 'system'); } catch { /* best effort */ }
        }
      }
      // Owner, 2026-12-09 (log review): "resume" on a sleeping agent was refused, and the manager
      // went round in circles. Sleeping is not stopped: wake it. A resume or restart is then done; a
      // steer's text is not typed into a session still starting, so he is told to mail it instead.
      let wokeOnly = false;
      if (a?.sleeping === true && !ownerStopOf(deps.hive.root(), parsed.agent) && (parsed.action === 'resume' || parsed.action === 'restart' || parsed.action === 'steer')) {
        wakeDemand(parsed.agent);
        try { deps.hive.appendLog({ kind: 'control-woke-sleeper', agentId: parsed.agent, action: parsed.action }); } catch { /* best effort */ }
        if (parsed.action === 'steer') refusal = 'It was asleep and is waking now; send the instruction as mail, it reads it on waking.';
        else { refusal = null; wokeOnly = true; }
      }
      if (wokeOnly) {
        try {
          const to = join(dir, '.done');
          mkdirSync(to, { recursive: true });
          writeFileSync(join(to, `${Date.now()}-${name}`), JSON.stringify({ ...(raw as object), acceptedAt: new Date().toISOString(), note: 'woken from sleep' }, null, 2));
          unlinkSync(path);
        } catch { /* next beat */ }
        continue;
      }
      if (!refusal && parsed.action === 'restart' && !liveWebContents()) refusal = 'No app window is open to restart it in; ask the human.';
    }
    const kept = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const body = refusal ? { ...kept, error: refusal } : { ...kept, acceptedAt: new Date().toISOString() };
    try {
      const to = join(dir, refusal ? '.failed' : '.done');
      mkdirSync(to, { recursive: true });
      writeFileSync(join(to, `${Date.now()}-${name}`), JSON.stringify(body, null, 2));
      unlinkSync(path);
    } catch { continue; }
    if (refusal || !parsed.ok) {
      try { deps.hive.appendLog({ kind: 'control-request-refused', agentId: parsed.ok ? parsed.agent : undefined, action: parsed.ok ? parsed.action : undefined, error: refusal }); } catch { /* best-effort */ }
      continue;
    }
    const { agent, action, reason, text } = parsed;
    controlRequests.accept(agent, action);
    if (action === 'halt') deps.control.halt(agent);
    else if (action === 'pause') deps.control.pause(agent, true);
    else if (action === 'resume') deps.control.resume(agent);
    else if (action === 'steer') deps.control.steer(agent, `[steer from the manager] ${text}`);
    else if (action === 'handoff') {
      // The seamless handoff (main/autoRecover.ts). It runs on (a live agent gets up to 3 minutes to write
      // its checkpoint); one that cannot be done is told to the manager.
      const to = parsed.to as string;
      void deps.autoRecover.handoff(agent, to, { card: parsed.card, why: reason || 'the manager moved it', by: 'god', reason: 'control-request' })
        .then((r) => {
          if (r.ok) return;
          try { deps.hive.send({ to: 'god', act: 'inform', requires_reply: false, subject: `[handoff] ${agent} → ${to} not done`, body: r.error ?? 'The handoff failed; see log.jsonl.', ...(parsed.card ? { work: parsed.card } : {}) }, 'system'); } catch { /* best-effort */ }
        })
        .catch(() => { /* handoff never throws */ });
    } else if (action === 'pr') {
      // A pull request for the agent's done card (main/prWiring.ts, shared/prFlow.ts). It runs on; the
      // manager is told the outcome by mail either way.
      const card = parsed.card as string;
      if (prRequestHandler) { try { prRequestHandler(agent, card, reason); } catch { /* the handler mails its own failures */ } }
      else { try { deps.hive.send({ to: 'god', act: 'inform', requires_reply: false, subject: `[pr] ${card} not opened`, body: 'Pull requests are not set up in this run of the app.', work: card }, 'system'); } catch { /* best-effort */ } }
    } else {
      try { liveWebContents()?.send('hive:restartAsked', { agentId: agent, reason }); } catch { /* window gone */ }
    }
    try { deps.hive.appendLog({ kind: 'control-requested', agentId: agent, action, reason }); } catch { /* best-effort */ }
  }
}
// 0.5.6: what an agent knew before the app cleared it (shared/lastSession.ts).
// The transcript is named when the hand off request is typed; when the clear
// behind it is typed, its latest summary and its path go to last-session.md.
export const clearHistory = new ClearHistory();
/** Agents whose last-session.md was written, or is being written, this run. */
const lastSessionSaved = new Set<string>();
/** The agent's last-session.md, absolute. */
function lastSessionPathFor(agentId: string): string {
  return lastSessionPathOf(deps.hive.inboxPath(agentId));
}
/** The path for the first wake after a clear to name, when the file is there. */
function lastSessionKept(agentId: string): string | undefined {
  const path = lastSessionPathFor(agentId);
  return isAbsolute(path) && (lastSessionSaved.has(agentId) || existsSync(path)) ? path : undefined;
}
/** Write last-session.md (core/lastSessionSave.ts). Never throws. */
export async function saveLastSession(agentId: string, save: PendingSave): Promise<void> {
  const target = lastSessionPathFor(agentId);
  if (!isAbsolute(target)) return;
  lastSessionSaved.add(agentId);
  try {
    const saved = await saveLastSessionAt(target, save);
    if (saved) deps.hive.appendLog({ kind: 'last-session-saved', agentId, reason: saved.reason, summary: saved.summary });
  } catch (e) {
    console.error('[last-session]', e);
  }
}
