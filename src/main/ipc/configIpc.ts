/** IPC for settings: config reads and writes, integrity, graphics, avatars and changing the harness home (split out of main/index.ts). */
import { app, ipcMain, shell } from 'electron';
import { existsSync, cpSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { withComputerUse } from '../../shared/codexComputerUse';
import { join, resolve, sep, basename } from 'node:path';
import { readConfig, writeConfig, setAgentMcp, setAgentDesktop, setModelPreference, setAgentSkillOff, setAgentCodexMemory, saveAvatar, deleteAvatar, ensureHarnessHome, configIntegrityIssues, configDamagedPath, setGraphicsMode, type HarnessConfig } from '../config';
import { expandTilde, folderState } from '../fs';
import { appliedGraphicsMode, graphicsStatus } from '../graphics';
import type { GraphicsStatusView } from '../../shared/graphicsMode';
import { removeCodexMemory } from '../codexMemory';
import { stopCodexSessionPrune } from '../codexSessionPrune';
import { CONTEXT_MESSAGE_TOO_LONG, contextMessageOverCap } from '../../shared/triggers';
import { stopAutomationArming, clearMissionTimers, clearContextTimers } from '../missions';
import { stopEphemeralWorkerWatcher } from '../spawnRequests';
import { bootstrapHiveServices } from '../hiveServices';
import { refreshModelGuide } from '../modelGuide';
import { normalizeSavingsMode } from '../../shared/savingsMode';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type ConfigIpcDeps = Pick<MainContext, 'allowQuit' | 'DEV_NO_GOD' | 'handoffJob' | 'hive' | 'hookServer' | 'integrationBroker' | 'limitWatch' | 'memory' | 'ptyManager' | 'reflector' | 'roster' | 'skillsOffAtLaunch'>;

export function registerConfigIpc(deps: ConfigIpcDeps): void {
  ipcMain.handle('config:get', (evt): HarnessConfig | Promise<HarnessConfig> => {
    return readConfig();
  });
  // The settings file, agent list or board that exists but does not read: each is
  // kept as it is with a copy beside it, and writes to it pause (damagedFile.ts).
  // The window polls this for its banner.
  ipcMain.handle('integrity:issues', () => [...configIntegrityIssues(), ...deps.hive.integrityIssues()]);
  // The banner's "show the file": selects the damaged file in the file
  // manager, its dated copy beside it. Only a file the list above names right
  // now, by that name; never a path from the window.
  ipcMain.handle('integrity:reveal', (_evt, name: unknown) => {
    if (typeof name !== 'string' || !name || basename(name) !== name) return { ok: false, error: 'not-listed' };
    const p = configDamagedPath(name) ?? deps.hive.damagedPath(name);
    if (!p) return { ok: false, error: 'not-listed' };
    shell.showItemInFolder(p);
    return { ok: true };
  });
  // Settings, Graphics. The status is what is IN FORCE (the mode read before
  // ready) beside what is saved; a saved change applies on the next start.
  function graphicsStatusView(): GraphicsStatusView {
    let feature: Record<string, string> | null = null;
    try { feature = app.getGPUFeatureStatus() as unknown as Record<string, string>; } catch { /* unknown */ }
    return { ...graphicsStatus(readConfig(), feature), runningAgents: deps.ptyManager.list().length };
  }
  ipcMain.handle('graphics:status', () => graphicsStatusView());
  ipcMain.handle('graphics:setMode', (_evt, mode: unknown) => {
    setGraphicsMode(mode);
    try { deps.hive.appendLog({ kind: 'graphics-set', mode: typeof mode === 'string' ? mode : null, applied: appliedGraphicsMode() }); } catch { /* best effort */ }
    return graphicsStatusView();
  });
  // The same clean relaunch as a change of hive folder: agents stop, the app
  // starts again and reads the new mode before its window opens.
  ipcMain.handle('graphics:restart', () => {
    deps.allowQuit = true;
    try { deps.ptyManager.killAll(); } catch (e) { console.error('[graphics] killAll:', e); }
    app.relaunch();
    app.exit(0);
  });
  ipcMain.handle('dev:noGod', (): boolean => deps.DEV_NO_GOD);
  ipcMain.handle('config:update', (_evt, patch: Partial<HarnessConfig>) => updateLocalConfig(patch));
  function updateLocalConfig(patch: Partial<HarnessConfig>): HarnessConfig {
    // The cap on a context rule's message holds for this call too, not only for
    // the trigger form's own (`triggers:setContext`).
    if (patch && 'contextTrigger' in patch && contextMessageOverCap(patch.contextTrigger, readConfig().contextTrigger)) throw new Error(CONTEXT_MESSAGE_TOO_LONG);
    // FIRST RUN: every hive-bound service is started by bootstrapHiveServices(),
    // which runs once at app-ready and early-returns on `!hive.enabled()` — i.e.
    // whenever harnessHome is still null, which is exactly the state a fresh
    // install boots in. Onboarding then sets harnessHome through THIS handler and
    // nothing re-bootstrapped, so the hook server, message router, telemetry
    // collector and mission scheduler all stayed dead for the rest of the session.
    //
    // Symptom: agents spawn and run (the PTY is not hive-bound), but no hook ever
    // reaches the app — no `hooks.sock` on disk, so no SessionStart, which means
    // recordSession() is never called and "Restart & Continue" fails with "No
    // recorded session ID"; the cards also sit on "ctx no status tick yet" and 0
    // tool calls. Everything healed on the next app launch, which is what hid it.
    //
    // changeHome() has always handled this by relaunching; onboarding does not
    // relaunch, so bootstrap here on the null → set transition. Gated on the
    // transition so ordinary config writes never re-enter it.
    const hiveWasEnabled = deps.hive.enabled();
    // 0.5.5: the season is one of two words or absent, and absent is Halloween.
    if ('seasonalTheme' in patch) {
      patch.seasonalTheme = patch.seasonalTheme === 'halloween' || patch.seasonalTheme === 'none' ? patch.seasonalTheme : undefined;
    }
    // The shell is the mission one: the classic layout was retired (office cleanup 2026-12-10).
    if ('layout' in patch) patch.layout = 'mission';
    // Savings mode: one of three levels; each change is a log row, so spend
    // before and after can be compared from the ledger later.
    const savingsFrom = patch && 'savingsMode' in patch ? normalizeSavingsMode(readConfig().savingsMode) : null;
    if (savingsFrom !== null) patch.savingsMode = normalizeSavingsMode(patch.savingsMode);
    const next = writeConfig(patch);
    if (savingsFrom !== null && savingsFrom !== next.savingsMode) {
      try { deps.hive.appendLog({ kind: 'savings-mode', from: savingsFrom, to: next.savingsMode }); } catch { /* never fails the save */ }
    }
    // Keep the hive's mirror of the spawn gate current. The queue itself reads
    // config per tick so it gates immediately; this is for the PROMPT, which is
    // built per spawn, so flipping the toggle reaches god the next time he starts.
    if (typeof patch?.orchestratorMaySpawn === 'boolean') deps.hive.setOrchestratorMaySpawn(patch.orchestratorMaySpawn);
    if (patch && 'godRemoteControl' in patch) deps.hive.setGodRemoteControl(patch.godRemoteControl === true);
    if (patch && 'ticketPrefix' in patch) deps.hive.setTicketPrefix(patch.ticketPrefix);
    if (!hiveWasEnabled && deps.hive.enabled()) {
      console.log('[hive] harnessHome configured — bootstrapping hive services');
      try { bootstrapHiveServices(); } catch (e) { console.error('[hive] bootstrap after onboarding:', e); }
    }
    return next;
  }
  ipcMain.handle('config:setAgentMcp', (evt, agentId: unknown, mcpId: unknown, enabled: unknown) => {
    return setAgentMcp(agentId, mcpId, enabled);
  });
  // The owner's per-agent desktop switches (shared/codexComputerUse.ts): Codex
  // computer use and Claude in Chrome. Next start of that agent.
  ipcMain.handle('config:setAgentDesktop', (_evt, agentId: unknown, kind: unknown, on: unknown) => {
    return setAgentDesktop(agentId, kind, on);
  });
  // Is the Codex desktop app's computer-use setup in the person's ~/.codex/config.toml?
  // Read only. 'no-node-repl' / 'no-plugin' say what is missing.
  ipcMain.handle('config:codexComputerUseStatus', () => {
    let owner = '';
    try { owner = readFileSync(join(homedir(), '.codex', 'config.toml'), 'utf8'); } catch { /* none */ }
    const r = withComputerUse('', owner);
    return r.ok ? { available: true } : { available: false, why: r.why };
  });
  // Plan 2026-12-09, Phase 6: one + / − press on a model's liking (shared/modelPreference.ts);
  // MODELS.md is rewritten at once so god sees it on his next read.
  ipcMain.handle('config:setModelPreference', (_evt, provider: unknown, model: unknown, delta: unknown) => {
    const next = setModelPreference(provider, model, delta);
    refreshModelGuide();
    return next;
  });
  // 0.5.6: one skill turned off or back on for one agent (shared/agentSkills.ts).
  ipcMain.handle('config:setAgentSkillOff', (evt, agentId: unknown, skill: unknown, off: unknown) => {
    return setAgentSkillOff(agentId, skill, off);
  });
  // One Codex agent's own memories into search. On is refused for an
  // agent that is not Codex. Off removes the copy now, not at the next mine pass; the pass after copies nothing.
  ipcMain.handle('config:setAgentCodexMemory', (_evt, agentId: unknown, on: unknown) => {
    const root = deps.hive.root();
    const agent = typeof agentId === 'string' && root ? deps.hive.registry().agents[agentId] : undefined;
    if (on === true && agent?.provider !== 'codex') throw new Error('codex memory is for Codex agents only');
    const out = setAgentCodexMemory(agentId, on);
    if (on === false && agent && root) removeCodexMemory(join(root, 'agents', agentId as string));
    return out;
  });
  ipcMain.handle('config:skillsOffAtLaunch', () => Object.fromEntries(deps.skillsOffAtLaunch));
  // Sprite editor: create / update / delete a custom avatar. Validated and merged
  // in main against the config on disk, like the two handlers above.
  ipcMain.handle('config:saveAvatar', (_evt, input: unknown) => saveAvatar(input));
  ipcMain.handle('config:deleteAvatar', (_evt, id: unknown) => deleteAvatar(id));
  ipcMain.handle('config:ensureHome', (_evt, path: unknown) => {
    if (typeof path !== 'string' || path.length === 0) return { ok: false, error: 'invalid path' };
    return ensureHarnessHome(path);
  });
  // The new project step asks whether a chosen folder is empty
  // before it is used. Read only: nothing is created or written.
  ipcMain.handle('folder:state', (_evt, path: unknown) => folderState(path));
  // Change the harnessHome folder. Because every derived path (hive root, palace,
  // sock, agent dirs) resolves lazily through getHome(), the only real work is
  // optionally MOVING the existing hive + palace and relaunching so every service
  // re-binds against the new root. mode: 'move' copies the data (old kept as a
  // safety net), 'fresh' just re-points and bootstraps an empty home.
  ipcMain.handle('config:changeHome', async (_evt, payload: unknown) => {
    const p = (payload ?? {}) as { newHome?: unknown; mode?: unknown };
    if (typeof p.newHome !== 'string' || !p.newHome) return { ok: false, error: 'invalid newHome' };
    const mode: 'move' | 'fresh' = p.mode === 'fresh' ? 'fresh' : 'move';
    // expandTilde BEFORE resolve: both UI callers feed a folder-dialog result
    // (always absolute), but the hive picker's recents list can serve a literal
    // "~/…" persisted by a pre-#140 build — resolve() would anchor that at cwd
    // and the app would relaunch against a real directory named "~". Same
    // defence-in-depth-at-the-consumer rule as expandTilde's own doc.
    const newHome = resolve(expandTilde(p.newHome));
    const oldRaw = readConfig().harnessHome;
    const oldHome = oldRaw ? resolve(oldRaw) : null;

    // Guard against same-folder / nested-folder (a move would self-copy forever).
    if (oldHome) {
      if (newHome === oldHome) return { ok: false, error: 'That is already the current home folder.' };
      const a = newHome + sep, b = oldHome + sep;
      if (a.startsWith(b) || b.startsWith(a)) {
        return { ok: false, error: 'Pick a folder that is not inside (or a parent of) the current home.' };
      }
    }

    const ensured = ensureHarnessHome(newHome);
    if (!ensured.ok) return ensured;

    // Tear down everything bound to the OLD root before copying, so nothing writes
    // mid-copy — a live git commit into hive/.git would otherwise be copied as a
    // half-written object and corrupt the moved repo.
    try { stopAutomationArming(); } catch (e) { console.error('[changeHome] stopAutomationArming:', e); }
    try { clearMissionTimers(); } catch (e) { console.error('[changeHome] clearMissionTimers:', e); }
    try { clearContextTimers(); } catch (e) { console.error('[changeHome] clearContextTimers:', e); }
    try { stopEphemeralWorkerWatcher(); } catch (e) { console.error('[changeHome] stopWorkerWatcher:', e); }
    try { deps.integrationBroker.stop(); } catch (e) { console.error('[changeHome] broker.stop:', e); }
    try { deps.hive.stopRouter(); } catch (e) { console.error('[changeHome] stopRouter:', e); }
    try { deps.hookServer.stop(); } catch (e) { console.error('[changeHome] hookServer.stop:', e); }
    // No scheduled limits read mid move, and a read already in flight is ignored (LimitWatch.stop).
    try { deps.limitWatch.stop(); } catch (e) { console.error('[changeHome] limitWatch.stop:', e); }
    try { deps.memory.stop(); } catch (e) { console.error('[changeHome] memory.stop:', e); }
    try { deps.reflector.stop(); } catch (e) { console.error('[changeHome] reflector.stop:', e); }
    try { deps.handoffJob.stop(); } catch (e) { console.error('[changeHome] handoffJob.stop:', e); }
    try { stopCodexSessionPrune(); } catch (e) { console.error('[changeHome] stopCodexSessionPrune:', e); }
    // The hive commit queue runs git in the background (0.5.5): commit what is
    // marked against the OLD root and wait for git, at most 10 s, gc stopped
    // rather than waited for. Past that the running git is stopped as a tree
    // and waited for, so the copy below never catches a half-written object.
    // When the flush ran out of time the copy waits for the queue, at most 2
    // minutes (each of its git steps has its own time limit).
    try {
      if (!(await deps.hive.flushCommits()) && !(await deps.hive.waitCommitQueue(120_000))) console.error('[changeHome] the commit queue did not finish in 2 minutes; copying anyway');
    } catch (e) { console.error('[changeHome] flushCommits:', e); }

    if (mode === 'move' && oldHome) {
      try {
        // roster.json + its backups ride along with hive/palace: the roster is the
        // renderer's half of the same state, and leaving it behind would move the
        // agents' sessions and memory to the new home while their names, notes and
        // worktree paths stayed at the old one.
        // 0.5.6: palace.rebuilt-056 is the marker of the one time store rebuild
        // (palaceScope.ts). It rides with the store, or the new home would set
        // the store aside a second time.
        for (const sub of ['hive', 'palace', 'palace.rebuilt-056', 'roster.json', 'roster-backups']) {
          const src = join(oldHome, sub);
          if (!existsSync(src)) continue;
          // cpSync copies the whole tree incl. .git and is cross-device safe (unlike
          // renameSync, which throws EXDEV across volumes). We COPY, never delete —
          // the old folder stays as a safety net the user removes manually.
          cpSync(src, join(newHome, sub), { recursive: true, force: true, dereference: false });
        }
      } catch (e) {
        // Copy failed: recover IN PLACE against the unchanged old home (config never
        // repointed) so the user loses nothing, and surface the error — no relaunch.
        bootstrapHiveServices();
        try { deps.limitWatch.start(); } catch { /* best effort */ }
        return { ok: false, error: `Could not copy data: ${e instanceof Error ? e.message : String(e)}` };
      }
    }

    // Repoint config and relaunch so every service re-bootstraps against newHome.
    // (Identical recovery path to resetAll — relaunch is the clean re-bind.)
    deps.allowQuit = true;
    writeConfig({ harnessHome: newHome });
    try { deps.ptyManager.killAll(); } catch (e) { console.error('[changeHome] killAll:', e); }
    app.relaunch();
    app.exit(0);
    return { ok: true as const }; // unreachable (process exits) — typed for the renderer
  });
  // ─── IPC: roster mirror (shared between dev and a packaged build) ───────────
  // The renderer's store is built synchronously at module load, before any async
  // IPC could resolve, so the read is `ipcMain.on` + `returnValue` — one blocking
  // round trip at boot, in exchange for the roster being correct on first paint
  // instead of flashing an empty floor and then filling in.
  // (`roster` itself is constructed earlier so HookServer can read standing goals.)
  ipcMain.on('roster:readSync', (evt) => { evt.returnValue = deps.roster.read(); });
  ipcMain.on('config:homeSync', (evt) => { evt.returnValue = readConfig().harnessHome ?? null; });
  ipcMain.handle('roster:write', (_evt, snap: unknown) => deps.roster.write(snap));
}
