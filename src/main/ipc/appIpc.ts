/** IPC for the app and its windows: hires, the menu, clipboard, dialogs, close and reset, GitHub, app info and realtime session state (split out of main/index.ts). */
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } from 'electron';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readConfig, writeConfig, resetConfig } from '../config';
import { removeTreeFully } from '../removeTree';
import { initialWindowVisibility, windowHidden } from '../windowVisibility';
import { openFloorPicker } from '../floorGate';
import { resolveSessionCwd } from '../transcript';
import { listIssues, listCIRuns } from '../github';
import { stopTaskHygiene } from '../taskHygiene';
import { stopCodexSessionPrune } from '../codexSessionPrune';
import { readHireManifestFiles } from '../hire';
import { stopAutomationArming, clearMissionTimers, clearContextTimers } from '../missions';
import { stopEphemeralWorkerWatcher } from '../spawnRequests';
import { pendingHires } from '../hires';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type AppIpcDeps = Pick<MainContext, 'allowQuit' | 'completionWatcher' | 'floorWatcher' | 'handoffJob' | 'hive' | 'hookServer' | 'integrationBroker' | 'memory' | 'persist' | 'ptyManager' | 'reflector' | 'rendererReadyForHires' | 'roster' | 'teardownAndQuit' | 'telemetry' | 'windowVisibility'>;

