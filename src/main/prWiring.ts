/**
 * Pull requests wired to the real gh, git and hive (main/prFlow.ts is the engine, shared/prFlow.ts the rules).
 *
 *  - gh and git start through safeGit (core/gitSafe.ts), like every git the app runs.
 *  - The push is the one form gitSafe allows (`pushOk`): the branch to https://github.com/<repo>.git by
 *    name, no force, no hook. The https transport is opened for that run alone, and gh's own token is
 *    handed to git as an http header through the environment (never the command line, never a file,
 *    never logged).
 *  - The manager's "pr" control request (main/contextRequests.ts) lands here; the outcome goes to the
 *    manager as mail. `prs:list` gives the window its PR chips; `prs:changed` says when to read again.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ipcMain } from 'electron';
import { safeGit } from '../core/gitSafe';
import { handoffPathOf } from '../core/lastSessionSave';
import { PRS_FILE, chipOf, parsePrs, pushUrl, type PrRecord } from '../shared/prFlow';
import { PrFlow, type RunResult } from './prFlow';
import { readProjects } from './projectsStore';
import { setPrRequestHandler } from './contextRequests';
import { allLiveWebContents } from './windows';
import type { MainContext } from './index';

type PrWiringDeps = Pick<MainContext, 'hive' | 'roster'>;

const OUT_MAX = 2 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

function run(program: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; stdin?: string; timeoutMs?: number }): Promise<RunResult> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const finish = (r: RunResult): void => { if (!done) { done = true; resolve(r); } };
    let proc: ReturnType<typeof spawn>;
    try { proc = spawn(program, args, { cwd: o.cwd, env: o.env, windowsHide: true }); }
    catch (e) { finish({ code: -1, out: '', err: e instanceof Error ? e.message : String(e) }); return; }
    const timer = setTimeout(() => { try { proc.kill(); } catch { /* gone */ } finish({ code: -1, out, err: `${err}\ntimed out` }); }, o.timeoutMs ?? TIMEOUT_MS);
    proc.stdout?.on('data', (d) => { if (out.length < OUT_MAX) out += d.toString(); });
    proc.stderr?.on('data', (d) => { if (err.length < OUT_MAX) err += d.toString(); });
    proc.on('error', (e) => { clearTimeout(timer); finish({ code: -1, out, err: e.message }); });
    proc.on('close', (code) => { clearTimeout(timer); finish({ code: code ?? -1, out, err }); });
    if (o.stdin !== undefined) { try { proc.stdin?.end(o.stdin); } catch { /* closed */ } }
    else { try { proc.stdin?.end(); } catch { /* closed */ } }
  });
}

const GH_ENV = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GH_PAGER: 'cat' };

export async function ghRun(cwd: string, args: string[], stdin?: string): Promise<RunResult> {
  const safe = await safeGit(cwd, [], { program: 'gh', timeoutMs: TIMEOUT_MS });
  if (!safe.ok) return { code: -1, out: '', err: safe.error };
  try { return await run(safe.program, args, { cwd: safe.cwd, env: { ...safe.env, ...GH_ENV }, stdin }); }
  finally { await safe.done().catch(() => undefined); }
}

export async function gitRun(cwd: string, args: string[]): Promise<RunResult> {
  const safe = await safeGit(cwd, args, { timeoutMs: TIMEOUT_MS });
  if (!safe.ok) return { code: -1, out: '', err: safe.error };
  try {
    const r = await run(safe.program, safe.args, { cwd: safe.cwd, env: safe.env });
    return { ...r, out: safe.fix(r.out), err: safe.fix(r.err) };
  } finally { await safe.done().catch(() => undefined); }
}

/** Push one branch to its github.com repository, never forced. */
export async function pushBranch(cwd: string, repo: string, branch: string): Promise<{ ok: boolean; error?: string }> {
  const url = pushUrl(repo);
  if (!url) return { ok: false, error: 'not a github.com repository' };
  const tok = await ghRun(cwd, ['auth', 'token']);
  const token = tok.code === 0 ? tok.out.trim() : '';
  if (!token || /\s/.test(token)) return { ok: false, error: 'gh is not signed in (gh auth status)' };
  const safe = await safeGit(cwd, ['push', url, `refs/heads/${branch}:refs/heads/${branch}`], { timeoutMs: TIMEOUT_MS });
  if (!safe.ok) return { ok: false, error: safe.error };
  const scrub = (s: string): string => s.split(token).join('***');
  try {
    const env: NodeJS.ProcessEnv = { ...safe.env, GIT_ALLOW_PROTOCOL: 'https' };
    const n = Number(env.GIT_CONFIG_COUNT ?? '0') || 0;
    env[`GIT_CONFIG_KEY_${n}`] = 'http.https://github.com/.extraheader';
    env[`GIT_CONFIG_VALUE_${n}`] = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
    env.GIT_CONFIG_COUNT = String(n + 1);
    const r = await run(safe.program, safe.args, { cwd: safe.cwd, env });
    if (r.code === 0) return { ok: true };
    const why = scrub(safe.fix(`${r.err}\n${r.out}`)).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-3).join(' ');
    return { ok: false, error: why.slice(0, 400) || `git push exited ${r.code}` };
  } finally { await safe.done().catch(() => undefined); }
}

