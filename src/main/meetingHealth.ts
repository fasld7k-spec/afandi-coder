/**
 * Meeting member health (owner, 2026-12-12, «Yes, fix it all»). In meeting MT-C5DK 9 of 21 members never gave an
 * opinion, each for a reason nobody could see: the second Claude account's login had expired, OpenCode no longer
 * offered the free model two employees were set to, and Antigravity did not resolve after a restart. The group only
 * said «ما ردّش». Before a meeting starts the renderer asks here (meeting:health) which of the ticked members may not
 * answer, and why:
 *
 *   signed-out     claude, codex, cursor: the CLI's own status command (cliReadiness.ts checkSignedIn) run with the
 *                  agent's own environment (its account's CLAUDE_CONFIG_DIR, its own CODEX_HOME). Only an answer of
 *                  "signed out" counts; "cannot tell" is no problem.
 *   model-missing  opencode: the agent's model is not in what `opencode models` prints (the agent's own OpenCode
 *                  binary, the path a start runs). The list is kept 10 minutes per binary; a failed run is "cannot
 *                  tell" and is not kept. The run lacks what a start adds (OPENCODE_CONFIG_CONTENT for `local/…`
 *                  models, paid keys), so a model counts as missing only when the list has other models of its
 *                  provider (`opencode/…`); a `local/…` model never does.
 *   not-installed  the agent's program does not resolve on this computer (the same resolution a start makes).
 *
 * Status and models are asked only of the engine's own program: a card started through a launcher (npx, bunx,
 * pnpm/yarn dlx, node with a script) is never asked (no `npx auth status`). `node …claude-account.cjs N` is the
 * real `claude` with its account's config folder. Agents and config are read once per call, each program resolved
 * once per call.
 *
 * Every check runs at once and the whole answer waits at most HEALTH_CAP_MS: anything not finished by then is no
 * problem, so a slow CLI never holds a meeting back. Never throws.
 */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { inferAgentProvider, type AgentProvider } from '../shared/agentProvider';
import { CLAUDE_LAUNCHER_LOGINS } from '../shared/claudeLauncher';
import { tokenizeCommand } from '../shared/commandLine';
import { modelInCommand } from '../shared/liveModel';
import type { MemberProblem } from '../shared/meeting';
import type { LimitAccountConfig } from '../shared/usageLimits';
import { checkSignedIn, hasSignInCheck, type SignInState } from './cliReadiness';
import { hardKillTree } from './procKill';
import { buildWorkerLaunch } from './workerLaunch';

export type { MemberProblem } from '../shared/meeting';

/** The longest the whole check waits. */
export const HEALTH_CAP_MS = 15_000;
/** How long one OpenCode binary's model list is kept. */
export const MODELS_TTL_MS = 10 * 60_000;
/** How long `opencode models` may run. */
export const MODELS_RUN_MS = 10_000;
/** Output read of `opencode models`. */
const MODELS_OUTPUT_MAX = 512 * 1024;

/** What a member's start would run, as far as the check needs it. */
export interface MemberLaunch {
  provider: AgentProvider;
  /** The program, as its command line names it (resolved by the check). */
  bin: string;
  /** `bin` is the engine's own program, so its status and models may be asked; false for a launcher. */
  own: boolean;
  /** The model it runs, when one is set (its card's, else its command line's). */
  model?: string;
  /** The agent's own environment over the person's: its account's, its own CLI home. */
  env: Record<string, string>;
}

/** Each checked engine's own program names (lower case, no extension). */
const ENGINE_BINS: Partial<Record<AgentProvider, readonly string[]>> = {
  claude: ['claude'], codex: ['codex'], cursor: ['cursor-agent', 'agent'], opencode: ['opencode']
};
/** A program's name: no folder, no Windows extension, lower case. */
const leafOf = (bin: string): string => (bin.split(/[\\/]/).pop() ?? bin).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
/** The Claude account launcher (node <…>/claude-account.cjs N): claude with an account's config folder. */
const CLAUDE_ACCOUNT = /(^|[\\/])claude-account\.c?js$/i;
/**
 * The launcher's accounts whose login can be read (HarnessAgents/bin/claude-account.cjs): N → <home>\.claude-N, home
 * being USERPROFILE (else the OS home), as the launcher sets it. Account 3 signs in with an API key helper (nothing
 * for `claude auth status` to read) and any other N never starts: neither is asked. The gateway counts the rest paid.
 */
const LAUNCHER_LOGINS = CLAUDE_LAUNCHER_LOGINS;

/** The engine a provider's accounts are kept under (config `limitAccounts`), or null. */
function accountEngine(provider: AgentProvider): LimitAccountConfig['engine'] | null {
  return provider === 'claude' || provider === 'codex' || provider === 'antigravity' ? provider : null;
}

