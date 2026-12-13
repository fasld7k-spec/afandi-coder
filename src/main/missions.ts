/** Missions, automation arming, context triggers, keep-awake and the boot gate (split out of main/index.ts). */
import { powerSaveBlocker } from 'electron';
import { readConfig, writeConfig, onConfigWritten, configFileStamp, HEARTBEAT_MISSION, COMPACT_MAINTENANCE_MISSION, type ScheduledMission } from './config';
import { startArmingWatch, type ArmingWatch } from './automationArming';
import { DEFAULT_CONTEXT_TRIGGER, type ContextRule } from '../shared/triggers';
import { savingsCompactRule } from '../shared/savingsMode';
import { isTempReceiver, resolveReceiver } from '../shared/responder';
import { floorCardIds, type RestoreHold } from '../shared/agentLive';
import { cloneableAgentIds, queueTempFor } from './spawnRequests';
import { liveWebContents } from './windows';
import { ptyForAgent } from './floorBeats';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type MissionsDeps = Pick<MainContext, 'contextTriggerTimer' | 'hive' | 'missionScheduler' | 'ptyManager' | 'roster'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: MissionsDeps;
export function initMissions(main: MissionsDeps): void {
  deps = main;
}

/** Keep the system from suspending the harness while agents are running.
 *  Windows Modern Standby suspends desktop apps (and their child `claude`
 *  processes!) shortly after the display sleeps/locks — the whole hive froze
 *  mid-turn until unlock. `prevent-app-suspension` blocks exactly that while
 *  still letting the display turn off and the session lock. Held only while at
 *  least one PTY is alive, so an idle harness doesn't pin a laptop awake.
 *
 *  Opt-in `config.strongKeepalive` escalates to `prevent-display-sleep`, which on
 *  macOS ALSO blocks true system sleep (lid-close/idle) so timers & PTYs keep
 *  firing on time while away — at a battery cost. The default ('prevent-app-
 *  suspension') still lets the Mac truly sleep; we survive that and catch up once
 *  on resume (see onSystemResume). Re-evaluated on every call so toggling the
 *  flag while agents run swaps the blocker mode live. */
type KeepAwakeMode = 'prevent-app-suspension' | 'prevent-display-sleep';
let keepAwakeId: number | null = null;
let keepAwakeMode: KeepAwakeMode | null = null;
export function syncKeepAwake(): void {
  const live = deps.ptyManager.list().length > 0;
  const desired: KeepAwakeMode | null = live
    ? (readConfig().strongKeepalive ? 'prevent-display-sleep' : 'prevent-app-suspension')
    : null;
  if (desired === keepAwakeMode) return; // no change — avoid stop/start churn + log spam
  // Tear down the current blocker (mode change, or going idle with no agents).
  if (keepAwakeId !== null) {
    try { if (powerSaveBlocker.isStarted(keepAwakeId)) powerSaveBlocker.stop(keepAwakeId); } catch { /* noop */ }
    keepAwakeId = null;
  }
  keepAwakeMode = desired;
  if (desired) {
    keepAwakeId = powerSaveBlocker.start(desired);
    console.log(`[power] keep-awake ON (${desired}) — agents running`);
  } else {
    console.log('[power] keep-awake off — no agents');
  }
}
/** Clear and forget every armed mission timer (both the setTimeout and the
 *  setInterval handle). Safe to call from syncMissions and from shutdown
 *  teardown so a tick never fires into half-torn-down services. */
export function clearMissionTimers(): void {
  deps.missionScheduler.clear();
}
/** Rebuild the scheduler from persisted config: clear every existing timer,
 *  then arm each enabled mission honoring its lastFiredAt — a setTimeout for the
 *  time remaining until its next due fire, which then settles into a steady
 *  interval. Called on boot (after the router starts) and on power resume; the
 *  arming watch below calls it whenever what is saved stops matching what is
 *  armed, whichever door saved it. */
export function syncMissions(): void {
  deps.missionScheduler.sync();
}
/** A mission whose `to` is a temp (0.5.6): queue a new temp for this fire.
 *  False when `to` is an agent, or when the temp could not be queued. The id
 *  opens with the time of the fire, so every fire is a temp of its own. */
function queueMissionTemp(m: ScheduledMission): boolean {
  const receiver = resolveReceiver(m.to, [], cloneableAgentIds(), 'god');
  if (receiver.kind !== 'temp') return false;
  try {
    queueTempFor({ source: 'mission', id: `${Date.now().toString(36)}-${m.id}`, title: m.label, message: m.body, cloneOf: receiver.cloneOf });
    return true;
  } catch (e) {
    console.error('[scheduler] could not queue a temp for mission', m.id, e instanceof Error ? e.message : e);
    return false;
  }
}
/** One due mission: dispatch it to its target agent and stamp lastFiredAt back
 *  into config. The stamp does not re-arm anything: the arming key leaves
 *  lastFiredAt out. */
