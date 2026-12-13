/** Which folders a sandboxed agent may write: git work trees and the app's own data folder (split out of main/hive.ts). */
import { officePaths } from '../../core/paths';
import { existsSync, readFileSync, statSync, lstatSync, realpathSync } from 'node:fs';
import { join, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';

/** The work tree's own git folder (`<store>/.git/worktrees/<name>`) and the shared one, real paths. */
export function gitDirsOf(folder: string | undefined): { own: string; common: string } | null {
  if (!folder) return null;
  try {
    const dotGit = join(folder, '.git');
    if (!lstatSync(dotGit).isFile()) return null;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, 'utf8'));
    if (!m) return null;
    const gitDir = isAbsolute(m[1]) ? m[1] : join(folder, m[1]);
    let common = gitDir;
    try {
      const c = readFileSync(join(gitDir, 'commondir'), 'utf8').trim();
      if (c) common = isAbsolute(c) ? c : join(gitDir, c);
    } catch { /* no commondir: a submodule's own git folder, kept as it is */ }
    const real = realpathSync(common);
    return statSync(real).isDirectory() ? { own: realpathSync(gitDir), common: real } : null;
  } catch {
    return null;
  }
}

/**
 * What a sandboxed agent in a git work tree may write of the shared git folder:
 * only what fetch and commit write, its
 * own `worktrees/<name>` (index, HEAD, FETCH_HEAD) and the shared `objects`,
 * `refs` and `logs`. Never the folder whole: its `hooks/` and `config` run
 * with no sandbox the next time the person, or an agent without one, runs git
 * there (a hook, core.hooksPath, core.fsmonitor). Codex's writable roots have
 * no deny, so the same short list serves both engines. What it does not open:
 * `packed-refs` (written when a branch is deleted or refs are packed) and the
 * config, so those stay the person's. Empty for anything that is not a work tree,
 * and for a git folder with no `commondir` (a submodule's, or one made with
 * --separate-git-dir): there the own folder IS the whole git folder, hooks and
 * config included.
 */
export function gitWorkTreeWritableDirs(folder: string | undefined): string[] {
  const d = gitDirsOf(folder);
  if (!d || d.own === d.common) return [];
  const want = [d.own, join(d.common, 'objects'), join(d.common, 'refs'), join(d.common, 'logs')];
  return want.filter((p) => { try { return statSync(p).isDirectory(); } catch { return false; } });
}

/**
 * Is this folder in a git work tree? A `.git` file or
 * folder in it or in a folder above it, as git itself looks, but never the
 * home folder or above: a home folder that is itself a repo (dotfiles) would
 * otherwise give every Codex agent the network. Read only, no git
 * run. A Codex agent gets the network in its sandbox only when this is true.
 */
export function inGitWorkTree(folder: string | undefined, home: string = homedir()): boolean {
  if (!folder) return false;
  let dir = resolve(folder);
  const stop = resolve(home);
  for (let i = 0; i < 64; i++) {
    if (dir === stop) return false;
    if (existsSync(join(dir, '.git'))) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
  return false;
}

/** The deny rule for the app's own data folder (userData), which holds config.json with the switch that lets the
 *  orchestrator add agents unasked, and the secrets. `Edit(//<abs path>/**)` holds for Write and Edit alike. When a folder the agent must write sits inside
 *  it (a hive put there by hand), by its path or through a link, only the app's own files there are denied by
 *  name (USER_DATA_KEPT). None on Windows, where the rule's path form differs, or before a host has set its paths. */
export function userDataDeny(writable: string[]): string[] {
  if (process.platform === 'win32') return [];
  let dir: string;
  try { dir = officePaths().userData(); } catch { return []; }
  const real = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };
  const under = (base: string, d: string): boolean => {
    const r = relative(base, d);
    return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
  };
  const holds = writable.some((d) => under(dir, resolve(d)) || under(real(dir), real(d)));
  return holds ? USER_DATA_KEPT.map((f) => `Edit(/${join(dir, f)})`) : [`Edit(/${dir}/**)`];
}

/** The app's own files in userData that an agent's Write and Edit tools may never touch, named one by one for the
 *  case where the folder as a whole cannot be denied: the config with the add switch, the keys and git's private
 *  folder. */
export const USER_DATA_KEPT = ['config.json', 'integration-secrets.json', join('git-private', '**'), 'harness.db*'];

/**
 * The folders "wider access" (config.agentFullAccess) opens to an agent: every
 * drive on Windows (C:\, D:\, ...; A: and B: are skipped, a floppy probe can
 * stall), the root `/` elsewhere. Project folders, the playground and D: all sit
 * under one of these. Read at each start, so a drive plugged in later counts on
 * the agent's next start.
 */
export function fullAccessRoots(
  platform: string = process.platform,
  exists: (p: string) => boolean = existsSync
): string[] {
  if (platform !== 'win32') return ['/'];
  const out: string[] = [];
  for (let c = 'C'.charCodeAt(0); c <= 'Z'.charCodeAt(0); c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    try { if (exists(root)) out.push(root); } catch { /* not there */ }
  }
  return out;
}