function prsPath(root: string, projectId: string): string { return join(root, 'projects', projectId, PRS_FILE); }
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

let flow: PrFlow | null = null;

export function initPrFlow(main: PrWiringDeps): PrFlow {
  if (flow) return flow;
  const hive = main.hive;
  const readPrs = (projectId: string): PrRecord[] => {
    const root = hive.root();
    if (!root || !SAFE_ID.test(projectId)) return [];
    try { return parsePrs(JSON.parse(readFileSync(prsPath(root, projectId), 'utf8'))); } catch { return []; }
  };
  const writePrs = (projectId: string, list: PrRecord[]): void => {
    const root = hive.root();
    if (!root || !SAFE_ID.test(projectId)) return;
    const p = prsPath(root, projectId);
    mkdirSync(dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    writeFileSync(tmp, JSON.stringify({ prs: list }, null, 2), 'utf8');
    renameSync(tmp, p);
  };
  const handoffPath = (id: string): string | null => { const inbox = hive.inboxPath(id); return inbox ? handoffPathOf(inbox) : null; };
  flow = new PrFlow({
    gh: ghRun,
    git: gitRun,
    push: pushBranch,
    projects: () => readProjects(hive),
    cards: () => {
      const t = hive.tasks() as { tasks?: unknown };
      return Array.isArray(t?.tasks) ? (t.tasks as Array<Record<string, unknown>>).filter((c) => c && typeof c.id === 'string').map((c) => ({
        id: c.id as string,
        title: typeof c.title === 'string' ? c.title : '',
        ...(typeof c.alias === 'string' ? { alias: c.alias } : {}),
        ...(typeof c.description === 'string' ? { description: c.description } : {}),
        ...(typeof c.result === 'string' ? { result: c.result } : {}),
        ...(typeof c.status === 'string' ? { status: c.status } : {}),
        ...(typeof c.assignee === 'string' ? { assignee: c.assignee } : {}),
        ...(typeof c.coder === 'string' ? { coder: c.coder } : {}),
        ...(typeof c.reviewer === 'string' ? { reviewer: c.reviewer } : {}),
      })) : [];
    },
    workdirOf: (id) => {
      const row = (main.roster.read()?.agents ?? []).find((r) => !!r && typeof r === 'object' && (r as { id?: string }).id === id) as { worktreePath?: string; cwd?: string } | undefined;
      if (row?.worktreePath && existsSync(row.worktreePath)) return row.worktreePath;
      return hive.registry().agents[id]?.cwd || row?.cwd || null;
    },
    handoffOf: (id) => { const p = handoffPath(id); try { return p ? readFileSync(p, 'utf8') : null; } catch { return null; } },
    nameOf: (id) => hive.registry().agents[id]?.name || id,
    readPrs,
    writePrs,
    mail: (to, subject, body, work) => { hive.send({ to, act: 'request', requires_reply: false, subject, body, ...(work ? { work } : {}) }, 'system'); },
    log: (event) => { try { hive.appendLog(event); } catch { /* best-effort */ } },
    changed: () => { for (const wc of allLiveWebContents()) { try { wc.send('prs:changed'); } catch { /* window gone */ } } },
  });
  setPrRequestHandler((agentId, card, reason) => {
    void flow!.openPr(agentId, card).then((r) => {
      const tell = (subject: string, body: string): void => {
        try { hive.send({ to: 'god', act: 'inform', requires_reply: false, subject, body, work: card }, 'system'); } catch { /* best-effort */ }
      };
      if (r.ok) {
        tell(`[pr] ${r.existed ? 'PR already open' : 'PR opened'} #${r.pr.number} for ${card}`,
          `${r.pr.url}\nBranch ${r.pr.branch} → ${r.pr.base} (${r.pr.repo}).${reason ? ` Asked: ${reason}.` : ''}\nThe app watches CI and review comments for 24 hours and mails ${r.pr.author}. It never merges: merging is the owner's.`);
      } else {
        try { hive.appendLog({ kind: 'pr-refused', agentId, card, error: r.error }); } catch { /* best-effort */ }
        tell(`[pr] ${card} not opened`, r.error);
      }
    });
  });
  ipcMain.handle('prs:list', () => (flow ? flow.all().map(chipOf) : []));
  flow.start();
  return flow;
}

export function stopPrFlow(): void { flow?.stop(); }