export function fireMission(m: ScheduledMission): void {
  try {
    // A 'compact' maintenance mission (maint-1) is compaction-ONLY: it carries
    // no dispatch body/target, so skip the hive.send and just fire auto-compact.
    // Gate on `kind!=='compact'` ALONE — that already excludes the compact mission;
    // we deliberately do NOT add `&& m.body`, so other (dispatch) missions keep
    // their prior behaviour, including the historical empty-body send (Pam N1).
    if (m.kind !== 'compact' && deps.hive.enabled()) {
      // 0.5.6: `to` may be a temp (`temp`, or `temp:<agent id>` for a clone).
      // Then each fire is a new temp's job, with the label and the body an
      // agent would have been sent. When the temp cannot be queued the
      // orchestrator takes it: a temp value is not an agent's id.
      if (!queueMissionTemp(m)) {
        deps.hive.send({ to: isTempReceiver(m.to) ? 'god' : m.to, act: 'request', subject: m.label, body: m.body }, 'scheduler');
      }
    }
    // Auto-compact: do NOT jam /compact into busy terminals. Hand it to the
    // renderer, which queues a /compact per agent (deduped — never two at
    // once) and delivers it only when that agent goes idle (its drain loop),
    // so a working agent compacts between steps, never mid-step.
    //
    // The CADENCE now belongs to the context trigger, not to a mission — but
    // the legacy per-mission `autoCompact` flag keeps working, routed through
    // the same emit so there is exactly ONE path from main to the renderer.
    // It carries the context trigger's current rule so a mission-driven
    // compaction obeys the same pressure thresholds as a trigger-driven one.
    if (m.autoCompact || m.kind === 'compact') {
      emitContextTrigger('compact', contextRule('compact'));
    }
    const current = readConfig().missions ?? [];
    const next = current.map((x) =>
      x.id === m.id ? { ...x, lastFiredAt: Date.now() } : x
    );
    writeConfig({ missions: next });
    // Let the SCHEDULES panel refresh its "last fired" without a reload (#2.3).
    try { liveWebContents()?.send('missions:updated'); } catch { /* window gone */ }
  } catch (e) {
    console.error('[scheduler] mission', m.id, e);
  }
}
/** Keeps the scheduler in line with what is saved, from
 *  every door: the screens, the voice actions, an agent's mission request
 *  (connectionRequests.ts) and a hand edit of config.json (see
 *  automationArming.ts). Started once the hive is up, stopped before any
 *  teardown clears the timers, so a write during quit or reset arms nothing. */
export let automationArming: ArmingWatch | null = null;
export function startAutomationArming(): void {
  automationArming?.stop();
  automationArming = startArmingWatch({
    configStamp: configFileStamp,
    missions: deps.missionScheduler,
    onMissionsRearmed: () => { try { liveWebContents()?.send('missions:updated'); } catch { /* window gone */ } },
    subscribe: (listener) => onConfigWritten(() => listener())
  });
}
export function stopAutomationArming(): void {
  automationArming?.stop();
  automationArming = null;
}
// ─── Context trigger (auto-compact / auto-clear own their own timers) ────────
// Compaction used to ride on a mission (`compact-maintenance`), which meant the
// operator had TWO competing controls for one behaviour — a schedule with an
// interval and a trigger with a cadence. The mission is retired (see the
// retirement migration in ensureDefaultMissions); these timers are the single
// remaining source of scheduled context maintenance.
//
// Main owns only the CADENCE. The pressure gate (`minContextPct`) needs each
// agent's live context usage, which only the renderer has, so the whole rule
// rides along in the event and the renderer decides which agents actually get
// the command. That split is why the payload carries the rule rather than a bare
// "go" signal.
//
// 0.5.6: for compact this timer is the fallback. An agent that reports a token
// count is compacted by the renderer when its turn ends at or over its bar in
// tokens (shared/contextBar.ts), and the renderer skips it on this event. The
// timer still reaches an agent whose engine reports no count.

/** The last run times of the two halves live in the durable kv store (a
 *  rule has no time of its own). The clock itself is src/core/contextTriggerTimer.ts. */
export const CONTEXT_LAST_RUN_KV_KEY = 'triggers.context.lastRun';
/** The live rule for one half, deep-filled. `readConfig` already fills both
 *  halves, so the default is only a belt-and-braces fallback. */
