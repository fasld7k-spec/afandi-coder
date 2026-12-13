/**
 * Rewind (checkpoints) and the Changes pane's diff, for one agent's working folder.
 *
 * A SHADOW git store per agent at `<harnessHome>/.checkpoints/<agent>/`: its own GIT_DIR, with
 * GIT_WORK_TREE set to the agent's cwd and an index file per cwd. The agent's own repository, its
 * branch, its index and its config are never read or written; a folder that is not a repository
 * works the same. A snapshot is `ls-files` (the folder's .gitignore files honoured, plus the
 * excludes below), `add -A`, `write-tree`, `commit-tree`, and a ref under refs/cp/ that keeps it.
 *
 * Rules held here:
 *  - Only files inside the agent's cwd are ever written or removed (`insideCwd`), never through a
 *    link, and never a symbolic link or a nested repository itself.
 *  - Files over MAX_FILE_BYTES are not stored. Each checkpoint lists them (`big`), and a restore
 *    never removes a file only because its checkpoint could not hold it.
 *  - A folder with more than MAX_FILES files is not snapshotted at all (a half snapshot would read
 *    as "these files did not exist").
 *  - The newest KEEP checkpoints per agent are kept; older ones lose their ref and git's gc takes them.
 *  - One operation per agent at a time (the store's index is shared).
 *  - Git runs with no system or global config (GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL), the fixed
 *    switches of core/gitSafe.ts, no line ending or filter conversion (info/attributes), so bytes
 *    stored are the bytes on disk, and no program a work tree file names is ever started.
 *
 * Restore safety against a running agent (paused or stopped first) is the caller's job (changesIpc).
 * No electron import: tested with temp repositories (test/checkpoints.test.cjs).
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path';
import { gitSafeArgs, gitSafeEnv, resolveProgram } from '../core/gitSafe';
import { parseUnifiedDiff, revertHunk, hunkKey, type DiffFile } from '../shared/diffModel';

/** Checkpoints kept per agent. */
export const KEEP_CHECKPOINTS = 50;
/** A file bigger than this is not stored in a checkpoint. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** A folder with more files than this is not snapshotted. */
export const MAX_FILES = 25_000;
/** The most diff text the Changes pane reads in one go. */
const MAX_DIFF_BYTES = 6 * 1024 * 1024;
/** Folders never stored: dependencies, build output and caches. */
export const DEFAULT_EXCLUDES = [
  'node_modules/', 'bower_components/', 'jspm_packages/', '.pnpm-store/', '.yarn/cache/',
  'dist/', 'build/', 'out/', 'release/', '.next/', '.nuxt/', '.svelte-kit/', '.turbo/', '.parcel-cache/',
  '.vite/', '.cache/', 'coverage/', 'target/', '.gradle/', '.dart_tool/', 'Pods/', 'DerivedData/',
  '__pycache__/', '.venv/', 'venv/', '.tox/', '.mypy_cache/', '.pytest_cache/', '*.pyc',
  '.terraform/', '.idea/', '.vs/', 'bin/Debug/', 'obj/', '.DS_Store', 'Thumbs.db'
];

export interface Checkpoint {
  id: string;
  /** epoch ms */
  at: number;
  commit: string;
  cwd: string;
  /** Why it was taken: a turn began, before a restore, at a card's start. */
  reason: 'turn' | 'before-restore' | 'manual';
  /** The first line of the turn's prompt (turn checkpoints). */
  prompt?: string;
  /** Files changed between this checkpoint and the next one (or now): the turn's own changes.
   *  For the newest checkpoint, the files the agent's tools said they wrote so far. */
  files: string[];
  /** Files too big to store at this point (relative paths). */
  big?: string[];
}

export interface ChangeEntry {
  path: string;
  /** In the old side (checkpoint / base) / in the new side (now). */
  status: 'added' | 'deleted' | 'modified';
  oldBlob: string | null;
  newBlob: string | null;
  /** Too big to store now: shown, not diffed. */
  big?: true;
}

export type BaseSpec =
  | { kind: 'auto' }
  | { kind: 'checkpoint'; id: string }
  | { kind: 'since'; at: number };

export interface ReviewResult {
  ok: true;
  base: { kind: 'branch' | 'head' | 'checkpoint'; label: string; at?: number };
  files: Array<DiffFile & { accepted: boolean; acceptedHunks: boolean[]; big?: true }>;
  truncated: boolean;
}

