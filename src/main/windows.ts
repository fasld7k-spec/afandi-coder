/** The app's windows: creating them, their bounds, frame and menu, the office label, and the live web contents (split out of main/index.ts). */
import { app, BrowserWindow, dialog, Menu, screen } from 'electron';
import { join } from 'node:path';
import { installWindowHealth, logQuitPromptDecision } from './rendererHealth';
import { readConfig } from './config';
import { initialWindowVisibility, nextWindowVisibility, windowHidden, type WindowVisibilityEvent } from './windowVisibility';
import { openFloorPicker } from './floorGate';
import { sharedDataDir } from './sharedData';
import { liveOfficeCount, officeLabel, windowTitle } from './floorNumber';
import { pidAlive } from './floorLock';
import { pendingInstallRelaunch, endCliSetup, agentRuns, endCodexHold } from './cliSetupFlow';
import { teardownPty } from './workerTeardown';
import { syncKeepAwake } from './missions';
import { keepDemandScreen } from './agentStart';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type WindowsDeps = Pick<MainContext, 'allowQuit' | 'allWindows' | 'confirmLosingIdeEdits' | 'floorSeq' | 'ideDirtyByWindow' | 'liveWorkers' | 'mainWindow' | 'officeNumber' | 'persist' | 'ptyManager' | 'ptyOwners' | 'rendererReadyForHires' | 'rendererUrl' | 'windowVisibility'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: WindowsDeps;
export function initWindows(main: WindowsDeps): void {
  deps = main;
}

/** The live renderer webContents, or null if the window is gone/destroyed.
 *  Anything that emits to the renderer from a timer/socket/child callback must
 *  route through here — during quit the window can be destroyed while those
 *  callbacks are still in flight, and `.send()` on a destroyed webContents
 *  throws "Object has been destroyed" (the main-process crash dialog). */
export function liveWebContents(): Electron.WebContents | null {
  const wc = deps.mainWindow?.webContents;
  if (wc && !wc.isDestroyed()) return wc;
  // Primary gone (closed/destroyed): fall back to any other live window so a
  // global event still reaches a renderer instead of being silently dropped.
  for (const w of deps.allWindows) {
    if (!w.isDestroyed() && !w.webContents.isDestroyed()) return w.webContents;
  }
  return null;
}
/** Every live window's webContents (main and floors alike), for events that
 *  describe shared state and must reach each renderer, not just the focused
 *  one. Every window goes through createWindow, which registers it here. */
export function allLiveWebContents(): Electron.WebContents[] {
  const out: Electron.WebContents[] = [];
  for (const w of deps.allWindows) {
    if (!w.isDestroyed() && !w.webContents.isDestroyed()) out.push(w.webContents);
  }
  return out;
}
/** The persisted main-window geometry (kv key `window.bounds`). */
interface WindowBounds { x?: number; y?: number; width: number; height: number }
const DEFAULT_WIN = { width: 1440, height: 900 };
const MIN_WIN = { width: 1280, height: 800 };
/** Validate + clamp restored bounds: enforce the minimum size, and drop a
 *  position that no longer lands on any connected display (monitor unplugged) so
 *  the window can't open off-screen. Returns null for unusable input. */
