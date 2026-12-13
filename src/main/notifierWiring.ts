/**
 * The desktop notifier's Electron side (main/notifier.ts holds the rules).
 *
 *  - setToastIdentity: app.setAppUserModelId with the installer's appId. Without it a Windows
 *    toast is shown under the wrong name (electron.app.<name>) or not at all; electron-builder
 *    gives the Start menu shortcut this id, and the appId never changes (electron-builder.yml).
 *  - the toast: Electron's Notification with the app icon, silent per category; a click focuses
 *    and restores the window and sends `notify:open` with where to go (the renderer routes it).
 *    Windows toast buttons need a toastXml and a registered COM activator to report which button
 *    was pressed, which Electron does not give reliably: so click only.
 *  - the window: what the focused window shows (`notify:nav`, sent by the renderer on change).
 *  - the words: the chosen language's `notify` strings (`notify:strings`, sent by the renderer).
 *  - the history: `notify:list`, `notify:markRead`, and `notify:changed` to every window.
 *  - the sources: the hive log (a tap on appendLog), the hive's pushes (createElectronHost's
 *    onEmit), and a read of the task ledger every CARD_POLL_MS.
 */
import { app, BrowserWindow, ipcMain, nativeImage, Notification, type NativeImage } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  emitAttention, flattenNotifyStrings, Notifier, onAttention,
  type AttentionTarget, type NotifyStrings, type ToastSpec, type WindowView
} from './notifier';
import { attentionFromEmit, attentionFromLog, CardWatch, type WatchCard } from './attentionSources';
import { readConfig } from './config';

/** electron-builder.yml `appId`. Kept on purpose through the rename to Afandi Coder. */
export const APP_USER_MODEL_ID = 'local.sayedafandi.munderdifflin';
const CARD_POLL_MS = 10_000;
/** Toasts kept referenced until clicked or closed: a collected Notification loses its click. */
const LIVE_TOASTS_MAX = 20;

/** Call once, early (before the first toast). A dev run has no shortcut with the appId, so it
 *  uses the Electron binary's path, which Windows accepts as an identity. */
export function setToastIdentity(): void {
  if (process.platform !== 'win32') return;
  try { app.setAppUserModelId(app.isPackaged ? APP_USER_MODEL_ID : process.execPath); } catch { /* not fatal */ }
}

interface HiveLike {
  appendLog(event: Record<string, unknown>): void;
  registry(): { godId?: string | null; agents: Record<string, { name?: string } | undefined> };
  tasks(): unknown;
  enabled(): boolean;
}

export interface NotifierWiring {
  notifier: Notifier;
  /** For createElectronHost's onEmit: what the hive pushes to the window. */
  onHiveEmit(channel: string, payload: unknown): void;
  dispose(): void;
}

let icon: NativeImage | undefined;
function loadIcon(): void {
  // A dev run has the repo's build/icon.png; a packaged one reads the icon off its own exe.
  try {
    const png = join(app.getAppPath(), 'build', 'icon.png');
    if (existsSync(png)) { const img = nativeImage.createFromPath(png); if (!img.isEmpty()) { icon = img; return; } }
  } catch { /* try the exe */ }
  app.getFileIcon(process.execPath, { size: 'large' }).then((img) => { if (!img.isEmpty()) icon = img; }, () => { /* no icon */ });
}

export function installNotifier(main: {
  hive: HiveLike;
  liveWebContents: () => Electron.WebContents | null;
  allLiveWebContents: () => Electron.WebContents[];
  /** A project's display name (a Full Build's), from its id. */
  projectName?: (id: string | undefined) => string | undefined;
}): NotifierWiring {
  const navByWc = new Map<number, Omit<WindowView, 'focused'>>();
  let strings: NotifyStrings | null = null;
  const live = new Map<string, Notification>();

  const nameOf = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    try { return main.hive.registry().agents[id]?.name || undefined; } catch { return undefined; }
  };

  const focusWindow = (): Electron.WebContents | null => {
    const wc = main.liveWebContents();
    const win = wc ? BrowserWindow.fromWebContents(wc) : null;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    }
    return wc;
  };

  const notifier: Notifier = new Notifier({
    config: () => readConfig() as { notifications?: unknown; notify?: unknown },
    strings: () => strings,
    window: () => {
      const win = BrowserWindow.getFocusedWindow();
      if (!win || win.isDestroyed() || win.isMinimized()) return { focused: false };
      return { focused: true, ...(navByWc.get(win.webContents.id) ?? {}) };
    },
    changed: () => {
      const unread = notifier.unreadCount();
      for (const wc of main.allLiveWebContents()) { try { wc.send('notify:changed', { unread }); } catch { /* gone */ } }
    },
    show: (t: ToastSpec) => {
      if (!Notification.isSupported()) return;
      const n = new Notification({ title: t.title, body: t.body, silent: t.silent, ...(icon ? { icon } : {}) });
      const drop = (): void => { live.delete(t.id); };
      n.on('click', () => {
        drop();
        const target: AttentionTarget = notifier.click(t);
        const wc = focusWindow();
        try { wc?.send('notify:open', target); } catch { /* window gone */ }
      });
      n.on('close', drop);
      live.set(t.id, n);
      if (live.size > LIVE_TOASTS_MAX) { const first = live.keys().next().value; if (first !== undefined) live.delete(first); }
      n.show();
    }
  });

  const offAttention = onAttention((e) => { notifier.post(e); });

  // The hive log, as it is written. Own property over the prototype method, so every
  // this.appendLog in the hive's helpers goes through it too.
  const appendLog = main.hive.appendLog.bind(main.hive);
  main.hive.appendLog = (event: Record<string, unknown>): void => {
    appendLog(event);
    try { const a = attentionFromLog(event, nameOf, main.projectName); if (a) emitAttention(a); } catch { /* the log line is written */ }
  };

  const cards = new CardWatch(nameOf);
  const readCards = (): void => {
    try {
      if (!main.hive.enabled()) return;
      const v = main.hive.tasks() as { tasks?: unknown } | null;
      const list = Array.isArray(v?.tasks) ? (v!.tasks as WatchCard[]) : [];
      for (const a of cards.read(list)) emitAttention(a);
    } catch { /* next read */ }
  };
  readCards();
  const timer = setInterval(readCards, CARD_POLL_MS);
  timer.unref?.();

  loadIcon();

  ipcMain.handle('notify:list', () => notifier.history());
  ipcMain.handle('notify:markRead', (_e, ids: unknown) => notifier.markRead(
    ids === 'all' ? 'all' : Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
  ));
  ipcMain.on('notify:nav', (e, nav: unknown) => {
    const n = (nav && typeof nav === 'object' ? nav : {}) as Record<string, unknown>;
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v.slice(0, 200) : undefined);
    const id = e.sender.id;
    if (!navByWc.has(id)) e.sender.once('destroyed', () => navByWc.delete(id));
    navByWc.set(id, { view: str(n.view), agentId: str(n.agentId), taskId: str(n.taskId), inboxOpen: n.inboxOpen === true });
  });
  ipcMain.on('notify:strings', (_e, raw: unknown) => {
    const flat = flattenNotifyStrings(raw);
    strings = Object.keys(flat).length ? flat : null;
  });

  return {
    notifier,
    onHiveEmit: (channel, payload) => {
      try { const a = attentionFromEmit(channel, payload, nameOf); if (a) emitAttention(a); } catch { /* the push went out */ }
    },
    dispose: () => {
      offAttention();
      clearInterval(timer);
      notifier.dispose();
      main.hive.appendLog = appendLog;
    }
  };
}
