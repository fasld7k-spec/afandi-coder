/**
 * USAGE LIMITS, the latest reading per engine. One of these in main;
 * `telemetry:usageLimits` answers from it.
 *
 * Where the readings come from:
 *  - Claude Code: the status line JSON every Claude agent already sends
 *    (core/hookServer.ts, the Status branch). As of the last agent reply;
 *    with no Claude agent running there is no new one (the last seen value
 *    with its time, never the sign in token).
 *  - Codex: the newest token_count row of the session file a Codex hook names
 *    (CodexUsageScheduler), and on a fresh read `codex app-server`'s
 *    account/rateLimits/read.
 *  - Antigravity: on a fresh read only, `agy -p "/usage" --output-format json`,
 *    which answers with no model turn.
 *  - OpenCode: reports no limits.
 *
 * Each engine reads its own login in its own process. Only the fields of
 * shared/usageLimits.ts are kept, in memory: never an account id, never what
 * an engine printed, never a log line of it. A fresh read asks each engine at
 * most once per cooldown, whatever the answer, and one at a time per engine.
 * No electron import.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { open, stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hardKillTree } from './procKill';
import {
  LIMIT_ENGINES, parseAgyUsage, parseClaudeAccount, parseClaudeRateLimits, parseCodexAccount, parseCodexRateLimits, parseGrokCreditsTail, parseGrokSettingsTier, parseOpencodeAccount,
  type EngineLimits, type LimitAccount, type LimitAccountConfig, type LimitEngine, type LimitSource, type LimitWindow, type UsageLimitsReadOptions, type UsageLimitsSnapshot
} from '../shared/usageLimits';
import { tokenizeCommand } from '../shared/commandLine';
import { limitAccountKey } from '../shared/limitsText';
import type { CodexRateLimitsTail } from './codexUsage';

/** One row of the panel: an engine's main sign in (key = the engine) or another account of it. */
interface Row {
  key: string;
  engine: LimitEngine;
  label: string | null;
  /** The account's own settings: its env on top of this person's, and for Antigravity the line that starts it. */
  account: LimitAccountConfig | null;
}

/** A fresh read asks an engine again only when its reading is older than this. */
export const LIMITS_COOLDOWN_MS = 5 * 60_000;
/** While an Antigravity agent works, its quota is asked again at most this often. */
export const AGY_ACTIVE_REFRESH_MS = 10 * 60_000;
const RUN_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** How far back Grok Build's log is read. It writes a credits row about every 30 s while it runs. */
const GROK_TAIL_BYTES = 1024 * 1024;
/** How long `codex app-server` is given for the account once its limits are in. */
const CODEX_ACCOUNT_GRACE_MS = 2_000;

const ENGINE_COMMAND: Readonly<Record<LimitEngine, string>> = {
  claude: 'claude', codex: 'codex', antigravity: 'agy', grok: 'grok', opencode: 'opencode'
};

interface Reading {
  windows: LimitWindow[];
  plan: string | null;
  asOf: number;
  fromAgent: string | null;
  source: LimitSource;
}

export interface UsageLimitsDeps {
  /** The absolute path of an engine's command, or null when it is not installed. */
  commandPath(command: string): string | null;
  /** The environment an engine is asked with: this person's (or this office's), never an agent's own home. */
  env(): Record<string, string>;
  /** Where the engines are asked from. */
  cwd(): string;
  /** Wait for the login shell's PATH before a command is looked up. */
  ready?(): Promise<void>;
  now?(): number;
  /** Tests hand in their own askers. */
  askCodex?(bin: string, env: Record<string, string>, cwd: string): Promise<unknown>;
  askAgy?(bin: string, env: Record<string, string>, cwd: string, lead?: string[]): Promise<string | null>;
  askClaudeAccount?(bin: string, env: Record<string, string>, cwd: string): Promise<string | null>;
  askOpencodeAccount?(bin: string, env: Record<string, string>, cwd: string): Promise<string | null>;
  /** The engine's other sign ins (config `limitAccounts`). Absent: one row per engine, as before. */
  accounts?(): LimitAccountConfig[];
  /** An engine's command when it is not on PATH (e.g. the program an agent of it runs), or null. */
  fallbackCommandPath?(engine: LimitEngine): string | null;
  /** Every snapshot a read makes, as it is answered (plan 9 Dec, Phase 2: main/limitWatch.ts). Never throws into the read. */
  onRead?(snap: UsageLimitsSnapshot): void;
}

