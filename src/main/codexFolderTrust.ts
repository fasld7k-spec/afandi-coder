/**
 * Auto-allow for project `.codex` folders inside the office's own folders (owner, 2026-12-09).
 *
 * With config `autoAllowCodexFolders` on, a `.codex` folder a Codex start would be held on
 * (codexLayers.ts) is allowed without the card when it lies inside a trusted root:
 *  - `<hive>/projects` (the office's own project folders, core/hiveProjects.ts);
 *  - `<harnessHome>/playground` (the manager's git copies of projects);
 *  - the folders projects.json names (`cwd`);
 *  - the person's registered repos (config `registeredRepos`).
 * A linked worktree's own `.codex` may also sit under the office's worktrees folder, when the
 * main checkout it belongs to is trusted. Everything else still waits for the person.
 *
 * Paths are compared as real paths (links followed, `..` resolved), case-insensitively on
 * Windows. A root that is a disk's top, that is not absolute or that cannot be read trusts
 * nothing. Off (absent or false) trusts nothing.
 *
 * Import free of Electron, so test/load-ts.cjs can load it.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';

/** The real path of `p`, or null when it cannot be read (gone, or a broken link). */
function realOrNull(p: string, real: (p: string) => string): string | null {
  try { return real(path.resolve(p)); } catch { return null; }
}

/** Is `child` strictly inside `parent` (both real, absolute)? */
function inside(parent: string, child: string, win: boolean): boolean {
  const a = win ? parent.toLowerCase() : parent;
  const b = win ? child.toLowerCase() : child;
  const rel = path.relative(a, b);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export interface CodexTrustOptions {
  /** config.autoAllowCodexFolders === true. */
  enabled: boolean;
  /** The trusted roots: `<hive>/projects`, projects.json cwds, registered repos. */
  roots: string[];
  /** Where the office makes worktrees (`<hive>/worktrees`, `<harnessHome>/worktrees`): a
   *  worktree's own `.codex` there is trusted when its main checkout is. */
  worktreeRoots?: string[];
  platform?: NodeJS.Platform;
  real?: (p: string) => string;
}

/** The roots in real spelling: absolute, readable, not a disk's top, no repeats. */
function realRoots(list: string[], real: (p: string) => string): string[] {
  const out: string[] = [];
  for (const r of list) {
    if (typeof r !== 'string' || !r.trim() || !path.isAbsolute(r)) continue;
    const rr = realOrNull(r, real);
    if (!rr || path.dirname(rr) === rr) continue;
    if (!out.includes(rr)) out.push(rr);
  }
  return out;
}

/**
 * The folders of `folders` (layer keys from codexLayers) that are auto-allowed. Each layer's
 * key, its own folder and its main-checkout folder must all be inside a trusted root (the
 * own folder of a linked worktree may instead be under a worktree root). A folder with no
 * layer found is not allowed.
 */
export function autoAllowedCodexFolders(
  folders: string[],
  layers: Array<{ key: string; own: string; main: string | null }>,
  opts: CodexTrustOptions
): string[] {
  if (opts.enabled !== true) return [];
  const real = opts.real ?? ((p: string) => realpathSync.native(p));
  const win = (opts.platform ?? process.platform) === 'win32';
  const same = (a: string, b: string): boolean => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
  const roots = realRoots(opts.roots, real);
  if (roots.length === 0) return [];
  const wtRoots = realRoots(opts.worktreeRoots ?? [], real);
  const trusted = (p: string, alsoWorktree: boolean): boolean => {
    const rp = realOrNull(p, real);
    if (!rp) return false;
    return roots.some((r) => inside(r, rp, win)) || (alsoWorktree && wtRoots.some((r) => inside(r, rp, win)));
  };
  return folders.filter((f) => {
    const layer = layers.find((l) => same(l.key, f));
    if (!layer) return false;
    if (!trusted(layer.key, false)) return false;
    if (layer.main && !trusted(layer.main, false)) return false;
    return trusted(layer.own, layer.main !== null && !same(layer.own, layer.key));
  });
}