export function contextRule(action: 'compact' | 'clear'): ContextRule {
  const cfg = readConfig();
  const rule = cfg.contextTrigger?.[action] ?? DEFAULT_CONTEXT_TRIGGER[action];
  // Savings mode lowers the compact bars only; the clear rule is never touched.
  return action === 'compact' ? savingsCompactRule(rule, cfg.savingsMode) : rule;
}
/** Ask the renderer to run one half of the context trigger.
 *
 *  Both callers funnel through here — a compact mission and the context
 *  trigger's own timer — so there is exactly one path from main to the renderer
 *  for each action, and it always carries the person's own rule.
 *
 *  The old parameterless `mission:autoCompact` event is gone. It was sent next
 *  to this one on every compact, and the renderer ran it with the DEFAULT rule,
 *  so an agent under the person's bar but over the default one was compacted
 *  anyway, and without the person's focus text. */
export function emitContextTrigger(action: 'compact' | 'clear', rule: ContextRule): void {
  try { liveWebContents()?.send('trigger:context', { action, rule }); } catch { /* window gone */ }
}
/** Clear and forget both context timers. */
export function clearContextTimers(): void {
  deps.contextTriggerTimer.clear();
}
/** (Re)arm both context timers from persisted config. Clear-then-arm, so calling
 *  it after a settings change, on boot, or on wake from sleep can never stack
 *  duplicates. */
export function syncContextTriggers(): void {
  deps.contextTriggerTimer.sync();
}
/** What the registry said at THIS launch, before anything here changed it
 *  (0.5.8, src/shared/agentLive.ts). The renderer's restore asks once per window
 *  (`hive:archivedAtBoot`, `hive:heldAtBoot`): this session's own Stops must not
 *  retire agents at a launch that has already happened. Read once per home,
 *  because bootstrapHiveServices runs again after onboarding or a home move. */
export const bootGate = {
  captured: false,
  home: null as string | null,
  archived: [] as string[],
  held: [] as Array<{ id: string; why: RestoreHold }>,
  /** Agents a PERSON archived: the restore retires them to the archived list. */
  snapshot(): string[] { return this.archived; },
  /** Stopped agents the automatic restore leaves alone, and why. */
  heldAtBoot(): Array<{ id: string; why: RestoreHold }> { return this.held; }
};
/** Read this launch's restore answer. Must run BEFORE markStoppedAtBoot. First,
 *  once per registry, the 0.5.7 archived flags move to the 0.5.8 meaning, with
 *  the cards still on the floor in roster.json telling a person's ending from
 *  the startup sweep and a crash. */
export function captureBootGate(): void {
  if (!deps.hive.enabled()) return;
  try {
    const home = readConfig().harnessHome ?? null;
    if (bootGate.captured && bootGate.home === home) return;
    const moved = deps.hive.migrateArchivedMeaning([], floorCardIds(deps.roster.read()));
    if (moved) console.log('[restore] 0.5.7 swept agents marked stopped, not archived:', moved);
    const reg = deps.hive.registry();
    const rows = Object.entries(reg.agents).filter(([id]) => id !== reg.godId);
    bootGate.captured = true;
    bootGate.home = home;
    bootGate.archived = rows.filter(([, a]) => a.archived).map(([id]) => id);
    bootGate.held = rows.filter(([, a]) => !a.archived && a.restoreHold).map(([id, a]) => ({ id, why: a.restoreHold as RestoreHold }));
    console.log('[restore] archived by a person:', bootGate.archived.length, 'held from the automatic restore:', bootGate.held.length);
  } catch (e) {
    console.error('[restore] captureBootGate failed:', e);
  }
}
/** Startup (#57/#58, changed in 0.5.8): mark every agent with no live PTY
 *  STOPPED. Until 0.5.8 this ARCHIVED them, about 20 ms after each launch, and
 *  a person's Archive could no longer be told from it. This runs in
 *  bootstrapHiveServices, BEFORE the renderer can respawn anything, so no agent
 *  owns a PTY yet: every entry that is neither archived nor stopped is a carry
 *  over from a session that quit or crashed. Left live with no terminal, the
 *  breaker beat would steer it and the steer bounce to GOD as a requires_reply
 *  GOD can't clear, an inbox flood. Stopped, every reader skips it (`isLive`),
 *  and the restore starts it again, which clears the flag. God is never stopped. */