export class UsageLimits {
  /** Everything below is keyed by row: the engine's name, or `engine#account`. */
  private readonly readings = new Map<string, Reading>();
  private readonly asked = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Rows whose last ask came back with nothing usable. */
  private readonly failed = new Set<string>();
  /** The sign in each row last named. Only a plan's name and whether it is an API key. */
  private readonly accounts = new Map<string, LimitAccount>();
  private readonly accountAsked = new Map<string, number>();
  private readonly accountsInFlight = new Map<string, Promise<void>>();
  /** Grok Build's log and settings as last read, so an unchanged file is not read again. */
  private grokSeen = '';
  private grokUnrecognised = false;
  /** When an active Antigravity agent last had its quota asked again (noteAntigravityActive). */
  private agyRefreshedAt = -Infinity;

  constructor(private readonly deps: UsageLimitsDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** The rows, in the engines' order: each engine's main row, then its other accounts. */
  private rows(): Row[] {
    const configured = this.deps.accounts?.() ?? [];
    const out: Row[] = [];
    for (const engine of LIMIT_ENGINES) {
      const main = configured.find((a) => a.engine === engine && a.default);
      out.push({ key: engine, engine, label: main?.label ?? null, account: main ?? null });
      for (const a of configured) {
        if (a.engine === engine && !a.default) out.push({ key: `${engine}#${a.id}`, engine, label: a.label ?? a.id, account: a });
      }
    }
    return out;
  }

  /** The row an agent's reading belongs to: the account that lists it, else the engine's main row. */
  private rowKeyFor(engine: LimitEngine, agentId: string | undefined): string {
    // The one resolver the roster and the twins use too (shared/limitsText.ts).
    return limitAccountKey(agentId, engine, this.deps.accounts?.() ?? []) ?? engine;
  }

  /** This person's environment with the row's account on top (its own config folder or home). */
  private envFor(row: Row): Record<string, string> {
    return { ...this.deps.env(), ...(row.account?.env ?? {}) };
  }

  /** A Claude agent's status line tick (its `rate_limits`, when the CLI sent one). */
  noteClaudeStatus(agentId: string | undefined, raw: unknown): void {
    const windows = parseClaudeRateLimits(raw);
    if (!windows.length) return;
    this.readings.set(this.rowKeyFor('claude', agentId), { windows, plan: null, asOf: this.now(), fromAgent: agentId ?? null, source: 'status-line' });
  }

  /** The newest rate limits a Codex agent's session file holds. An older row than the reading kept is dropped. */
  noteCodexSession(agentId: string, tail: CodexRateLimitsTail): void {
    const key = this.rowKeyFor('codex', agentId);
    const kept = this.readings.get(key);
    if (kept && kept.asOf >= tail.ts) return;
    this.readings.set(key, { windows: tail.windows, plan: tail.plan, asOf: tail.ts, fromAgent: agentId, source: 'session-file' });
    this.failed.delete(key);
  }

  /** The command a row is asked with: an account's own line (Antigravity), else the engine's program. */
  private commandOf(row: Row, bins: Map<LimitEngine, string | null>): { bin: string; args: string[] } | null {
    if (row.account?.command) {
      const [first, ...rest] = tokenizeCommand(row.account.command);
      const bin = first ? this.deps.commandPath(first) : null;
      return bin ? { bin, args: rest } : null;
    }
    const bin = bins.get(row.engine);
    return bin ? { bin, args: [] } : null;
  }

  /** Each engine's program, or null when it is not here. */
  private engineBins(): Map<LimitEngine, string | null> {
    return new Map(LIMIT_ENGINES.map((e) => [e, this.deps.commandPath(ENGINE_COMMAND[e]) ?? this.deps.fallbackCommandPath?.(e) ?? null] as const));
  }

  /**
   * An Antigravity agent is working (one of its hooks just fired). Antigravity's quota is otherwise
   * read only on a fresh read, and routine reads reuse what was kept, so an account that ran out
   * after startup went unseen. While an Antigravity agent works, its rows are asked again, at most
   * once per AGY_ACTIVE_REFRESH_MS (askOnce's own cooldown and one-at-a-time still hold), and the
   * new snapshot goes to onRead like any read. `isAntigravity` is asked only when a refresh is due,
   * so a hook pays nothing between refreshes. Never throws.
   */
  noteAntigravityActive(isAntigravity: () => boolean = () => true): void {
    const now = this.now();
    if (now - this.agyRefreshedAt < AGY_ACTIVE_REFRESH_MS) return;
    try { if (!isAntigravity()) return; } catch { return; }
    this.agyRefreshedAt = now;
    void this.refreshAntigravity().catch(() => undefined);
  }

  private async refreshAntigravity(): Promise<void> {
    await this.deps.ready?.().catch(() => undefined);
    const bins = this.engineBins();
    await Promise.all(this.rows().filter((r) => r.engine === 'antigravity').map((r) => {
      const cmd = this.commandOf(r, bins);
      return cmd ? this.askOnce(r, cmd) : undefined;
    }));
    await this.read();
  }

  /** Every row's latest reading. `fresh` asks Codex and Antigravity again when theirs is old. */
  async read(opts: UsageLimitsReadOptions = {}): Promise<UsageLimitsSnapshot> {
    await this.deps.ready?.().catch(() => undefined);
    const bins = this.engineBins();
    if (bins.get('grok')) await this.readGrok().catch(() => undefined);
    const rows = this.rows();
    // A plan's name is shown from the first read on: the kept read does not wait for it, the next one has it.
    const accounts = Promise.all(rows.filter((r) => r.engine === 'claude' || r.engine === 'opencode').map((r) => {
      const cmd = this.commandOf(r, bins);
      return cmd ? this.askAccount(r, cmd.bin) : undefined;
    }));
    if (opts.fresh) {
      await Promise.all([accounts, ...rows.filter((r) => r.engine === 'codex' || r.engine === 'antigravity').map((r) => {
        const cmd = this.commandOf(r, bins);
        return cmd ? this.askOnce(r, cmd) : undefined;
      })]);
    }
    const snap: UsageLimitsSnapshot = { engines: rows.map((r) => this.view(r, r.account?.command ? this.commandOf(r, bins)?.bin ?? null : bins.get(r.engine) ?? null)), readAt: this.now() };
    try { this.deps.onRead?.(snap); } catch { /* a watcher never affects the answer */ }
    return snap;
  }

  private view(row: Row, bin: string | null): EngineLimits {
    const { engine, key, label } = row;
    const r = this.readings.get(key);
    const failed = this.failed.has(key);
    const account = this.accounts.get(key);
    const apiKey = account?.apiKey ?? false;
    const plan = account?.plan ?? r?.plan ?? null;
    const none = { windows: [], asOf: null, plan: null, apiKey: false, fromAgent: null, source: null, failed: false, key, label };
    // A reading outlives an uninstall only until the next read: what is shown is what is here now.
    if (!bin) return { engine, state: 'not-installed', ...none };
    if (engine === 'opencode') return { engine, state: 'not-available', ...none, apiKey };
    if (engine === 'grok' && this.grokUnrecognised) return { engine, state: 'not-available', ...none, plan };
    // An API key has no plan limits, so nothing is on its way; a reading an agent brought is still shown.
    if (!r && apiKey) return { engine, state: 'not-available', ...none, apiKey };
    if (!r) return { engine, state: 'no-reading', ...none, plan, failed };
    return { engine, state: r.windows.length ? 'ok' : 'not-available', windows: r.windows, asOf: r.asOf, plan, apiKey, fromAgent: r.fromAgent, source: r.source, failed, key, label };
  }

  /** Ask one row, unless its reading is recent, it was asked within the cooldown, or it is being asked now. */
  private askOnce(row: Row, cmd: { bin: string; args: string[] }): Promise<void> | undefined {
    const { key } = row;
    const now = this.now();
    const kept = this.readings.get(key);
    if (kept && now - kept.asOf < LIMITS_COOLDOWN_MS) return undefined;
    const running = this.inFlight.get(key);
    if (running) return running;
    if (now - (this.asked.get(key) ?? -Infinity) < LIMITS_COOLDOWN_MS) return undefined;
    this.asked.set(key, now);
    const job = (row.engine === 'codex' ? this.askCodex(row, cmd.bin) : this.askAgy(row, cmd))
      .catch(() => false)
      .then((ok) => { if (ok) this.failed.delete(key); else this.failed.add(key); })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, job);
    return job;
  }