export function registerAppIpc(deps: AppIpcDeps): void {
  ipcMain.handle('hire:drainPending', () => {
    deps.rendererReadyForHires = true;
    const out = pendingHires.splice(0, pendingHires.length);
    return out;
  });
  // IPC: "import hires…" file picker in the Add-Agent modal. Every selected file
  // is validated independently; valid neighbours survive an invalid manifest.
  ipcMain.handle('hire:openFile', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Import hire manifests',
      filters: [{ name: 'Hire manifest', extensions: ['json'] }],
      properties: ['openFile', 'multiSelections']
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false, manifests: [], errors: [], error: 'cancelled' };
    }
    const batch = readHireManifestFiles(res.filePaths);
    return {
      ok: batch.manifests.length > 0,
      ...batch,
      error: batch.manifests.length === 0 ? 'no valid hire manifests selected' : undefined
    };
  });
  /* end ide doors */

  // The window's own frame off the Mac (windowFrame): the menu from our bar, and the system's window controls in
  // our bar's colours and height. Window state only; the Mac answers no.
  ipcMain.handle('appMenu:popup', (evt, at: unknown) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    const menu = Menu.getApplicationMenu();
    if (process.platform === 'darwin' || !win || !menu) return { ok: false };
    const p = at && typeof at === 'object' ? at as { x?: unknown; y?: unknown } : {};
    const px = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : undefined);
    // Answers when the menu closes, so the button is drawn pressed while it is open.
    return new Promise<{ ok: boolean }>((done) => { menu.popup({ window: win, x: px(p.x), y: px(p.y), callback: () => done({ ok: true }) }); });
  });
  ipcMain.handle('window:controls', (evt, c: unknown) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    if (process.platform === 'darwin' || !win || !c || typeof c !== 'object') return { ok: false };
    const { color, symbolColor, height } = c as { color?: unknown; symbolColor?: unknown; height?: unknown };
    const hex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
    if (!hex(color) || !hex(symbolColor) || typeof height !== 'number' || !Number.isInteger(height) || height < 24 || height > 64) return { ok: false };
    try { win.setTitleBarOverlay({ color, symbolColor, height }); } catch { return { ok: false }; }
    return { ok: true };
  });
  // 0.5.8: the needs a fix notices this computer's agents raised that no floor has shown yet (a stop while the window sat
  // at the sign in door). Taking them clears them, so each is shown once (degradedPending.ts).
  ipcMain.handle('hive:takeDegraded', () => deps.hive.takeDegraded());
  // Resolve a pasted Claude session id to the cwd it originally ran in, so the Add
  // Agent dialog can auto-fill the folder for a resume (#2 zero-step resume). Reads
  // the cwd from a transcript record; null when the id is invalid/unknown.
  ipcMain.handle('session:resolveCwd', (_evt, sessionId: unknown) =>
    (typeof sessionId === 'string' ? resolveSessionCwd(sessionId) : null));
  // ─── IPC: clipboard ─────────────────────────────────────────────────────────
  ipcMain.handle('app:copyToClipboard', (_evt, text: unknown) => {
    if (typeof text !== 'string') return { ok: false, error: 'invalid text' };
    try { clipboard.writeText(text); return { ok: true }; }
    catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  });
  ipcMain.handle('app:readClipboard', () => {
    try { return clipboard.readText(); } catch { return ''; }
  });
  // Same read, SYNCHRONOUS, for the terminal's paste shortcut.
  //
  // Dictation tools (muesli.works, Wispr Flow, …) type by stashing the user's
  // clipboard, writing the transcript, sending the paste key, then restoring the
  // old clipboard immediately. An `invoke` read returns a tick or two later — by
  // which point the restore has already landed and we paste the PREVIOUS text.
  // A `sendSync` read completes inside the keydown handler, before the tool gets
  // a chance to put the old contents back.
  ipcMain.on('app:readClipboardSync', (evt) => {
    try { evt.returnValue = clipboard.readText(); } catch { evt.returnValue = ''; }
  });
  // NOTE: the terminal theme is mirrored into each agent's per-session Claude
  // settings at spawn (hive.ensureAgent theme option) — deliberately NOT via
  // `claude config set -g theme`, which would also restyle the user's own
  // Claude sessions outside the app.

  // ─── IPC: folder picker ─────────────────────────────────────────────────────
  ipcMain.handle('dialog:chooseFolder', async (evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    if (!win) return { ok: false as const, error: 'no window' };
    const res = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Pick a folder'
    });
    if (res.canceled || res.filePaths.length === 0) return { ok: false as const, error: 'cancelled' };
    return { ok: true as const, path: res.filePaths[0] };
  });
  // ─── IPC: Terminal.app at a folder ──────────────────────────────────────────
  ipcMain.handle('terminal:openAtFolder', async (_evt, cwd: unknown) => {
    if (typeof cwd !== 'string' || cwd.length === 0) return { ok: false, error: 'invalid cwd' };
    return new Promise<{ ok: boolean; error?: string }>((resolve) => {
      const p = spawn('open', ['-a', 'Terminal', cwd]);
      let err = '';
      p.stderr.on('data', (d) => { err += d.toString(); });
      p.on('error', (e) => resolve({ ok: false, error: e.message }));
      p.on('close', (code) => {
        if (code === 0) resolve({ ok: true });
        else resolve({ ok: false, error: err.trim() || `open exited ${code}` });
      });
    });
  });
  /** The first read of this window's visibility (the floor asks on mount, after
   *  it subscribes to 'window:visibility'). Answered from main's per-window state,
   *  so a renderer reload starts right. */
  ipcMain.handle('window:getVisibility', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return { hidden: false };
    const state = deps.windowVisibility.get(win) ?? initialWindowVisibility(win.isVisible(), win.isMinimized());
    return { hidden: windowHidden(state) };
  });
  ipcMain.handle('app:confirmClose', () => {
    deps.teardownAndQuit();
  });
  ipcMain.handle('app:cancelClose', () => {
    // Nothing to do in main: the modal closes on the renderer side.
  });
  // New Floor from the renderer (0.5.3, B21): the picker opens in the asking
  // window; the app-menu item does the same for the focused one.
  ipcMain.handle('window:newFloor', (evt) => {
    if (!readConfig().multiWindow) return { ok: false };
    return { ok: openFloorPicker(BrowserWindow.fromWebContents(evt.sender)) };
  });
  // ─── IPC: full reset (wipe data + config, relaunch into onboarding) ──────────
  ipcMain.handle('app:resetAll', async () => {
    deps.allowQuit = true;
    // Tear everything down first so nothing writes back into the dirs we wipe.
    try { stopAutomationArming(); } catch (e) { console.error('[reset] stopAutomationArming:', e); }
    try { clearMissionTimers(); } catch (e) { console.error('[reset] clearMissionTimers:', e); }
    try { clearContextTimers(); } catch (e) { console.error('[reset] clearContextTimers:', e); }
    try { stopEphemeralWorkerWatcher(); } catch (e) { console.error('[reset] stopWorkerWatcher:', e); }
    try { deps.integrationBroker.stop(); } catch (e) { console.error('[reset] broker.stop:', e); }
    try { deps.hive.stopRouter(); } catch (e) { console.error('[reset] stopRouter:', e); }
    try { stopTaskHygiene(); } catch (e) { console.error('[reset] stopTaskHygiene:', e); }
    try { deps.hookServer.stop(); } catch (e) { console.error('[reset] hookServer.stop:', e); }
    try { deps.telemetry.stop(); } catch (e) { console.error('[reset] telemetry.stop:', e); }
    try { deps.memory.stop(); } catch (e) { console.error('[reset] memory.stop:', e); }
    try { deps.reflector.stop(); } catch (e) { console.error('[reset] reflector.stop:', e); }
    try { deps.handoffJob.stop(); } catch (e) { console.error('[reset] handoffJob.stop:', e); }
    try { stopCodexSessionPrune(); } catch (e) { console.error('[reset] stopCodexSessionPrune:', e); }
    try { deps.persist.close(); } catch (e) { console.error('[reset] persist.close:', e); }
    try { deps.ptyManager.killAll(); } catch (e) { console.error('[reset] killAll:', e); }
    try { deps.hive.removeExposedCodexData(); } catch (e) { console.error('[reset] removeExposedCodexData:', e); }
    // The hive is about to be erased: nothing marked is worth committing, and a
    // git job still running would race the rm below (0.5.5 commit queue).
    try { await deps.hive.dropCommits(); } catch (e) { console.error('[reset] dropCommits:', e); }
    // Erase the hive (Michael's + every agent's memory, inboxes, tasks, board,
    // git history) and the semantic-memory palace. Only these harness-created
    // subdirs are removed — never the user's whole harnessHome folder.
    // Removed AND confirmed gone (removeTree.ts): a half removed hive keeps a
    // partial .git that the next launch takes for a working repo.
    for (const dir of [deps.hive.root(), deps.memory.palacePath()]) {
      if (!dir) continue;
      const removed = await removeTreeFully(dir);
      if (!removed.gone) console.error('[reset] rm', dir, removed.error);
      else if (removed.movedAside) console.warn(`[reset] ${dir} would not delete; moved aside to ${removed.movedAside}`);
    }
    // The roster is the renderer's half of the same state, so it retires with the
    // hive — archived into roster-backups/ rather than deleted, and cleared as the
    // active file so re-selecting this folder later doesn't resurrect agents whose
    // sessions and memory are gone.
    try { deps.roster.archive(); }
    catch (e) { console.error('[reset] roster.archive:', e); }
    // Back to first-run defaults, then relaunch clean so all in-memory services
    // re-bootstrap from scratch and the renderer lands on onboarding.
    resetConfig();
    app.relaunch();
    app.exit(0);
  });
  // ─── IPC: GitHub issue ingestion (gh CLI) ────────────────────────────────────
  ipcMain.handle('github:issues', (_evt, cwd: unknown) =>
    typeof cwd === 'string' ? listIssues(cwd) : { ok: false, error: 'no cwd' }
  );
  // ─── IPC: GitHub CI status watcher (gh CLI) ──────────────────────────────────
  ipcMain.handle('github:ciRuns', (_evt, cwd: unknown) =>
    typeof cwd === 'string' ? listCIRuns(cwd) : { ok: false, error: 'no cwd' }
  );
  // ─── IPC: desktop notifications toggle ──────────────────────────────────────
  ipcMain.handle('app:setNotifications', (_evt, val) => writeConfig({ notifications: val === true }));
  // ─── IPC: onboarding reliability — open Settings deep-link + login-item toggle ─
  /** Open a System Settings deep-link (or https URL) in the OS default handler.
   *  Restricted to Settings panes / https so the renderer can't shell arbitrary
   *  schemes. macOS uses `x-apple.systempreferences:`, Windows uses `ms-settings:`
   *  (Linux has no universal settings URI, so the renderer never sends one there).
   *  Used by the onboarding "Permissions & reliability" step. */
  ipcMain.handle('app:openExternal', async (_evt, url: unknown) => {
    if (typeof url !== 'string' || !/^(x-apple\.systempreferences:|ms-settings:|https:\/\/)/.test(url)) {
      return { ok: false, error: 'blocked url' };
    }
    await shell.openExternal(url);
    return { ok: true };
  });
  /** Toggle macOS "Open at Login" — fully programmatic, no permission prompt.
   *  Returns the resulting state so the renderer toggle reflects reality. */
  ipcMain.handle('app:setLoginItem', (_evt, enabled: unknown) => {
    app.setLoginItemSettings({ openAtLogin: enabled === true });
    return app.getLoginItemSettings().openAtLogin;
  });
  ipcMain.handle('realtime:setSessionLive', (_e, live: unknown) => {
    deps.completionWatcher.setSessionLive(live === true);
    deps.floorWatcher.setSessionLive(live === true);
    return { ok: true };
  });
  // v0.3.4: app self-knowledge for the voice get_app_info tool — version + the
  // newest CHANGELOG sections. Read-only; ships CHANGELOG.md with the app.
  ipcMain.handle('app:info', () => {
    let changelog = '';
    for (const p of [join(app.getAppPath(), 'CHANGELOG.md'), join(process.cwd(), 'CHANGELOG.md')]) {
      try { changelog = readFileSync(p, 'utf8'); if (changelog) break; } catch { /* try next */ }
    }
    const top = changelog
      ? changelog.split(/\n## /).slice(1, 3).map((s) => `## ${s}`).join('\n').slice(0, 8000)
      : '';
    return { version: app.getVersion(), changelog: top };
  });
  ipcMain.handle('realtime:drainCompletions', () => deps.completionWatcher.drainQueuedCompletions());
  ipcMain.handle('realtime:waitFor', (_e, taskId: unknown, timeoutMs: unknown) =>
    typeof taskId === 'string'
      ? deps.completionWatcher.waitFor(taskId, typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 120_000)
      : Promise.resolve({ timedOut: true as const, taskId: '' }));
}