export interface CheckpointDeps {
  /** The harness home (null: none yet, nothing is recorded). */
  home: () => string | null;
  /** The agent's working folder, or null. */
  cwdOf: (agentId: string) => string | null;
  /** The branch the agent's worktree was cut from, when it has one. */
  baseBranchOf?: (agentId: string) => string | null;
  /** Resolve `base` in the agent's real repository: the merge-base commit, the cwd's prefix in its
   *  repository and the repository's objects folder. Null when there is none. */
  resolveRepoBase?: (cwd: string, base: string | null) => Promise<{ commit: string; prefix: string; objects: string; label: string } | null>;
  log?: (event: Record<string, unknown>) => void;
  now?: () => number;
}

interface GitOut { code: number; stdout: Buffer; stderr: string }

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The first line of a prompt, trimmed for the Rewind list. */
export function promptHead(prompt: unknown): string | undefined {
  if (typeof prompt !== 'string') return undefined;
  const line = prompt.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
  return line ? (line.length > 200 ? line.slice(0, 199) + '…' : line) : undefined;
}

/** File paths a tool call says it writes (Claude's Write/Edit/MultiEdit/NotebookEdit, Codex's
 *  apply_patch, Gemini/agy write_file/replace). Relative to `cwd` when inside it; others dropped. */
export function toolFiles(tool: unknown, input: unknown, cwd: string): string[] {
  const out = new Set<string>();
  const add = (p: unknown): void => {
    if (typeof p !== 'string' || !p.trim()) return;
    const abs = isAbsolute(p) ? p : resolve(cwd, p);
    const rel = relative(cwd, abs);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return;
    out.add(rel.split(sep).join('/'));
  };
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  add(i.file_path); add(i.notebook_path); add(i.path); add(i.absolute_path); add(i.filePath);
  const patch = typeof i.patch === 'string' ? i.patch : typeof i.input === 'string' ? i.input
    : typeof input === 'string' && String(tool ?? '').includes('patch') ? input : '';
  if (patch) {
    for (const m of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) add(m[1].trim());
    for (const m of patch.matchAll(/^\*\*\* Move to: (.+)$/gm)) add(m[1].trim());
  }
  return [...out];
}