  /** Ask a row's engine who it is signed in as, at most once per cooldown. Nothing it says is kept but the plan's name and the key's kind. */
  private askAccount(row: Row, bin: string): Promise<void> | undefined {
    const { key, engine } = row;
    const now = this.now();
    const running = this.accountsInFlight.get(key);
    if (running) return running;
    if (now - (this.accountAsked.get(key) ?? -Infinity) < LIMITS_COOLDOWN_MS) return undefined;
    this.accountAsked.set(key, now);
    const ask = engine === 'claude' ? this.deps.askClaudeAccount ?? askClaudeAuthStatus : this.deps.askOpencodeAccount ?? askOpencodeAuthList;
    const parse = engine === 'claude' ? parseClaudeAccount : parseOpencodeAccount;
    const job = ask(bin, this.envFor(row), this.deps.cwd())
      .catch(() => null)
      .then((text) => { const account = text === null ? null : parse(text); if (account) this.accounts.set(key, account); })
      .finally(() => this.accountsInFlight.delete(key));
    this.accountsInFlight.set(key, job);
    return job;
  }

  /** Grok Build's newest credits row, from its own log, and its tier from its settings. Neither file holds a
   *  credential (its sign in is in auth.json, which is never opened). A file that did not change is not read. */
  private async readGrok(): Promise<void> {
    const env = this.deps.env();
    const home = env.GROK_HOME || join(env.HOME || env.USERPROFILE || this.deps.cwd(), '.grok');
    const logPath = join(home, 'logs', 'unified.jsonl');
    const settingsPath = join(home, 'settings_cache.json');
    const mark = async (path: string) => { const s = await stat(path).catch(() => null); return s ? `${s.mtimeMs}:${s.size}` : '-'; };
    const seen = `${await mark(logPath)}|${await mark(settingsPath)}`;
    if (seen === this.grokSeen) return;
    this.grokSeen = seen;
    const tier = parseGrokSettingsTier(await readFile(settingsPath, 'utf8').catch(() => ''));
    const row = parseGrokCreditsTail(await readTail(logPath, GROK_TAIL_BYTES).catch(() => ''));
    this.grokUnrecognised = row === 'unrecognised';
    if (row && row !== 'unrecognised') {
      const kept = this.readings.get('grok');
      if (!kept || kept.asOf < row.ts) this.readings.set('grok', { windows: row.windows, plan: row.plan, asOf: row.ts, fromAgent: null, source: 'grok-log' });
    }
    if (tier) this.accounts.set('grok', { plan: tier, apiKey: false });
  }

