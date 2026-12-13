import { ipcRenderer, webUtils } from 'electron';
import type { AttachWant } from '../../shared/attachDialog';
import type { DirEntry, FsOpResult, SearchHit } from '../index';

/** Files: the sandboxed file tree and search, and composer attachments. Part of `window.cth` (see ../index.ts). */
export const filesApi = {
  // ─── Filesystem (sandboxed to cwd) ───────────────────────────────────────
  listDir: (root: string, rel: string): Promise<
    { ok: true; entries: DirEntry[]; path: string } | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:listDir', root, rel),
  readFile: (root: string, rel: string): Promise<
    { ok: true; content: string; path: string; size: number } | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:readFile', root, rel),
  /** Raw bytes for files `readFile` refuses (images). The renderer has no way to
   *  load them off disk — the CSP allows no `file:` source and no file protocol
   *  is registered — so images travel as bytes and become a `blob:` URL in the
   *  renderer, which `img-src` already permits. Root-confined and size-capped in
   *  the main process; `mime` is derived from the extension. */
  readBinary: (root: string, rel: string): Promise<
    // `Uint8Array<ArrayBuffer>`, not the bare alias: structured clone always
    // hands the renderer a view over a plain ArrayBuffer, and saying so is what
    // lets the value go straight into `new Blob([...])` — the default
    // `ArrayBufferLike` admits SharedArrayBuffer, which BlobPart rejects.
    { ok: true; bytes: Uint8Array<ArrayBuffer>; mime: string; path: string; size: number }
    | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:readBinary', root, rel),
  writeFile: (root: string, rel: string, content: string): Promise<
    { ok: true; path: string } | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:writeFile', root, rel, content),
  /** v0.3.4: existence check for an absolute path (expands ~) — backs the
   *  terminal ⌘-click markdown flow. Metadata only, never contents. */
  statAbs: (p: string): Promise<{ exists: boolean; isFile: boolean; path: string }> =>
    ipcRenderer.invoke('fs:statAbs', p),
  /** Show a path in the OS file browser (Finder / Explorer / the Linux default).
   *  Backs ⌘-click on a terminal path we have no viewer for. Reveals only — main
   *  never launches a file's default application, because the path came from
   *  agent output. */
  revealPath: (p: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('fs:revealPath', p),

  /** Repo-wide text search (0.4.9 phase 9). Root-confined and bounded four
   *  ways in main; `truncated` says the answer is partial rather than letting
   *  a capped result read as the whole of it. */
  searchFiles: (root: string, query: string, opts?: {
    regex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; maxHits?: number;
  }): Promise<
    { ok: true; hits: SearchHit[]; truncated: boolean; filesScanned: number }
    | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:search', root, query, opts ?? {}),
  /** New folder. Fails rather than succeeding silently on one that exists. */
  makeDir: (root: string, rel: string): Promise<FsOpResult> =>
    ipcRenderer.invoke('fs:mkdir', root, rel),
  /** New empty file. Never truncates an existing one. */
  createFile: (root: string, rel: string): Promise<FsOpResult> =>
    ipcRenderer.invoke('fs:createFile', root, rel),
  /** Rename or move inside the root. Both ends are confined, and it refuses to
   *  clobber: POSIX rename would silently replace the destination. */
  renamePath: (root: string, from: string, to: string): Promise<FsOpResult> =>
    ipcRenderer.invoke('fs:rename', root, from, to),
  /** Delete to the OS bin, never permanently. Recoverable by the gesture the
   *  person already knows, because this is one row away from "open". */
  trashPath: (root: string, rel: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('fs:trash', root, rel),

  // ─── Composer attachments (images + files, sent to agents by PATH) ─────────
  attachFiles: (want?: AttachWant): Promise<
    { ok: true; files: { path: string; name: string }[] } | { ok: false; error: string }
  > => ipcRenderer.invoke('dialog:attachFiles', want ?? 'any'),
  /** Resolve a dropped File's absolute path (Electron 32 removed File.path). */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  /** Write the current clipboard image to a temp PNG and return its path (paste-to-attach). */
  saveClipboardImage: (): Promise<
    { ok: true; file: { path: string; name: string } } | { ok: false; error: string }
  > => ipcRenderer.invoke('clipboard:saveImage'),
  /** Persist a dropped File that resolved to NO path — macOS file-promise
   *  sources (the Cmd Shift 5 screenshot thumbnail) can hand Chromium the
   *  bytes without a stable file on disk — so it can be attached by PATH. */
  saveDroppedFile: (name: string, bytes: Uint8Array): Promise<
    { ok: true; file: { path: string; name: string } } | { ok: false; error: string }
  > => ipcRenderer.invoke('drop:saveFile', name, bytes),
};