/** Escape a path for a gitignore line (anchored, literal). */
function ignoreLine(path: string): string {
  return '/' + path.replace(/([\\*?[\]!#])/g, '\\$1').replace(/^ /, '\\ ').replace(/ $/, '\\ ');
}

function realOrNull(p: string): string | null { try { return realpathSync(p); } catch { return null; } }

/**
 * Is `rel` a path the app may write or remove inside `root` (a real path)? Relative, no `..`, and
 * every folder on the way that exists is a real folder inside the root (no link leads out). The
 * target itself must not be a symbolic link.
 */
export function insideCwd(root: string, rel: string): string | null {
  if (!rel || isAbsolute(rel) || rel.includes('\0')) return null;
  const parts = rel.split(/[\\/]+/);
  if (parts.some((p) => p === '..' || p === '' || p === '.git')) return null;
  if (process.platform === 'win32' && parts.some((p) => /[:<>"|?*]/.test(p))) return null;
  const abs = resolve(root, ...parts);
  if (!(abs === root || abs.startsWith(root.endsWith(sep) ? root : root + sep))) return null;
  // Every existing folder on the way, followed to its real place, stays inside.
  let dir = dirname(abs);
  while (dir.length >= root.length) {
    if (existsSync(dir)) {
      const r = realOrNull(dir);
      if (!r || !(r === root || r.startsWith(root.endsWith(sep) ? root : root + sep))) return null;
      break;
    }
    dir = dirname(dir);
  }
  try { if (lstatSync(abs).isSymbolicLink()) return null; } catch { /* not there yet */ }
  return abs;
}

function safeId(agentId: string): string | null {
  return /^[A-Za-z0-9._-]{1,120}$/.test(agentId) && agentId !== '.' && agentId !== '..' ? agentId : null;
}

export class CheckpointStore {
  private queues = new Map<string, Promise<unknown>>();
  /** agent → files its tools reported since the newest checkpoint. */
  private touched = new Map<string, Set<string>>();
  private now: () => number;

  constructor(private deps: CheckpointDeps) {
    this.now = deps.now ?? Date.now;
  }

  // ─── Store layout ────────────────────────────────────────────────────────

  private storeDir(agentId: string): string | null {
    const home = this.deps.home();
    const id = safeId(agentId);
    return home && id ? join(home, '.checkpoints', id) : null;
  }

  private metaPath(store: string): string { return join(store, 'checkpoints.json'); }

  private readMeta(store: string): Checkpoint[] {
    try {
      const raw = JSON.parse(readFileSync(this.metaPath(store), 'utf8')) as unknown;
      return Array.isArray(raw) ? raw.filter((c): c is Checkpoint => !!c && typeof c === 'object'
        && typeof (c as Checkpoint).id === 'string' && typeof (c as Checkpoint).commit === 'string' && SHA.test((c as Checkpoint).commit)) : [];
    } catch { return []; }
  }

  private writeJson(path: string, value: unknown): void {
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 1), 'utf8');
    renameSync(tmp, path);
  }

  /** Run one operation for an agent after the ones before it. */
  private serial<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(agentId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.queues.set(agentId, tail);
    void tail.then(() => { if (this.queues.get(agentId) === tail) this.queues.delete(agentId); });
    return next;
  }

  // ─── Git ─────────────────────────────────────────────────────────────────

  private git(store: string, cwd: string | null, args: string[], opts: { input?: Buffer | string; alternates?: string; timeoutMs?: number; maxBytes?: number; init?: true } = {}): Promise<GitOut> {
    const program = resolveProgram('git');
    if (!program) return Promise.resolve({ code: -1, stdout: Buffer.alloc(0), stderr: 'git not found' });
    const gitDir = join(store, 'git');
    const indexKey = cwd ? createHash('sha1').update(cwd.toLowerCase()).digest('hex').slice(0, 16) : 'none';
    const more: Record<string, string> = {
      ...(opts.init ? {} : { GIT_DIR: gitDir, GIT_INDEX_FILE: join(store, `index-${indexKey}`) }),
      // A path is a path: never a glob or a pathspec magic word.
      GIT_LITERAL_PATHSPECS: '1',
      GIT_CONFIG_NOSYSTEM: '1',
      // An empty file of the store's own (git on Windows cannot open NUL as a config).
      GIT_CONFIG_GLOBAL: this.emptyConfig(store),
      GIT_AUTHOR_NAME: 'checkpoint', GIT_AUTHOR_EMAIL: 'checkpoint@localhost',
      GIT_COMMITTER_NAME: 'checkpoint', GIT_COMMITTER_EMAIL: 'checkpoint@localhost',
      GIT_OPTIONAL_LOCKS: '0'
    };
    if (cwd) more.GIT_WORK_TREE = cwd;
    if (opts.alternates) more.GIT_ALTERNATE_OBJECT_DIRECTORIES = opts.alternates;
    const full = [...gitSafeArgs(), '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotePath=false',
      '-c', 'core.longpaths=true', '-c', 'core.symlinks=true', '-c', 'diff.external=', '-c', 'gc.auto=0', ...args];
    return new Promise((done) => {
      const proc = spawn(program, full, { cwd: cwd ?? store, env: gitSafeEnv(process.env, more), windowsHide: true });
      const out: Buffer[] = [];
      let err = '';
      let bytes = 0;
      let over = false;
      const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } }, opts.timeoutMs ?? 120_000);
      proc.stdout.on('data', (d: Buffer) => {
        bytes += d.length;
        if (opts.maxBytes && bytes > opts.maxBytes) { over = true; try { proc.kill('SIGKILL'); } catch { /* gone */ } return; }
        out.push(d);
      });
      proc.stderr.on('data', (d: Buffer) => { if (err.length < 8192) err += d.toString(); });
      proc.on('error', (e) => { clearTimeout(timer); done({ code: -1, stdout: Buffer.alloc(0), stderr: e.message }); });
      proc.on('close', (code) => {
        clearTimeout(timer);
        done({ code: over ? -2 : (code ?? -1), stdout: Buffer.concat(out), stderr: over ? 'too much output' : err });
      });
      proc.stdin.on('error', () => { /* git closed it early */ });
      if (opts.input !== undefined) proc.stdin.end(opts.input); else proc.stdin.end();
    });
  }

  private emptyConfig(store: string): string {
    const p = join(store, 'empty.gitconfig');
    if (!existsSync(p)) { mkdirSync(store, { recursive: true }); writeFileSync(p, '', 'utf8'); }
    return p;
  }

  private async ensureStore(store: string): Promise<boolean> {
    const gitDir = join(store, 'git');
    if (existsSync(join(gitDir, 'HEAD'))) return true;
    mkdirSync(store, { recursive: true });
    const init = await this.git(store, null, ['init', '-q', '--bare', '--template=', gitDir], { init: true });
    if (init.code !== 0) { this.deps.log?.({ kind: 'checkpoint-error', step: 'init', error: init.stderr.trim() }); return false; }
    await this.git(store, null, ['config', 'core.bare', 'false']);
    await this.git(store, null, ['config', 'core.logAllRefUpdates', 'false']);
    mkdirSync(join(gitDir, 'info'), { recursive: true });
    // Bytes as they are on disk: no line ending conversion, no filter, no encoding change.
    writeFileSync(join(gitDir, 'info', 'attributes'), '* -text !eol -filter -ident !working-tree-encoding\n', 'utf8');
    writeFileSync(join(gitDir, 'info', 'exclude'), DEFAULT_EXCLUDES.join('\n') + '\n', 'utf8');
    return true;
  }

  /** The cwd, as a real folder the store may work on; null when it may not be snapshotted. */
  private usableCwd(agentId: string, store: string): string | null {
    const raw = this.deps.cwdOf(agentId);
    if (!raw || !isAbsolute(raw)) return null;
    const cwd = realOrNull(raw);
    if (!cwd) return null;
    try { if (!lstatSync(cwd).isDirectory()) return null; } catch { return null; }
    // Never a drive root or the home folder: far too much, and not an agent's project.
    if (parsePath(cwd).root === cwd || cwd === realOrNull(homedir())) return null;
    // The store must not sit inside the folder it records.
    const realStore = realOrNull(dirname(store)) ?? dirname(store);
    if (realStore === cwd || realStore.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep)) return null;
    return cwd;
  }

  /** The folder's current state as a tree in the store, and the files too big to hold. */
  private async writeTree(store: string, cwd: string): Promise<{ tree: string; big: string[] } | { error: string }> {
    const gitDir = join(store, 'git');
    // Back to the default excludes before listing, so a file that shrank is seen again.
    writeFileSync(join(gitDir, 'info', 'exclude'), DEFAULT_EXCLUDES.join('\n') + '\n', 'utf8');
    const listed = await this.git(store, cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBytes: 64 * 1024 * 1024 });
    if (listed.code !== 0) return { error: listed.stderr.trim() || 'ls-files failed' };
    const paths = [...new Set(listed.stdout.toString('utf8').split('\0').filter((p) => p && !p.endsWith('/')))];
    if (paths.length > MAX_FILES) return { error: `too many files (${paths.length})` };
    const big: string[] = [];
    for (const p of paths) {
      try {
        const st = lstatSync(join(cwd, p));
        if (st.isFile() && st.size > MAX_FILE_BYTES) big.push(p);
      } catch { /* gone: add -A records the removal */ }
    }
    if (big.length) {
      writeFileSync(join(gitDir, 'info', 'exclude'), [...DEFAULT_EXCLUDES, ...big.map(ignoreLine)].join('\n') + '\n', 'utf8');
      // An ignore does not drop a path already in the index.
      await this.git(store, cwd, ['update-index', '--force-remove', '-z', '--stdin'], { input: big.join('\0') + '\0' });
    }
    const added = await this.git(store, cwd, ['add', '-A', '--ignore-errors'], { timeoutMs: 300_000 });
    if (added.code !== 0 && !/warning|embedded/i.test(added.stderr)) return { error: added.stderr.trim() || 'add failed' };
    const tree = await this.git(store, cwd, ['write-tree']);
    const sha = tree.stdout.toString().trim();
    if (tree.code !== 0 || !SHA.test(sha)) return { error: tree.stderr.trim() || 'write-tree failed' };
    return { tree: sha, big };
  }

  // ─── Recording ───────────────────────────────────────────────────────────

  /** Take a checkpoint of the agent's folder now. Null when nothing could be recorded. */
  snapshot(agentId: string, meta: { reason?: Checkpoint['reason']; prompt?: string } = {}): Promise<Checkpoint | null> {
    return this.serial(agentId, () => this.snapshotNow(agentId, meta));
  }

  private async snapshotNow(agentId: string, meta: { reason?: Checkpoint['reason']; prompt?: string }): Promise<Checkpoint | null> {
    const store = this.storeDir(agentId);
    if (!store) return null;
    const cwd = this.usableCwd(agentId, store);
    if (!cwd) return null;
    try {
      if (!(await this.ensureStore(store))) return null;
      const written = await this.writeTree(store, cwd);
      if ('error' in written) { this.deps.log?.({ kind: 'checkpoint-skipped', agentId, why: written.error.slice(0, 300) }); return null; }
      const list = this.readMeta(store);
      const prev = list[list.length - 1];
      const at = this.now();
      const commit = await this.git(store, cwd, ['commit-tree', written.tree, '-m', `${meta.reason ?? 'turn'} ${new Date(at).toISOString()}`]);
      const sha = commit.stdout.toString().trim();
      if (commit.code !== 0 || !SHA.test(sha)) return null;
      // The same tree as the newest checkpoint, for the same folder: nothing changed, keep the list short.
      if (prev && prev.cwd === cwd && meta.reason !== 'before-restore') {
        const prevTree = await this.git(store, cwd, ['rev-parse', `${prev.commit}^{tree}`]);
        if (prevTree.stdout.toString().trim() === written.tree) {
          if (meta.prompt && prev.reason === 'turn') { prev.prompt = meta.prompt; prev.at = at; this.writeJson(this.metaPath(store), list); }
          this.touched.delete(agentId);
          return prev;
        }
      }
      const id = `${at.toString(36)}-${randomBytes(3).toString('hex')}`;
      const upd = await this.git(store, cwd, ['update-ref', `refs/cp/${id}`, sha]);
      if (upd.code !== 0) return null;
      // The turn that just ended: its files, as git sees them between the two snapshots.
      if (prev && prev.cwd === cwd) {
        const changed = await this.changedBetween(store, cwd, prev.commit, sha);
        prev.files = changed.map((c) => c.path).slice(0, 500);
      }
      const cp: Checkpoint = { id, at, commit: sha, cwd, reason: meta.reason ?? 'turn', files: [], ...(meta.prompt ? { prompt: meta.prompt } : {}), ...(written.big.length ? { big: written.big.slice(0, 500) } : {}) };
      list.push(cp);
      const drop = list.length > KEEP_CHECKPOINTS ? list.splice(0, list.length - KEEP_CHECKPOINTS) : [];
      this.writeJson(this.metaPath(store), list);
      this.touched.delete(agentId);
      if (drop.length) {
        for (const d of drop) await this.git(store, null, ['update-ref', '-d', `refs/cp/${d.id}`]);
        // Unreferenced objects go after git's own grace period; packing keeps the store small.
        // In the agent's queue, after this snapshot: never beside another git on the same store.
        if (list.length % 10 === 0) void this.serial(agentId, () => this.git(store, null, ['gc', '--quiet', '--prune=2.weeks.ago'], { timeoutMs: 600_000 }));
      }
      return cp;
    } catch (e) {
      this.deps.log?.({ kind: 'checkpoint-error', agentId, error: String(e).slice(0, 300) });
      return null;
    }
  }

  /** Resolves when nothing is queued for the agent (tests, shutdown). */
  async idle(agentId: string): Promise<void> {
    while (this.queues.has(agentId)) await this.queues.get(agentId);
  }

  /** A tool call ran: remember the files it says it changed (shown on the newest checkpoint). */
  noteTool(agentId: string, tool: unknown, input: unknown): void {
    const cwd = this.deps.cwdOf(agentId);
    if (!cwd) return;
    const files = toolFiles(tool, input, realOrNull(cwd) ?? cwd);
    if (!files.length) return;
    const set = this.touched.get(agentId) ?? new Set<string>();
    for (const f of files) if (set.size < 500) set.add(f);
    this.touched.set(agentId, set);
  }

  /** The agent's checkpoints, newest first. */
  list(agentId: string): Checkpoint[] {
    const store = this.storeDir(agentId);
    if (!store) return [];
    const list = this.readMeta(store);
    const live = this.touched.get(agentId);
    if (live && list.length) {
      const last = list[list.length - 1];
      list[list.length - 1] = { ...last, files: [...new Set([...last.files, ...live])] };
    }
    return list.reverse();
  }

  // ─── Comparing ───────────────────────────────────────────────────────────

  private async changedBetween(store: string, cwd: string, from: string, to: string, alternates?: string): Promise<ChangeEntry[]> {
    const r = await this.git(store, cwd, ['diff-tree', '-r', '-z', '--no-renames', '--raw', from, to], { alternates, maxBytes: 32 * 1024 * 1024 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || 'diff-tree failed');
    const parts = r.stdout.toString('utf8').split('\0');
    const out: ChangeEntry[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const m = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/.exec(parts[i]);
      if (!m) continue;
      const path = parts[i + 1];
      // Never a nested repository (160000) or a link (120000): the app does not write those.
      if (m[1] === '160000' || m[2] === '160000' || m[1] === '120000' || m[2] === '120000') continue;
      const zero = /^0+$/;
      const oldBlob = zero.test(m[3]) ? null : m[3];
      const newBlob = zero.test(m[4]) ? null : m[4];
      out.push({ path, status: !oldBlob ? 'added' : !newBlob ? 'deleted' : 'modified', oldBlob, newBlob });
    }
    return out;
  }

  /** Mark entries the snapshot could not see: "deleted" while the file is still there (too big, or excluded). */
  private settleUnseen(cwd: string, entries: ChangeEntry[]): ChangeEntry[] {
    const out: ChangeEntry[] = [];
    for (const e of entries) {
      if (e.status === 'deleted') {
        let st: ReturnType<typeof lstatSync> | null = null;
        try { st = lstatSync(join(cwd, e.path)); } catch { st = null; }
        if (st) {
          if (st.isFile() && st.size > MAX_FILE_BYTES) { out.push({ ...e, big: true }); continue; }
          continue; // excluded from the snapshot (a build folder the repository tracks): not a change we can see
        }
      }
      out.push(e);
    }
    return out;
  }

  /** What restoring `id` would change: files that differ between it and now. */
  preview(agentId: string, id: string): Promise<{ ok: true; checkpoint: Checkpoint; files: ChangeEntry[] } | { ok: false; error: string }> {
    return this.serial(agentId, async () => {
      const store = this.storeDir(agentId);
      if (!store) return { ok: false as const, error: 'no-store' };
      const cp = this.readMeta(store).find((c) => c.id === id);
      if (!cp) return { ok: false as const, error: 'no-checkpoint' };
      const cwd = this.usableCwd(agentId, store);
      if (!cwd || cwd !== cp.cwd) return { ok: false as const, error: 'cwd-changed' };
      const now = await this.writeTree(store, cwd);
      if ('error' in now) return { ok: false as const, error: now.error };
      const files = this.restorable(cp, await this.changedBetween(store, cwd, cp.commit, now.tree), now.big);
      return { ok: true as const, checkpoint: cp, files };
    });
  }

  /** The entries a restore acts on: never a file only absent because the checkpoint could not hold it. */
  private restorable(cp: Checkpoint, entries: ChangeEntry[], bigNow: string[]): ChangeEntry[] {
    const bigThen = new Set(cp.big ?? []);
    const bigLater = new Set(bigNow);
    return entries
      .filter((e) => !(e.status === 'added' && bigThen.has(e.path)))
      .map((e) => (e.status === 'deleted' && bigLater.has(e.path) ? { ...e, big: true as const } : e));
  }

  /**
   * Put the folder back to checkpoint `id`, for the files changed since then only. The current state
   * is checkpointed first ("before-restore"), so the restore can itself be undone.
   */
  restore(agentId: string, id: string, onlyPaths?: string[]): Promise<{ ok: true; undoId: string | null; restored: string[]; skipped: string[] } | { ok: false; error: string }> {
    return this.serial(agentId, async () => {
      const store = this.storeDir(agentId);
      if (!store) return { ok: false as const, error: 'no-store' };
      const cp = this.readMeta(store).find((c) => c.id === id);
      if (!cp) return { ok: false as const, error: 'no-checkpoint' };
      const cwd = this.usableCwd(agentId, store);
      if (!cwd || cwd !== cp.cwd) return { ok: false as const, error: 'cwd-changed' };
      const before = await this.snapshotNow(agentId, { reason: 'before-restore', prompt: `Before restoring to ${new Date(cp.at).toISOString()}` });
      if (!before) return { ok: false as const, error: 'could-not-save-current' };
      const entries = this.restorable(cp, await this.changedBetween(store, cwd, cp.commit, before.commit), before.big ?? []);
      const only = onlyPaths ? new Set(onlyPaths) : null;
      const restored: string[] = [];
      const skipped: string[] = [];
      for (const e of entries) {
        if (only && !only.has(e.path)) continue;
        const ok = await this.putBack(store, cwd, e.path, e.oldBlob);
        (ok ? restored : skipped).push(e.path);
      }
      this.deps.log?.({ kind: 'checkpoint-restore', agentId, id, restored: restored.length, skipped: skipped.length, undo: before.id });
      return { ok: true as const, undoId: before.id, restored, skipped };
    });
  }

  /** Write a blob's bytes to `rel` in `cwd`, or remove the file when `blob` is null. */
  private async putBack(store: string, cwd: string, rel: string, blob: string | null, alternates?: string): Promise<boolean> {
    const abs = insideCwd(cwd, rel);
    if (!abs) return false;
    try {
      if (!blob) {
        const st = lstatSync(abs, { throwIfNoEntry: false });
        if (st && st.isFile()) await fsp.unlink(abs);
        return true;
      }
      if (!SHA.test(blob)) return false;
      const r = await this.git(store, null, ['cat-file', 'blob', blob], { alternates, maxBytes: 256 * 1024 * 1024 });
      if (r.code !== 0) return false;
      const st = lstatSync(abs, { throwIfNoEntry: false });
      if (st && !st.isFile()) return false;
      await fsp.mkdir(dirname(abs), { recursive: true });
      // Again after the folders exist: nothing on the way became a link meanwhile.
      if (insideCwd(cwd, rel) !== abs) return false;
      await fsp.writeFile(abs, r.stdout);
      return true;
    } catch { return false; }
  }

  // ─── The Changes pane ────────────────────────────────────────────────────

  /** The base tree to compare against, and the objects folder it needs. */
  private async resolveBase(agentId: string, store: string, cwd: string, spec: BaseSpec): Promise<{ tree: string; alternates?: string; base: ReviewResult['base'] } | { error: string }> {
    const found = await this.baseExpr(agentId, store, cwd, spec);
    if ('error' in found) return found;
    // As a tree id, so `<tree>:<path>` reads one file whatever the expression was.
    const r = await this.git(store, null, ['rev-parse', '--verify', '-q', `${found.tree}^{tree}`], { alternates: found.alternates });
    const sha = r.stdout.toString().trim();
    if (r.code !== 0 || !SHA.test(sha)) return { error: 'no-base' };
    return { ...found, tree: sha };
  }

  private async baseExpr(agentId: string, store: string, cwd: string, spec: BaseSpec): Promise<{ tree: string; alternates?: string; base: ReviewResult['base'] } | { error: string }> {
    const list = this.readMeta(store).filter((c) => c.cwd === cwd);
    const fromCheckpoint = (cp: Checkpoint | undefined): { tree: string; base: ReviewResult['base'] } | { error: string } =>
      cp ? { tree: `${cp.commit}^{tree}`, base: { kind: 'checkpoint', label: cp.prompt ?? cp.reason, at: cp.at } } : { error: 'no-checkpoint' };
    if (spec.kind === 'checkpoint') return fromCheckpoint(list.find((c) => c.id === spec.id));
    if (spec.kind === 'since') {
      // The first checkpoint at or after the start (the folder as the card's first turn found it),
      // else the newest one before it.
      const after = list.find((c) => c.at >= spec.at);
      const before = [...list].reverse().find((c) => c.at < spec.at);
      return fromCheckpoint(after ?? before);
    }
    const branch = this.deps.baseBranchOf?.(agentId) ?? null;
    const repo = await this.deps.resolveRepoBase?.(cwd, branch);
    if (repo && SHA.test(repo.commit)) {
      const prefix = repo.prefix.replace(/\/+$/, '');
      return {
        tree: prefix ? `${repo.commit}:${prefix}` : `${repo.commit}^{tree}`,
        alternates: repo.objects,
        base: { kind: branch ? 'branch' : 'head', label: repo.label }
      };
    }
    return fromCheckpoint(list[0]);
  }

  private readReviewed(store: string): { files: Record<string, string>; hunks: Record<string, number> } {
    try {
      const raw = JSON.parse(readFileSync(join(store, 'reviewed.json'), 'utf8')) as { files?: unknown; hunks?: unknown };
      return {
        files: raw.files && typeof raw.files === 'object' ? raw.files as Record<string, string> : {},
        hunks: raw.hunks && typeof raw.hunks === 'object' ? raw.hunks as Record<string, number> : {}
      };
    } catch { return { files: {}, hunks: {} }; }
  }

  /** The agent's working folder against its base, as files and hunks, with what was accepted. */
  review(agentId: string, spec: BaseSpec): Promise<ReviewResult | { ok: false; error: string }> {
    return this.serial(agentId, async () => {
      const store = this.storeDir(agentId);
      if (!store) return { ok: false as const, error: 'no-store' };
      const cwd = this.usableCwd(agentId, store);
      if (!cwd) return { ok: false as const, error: 'no-cwd' };
      if (!(await this.ensureStore(store))) return { ok: false as const, error: 'no-store' };
      const base = await this.resolveBase(agentId, store, cwd, spec);
      if ('error' in base) return { ok: false as const, error: base.error };
      const now = await this.writeTree(store, cwd);
      if ('error' in now) return { ok: false as const, error: now.error };
      let entries: ChangeEntry[];
      try { entries = this.settleUnseen(cwd, await this.changedBetween(store, cwd, base.tree, now.tree, base.alternates)); }
      catch (e) { return { ok: false as const, error: String((e as Error).message ?? e) }; }
      const patch = await this.git(store, cwd, ['diff-tree', '-p', '-r', '--no-renames', '--no-ext-diff', '--no-color', '-U3', base.tree, now.tree], { alternates: base.alternates, maxBytes: MAX_DIFF_BYTES });
      const truncated = patch.code === -2;
      const parsed = patch.code === 0 ? parseUnifiedDiff(patch.stdout.toString('utf8')) : [];
      const byPath = new Map(parsed.map((f) => [f.path, f]));
      const reviewed = this.readReviewed(store);
      const files = entries.map((e) => {
        const f: DiffFile = byPath.get(e.path) ?? { path: e.path, status: e.status, binary: false, hunks: [] };
        const accepted = !!e.newBlob && reviewed.files[e.path] === e.newBlob || (!e.newBlob && reviewed.files[e.path] === 'deleted');
        return { ...f, status: e.status, accepted, acceptedHunks: f.hunks.map((h) => !!reviewed.hunks[hunkKey(e.path, h)]), ...(e.big ? { big: true as const } : {}) };
      });
      return { ok: true as const, base: base.base, files, truncated };
    });
  }

  /** Accept (mark reviewed) a whole file as it is now, or one hunk of it. */
  accept(agentId: string, path: string, hunk?: { key: string }): Promise<{ ok: boolean; error?: string }> {
    return this.serial(agentId, async () => {
      const store = this.storeDir(agentId);
      if (!store || !existsSync(store)) return { ok: false, error: 'no-store' };
      const cwd = this.usableCwd(agentId, store);
      if (!cwd) return { ok: false, error: 'no-cwd' };
      const reviewed = this.readReviewed(store);
      if (hunk) {
        if (!/^[0-9a-f]{8,20}$/.test(hunk.key)) return { ok: false, error: 'bad-key' };
        reviewed.hunks[hunk.key] = this.now();
        const keys = Object.entries(reviewed.hunks).sort((a, b) => b[1] - a[1]).slice(0, 5000);
        reviewed.hunks = Object.fromEntries(keys);
      } else {
        const abs = insideCwd(cwd, path);
        if (!abs) return { ok: false, error: 'outside' };
        if (!existsSync(abs)) reviewed.files[path] = 'deleted';
        else {
          const h = await this.git(store, null, ['hash-object', '--no-filters', '--', abs]);
          const sha = h.stdout.toString().trim();
          if (h.code !== 0 || !SHA.test(sha)) return { ok: false, error: 'hash-failed' };
          reviewed.files[path] = sha;
        }
        const files = Object.entries(reviewed.files).slice(-5000);
        reviewed.files = Object.fromEntries(files);
      }
      this.writeJson(join(store, 'reviewed.json'), reviewed);
      return { ok: true };
    });
  }

  /**
   * Revert a file to its base, or one hunk of it. The hunk is found again in a fresh diff by its
   * key, so a file that changed since the pane was read is not reverted blind.
   */
  revert(agentId: string, spec: BaseSpec, path: string, hunk?: { key: string }): Promise<{ ok: boolean; error?: string }> {
    return this.serial(agentId, async () => {
      const store = this.storeDir(agentId);
      if (!store || !existsSync(store)) return { ok: false, error: 'no-store' };
      const cwd = this.usableCwd(agentId, store);
      if (!cwd) return { ok: false, error: 'no-cwd' };
      const abs = insideCwd(cwd, path);
      if (!abs) return { ok: false, error: 'outside' };
      const base = await this.resolveBase(agentId, store, cwd, spec);
      if ('error' in base) return { ok: false, error: base.error };
      const blobAt = await this.git(store, null, ['rev-parse', '--verify', '-q', `${base.tree}:${path}`], { alternates: base.alternates });
      const baseBlob = blobAt.code === 0 ? blobAt.stdout.toString().trim() : null;
      if (baseBlob && !SHA.test(baseBlob)) return { ok: false, error: 'bad-base' };
      if (!hunk) {
        const ok = await this.putBack(store, cwd, path, baseBlob, base.alternates);
        return ok ? { ok: true } : { ok: false, error: 'write-failed' };
      }
      // One hunk: diff this file alone, now, and undo the hunk with the same key.
      const now = await this.writeTree(store, cwd);
      if ('error' in now) return { ok: false, error: now.error };
      const patch = await this.git(store, cwd, ['diff-tree', '-p', '--no-renames', '--no-ext-diff', '--no-color', '-U3', base.tree, now.tree, '--', path], { alternates: base.alternates, maxBytes: MAX_DIFF_BYTES });
      if (patch.code !== 0) return { ok: false, error: 'diff-failed' };
      const file = parseUnifiedDiff(patch.stdout.toString('utf8')).find((f) => f.path === path);
      const h = file?.hunks.find((x) => hunkKey(path, x) === hunk.key);
      if (!file || !h || file.binary) return { ok: false, error: 'stale' };
      let current: string;
      try {
        const raw = readFileSync(abs);
        current = raw.toString('utf8');
        // Text that does not survive a UTF-8 round trip is not edited line by line.
        if (!Buffer.from(current, 'utf8').equals(raw)) return { ok: false, error: 'not-text' };
      } catch { return { ok: false, error: 'read-failed' }; }
      const next = revertHunk(current, h);
      if (next === null) return { ok: false, error: 'stale' };
      if (insideCwd(cwd, path) !== abs) return { ok: false, error: 'outside' };
      if (next === '' && file.status === 'added' && file.hunks.length === 1) { try { await fsp.unlink(abs); } catch { return { ok: false, error: 'write-failed' }; } return { ok: true }; }
      try { await fsp.writeFile(abs, next, 'utf8'); } catch { return { ok: false, error: 'write-failed' }; }
      return { ok: true };
    });
  }

  /** Forget an agent's store (its folder under .checkpoints). */
  drop(agentId: string): void {
    const store = this.storeDir(agentId);
    if (store) try { rmSync(store, { recursive: true, force: true }); } catch { /* next time */ }
    this.touched.delete(agentId);
  }
}