  /** True when the engine answered with something usable. */
  private async askCodex(row: Row, bin: string): Promise<boolean> {
    const { key } = row;
    const result = await (this.deps.askCodex ?? askCodexAppServer)(bin, this.envFor(row), this.deps.cwd());
    const answer = result as { rateLimits?: unknown; account?: unknown } | null;
    const account = parseCodexAccount(answer?.account);
    if (account) this.accounts.set(key, account);
    const parsed = parseCodexRateLimits(answer?.rateLimits);
    // An API key has no plan limits to read: that is the answer, not a failed ask.
    if (!parsed) return account?.apiKey === true;
    const asOf = this.now();
    const kept = this.readings.get(key);
    if (!kept || kept.asOf < asOf) this.readings.set(key, { windows: parsed.windows, plan: parsed.plan, asOf, fromAgent: null, source: 'codex-app-server' });
    return true;
  }

  private async askAgy(row: Row, cmd: { bin: string; args: string[] }): Promise<boolean> {
    const text = await (this.deps.askAgy ?? askAgyUsage)(cmd.bin, this.envFor(row), this.deps.cwd(), cmd.args);
    const windows = text === null ? null : parseAgyUsage(text);
    if (!windows) return false;
    this.readings.set(row.key, { windows, plan: null, asOf: this.now(), fromAgent: null, source: 'agy-usage' });
    return true;
  }
}

/** The last `bytes` of a file, starting at a whole line. */
async function readTail(path: string, bytes: number): Promise<string> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - bytes);
    const chunk = Buffer.alloc(size - start);
    await file.read(chunk, 0, chunk.length, start);
    const text = chunk.toString('utf8');
    return start === 0 ? text : text.slice(text.indexOf('\n') + 1);
  } finally {
    await file.close();
  }
}

/** The names an engine is asked with: where it is, whose home it signs in from, its locale and a
 *  proxy. Nothing else of the app's (or the office daemon's) own environment goes to it. */
const ENGINE_ENV_NAMES = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'CODEX_HOME', 'GROK_HOME',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy',
  'SystemRoot', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATHEXT', 'TEMP', 'TMP'
];

export function engineEnv(base: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ENGINE_ENV_NAMES) {
    const value = base[name];
    if (typeof value === 'string' && value) out[name] = value;
  }
  return out;
}

/** One engine run: started, read, and ended for good. A Windows npm shim (codex.cmd) starts only
 *  through a shell (Node refuses a .cmd or .bat without one), as claudeVersionOnce runs claude.cmd;
 *  every argument here is a fixed word, never text from a person or a file. Through a shell the
 *  engine is the shell's child, so it is ended with its tree (hardKillTree: taskkill /T). */
