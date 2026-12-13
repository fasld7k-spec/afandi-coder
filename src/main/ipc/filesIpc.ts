/** IPC for files, git and worktrees: the IDE's file tree, git views, owned worktrees, attachments and drops (split out of main/index.ts). */
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import { statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { readConfig } from '../config';
import { asAttachWant, attachDialogOptions, attachName } from '../../shared/attachDialog';
import { listDir, readFileText, readFileBinary, writeFileText, statAbs, searchInRoot, makeDirIn, createFileIn, renameIn, safeResolve, type SearchOptions } from '../fs';
import { getBranch, getStatus, getLog, getBranches, getAheadBehind, isRepo, getDiff, mainRepoRoot, getLogGraph, getCommitFiles, getFileAtRev, compareRefs, listWorktrees, checkoutRef } from '../git';
import { listOwnedWorktrees, removeOwnedWorktree, worktreeSize, worktreeWork, type WorktreeAdminContext } from '../worktreeAdmin';
import { readWorktreeBase } from '../../core/worktreeBase';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type FilesIpcDeps = Pick<MainContext, 'liveWorkers' | 'preservedWorktrees' | 'ptyManager' | 'worktreeBases' | 'worktreePaths'>;

export function registerFilesIpc(deps: FilesIpcDeps): void {
  /** Reveal a path in the OS file browser — Finder, Explorer, or whatever the
   *  Linux desktop registers. Backs ⌘-click on a terminal path we cannot open
   *  ourselves (an image, an archive, an unknown extension).
   *
   *  `showItemInFolder`, NEVER `shell.openPath`, for a file. The path arrives
   *  from agent output, and openPath hands an arbitrary file to its default
   *  application: a printed `installer.dmg` or `.desktop` would be one click from
   *  executing. Revealing only ever opens a file browser, so the worst an agent
   *  can achieve by printing a path is a window at a folder the user could
   *  already open themselves.
   *
   *  Directory packages such as macOS .app bundles can execute through
   *  openPath too. Every kind of path is selected in its parent instead. */
  ipcMain.handle('fs:revealPath', async (_evt, p: unknown) => {
    if (typeof p !== 'string' || !p.length || p.length > 4096 || p.includes('\0')) {
      return { ok: false, error: 'bad request' };
    }
    const st = await statAbs(p);
    if (!st.exists) return { ok: false, error: 'not found' };
    try {
      shell.showItemInFolder(st.path);
      return { ok: true };
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  });
  /**
   * Delete means TRASH, and it is not a policy this handler is free to revisit.
   *
   * `shell.trashItem` puts the path in the OS bin, where the person who deleted
   * the wrong thing can get it back with the gesture they already know. An
   * `unlink` here would be the app permanently destroying a file on behalf of a
   * click in a tree — and the tree is one row tall, so the click that deletes
   * the file is one pixel from the click that opens it.
   */
  ipcMain.handle('fs:trash', async (_evt, root: unknown, rel: unknown) => {
    if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
    if (!rel.trim() || rel.includes('\0')) return { ok: false, error: 'invalid args' };
    const abs = await safeResolve(root, rel);
    if (!abs) return { ok: false, error: 'path escapes root' };
    // Trashing the root itself would take the workspace with it.
    if (abs === await safeResolve(root, '')) return { ok: false, error: 'that is the workspace itself' };
    try {
      await shell.trashItem(abs);
      return { ok: true as const, path: abs };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  ipcMain.handle('fs:listDir', (_evt, root: unknown, rel: unknown) => {
    if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
    return listDir(root, rel);
  });
  ipcMain.handle('fs:readFile', (_evt, root: unknown, rel: unknown) => {
    if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
    return readFileText(root, rel);
  });
  ipcMain.handle('fs:readBinary', (_evt, root: unknown, rel: unknown) => {
    if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
    return readFileBinary(root, rel);
  });
  ipcMain.handle('fs:writeFile', (_evt, root: unknown, rel: unknown, content: unknown) => {
    if (typeof root !== 'string' || typeof rel !== 'string' || typeof content !== 'string') return { ok: false, error: 'invalid args' };
    return writeFileText(root, rel, content);
  });
  ipcMain.handle('fs:statAbs', (_evt, p: unknown) => {
    if (typeof p !== 'string' || p.length > 4096 || p.includes('\0')) return { exists: false, isFile: false, path: '' };
    return statAbs(p);
  });
  ipcMain.handle('fs:search', (_evt, root: unknown, query: unknown, opts: unknown) => {
    if (typeof root !== 'string' || typeof query !== 'string') return { ok: false, error: 'invalid args' };
    return searchInRoot(root, query, opts && typeof opts === 'object' ? (opts as SearchOptions) : {});
  });
  ipcMain.handle('fs:mkdir', (_evt, root: unknown, rel: unknown) => {
    if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
    return makeDirIn(root, rel);
  });
  ipcMain.handle('fs:createFile', (_evt, root: unknown, rel: unknown) => {
    if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
    return createFileIn(root, rel);
  });
  ipcMain.handle('fs:rename', (_evt, root: unknown, from: unknown, to: unknown) => {
    if (typeof root !== 'string' || typeof from !== 'string' || typeof to !== 'string') return { ok: false, error: 'invalid args' };
    return renameIn(root, from, to);
  });
  ipcMain.handle('git:isRepo', (_evt, cwd: unknown) => (typeof cwd === 'string' ? isRepo(cwd) : false));
  ipcMain.handle('git:mainRepo', (_evt, cwd: unknown) => (typeof cwd === 'string' && cwd ? mainRepoRoot(cwd) : null));
  ipcMain.handle('git:branch', (_evt, cwd: unknown) => (typeof cwd === 'string' ? getBranch(cwd) : { error: 'invalid cwd' }));
  ipcMain.handle('git:status', (_evt, cwd: unknown) => (typeof cwd === 'string' ? getStatus(cwd) : { error: 'invalid cwd' }));
  ipcMain.handle('git:log', (_evt, cwd: unknown, n: unknown) => {
    if (typeof cwd !== 'string') return { error: 'invalid cwd' };
    return getLog(cwd, typeof n === 'number' ? Math.min(500, Math.max(1, n)) : 50);
  });
  ipcMain.handle('git:branches', (_evt, cwd: unknown) => (typeof cwd === 'string' ? getBranches(cwd) : { error: 'invalid cwd' }));
  ipcMain.handle('git:aheadBehind', (_evt, cwd: unknown) => (typeof cwd === 'string' ? getAheadBehind(cwd) : { error: 'invalid cwd' }));
  ipcMain.handle('git:diff', (_evt, cwd: unknown, relPath: unknown) => {
    if (typeof cwd !== 'string' || typeof relPath !== 'string') return { ok: false, error: 'invalid args' };
    return getDiff(cwd, relPath);
  });
  ipcMain.handle('git:logGraph', (_evt, cwd: unknown, n: unknown, skip: unknown) => {
    if (typeof cwd !== 'string') return { error: 'invalid args' };
    const count = Math.min(500, Math.max(1, typeof n === 'number' ? n : 200));
    return getLogGraph(cwd, count, Math.max(0, typeof skip === 'number' ? skip : 0));
  });
  ipcMain.handle('git:commitFiles', (_evt, cwd: unknown, sha: unknown) => {
    if (typeof cwd !== 'string' || typeof sha !== 'string') return { error: 'invalid args' };
    return getCommitFiles(cwd, sha);
  });
  ipcMain.handle('git:showFile', (_evt, cwd: unknown, rev: unknown, relPath: unknown) => {
    if (typeof cwd !== 'string' || typeof rev !== 'string' || typeof relPath !== 'string') return { ok: false, error: 'invalid args' };
    return getFileAtRev(cwd, rev, relPath);
  });
  ipcMain.handle('git:compareRefs', (_evt, cwd: unknown, base: unknown, head: unknown, mode: unknown) => {
    if (typeof cwd !== 'string' || typeof base !== 'string' || typeof head !== 'string') return { error: 'invalid args' };
    return compareRefs(cwd, base, head, mode === 'two' ? 'two' : 'three');
  });
  ipcMain.handle('git:worktrees', (_evt, cwd: unknown) => (typeof cwd === 'string' ? listWorktrees(cwd) : { error: 'invalid args' }));
  ipcMain.handle('git:checkout', (_evt, cwd: unknown, ref: unknown, detach: unknown) => {
    if (typeof cwd !== 'string' || typeof ref !== 'string') return { ok: false, error: 'invalid args' };
    // Never swap files under an agent that is working: a terminal in this tree
    // that wrote output in the last 10 seconds counts as mid run.
    const busy = deps.ptyManager.list().find((p) =>
      (p.cwd === cwd || p.cwd.startsWith(cwd.endsWith('/') ? cwd : `${cwd}/`)) && Date.now() - p.lastOutputAt < 10_000);
    if (busy) return { ok: false, error: `an agent is actively working in this repo (${busy.id}) — try again when it goes quiet` };
    return checkoutRef(cwd, ref, detach === true);
  });
  // 0.5.3, feature 24: the worktree list (main/worktreeAdmin.ts holds the rules).
  /** What only the running app knows: where the app makes worktrees, which
   *  terminals are running and in which folder, and the base it recorded. A folder
   *  that is still being set up has no terminal yet, so the tracked paths count as
   *  live as well. */
  function worktreeAdminContext(): WorktreeAdminContext {
    const roots = new Set<string>();
    const home = readConfig().harnessHome;
    if (home) roots.add(join(home, 'worktrees'));
    for (const p of deps.worktreePaths.values()) roots.add(dirname(p));
    for (const e of deps.preservedWorktrees.values()) roots.add(dirname(e.wtPath));
    const bases = new Map<string, string>();
    for (const [id, p] of deps.worktreePaths) { const b = deps.worktreeBases.get(id) ?? deps.liveWorkers.get(id)?.baseBranch; if (b) bases.set(p, b); }
    for (const e of deps.preservedWorktrees.values()) bases.set(e.wtPath, e.baseBranch);
    return {
      roots: [...roots],
      liveCwds: [...deps.ptyManager.list().map(t => t.cwd), ...deps.worktreePaths.values()],
      // After a restart the maps are empty: the base written beside the worktree answers.
      baseFor: (p) => bases.get(p) ?? readWorktreeBase(p) ?? undefined
    };
  }
  ipcMain.handle('worktrees:list', () => listOwnedWorktrees(worktreeAdminContext()));
  ipcMain.handle('worktrees:work', (_evt, path: unknown) => (typeof path === 'string' && path ? worktreeWork(path, worktreeAdminContext()) : null));
  ipcMain.handle('worktrees:size', (_evt, path: unknown) => (typeof path === 'string' && path ? worktreeSize(path, worktreeAdminContext().roots) : null));
  ipcMain.handle('worktrees:remove', (_evt, path: unknown, confirmed: unknown) => {
    if (typeof path !== 'string' || !path) return { ok: false, code: 'git-failed', error: 'invalid path' };
    return removeOwnedWorktree(path, confirmed === true, worktreeAdminContext());
  });
  // ─── IPC: composer attachments (images + arbitrary files, attached by PATH) ──
  // The message queue pipes raw text into a Claude CLI PTY, so attachments travel
  // as a file PATH the agent reads with its Read tool.
  // Picker offers an Images group + All Files.
  // Any file, a PDF or a video included, and folders (0.5.3, I8). The Mac takes
  // both kinds in one picker; Windows and Linux cannot, so their composers ask
  // for one kind per button (shared/attachDialog).
  ipcMain.handle('dialog:attachFiles', async (evt, want: unknown) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    if (!win) return { ok: false as const, error: 'no window' };
    const res = await dialog.showOpenDialog(win, attachDialogOptions(process.platform, asAttachWant(want)));
    if (res.canceled || res.filePaths.length === 0) return { ok: false as const, error: 'cancelled' };
    const isFolder = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };
    return { ok: true as const, files: res.filePaths.map((p) => ({ path: p, name: attachName(p, isFolder(p)) })) };
  });
  // Persist the current native clipboard image to a temp PNG so a pasted
  // screenshot can be attached by PATH. Returns an error result when the
  // clipboard holds no image (e.g. a normal text paste).
  ipcMain.handle('clipboard:saveImage', async () => {
    try {
      const img = clipboard.readImage();
      if (img.isEmpty()) return { ok: false as const, error: 'no image in clipboard' };
      const dir = join(app.getPath('temp'), 'cth-pastes');
      mkdirSync(dir, { recursive: true });
      const name = `paste-${Date.now()}.png`;
      const dest = join(dir, name);
      writeFileSync(dest, img.toPNG());
      return { ok: true as const, file: { path: dest, name } };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });
  // Persist a dropped File that carried no resolvable path. macOS file-promise
  // sources (the Cmd Shift 5 screenshot thumbnail among them) can hand Chromium
  // the file's bytes without a stable path webUtils.getPathForFile can name, and
  // the message body needs a PATH the agent Reads. The renderer sends the bytes;
  // the copy written here is app-owned, so it also cannot vanish the way the
  // screencaptureui staging file under TemporaryItems does. (founder, 5 Sep 2026)
  const DROP_SAVE_MAX_BYTES = 64 * 1024 * 1024;
  ipcMain.handle('drop:saveFile', async (_evt, name: unknown, bytes: unknown) => {
    try {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        return { ok: false as const, error: 'no bytes' };
      }
      if (bytes.byteLength > DROP_SAVE_MAX_BYTES) {
        return { ok: false as const, error: 'file too large to persist' };
      }
      // The name names a file on the user's disk: strip separators and control
      // characters, keep the tail so the extension survives, never trust it raw.
      const raw = typeof name === 'string' && name ? name : 'drop';
      const safe = raw.replace(/[/\\]/g, '').replace(/[\u0000-\u001f]/g, '').slice(-80) || 'drop';
      const dir = join(app.getPath('temp'), 'cth-drops');
      mkdirSync(dir, { recursive: true });
      const dest = join(dir, `${Date.now()}-${safe}`);
      writeFileSync(dest, bytes);
      return { ok: true as const, file: { path: dest, name: safe } };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  });
}