function clampBounds(b: unknown): WindowBounds | null {
  if (!b || typeof b !== 'object') return null;
  const r = b as Partial<WindowBounds>;
  if (typeof r.width !== 'number' || typeof r.height !== 'number') return null;
  const width = Math.max(MIN_WIN.width, Math.round(r.width));
  const height = Math.max(MIN_WIN.height, Math.round(r.height));
  if (typeof r.x !== 'number' || typeof r.y !== 'number') return { width, height };
  const x = Math.round(r.x), y = Math.round(r.y);
  // Keep the position only if the window rect overlaps some display's work area.
  const onScreen = screen.getAllDisplays().some((d) => {
    const wa = d.workArea;
    return x < wa.x + wa.width && x + width > wa.x && y < wa.y + wa.height && y + height > wa.y;
  });
  return onScreen ? { x, y, width, height } : { width, height };
}
/** Minimal trailing-edge debounce for the move/resize flood. */
function debounce(fn: () => void, ms: number): () => void {
  let t: NodeJS.Timeout | null = null;
  return () => { if (t) clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
}
/** Cascade a new floor off the focused window so it doesn't stack exactly on
 *  top, clamped on-screen (clampBounds drops an off-display position). */
function floorCascade(): WindowBounds | null {
  const base = (deps.mainWindow && !deps.mainWindow.isDestroyed())
    ? deps.mainWindow
    : [...deps.allWindows].find((w) => !w.isDestroyed());
  if (!base) return null;
  const b = base.getBounds();
  const OFFSET = 36;
  return clampBounds({ x: b.x + OFFSET, y: b.y + OFFSET, width: b.width, height: b.height });
}
function officeTitle(): string {
  return windowTitle(deps.officeNumber, liveOfficeCount(sharedDataDir(), pidAlive));
}
export function applyOfficeLabel(): void {
  try {
    const live = liveOfficeCount(sharedDataDir(), pidAlive);
    const { badge } = officeLabel(deps.officeNumber, live);
    const title = windowTitle(deps.officeNumber, live);
    for (const w of deps.allWindows) {
      if (w.isDestroyed()) continue;
      if (w.getTitle() !== title) w.setTitle(title);
    }
    if (process.platform === 'darwin' && app.dock && app.dock.getBadge() !== badge) app.dock.setBadge(badge);
  } catch { /* a label is never worth a crash */ }
}
/**
 * Create a window. The PRIMARY window (no opts) restores saved geometry, uses
 * the default session, runs the hive, and keeps the existing app-quit warning.
 * A FLOOR window (`{ floor: true }`) gets its own persistent session partition
 * — isolating its renderer state (agents/queues/selection) from every other
 * window — cascades its position, and on close stops only its OWN terminals
 * while the app keeps running.
 */
/** The frame of an office or IDE window. The Mac keeps its hidden inset title bar: the traffic lights sit on our
 *  bar. On Windows and Linux there is no title bar and no menu row of the system's: our bar is the window's one
 *  top row, the system's minimise, maximise and close are drawn over its right end (titleBarOverlay) in the bar's
 *  colours, which the page sets as its theme and skin change (`window:controls`), and the menu opens from a
 *  button in the bar (`appMenu:popup`). The menu's shortcuts work as before. */
const WINDOW_BAR_HEIGHT = 38;
function windowFrame(): Pick<Electron.BrowserWindowConstructorOptions, 'titleBarStyle' | 'titleBarOverlay'> {
  if (process.platform === 'darwin') return { titleBarStyle: 'hiddenInset' };
  return { titleBarStyle: 'hidden', titleBarOverlay: { color: '#FFFDF5', symbolColor: '#3D2E4A', height: WINDOW_BAR_HEIGHT } };
}
/** Off the Mac, the menu row is never drawn (a Linux window would draw it under the hidden title bar); the menu
 *  stays the application's, so its shortcuts still work, and opens from our bar. */
function hideMenuRow(win: BrowserWindow): void {
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false);
}
/** The windows that are floors. */
const floorContents = new WeakSet<Electron.WebContents>();
/** The main window while it is open; null once it has closed, undefined before the first. mainWindow is not this: it follows the focus and passes on when a window closes. */
export let primaryWindow: BrowserWindow | null | undefined;
export function createWindow(opts: { floor?: boolean } = {}): BrowserWindow {
  const isFloor = opts.floor === true;

  // Primary restores saved geometry; floors cascade off the focused window.
  let saved: WindowBounds | null = null;
  if (!isFloor) { try { saved = clampBounds(deps.persist.getKv('window.bounds')); } catch { saved = null; } }
  const cascade = isFloor ? floorCascade() : null;
  const geom = cascade ?? saved;

  const win = new BrowserWindow({
    width: geom?.width ?? DEFAULT_WIN.width,
    height: geom?.height ?? DEFAULT_WIN.height,
    ...(geom && geom.x !== undefined && geom.y !== undefined ? { x: geom.x, y: geom.y } : {}),
    minWidth: MIN_WIN.width,
    minHeight: MIN_WIN.height,
    title: officeTitle(),
    backgroundColor: '#FFF8E7',
    ...windowFrame(),
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Keep Chromium's OS renderer sandbox active; privileged work stays behind
      // the narrow contextBridge/IPC surface owned by the main process.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // The renderer runs the hive's heartbeat loops (inbox nudge, message
      // flush, telemetry polls). Chromium throttles timers in occluded windows
      // — incl. behind the LOCK SCREEN — which silently stalls the hive while
      // the user is away. Don't.
      backgroundThrottling: false,
      // Each floor gets its OWN persistent session partition → isolated
      // localStorage so floors never share or stomp each other's office state.
      // The primary keeps the DEFAULT session so existing persisted state loads.
      ...(isFloor ? { partition: `persist:floor-${++deps.floorSeq}` } : {})
    }
  });
  // The page's <title> would put the plain name back over the office number.
  win.on('page-title-updated', (e) => { e.preventDefault(); });
  hideMenuRow(win);

  // Capture the webContents once: after 'closed' the window is gone, but this
  // reference stays valid as the per-PTY ownership key.
  const wc = win.webContents;
  /** Read now: a destroyed webContents throws on `.id`, and 'closed' runs after. */
  const wcId = wc.id;

  // Renderer liveness. Installed BEFORE the first load so a crash during load
  // is caught too. A dead renderer used to leave this window mapped and frozen
  // forever, with the compositor's "Terminate" (which kills the whole agent
  // tree) as the only way out. See rendererHealth.ts.
  installWindowHealth(win, {
    label: isFloor ? 'floor' : 'primary',
    // A reload keeps the same webContents object, so PTY ownership and the
    // default sink stay valid; re-assert the sink anyway so the primary's
    // routing survives even if that ever stops being true.
    onReloaded: (next) => { if (!isFloor) deps.ptyManager.attachWebContents(next); }
  });

  deps.allWindows.add(win);
  if (isFloor) floorContents.add(wc);
  // Global timer events follow the user — the most-recently-focused window is
  // primary. The primary is also seeded synchronously so boot events route now.
  win.on('focus', () => { deps.mainWindow = win; });
  if (!isFloor) { deps.mainWindow = win; primaryWindow = win; }

  // The floor pauses while its OWN window is off screen: minimised, hidden,
  // Cmd+H, or (macOS) fully covered. Each window sends to its own renderer, never
  // to mainWindow (the last focused), so every floor follows its own window.
  // focus clears both flags: a focused window is on screen, so a missed 'show'
  // cannot leave a frozen floor in front of the person.
  deps.windowVisibility.set(win, initialWindowVisibility(win.isVisible(), win.isMinimized()));
  const onVisibility = (ev: WindowVisibilityEvent) => {
    const next = nextWindowVisibility(deps.windowVisibility.get(win) ?? initialWindowVisibility(true, false), ev);
    deps.windowVisibility.set(win, next);
    if (!wc.isDestroyed()) wc.send('window:visibility', { hidden: windowHidden(next) });
  };
  win.on('minimize', () => onVisibility('minimize'));
  win.on('restore', () => onVisibility('restore'));
  win.on('hide', () => onVisibility('hide'));
  win.on('show', () => onVisibility('show'));
  win.on('focus', () => onVisibility('focus'));

  // Permission gate for the renderer (our own trusted, local content). The
  // only permission we constrain is microphone capture: open only while a
  // Realtime Michael voice session (`realtimeVoiceEnabled`, flipped on by the
  // session at start() before getUserMedia, off at stop()) is on. Every other
  // permission keeps the app's prior permissive behavior (e.g. clipboard for
  // xterm/editor copy must keep working).
  const micFeatureLive = (): boolean => readConfig().realtimeVoiceEnabled === true;
  const ses = win.webContents.session;
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (permission === 'media') {
      const mediaTypes = details && 'mediaTypes' in details ? details.mediaTypes : undefined;
      const wantsAudio = !mediaTypes || mediaTypes.includes('audio');
      callback(micFeatureLive() && wantsAudio);
      return;
    }
    callback(true);
  });
  ses.setPermissionCheckHandler((_wc, permission) => {
    if (permission === 'media') return micFeatureLive();
    return true;
  });

  // Only the primary persists geometry (kv `window.bounds`); floors cascade
  // fresh each launch. Skip while maximized/minimized so a restore doesn't save
  // the fullscreen rect.
  if (!isFloor) {
    const saveBounds = debounce(() => {
      if (win.isDestroyed() || win.isMinimized() || win.isMaximized()) return;
      try { deps.persist.setKv('window.bounds', win.getBounds()); } catch { /* DB best-effort */ }
    }, 400);
    win.on('resized', saveBounds);
    win.on('moved', saveBounds);
    win.on('close', () => {
      if (win.isDestroyed() || win.isMinimized() || win.isMaximized()) return;
      try { deps.persist.setKv('window.bounds', win.getBounds()); } catch { /* DB best-effort */ }
    });
  }


  // ready-to-show is the usual cue, but on the first launch after an install it has been seen
  // never to fire, leaving the app running with no window. The page having loaded, or eight
  // seconds, shows it anyway.
  let shown = false;
  const reveal = (why: string): void => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    if (why !== 'ready-to-show') console.warn(`[window] shown on ${why}; ready-to-show had not fired`);
    win.show();
  };
  win.once('ready-to-show', () => reveal('ready-to-show'));
  win.webContents.once('did-finish-load', () => setTimeout(() => reveal('did-finish-load'), 1500));
  setTimeout(() => reveal('timeout'), 8000);

  // A link that opens a new window (target=_blank, which the markdown renderer emits) goes to the
  // person's browser and never becomes a window of this app: navigationGuard.ts, on every contents.

  // Close interception when live PTYs exist. The red-X destroys the window;
  // intercept it the same way before-quit does so PTY users aren't surprised.
  win.on('close', (e) => {
    if (deps.allowQuit) return;
    // Closing a window unmounts its IDE and every unsaved buffer in it.
    if (!deps.confirmLosingIdeEdits(win, deps.ideDirtyByWindow.get(wc.id) ?? 0)) { e.preventDefault(); return; }
    if (isFloor) {
      // A floor's close is NOT an app quit — confirm only its OWN terminals,
      // via a self-contained native dialog (no renderer modal). Confirming lets
      // the window close; its PTYs are stopped in the 'closed' handler.
      const owned = deps.ptyManager.countByOwner(wc);
      if (owned > 0) {
        const choice = dialog.showMessageBoxSync(win, {
          type: 'warning',
          buttons: ['Close floor', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          message: `Close this floor? ${owned} running terminal${owned === 1 ? '' : 's'} on it will be stopped.`,
          detail: 'Other floors keep running.'
        });
        if (choice === 1) e.preventDefault();
      }
      return;
    }
    // Primary window, on the Mac, with another window of this app open: it closes
    // alone. Its terminals stop once it has closed, below, and only after asking.
    if (process.platform === 'darwin' && deps.allWindows.size > 1) {
      const stopping = mainWindowTerminals(win).length;
      if (stopping > 0) {
        const choice = dialog.showMessageBoxSync(win, {
          type: 'warning',
          buttons: ['Close window', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          message: `Close this window? ${stopping} running terminal${stopping === 1 ? '' : 's'} on it will stop.`,
          detail: 'Your other windows stay open.'
        });
        if (choice === 1) e.preventDefault();
      }
      return;
    }
    // Primary window: the app-wide quit warning (renderer modal).
    const count = deps.ptyManager.list().length;
    if (count === 0) return;
    // Same wedge as before-quit: with no renderer to draw the warning, cancelling
    // the close leaves a window that can never be closed. Let it go instead.
    if (!logQuitPromptDecision(win, 'window-close')) return;
    e.preventDefault();
    win.focus();
    wc.send('app:closeRequested', { ptyCount: count });
  });

  // The primary is the default PTY sink; floors route purely by per-PTY owner.
  if (!isFloor) deps.ptyManager.attachWebContents(wc);

  // A main-frame reload unmounts the renderer's hire subscription — queue again
  // until the fresh renderer drains. Guard on isMainFrame: a stray sub-frame
  // navigation must NOT flip readiness off (the renderer only drains on mount,
  // so a later deep link would otherwise queue and sit until a full reload).
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame) deps.rendererReadyForHires = false;
    // A reloaded page lost its unsaved IDE text; its count goes with it.
    if (details.isMainFrame && !details.isSameDocument) deps.ideDirtyByWindow.forget(wcId);
  });

  if (deps.rendererUrl) {
    win.loadURL(deps.rendererUrl);
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  win.on('closed', () => {
    deps.allWindows.delete(win);
    // Its unsaved IDE text went with it, so the next quit must not ask about it.
    deps.ideDirtyByWindow.forget(wcId);
    // A closed floor must not leave its terminals running headless. (Natural
    // onExit teardown — archive + worktree cleanup — still runs per PTY.)
    if (isFloor) { try { deps.ptyManager.killByOwner(wc); } catch { /* best-effort */ } }
    if (primaryWindow === win) {
      primaryWindow = null;
      if (process.platform === 'darwin' && !deps.allowQuit && deps.allWindows.size > 0) stopMainWindowTerminals(win);
    }
    if (deps.mainWindow === win) {
      deps.mainWindow = null;
      for (const w of deps.allWindows) { if (!w.isDestroyed()) { deps.mainWindow = w; break; } }
    }
    syncKeepAwake();
  });

  return win;
}
/** The terminals the main window stops when it closes alone: every one but
 *  those a floor still open on this computer owns. */
