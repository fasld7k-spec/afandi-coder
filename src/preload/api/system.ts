import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { HarnessConfig, NotifyRecord, NotifyTarget, PowerResumeEvent, RosterSnapshot } from '../index';

/** The app and the OS: dialogs, clipboard, quit, power, windows and floors, reset, notices, links, the roster mirror. Part of `window.cth` (see ../index.ts). */
export const systemApi = {
  // ─── Dialog ──────────────────────────────────────────────────────────────
  chooseFolder: (): Promise<{ ok: true; path: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('dialog:chooseFolder'),

  // ─── Terminal.app ────────────────────────────────────────────────────────
  openTerminalAt: (cwd: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('terminal:openAtFolder', cwd),

  // ─── Clipboard ─────────────────────────────────────────────────────────────
  copyToClipboard: (text: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:copyToClipboard', text),
  /** Read the system clipboard as plain text ('' when empty/unreadable). */
  readClipboard: (): Promise<string> =>
    ipcRenderer.invoke('app:readClipboard'),
  /** Clipboard text, read SYNCHRONOUSLY. Only for the terminal's paste shortcut,
   *  where an async read loses a race against dictation tools that restore the
   *  previous clipboard right after sending the paste key.
   *
   *  TRADEOFF, stated plainly because sendSync blocks the renderer until main
   *  answers: this app has a history of main-thread stalls (iCloud-evicted files
   *  wedging a spawnSync git call), and during such a stall this call freezes the
   *  paste keystroke rather than merely delaying it. Accepted because a clipboard
   *  read is a memory lookup with no I/O, and because the async alternative is
   *  measurably WRONG — it pastes the user's previous clipboard. Do not reach for
   *  sendSync elsewhere on this reasoning; it is justified by the race, not by
   *  convenience. */
  readClipboardSync: (): string => {
    try { return ipcRenderer.sendSync('app:readClipboardSync') ?? ''; } catch { return ''; }
  },

  // ─── Quit confirmation ───────────────────────────────────────────────────
  /** How many IDE files hold unsaved text, so quitting can say so. A count,
   *  never the text (review finding 15). */
  ideDirty: (unsaved: number): void => { ipcRenderer.send('ide:dirty', unsaved); },

  onCloseRequested: (cb: (info: { ptyCount: number }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, info: { ptyCount: number }) => cb(info);
    ipcRenderer.on('app:closeRequested', listener);
    return () => ipcRenderer.removeListener('app:closeRequested', listener);
  },
  confirmClose: (): Promise<void> => ipcRenderer.invoke('app:confirmClose'),
  cancelClose: (): Promise<void> => ipcRenderer.invoke('app:cancelClose'),

  // ─── Power / wake (auto-revive wedged PTYs after sleep/lock) ────────────────
  /** Subscribe to the main-process power-resume signal; returns an unsubscribe
   *  fn. The main process catches up after a sleep/unlock and reports the PTY
   *  ids that wedged across it in `dead` — the renderer respawns ONLY those
   *  (empty `dead[]` = no-op). */
  onPowerResume: (cb: (e: PowerResumeEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: PowerResumeEvent) => cb(payload);
    ipcRenderer.on('power:resume', listener);
    return () => ipcRenderer.removeListener('power:resume', listener);
  },

  // ─── Multi-window floors ───────────────────────────────────────────────────
  /** New Floor (0.5.3, B21): asks main to open the picker in this window; the
   *  picker then calls floorOpen. Resolves { ok } once the ask is sent. */
  newFloor: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:newFloor'),
  /** Main asks this window to show the New Floor picker (the File menu item,
   *  Cmd/Ctrl+Shift+N, or newFloor above). */
  onFloorPickerOpen: (cb: () => void): (() => void) => {
    const listener = () => cb();
    ipcRenderer.on('floor:pickerOpen', listener);
    return () => ipcRenderer.removeListener('floor:pickerOpen', listener);
  },
  /** One word per remembered folder: free, current (this floor), held (another
   *  live floor, with its lock) or missing. */
  floorProbe: (paths: string[]): Promise<Array<{ path: string; state: 'free' | 'current' | 'held' | 'missing'; lock?: { pid: number; userData: string; since: string; version?: string } }>> =>
    ipcRenderer.invoke('floor:probe', paths),
  /** Open a folder as a floor of its own. Refusals: current (this floor's own
   *  hive), held (another floor), same-data-dir, invalid, mkdir-failed,
   *  no-spawner (process per floor not in this build), spawn-failed. */
  floorOpen: (req: { harnessHome: string }): Promise<{ ok: true } | { ok: false; refusal: string; lock?: { pid: number; userData: string; since: string; version?: string }; detail?: string }> =>
    ipcRenderer.invoke('floor:open', req),

  // ─── Reset ─────────────────────────────────────────────────────────────────
  /** Wipe all hive data + the memory palace, reset config, and relaunch the app
   *  into onboarding. The process exits, so this promise never resolves. */
  resetAll: (): Promise<void> => ipcRenderer.invoke('app:resetAll'),

  // ─── Desktop notifications ───────────────────────────────────────────────────
  /** Toggle native desktop notifications for agent lifecycle events. */
  setNotifications: (v: boolean): Promise<HarnessConfig> =>
    ipcRenderer.invoke('app:setNotifications', v),
  /** The notifier's history, newest first (main/notifier.ts NoticeRecord). */
  notifyList: (): Promise<NotifyRecord[]> => ipcRenderer.invoke('notify:list'),
  /** Mark notices read (by id, or 'all'); resolves to how many changed. */
  notifyMarkRead: (ids: string[] | 'all'): Promise<number> => ipcRenderer.invoke('notify:markRead', ids),
  /** What this window shows, so a toast for the thing on screen is not shown. */
  notifyNav: (nav: { view?: string; agentId?: string; taskId?: string; inboxOpen?: boolean }): void => ipcRenderer.send('notify:nav', nav),
  /** The chosen language's `notify` strings, for the toasts' words. */
  notifyStrings: (strings: unknown): void => ipcRenderer.send('notify:strings', strings),
  /** The history changed (a new notice, or some read). */
  onNotifyChanged: (cb: (e: { unread: number }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { unread: number }) => cb(payload);
    ipcRenderer.on('notify:changed', listener);
    return () => ipcRenderer.removeListener('notify:changed', listener);
  },
  /** A toast was clicked: go here. */
  onNotifyOpen: (cb: (target: NotifyTarget) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: NotifyTarget) => cb(payload);
    ipcRenderer.on('notify:open', listener);
    return () => ipcRenderer.removeListener('notify:open', listener);
  },

  // ─── Reliability / OS integration (onboarding permissions step) ──────────────
  /** Open a System Settings deep-link (or https URL) in the OS handler. Main
   *  restricts the scheme; the renderer just points at the pane. */
  openExternal: (url: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:openExternal', url),
  /** Toggle macOS "Open at Login". Resolves to the resulting state (no prompt). */
  setLoginItem: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('app:setLoginItem', enabled),

  // ─── App info ──────────────────────────────────────────────────────────────
  /** v0.3.4: app self-knowledge — version + newest changelog sections. */
  appInfo: (): Promise<{ version: string; changelog: string }> =>
    ipcRenderer.invoke('app:info'),
  // ─── Roster mirror (agents + notes + queues, shared dev ↔ packaged) ─────────
  /** Read the roster file beside the hive. SYNCHRONOUS on purpose: the zustand
   *  store is created at module load, so an async read would arrive after the
   *  first render and the floor would flash empty. One blocking round trip at
   *  boot. `null` = no file (or unreadable) — the caller then uses localStorage. */
  rosterReadSync: (): RosterSnapshot | null => {
    try { return ipcRenderer.sendSync('roster:readSync') ?? null; } catch { return null; }
  },
  /** Which hive is open, synchronously — same boot-time constraint as
   *  `rosterReadSync`, and read in the same breath: the store has to know which
   *  hive its localStorage keys belong to before it decides to trust them. */
  harnessHomeSync: (): string | null => {
    try { return ipcRenderer.sendSync('config:homeSync') ?? null; } catch { return null; }
  },
  /** Mirror the roster to disk. Debounced by the caller; main keeps the previous
   *  contents as a backup and refuses a first write that would empty a full file. */
  rosterWrite: (snap: RosterSnapshot): Promise<{ ok: boolean; skipped?: string; error?: string }> =>
    ipcRenderer.invoke('roster:write', snap),

  /** Which OS this window runs on, for platform-specific copy. */
  platform: process.platform as string,
  /** Off the Mac, the app's bar is the window's top row (main windowFrame): the application menu opens under a
   *  point of it, and the system's window controls take the bar's colours (#rrggbb) and height. The Mac answers no. */
  windowChrome: {
    popupMenu: (x: number, y: number): Promise<{ ok: boolean }> => ipcRenderer.invoke('appMenu:popup', { x, y }),
    setControls: (c: { color: string; symbolColor: string; height: number }): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:controls', c)
  },
};