/**
 * What agent `id`'s start would run, built as a start builds it (main/index.ts agentDemand `start`): the provider from
 * its card's command and its registry row, the command its card saved (else the floor's default for its engine), the
 * model its card saved (else the one in its command line), and its environment: the config `limitAccounts` entry that
 * lists it (else its engine's default entry), with its own CODEX_HOME over that when it has one (a start uses it).
 * A card started through `node …claude-account.cjs N` is the real claude with the folder the launcher gives account N
 * (`<home>\.claude-N`), whatever entry lists the agent. Null for an id with no agent.
 */
export function memberLaunchOf(id: string, i: {
  agent: { provider?: AgentProvider } | undefined;
  card: { command?: unknown; model?: unknown } | undefined;
  accounts: readonly LimitAccountConfig[];
  defaultCommand?: string;
  /** The agent's own CODEX_HOME (<hive>/agents/<id>/.codex) when it exists. */
  codexHome?: string | null;
  /** The home claude-account.cjs uses; USERPROFILE, else the OS home, when left out. */
  home?: string;
}): MemberLaunch | null {
  if (!i.agent) return null;
  const saved = typeof i.card?.command === 'string' && i.card.command.trim() ? i.card.command.trim() : undefined;
  let provider = inferAgentProvider(saved, i.agent.provider);
  const command = saved ?? buildWorkerLaunch({ requestProvider: provider, defaultCommand: i.defaultCommand, autoMode: false }).command;
  const words = tokenizeCommand(command);
  let bin = words[0];
  if (!bin) return null;
  let own = (ENGINE_BINS[provider] ?? []).includes(leafOf(bin));
  let launcherDir: string | null = null;
  if (leafOf(bin) === 'node' && CLAUDE_ACCOUNT.test(words[1] ?? '')) {
    const n = words[2] ?? '';
    provider = 'claude';
    bin = 'claude';
    own = LAUNCHER_LOGINS.has(n);
    if (own) launcherDir = join(i.home ?? (process.env.USERPROFILE || homedir()), `.claude-${n}`);
  }
  const cardModel = typeof i.card?.model === 'string' && i.card.model.trim() ? i.card.model.trim() : undefined;
  const model = cardModel ?? modelInCommand(command, provider);
  const engine = accountEngine(provider);
  const account = engine
    ? i.accounts.find((a) => a.engine === engine && !a.default && a.agents?.includes(id)) ?? i.accounts.find((a) => a.engine === engine && a.default)
    : undefined;
  const env: Record<string, string> = launcherDir ? { CLAUDE_CONFIG_DIR: launcherDir } : { ...(account?.env ?? {}) };
  if (provider === 'codex' && i.codexHome) env.CODEX_HOME = i.codexHome;
  return { provider, bin, own, env, ...(model ? { model } : {}) };
}

const ANSI = new RegExp(String.fromCharCode(27) + '\\[[0-9;?]*[A-Za-z]', 'g');