function mainWindowTerminals(win: BrowserWindow): string[] {
  const kept = new Set<Electron.WebContents>();
  for (const w of deps.allWindows) {
    if (w !== win && !w.isDestroyed() && floorContents.has(w.webContents)) kept.add(w.webContents);
  }
  return deps.ptyManager.list().map((p) => p.id).filter((id) => {
    const owner = deps.ptyOwners.get(id);
    return !(owner && kept.has(owner));
  });
}
/** Stop them so that the main window can bring them back when it opens again, as
 *  after a quit. Not killByOwner: that leaves the exit handler on, and each would
 *  count as an agent that ended on its own, and lose a clean worktree. */
function stopMainWindowTerminals(win: BrowserWindow): void {
  for (const id of mainWindowTerminals(win)) {
    try {
      const temp = deps.liveWorkers.get(id);
      if (temp) temp.result = 'stopped';
      keepDemandScreen(id);
      deps.ptyManager.kill(id);
      teardownPty(id, temp ? 'worker' : 'revive');
      pendingInstallRelaunch.delete(id);
      endCliSetup(id);
      agentRuns.delete(id);
      endCodexHold(id);
    } catch (e) { console.error('[window] stop failed:', e); }
  }
}
/** Build + install the application menu. Only called when multiWindow is on, so
 *  flag-off keeps Electron's default menu (zero behavior change). Uses standard
 *  role-based items so copy/paste/quit/etc. work per-platform, and adds the
 *  "Another Office…" item (Cmd/Ctrl+Shift+N; "New Floor" before the office
 *  cleanup, audit F7: the floor is the office, and this opens another one). */