function runEngine(bin: string, args: string[], env: Record<string, string>, cwd: string, stdin: boolean): {
  child: ChildProcess | null; stop(): void;
} {
  const viaShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  let child: ChildProcess | null = null;
  try {
    child = spawn(viaShell ? `"${bin}"` : bin, args, { cwd, env, shell: viaShell, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'ignore'], windowsHide: true });
  } catch { child = null; }
  const stop = () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (viaShell && child.pid) hardKillTree(child.pid);
    else { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  };
  return { child, stop };
}

/** `codex app-server` over stdio: initialize, then account/rateLimits/read and account/read.
 *  The limits' result object with the account's type and plan beside them, or null. The email in
 *  the account's answer goes no further than this function. The process is ended as soon as both
 *  answers are in; an older Codex with no account/read still gives its limits. */
export function askCodexAppServer(bin: string, env: Record<string, string>, cwd: string): Promise<unknown> {
  return new Promise((resolve) => {
    const run = runEngine(bin, ['app-server'], env, cwd, true);
    const child = run.child;
    let settled = false;
    let limits: object | null = null;
    let account: { type: unknown; planType: unknown } | null = null;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      run.stop();
      resolve(limits || account ? { ...limits, account } : null);
    };
    let grace: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(done, RUN_TIMEOUT_MS);
    if (!child) { done(); return; }
    child.on('error', done);
    child.on('close', done);
    let buffered = '';
    let answers = 0;
    let seen = 0;
    child.stdout?.on('data', (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > MAX_OUTPUT_BYTES) { done(); return; }
      buffered += chunk.toString('utf8');
      let nl: number;
      while ((nl = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, nl);
        buffered = buffered.slice(nl + 1);
        let msg: { id?: unknown; result?: unknown; error?: unknown };
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 2) {
          limits = !msg.error && msg.result && typeof msg.result === 'object' ? msg.result : null;
          answers += 1;
          grace = setTimeout(done, CODEX_ACCOUNT_GRACE_MS);
        } else if (msg.id === 3) {
          const a = (msg.result as { account?: { type?: unknown; planType?: unknown } } | undefined)?.account;
          account = !msg.error && a ? { type: a.type, planType: a.planType } : null;
          answers += 1;
        }
        if (answers === 2) { done(); return; }
      }
    });
    const send = (o: object) => child.stdin?.write(`${JSON.stringify(o)}\n`);
    child.stdin?.on('error', done);
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'munder-difflin', version: '1' } } });
    send({ method: 'initialized' });
    send({ id: 2, method: 'account/rateLimits/read' });
    send({ id: 3, method: 'account/read', params: {} });
  });
}

/** `agy -p "/usage" --output-format json`: what it printed, or null. `lead` goes first: the
 *  arguments of an account's own start line (an Antigravity run as another user). */
export function askAgyUsage(bin: string, env: Record<string, string>, cwd: string, lead: string[] = []): Promise<string | null> {
  return runPrint(bin, [...lead, '-p', '/usage', '--output-format', 'json'], env, cwd, true);
}

/** `claude auth status --json`. No model turn. What it printed, signed in or not; a caller keeps only the plan and the key's kind. */
export function askClaudeAuthStatus(bin: string, env: Record<string, string>, cwd: string): Promise<string | null> {
  return runPrint(bin, ['auth', 'status', '--json'], env, cwd, false);
}

/** `opencode auth list`: the providers and their kinds. No key is printed. */
export function askOpencodeAuthList(bin: string, env: Record<string, string>, cwd: string): Promise<string | null> {
  return runPrint(bin, ['auth', 'list'], env, cwd, false);
}

/** Run an engine for what it prints, or null. `mustSucceed` drops the output of a failed exit. */
function runPrint(bin: string, args: string[], env: Record<string, string>, cwd: string, mustSucceed: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const run = runEngine(bin, args, env, cwd, false);
    const child = run.child;
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      run.stop();
      resolve(value);
    };
    const timer = setTimeout(() => done(null), RUN_TIMEOUT_MS);
    if (!child) { done(null); return; }
    const chunks: Buffer[] = [];
    let seen = 0;
    child.stdout?.on('data', (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > MAX_OUTPUT_BYTES) { done(null); return; }
      chunks.push(chunk);
    });
    child.on('error', () => done(null));
    child.on('close', (code) => done(code === 0 || !mustSucceed ? Buffer.concat(chunks).toString('utf8') : null));
  });
}