/** The model ids `opencode models` printed (lines `provider/model`), or null when it printed none. */
export function parseModelList(out: string): Set<string> | null {
  const ids = new Set<string>();
  for (const raw of out.replace(ANSI, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (/^[\w.@-]+\/\S+$/.test(line)) ids.add(line);
  }
  return ids.size ? ids : null;
}

/**
 * Run `<opencode> models` and read its list; null when it fails, runs over MODELS_RUN_MS or prints no list. A Windows
 * shim (.cmd / .bat) starts through a shell, as usageLimits.ts runs its engines; the one argument is a fixed word.
 */
export function runOpenCodeModels(binPath: string, env: Record<string, string>, cwd: string): Promise<Set<string> | null> {
  return new Promise((resolve) => {
    const viaShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath);
    let settled = false;
    let out = '';
    let child: ReturnType<typeof spawn>;
    const done = (v: Set<string> | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => {
      if (child?.pid) {
        if (viaShell) hardKillTree(child.pid);
        else { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
      }
      done(null);
    }, MODELS_RUN_MS);
    try {
      child = spawn(viaShell ? `"${binPath}"` : binPath, ['models'], {
        cwd, env, shell: viaShell, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true
      });
    } catch { done(null); return; }
    child.stdout?.on('data', (d: Buffer) => { if (out.length < MODELS_OUTPUT_MAX) out += d.toString('utf8'); });
    child.on('error', () => done(null));
    child.on('close', (code) => done(code === 0 ? parseModelList(out) : null));
  });
}

export interface MemberHealthDeps {
  /** What each agent's start would run (memberLaunchOf), or null; called once per check (one read of agents, config). */
  launches(ids: readonly string[]): Record<string, MemberLaunch | null>;
  /** The program's path as a start resolves it (ptyManager.commandPath), or null when it does not resolve. */
  resolve(bin: string): string | null;
  /** The whole environment a start gives a child, with the agent's own over it (ptyManager.childEnv). */
  childEnv(extra: Record<string, string>): Record<string, string>;
  cwd(): string;
  /** Tests inject these; the app runs the CLIs. */
  signedIn?(provider: AgentProvider, binPath: string, env: Record<string, string>, cwd: string): Promise<SignInState>;
  models?(binPath: string, env: Record<string, string>, cwd: string): Promise<Set<string> | null>;
  now?(): number;
  capMs?: number;
}

/**
 * A model id's provider part (`opencode` of `opencode/tinsel-alpha-free`), or null with none: a model with no
 * provider part cannot be told apart from the list's `provider/model` lines.
 */
function providerPrefix(model: string): string | null {
  const at = model.indexOf('/');
  return at > 0 ? model.slice(0, at).toLowerCase() : null;
}

/** The check: `memberHealth(ids)` gives each id its problem, or null for none (or "cannot tell"). */
export function createMemberHealth(deps: MemberHealthDeps): (ids: readonly string[]) => Promise<Record<string, MemberProblem | null>> {
  const now = deps.now ?? Date.now;
  const signedIn = deps.signedIn ?? checkSignedIn;
  const models = deps.models ?? runOpenCodeModels;
  const cap = deps.capMs ?? HEALTH_CAP_MS;
  const kept = new Map<string, { at: number; list: Set<string> }>();
  const running = new Map<string, Promise<Set<string> | null>>();

  /** One binary's model list: kept for MODELS_TTL_MS; one run at a time; a failure is not kept. */
  function modelList(binPath: string, env: Record<string, string>, cwd: string): Promise<Set<string> | null> {
    const hit = kept.get(binPath);
    if (hit && now() - hit.at < MODELS_TTL_MS) return Promise.resolve(hit.list);
    let p = running.get(binPath);
    if (!p) {
      p = models(binPath, env, cwd).catch(() => null).then((list) => {
        running.delete(binPath);
        if (list && list.size) kept.set(binPath, { at: now(), list });
        return list && list.size ? list : null;
      });
      running.set(binPath, p);
    }
    return p;
  }

  /** What one check shares: its launches, its resolved programs, its status runs per account. */
  interface Call {
    launches: Record<string, MemberLaunch | null>;
    paths: Map<string, string | null>;
    signIns: Map<string, Promise<SignInState>>;
  }

  async function one(id: string, call: Call): Promise<MemberProblem | null> {
    const l = Object.prototype.hasOwnProperty.call(call.launches, id) ? call.launches[id] : null;
    if (!l) return null;
    if (!call.paths.has(l.bin)) call.paths.set(l.bin, deps.resolve(l.bin));
    const binPath = call.paths.get(l.bin);
    if (!binPath) return 'not-installed';
    // A launcher (npx, node with a script…) is not the engine: its status and models are not asked.
    if (!l.own) return null;
    const env = deps.childEnv(l.env);
    const cwd = deps.cwd();
    if (hasSignInCheck(l.provider)) {
      // Agents on one account share one status run.
      const key = [l.provider, binPath, ...Object.keys(l.env).sort().map((k) => `${k}=${l.env[k]}`)].join('\0');
      let st = call.signIns.get(key);
      if (!st) { st = signedIn(l.provider, binPath, env, cwd).catch(() => 'unknown' as const); call.signIns.set(key, st); }
      return (await st) === 'signed-out' ? 'signed-out' : null;
    }
    if (l.provider === 'opencode' && l.model) {
      const prefix = providerPrefix(l.model);
      if (!prefix || prefix === 'local') return null;
      const list = await modelList(binPath, env, cwd);
      return list && !list.has(l.model) && [...list].some((m) => providerPrefix(m) === prefix) ? 'model-missing' : null;
    }
    return null;
  }

  return async function memberHealth(ids) {
    const unique = [...new Set(ids)];
    const found: Record<string, MemberProblem | null> = {};
    for (const id of unique) found[id] = null;
    if (!unique.length) return {};
    let call: Call;
    try {
      call = { launches: deps.launches(unique), paths: new Map(), signIns: new Map() };
    } catch {
      return { ...found };
    }
    const all = Promise.all(unique.map((id) => Promise.resolve()
      .then(() => one(id, call))
      .then((p) => { found[id] = p; }, () => { /* cannot tell: no problem */ })));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const capped = new Promise<void>((resolve) => { timer = setTimeout(resolve, cap); });
    await Promise.race([all, capped]);
    clearTimeout(timer);
    // A copy: a check that answers after the cap changes nothing already returned.
    return { ...found };
  };
}