export function installAppMenu(): void {
  const isMac = process.platform === 'darwin';
  const newFloorItem = {
    label: 'Another Office…',
    accelerator: 'CmdOrCtrl+Shift+N',
    // 0.5.3, B21: ask where to start (the picker in the focused window), not
    // a second window of this floor.
    click: () => { openFloorPicker(); }
  };
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: isMac
        ? [newFloorItem, { type: 'separator' as const }, { role: 'close' as const }]
        : [newFloorItem, { type: 'separator' as const }, { role: 'quit' as const }]
    },
    // The Edit menu is spelled out rather than `{ role: 'editMenu' }` for one
    // reason: `registerAccelerator: false` on the clipboard items.
    //
    // A registered accelerator is claimed by the MENU, which then replays the
    // action through `webContents.paste()` — an async hop that runs a beat after
    // the keystroke. Dictation tools (Muesli, Wispr Flow, …) insert text by
    // stashing the clipboard, writing the transcript, sending the paste key, and
    // restoring the old clipboard immediately; the menu's late paste therefore
    // read the RESTORED clipboard and typed the user's previous copy instead of
    // what they had just said. It hit the terminal and the composer alike,
    // because both were downstream of the same replay.
    //
    // With registerAccelerator false the item still shows its shortcut, but the
    // key is left for the focused element to handle inline — xterm's own paste
    // handler and the textarea's native paste event both read the clipboard
    // synchronously, inside the keystroke, before any restore can land.
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const, registerAccelerator: false },
        { role: 'redo' as const, registerAccelerator: false },
        { type: 'separator' as const },
        { role: 'cut' as const, registerAccelerator: false },
        { role: 'copy' as const, registerAccelerator: false },
        { role: 'paste' as const, registerAccelerator: false },
        { role: 'selectAll' as const, registerAccelerator: false }
      ]
    },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