export function markStoppedAtBoot(): void {
  if (!deps.hive.enabled()) return;
  try {
    const reg = deps.hive.registry();
    for (const [id, a] of Object.entries(reg.agents)) {
      if (a.archived || a.role === 'temp') continue;
      if (id === reg.godId) continue;        // god is never stopped
      if (ptyForAgent(id)) continue;         // has a live PTY → genuinely active
      deps.hive.setSleeping(id, true);
      console.log('[startup] marked stopped (no live PTY):', id);
    }
  } catch (e) {
    console.error('[startup] markStoppedAtBoot failed:', e);
  }
}
/** The built in missions an install is given once, and the retirements of the
 *  ones that are gone.
 *
 *  THE HOURLY OPS STANDUP IS NO LONGER SEEDED (0.5.6, founder, 14 Oct 2026). A
 *  new install has no standup in Automations. An install that already has one
 *  keeps it untouched, and `opsStandupSeeded` in its config is simply not read
 *  any more. */
export function ensureDefaultMissions(): void {
  // Seed the built-in heartbeat (Lane A #1) once. Shipped DISABLED, so it just
  // appears in the SCHEDULES panel for the user to turn on; lastFiredAt = now so
  // it doesn't fire on the very first launch after a user enables it.
  const cfg2 = readConfig();
  if (!cfg2.heartbeatSeeded) {
    const missions = cfg2.missions ?? [];
    const has = missions.some((m) => m.id === HEARTBEAT_MISSION.id);
    writeConfig({
      missions: has ? missions : [...missions, { ...HEARTBEAT_MISSION, lastFiredAt: Date.now() }],
      heartbeatSeeded: true
    });
  }

  // maint-1 RETIREMENT: `compact-maintenance` is no longer a mission. Scheduled
  // compaction is now the CONTEXT TRIGGER's job, so the operator has exactly one
  // control (a cadence + a pressure gate + an editable message) instead of two
  // that could disagree — a mission saying "hourly" while the trigger said "2h"
  // was a real, unresolvable conflict.
  //
  // The carry-over preserves the operator's decisions: whether compaction was ON
  // and how often. It runs at most once per install, and its guard is the
  // mission's own ABSENCE — nothing seeds `compact-maintenance` any more, so once
  // this has removed it there is nothing left to carry and a later hand-edit of
  // the trigger can never be clobbered. That keeps the `*Seeded` convention's
  // promise (exactly once, ever) without a config flag that would only ever be
  // read here; `compactMaintenanceSeeded` is left set so nothing re-seeds it.
  const cfg3 = readConfig();
  const missions3 = cfg3.missions ?? [];
  const retiring = missions3.find((m) => m.id === COMPACT_MAINTENANCE_MISSION.id);
  if (retiring) {
    const current = cfg3.contextTrigger ?? DEFAULT_CONTEXT_TRIGGER;
    writeConfig({
      missions: missions3.filter((m) => m.id !== COMPACT_MAINTENANCE_MISSION.id),
      contextTrigger: {
        ...current,
        compact: {
          ...current.compact,
          enabled: retiring.enabled,
          // A hand-tuned interval is a decision; only a missing/absurd one falls
          // back to whatever the trigger already carries.
          everyMs: retiring.intervalMs > 0 ? retiring.intervalMs : current.compact.everyMs
        }
      },
      compactMaintenanceSeeded: true
    });
    // …and its elapsed time, so retiring the mission mid-cycle doesn't restart a
    // 2h cadence from zero (the timers honour last-run exactly as arming did).
    if (typeof retiring.lastFiredAt === 'number' && retiring.lastFiredAt > 0) {
      deps.contextTriggerTimer.setLastRun('compact', retiring.lastFiredAt);
    }
    console.log('[triggers] retired the compact-maintenance mission into contextTrigger.compact',
      `(enabled: ${retiring.enabled}, everyMs: ${retiring.intervalMs})`);
  }

  // autoCompact RETIREMENT: the flag above was only ever half-removed. Retiring
  // `compact-maintenance` left `autoCompact: true` sitting on the ops standup, so
  // a default install still asked for compaction on TWO cadences — hourly from the
  // standup, 2-hourly from the trigger — which is precisely the disagreement that
  // retirement claims to have ended. (config.ts even documented a migration that
  // strips this; it did not exist.)
  //
  // Strip it wherever it survives. This is a pure de-duplication, not a behaviour
  // change: contextTrigger.compact still runs, still on the user's own cadence and
  // pressure gate, and it is what actually performed every one of these
  // compactions already — both paths have called emitContextTrigger since Triggers
  // landed. Idempotent, so it costs one no-op scan per boot once clean.
  const cfg4 = readConfig();
  const missions4 = cfg4.missions ?? [];
  if (missions4.some((m) => m.autoCompact)) {
    writeConfig({
      missions: missions4.map(({ autoCompact, ...rest }) => {
        void autoCompact;
        return rest;
      })
    });
    console.log('[triggers] dropped the legacy per-mission autoCompact flag —',
      'contextTrigger.compact is now the only schedule that compacts');
  }
}
