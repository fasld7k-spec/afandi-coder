/**
 * Hive set-up and agent birth: ensureHive, ensureAgent and the generated docs.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { HIVE_IDENTITY_FILE, writeCursorIdentity } from '../../core/agentIdentity';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, chmodSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { grokThemeEnv } from '../../shared/grokTheme';
import { createHash } from 'node:crypto';
import { isClaudeProvider, isHiveAwareProvider, providerPreset, bridgeOf } from '../../shared/agentProvider';
import type { AgentCustomMcpServer } from '../../shared/agentMcp';
import { preferredAgentRole } from '../../shared/agentRole';
import { expandTilde } from '../fs';
import { HIVE_IGNORE_LINES, mergeIgnoreLines } from '../../shared/hiveRepo';
import { HANDOFF_FILE, handoffSeed } from '../../shared/handoff';
import { HIVE_COMPACT_SCRIPT } from '../../shared/hiveCompact';
import { HOOK_TOKEN_ENV, httpHookEntry, withLoopbackNoProxy, type HookTransport } from '../hookTransport';
import type { AgentMeta, Registry, SpawnInjection } from './types';
import { PROXY_BIND_ATTEMPTS, ensureMineIgnore, readGrokConfigToml } from './helpers';
import { fullAccessRoots } from './sandbox';
import { COMPUTER_USE_PROMPT_LINE } from '../../shared/codexComputerUse';
import { GENERATED_HIVE_DOCS } from './docs';
import { HOOK_SHIM, PROXY_BRIDGE_SHIM } from './shims';
import type { HiveManager } from '../hive';
import { prepareEngineSkills } from '../skillsSync';
import { readConfig } from '../config';
import { godHelperAgentsJson, godHelperFor } from '../../shared/godHelper';

// — bootstrap —

/** Replace the generated hive docs with the bundled versions. Called once per
 *  app start by bootstrapHiveServices. It used to happen only when absent,
 *  which meant a hive created once never saw a protocol change again; the
 *  files are generated and agents treat them as the authority, so a stale
 *  copy is worse than a rewrite. */
export function refreshGeneratedDocs(this: HiveManager): void {
  const root = this.root();
  if (!root) return;
  for (const { filename, contents } of GENERATED_HIVE_DOCS) {
    writeFileSync(join(root, filename), contents, 'utf8');
  }
}

/** Create the hive skeleton + git repo if missing. Idempotent. */
export function ensureHive(this: HiveManager): void {
  const root = this.root();
  if (!root) return;
  mkdirSync(join(root, 'agents'), { recursive: true });

  // PROTOCOL.md and COMMANDS.md are only CREATED here when missing (public
  // #474). ensureHive also runs on every task write, archive and agent spawn,
  // and rewriting both files each time was churn. The refresh that keeps an
  // old hive on the current protocol is refreshGeneratedDocs(), which
  // bootstrapHiveServices calls once per start, right after ensureHive.
  for (const { filename, contents } of GENERATED_HIVE_DOCS) {
    const path = join(root, filename);
    if (!existsSync(path)) writeFileSync(path, contents, 'utf8');
  }

  const registry = join(root, 'registry.json');
  if (!existsSync(registry)) {
    this.writeJson(registry, { godId: null, agents: {} } as Registry);
  }
  const userCodexHome = join(homedir(), '.codex');
  for (const [id, agent] of Object.entries(this.registry().agents)) {
    const codexHome = join(root, 'agents', id, '.codex');
    if (agent.provider === 'codex' && existsSync(codexHome)) {
      this.exposeCodexDataDirs(codexHome, userCodexHome, id);
    }
  }
  const board = join(root, 'board.md');
  if (!existsSync(board)) {
    writeFileSync(board, '# Hive board\n\n_Shared plans live here. The god agent is the scribe._\n', 'utf8');
  }
  const tasks = join(root, 'tasks.json');
  if (!existsSync(tasks)) this.writeJson(tasks, { tasks: [] });
  const log = join(root, 'log.jsonl');
  if (!existsSync(log)) writeFileSync(log, '', 'utf8');

  // Keep the churny/ephemeral live files, and every machine generated tree,
  // out of the hive git repo. The list and the reasoning are in
  // shared/hiveRepo.ts; `prepareRepo` (in the commit queue) drops whatever is already in the
  // index, because an ignore line alone does not stop git tracking a file it
  // already tracks.
  const gitignore = join(root, '.gitignore');
  // log.jsonl joined this list in 0.4.10 for exactly the reason the cost
  // ledger is on it: it takes a line per routed message, and `commit()` does
  // `git add -A` on every hive mutation, so the repo was storing a fresh copy
  // of the whole event log constantly.
  // `crashes/` holds raw PTY output from abnormal agent exits. It is
  // DELIBERATELY ignored: that output is whatever the provider printed, which
  // can include tokens, paths and prompt fragments, and the hive repo is
  // committed on every change — a secret written there would be permanent.
  // log.jsonl gets the structured, non-sensitive fields; the dump stays local.
  let existingIgnore = '';
  if (existsSync(gitignore)) { try { existingIgnore = readFileSync(gitignore, 'utf8'); } catch { existingIgnore = ''; } }
  const mergedIgnore = mergeIgnoreLines(existingIgnore, HIVE_IGNORE_LINES);
  if (mergedIgnore !== null) writeFileSync(gitignore, mergedIgnore, 'utf8');

  // The hook shim: a dumb pipe between a `claude` hook and our UDS. Refreshed
  // on every bootstrap so it tracks code changes.
  mkdirSync(join(root, 'bin'), { recursive: true });
  writeFileSync(this.shimPath()!, HOOK_SHIM, 'utf8');
  // The proxy-bridge sidecar for hookless CLIs (qwen). Same refresh policy.
  writeFileSync(this.proxyShimPath()!, PROXY_BRIDGE_SHIM, 'utf8');
  // The one thing the app will not do to a person's repo by itself: give back
  // the space a pre-fix history is still holding. Shipped here so a hive that
  // grew huge has the tool next to it, and named in the warning below.
  try {
    writeFileSync(join(root, 'bin', 'hive-compact.cjs'), HIVE_COMPACT_SCRIPT, 'utf8');
    chmodSync(join(root, 'bin', 'hive-compact.cjs'), 0o755);
  } catch { /* best-effort */ }
  // `md-limits`, every engine's usage limits for any agent (limits-bar), and `md-models`, the engines and
  // their models, which are installed and signed in (hire-defaults-058), and `md-estimate`, a plan's cost (G4).
  this.writeBrokerTools(root);
  // The bundled-node launcher every shim above is invoked through — MUST be
  // written before any hook installer runs (they probe for it).
  this.writeNodeLauncher();
  // …and the PATH-visible `node` fallback for the agent's OWN subprocesses.
  this.writeRuntimeShims();

  // `gitInitSync` makes a repository only where nothing named `.git` is,
  // a dangling link included (src/core/gitSafe.ts).
  if (!existsSync(join(root, '.git'))) {
    this.gitInitSync(root);
    this.commit('hive: init');
  }
}

/** Validate an agent's cwd the way a spawn does — it must be an ABSOLUTE path
 *  that exists as a directory. Surfaced as `cwdValid` on the registry entry so
 *  the roster reliably exposes whether a worker's working directory is usable.
 *  Best-effort; never throws (a stat error degrades to invalid). */
export function cwdValidity(this: HiveManager, cwd: string | undefined): { valid: boolean; issue: string | null } {
  if (!cwd || typeof cwd !== 'string') return { valid: false, issue: 'missing' };
  // Defense-in-depth: a `~/…` cwd from an older registry entry (written before
  // ingestion-time expansion) would read as 'not-absolute' forever. Expand first
  // so the roster reports the truth about the directory the spawn would use.
  cwd = expandTilde(cwd);
  if (!isAbsolute(cwd)) return { valid: false, issue: 'not-absolute' };
  try {
    return statSync(cwd).isDirectory()
      ? { valid: true, issue: null }
      : { valid: false, issue: 'not-a-directory' };
  } catch {
    return { valid: false, issue: 'missing-dir' };
  }
}

/**
 * Ensure an agent's workspace + registry entry, returning the spawn injection
 * (provider-specific args + env) that makes the process hive-aware.
 */
export async function ensureAgent(this: HiveManager,
  meta: AgentMeta,
  opts: {
    semanticMemory?: boolean;
    /** The resolved mempalace CLI (memory.bin()); shimmed onto the agent's PATH. */
    mempalaceBin?: string | null;
    knowledgeGraph?: boolean;
    /** ABSOLUTE path to the Knowledge-Graph CLI (`knowledge.env().KG_CLI`), baked
     *  into the agent's prompt instead of a `$KG_CLI` shell reference — `$VAR` is
     *  POSIX-only and expands to nothing under cmd.exe/PowerShell, so the KG
     *  instructions were unusable on Windows. Optional: undefined degrades to the
     *  old env-var spelling. */
    kgCliPath?: string;
    theme?: 'light' | 'dark';
    /** Claude Code's own output style for this agent (0.5.3 feature 19), from
     *  config.claudeOutputStyle. Undefined falls back to Concise. */
    outputStyle?: string;
    /** Consent state for the default-MCP bundle (W3). Threaded from the live
     *  HarnessConfig by the caller; undefined → catalog defaults apply. */
    mcpDefaults?: { [id: string]: { enabled: boolean } };
    /** This agent's custom MCP servers (0.5.6, the agent file), from
     *  config.agentCustomMcp. Only one a person switched on is written. */
    customMcp?: AgentCustomMcpServer[];
    /** The skill names turned off for this agent (0.5.6, config.agentSkillsOff
     *  through shared/agentSkills.ts skillOffNames). Claude Code only: written
     *  into this agent's own settings file as deny rules and overrides. */
    skillsOff?: string[];
    /** App-resources `skills/` source dir (W3). The bundled read-only skills are
     *  copied into the agent's `.claude/skills/` per spawn; undefined or missing
     *  is a no-op (tolerated until Kevin populates the resource dir). */
    skillsDir?: string;
    /** Extra directories the agent's sandbox may write (e.g. the shared
     *  MemPalace dir, which `mempalace` mutates). Absolute paths; ignored
     *  for providers without a sandbox. */
    extraWritableDirs?: string[];
    /** 0.5.5 perf, item 6: how this Claude agent's hooks reach the HookServer,
     *  decided by the caller (hookTransport.ts chooseHookTransport). Undefined
     *  means nobody decided, so the command hooks are written as before. */
    hookTransport?: HookTransport;
    /** Wider access (config.agentFullAccess, off by default, the owner's switch in
     *  Settings): Claude gets every drive as an extra folder and no OS sandbox,
     *  Antigravity gets them as --add-dir. Codex (argv) and OpenCode (its
     *  permission JSON) are done in core/spawnAgent.ts. Logged once per start. */
    fullAccess?: boolean;
    /** Codex computer use for this agent (config.agentComputerUse). */
    computerUse?: boolean;
    /** Claude in Chrome for this agent (config.agentChrome): `--chrome`. */
    chrome?: boolean;
  } = {}
): Promise<SpawnInjection> {
  const root = this.root();
  if (!root) return { args: [], env: {} };
  this.ensureHive();

  const dir = this.agentDir(meta.id);
  if (opts.semanticMemory) this.writeMempalaceShim(opts.mempalaceBin);
  if (opts.semanticMemory) this.writeMemoryGateShim(opts.mempalaceBin);
  mkdirSync(join(dir, 'inbox', '.done'), { recursive: true });
  mkdirSync(join(dir, 'outbox', '.sent'), { recursive: true });
  const wideDirs = opts.fullAccess ? fullAccessRoots() : [];
  if (opts.fullAccess) this.appendLog({ kind: 'agent-full-access', agentId: meta.id, name: meta.name, provider: meta.provider ?? 'claude', dirs: wideDirs });

  // Resolve role BEFORE writing identity.md. A restart passes the floor
  // roster's `description`, which can be a status caption ("on standby").
  // identity.md and registry.role are the durable job from the hire.
  const reg = this.registry();
  const prev = reg.agents[meta.id];
  if (meta.cwd) meta = { ...meta, cwd: expandTilde(meta.cwd) };
  const role = preferredAgentRole(meta.role, prev?.role, !!meta.isGod);
  meta = { ...meta, role };

  const identity = join(dir, 'identity.md');
  writeFileSync(identity, this.identityText(meta), 'utf8'); // refresh on each spawn

  // W3 — bundled read-only skills: refresh the agent's .claude/skills/ from the
  // app-resources skills/ dir on every spawn (same policy as identity.md), so an
  // agent always rides with the shipped safe skill set. Tolerant: a missing or
  // partial source dir is a no-op (Kevin populates the resource dir in lp-manifest).
  if (opts.skillsDir) this.copyBundledSkills(opts.skillsDir, join(dir, '.claude', 'skills'));
  // Every engine reaches every skill (skillsSync.ts): the ~/.agents/skills engines get the owner's
  // Claude skills linked there, and <hive>/SKILLS.md lists them all for the rest. Never throws.
  prepareEngineSkills(meta.provider, { root, log: (e) => this.appendLog(e) });

  const memory = join(dir, 'memory.md');
  if (!existsSync(memory)) {
    writeFileSync(memory, `# Memory — ${meta.name} (${meta.id})\n\n_Append durable facts, decisions, and context below._\n`, 'utf8');
  }
  // 0.5.6: the handoff file sits beside memory.md. Seeded only when missing;
  // the agent writes it and the handoff job trims it.
  const handoff = join(dir, HANDOFF_FILE);
  if (!existsSync(handoff)) writeFileSync(handoff, handoffSeed(meta.name), 'utf8');
  ensureMineIgnore(dir); // keep settings.json / cursor / messages out of mempalace's index
  const cursor = join(dir, 'cursor.json');
  if (!existsSync(cursor)) this.writeJson(cursor, { lastProcessed: null });

  // upsert registry — spread the PRIOR entry first so a respawn preserves
  // fields the spawn `meta` doesn't carry, above all `sessionId`. Without this,
  // ensureAgent (which runs before the resume lookup in the pty:spawn handler)
  // would wipe the recorded session id, so `lastSession()` returns undefined and
  // `--resume` is never attached — i.e. every restart starts a fresh thread.
  // Validate the working directory at the source so a bad value is visible on
  // the roster (cwdValid) rather than silently spawning into a nonexistent dir.
  // Store the EXPANDED cwd, never the raw `~/…` the user typed — the registry is
  // read by hooks, the roster and the worker watcher, none of which run a shell.
  const cwd = this.cwdValidity(meta.cwd);
  reg.agents[meta.id] = {
    ...prev,
    ...meta,
    // The secretary's flag is its identity: a restart whose meta carries it as undefined keeps it (secretary plan).
    isSecretary: meta.isSecretary ?? prev?.isSecretary,
    capabilities: meta.capabilities ?? prev?.capabilities ?? [],
    role,
    status: 'idle',
    cwdValid: cwd.valid,
    // A (re)spawn always means a live terminal: clear any prior archived or
    // stopped flag, and a restore hold. `quickExits` stays (agentLive.ts).
    archived: false,
    stopped: false,
    sleeping: false,
    restoreHold: undefined,
    lastSeen: Date.now()
  };
  // One manager only: a new god clears the flag on every other entry.
  if (meta.isGod) {
    for (const k of Object.keys(reg.agents)) {
      if (k !== meta.id && reg.agents[k].isGod) reg.agents[k] = { ...reg.agents[k], isGod: false };
    }
    reg.godId = meta.id;
  }
  this.atomicWriteJson(join(root, 'registry.json'), reg);
  // The brief below is built from meta: give it the merged secretary flag, so a restart whose meta omits it still
  // gets the secretary's persona, not a worker's.
  meta = { ...meta, isSecretary: reg.agents[meta.id].isSecretary };

  this.appendLog({ kind: 'spawn', agentId: meta.id, name: meta.name, isGod: !!meta.isGod });
  // Only logs on an invalid cwd (rare) — not a per-spawn line, so no log spam.
  if (!cwd.valid) {
    this.appendLog({ kind: 'cwd_invalid', agentId: meta.id, cwd: meta.cwd, issue: cwd.issue });
  }
  this.commit(`hive: register ${meta.id}`);

  const env: Record<string, string> = {
    AGENT_ID: meta.id,
    AGENT_NAME: meta.name,
    HIVE_ROOT: root,
    AGENT_DIR: dir
  };
  // The bundled-node launcher, so an agent can run the hive's .cjs helpers (KG
  // CLI, the secret helper) even when `node` is not on its PATH. Invoking the
  // Electron binary directly would open a second app window, so this must stay
  // the wrapper path and never process.execPath.
  //
  // Kept as an env var for agent CONVENIENCE and for anything that reads it
  // programmatically — but agent-facing TEXT no longer references it by name:
  // `$HIVE_NODE` is POSIX-only syntax and expands to nothing under cmd.exe /
  // PowerShell, so every such instruction was dead on a Windows floor. Commands
  // we write for an agent to run bake `nodeCommand()`'s absolute path instead.
  env.HIVE_NODE = this.nodeCommand();
  // Generic light/dark hint for TUIs that paint their own background. The app
  // defaults to light but every agent CLI assumed a dark terminal, so Crush and
  // OpenCode looked pasted into a light window. COLORFGBG is the classic
  // "fg;bg" convention (rxvt/konsole) that lipgloss/termenv fall back to when
  // an OSC 11 query gets no answer. Claude Code gets the same hint through its
  // per-session settings.json (hookSettings); Crush and OpenCode through their
  // per-agent config dirs below. A running TUI does not re-read this: new
  // agents pick up the current theme, running ones keep the one they started with.
  if (opts.theme) env.COLORFGBG = opts.theme === 'dark' ? '15;0' : '0;15';
  // 0.5.3, bug 18. Grok never reads COLORFGBG on a desktop: it starts in its
  // dark default, or follows the OPERATING SYSTEM when set to auto. It does
  // take GROK_THEME, so a Grok agent is told the app's theme that way, unless
  // the person already picked a theme of their own (@shared/grokTheme).
  if ((meta.provider ?? 'claude') === 'grok') {
    const grokTheme = grokThemeEnv(opts.theme, readGrokConfigToml(), process.env.GROK_THEME ?? process.env.LC_GROK_THEME);
    if (grokTheme) env.GROK_THEME = grokTheme;
    // Measured 24 Sep on Grok 1.0.41: GROK_THEME=grokday alone paints a white
    // background, but with COLORFGBG=0;15 beside it the same Grok paints black
    // again. Grok does not need the generic hint on a desktop, so it gets none.
    delete env.COLORFGBG;
  }

  const claudeProvider = isClaudeProvider(meta.provider ?? 'claude');

  // Non-hive-aware providers (for example Antigravity, Codex, Grok and Pi) don't
  // understand Claude Code's flags (no `--append-system-prompt`, no telemetry,
  // no `--settings`). Instead: (1) the hive identity+protocol rides in as the
  // session's INITIAL prompt — the closest thing to `--append-system-prompt`
  // these CLIs offer (after the first turn the session continues normally); and
  // (2) lifecycle hooks are wired via the preset's `hookBridge` below. Together
  // that makes a Gemini/Codex worker a full hive citizen — live status +
  // Stop→inbox-drain — without Claude installed at all.
  //
  // How the prompt rides in differs by CLI:
  //  - agy takes it under a flag (`agy -i "<prompt>"`) → push [flag, prompt].
  //  - codex/grok/pi take it POSITIONALLY (`codex|grok|pi "<prompt>"`) → push the
  //    bare prompt as a trailing arg (node-pty passes argv literally, so it
  //    arrives as one positional argument after codex's own flags).
  if (!isHiveAwareProvider(meta.provider)) {
    const preset = providerPreset(meta.provider ?? 'claude');
    const flag = preset.initialPromptFlag;
    const prompt = this.injectedPrompt(meta, dir, root, opts.semanticMemory ?? false, opts.knowledgeGraph ?? false, opts.kgCliPath);
    // agy, codex, and grok expose a Claude-style lifecycle-hook surface, so each
    // gets the SAME live status + Stop→inbox-drain Claude does — selected by the
    // preset's `hookBridge`. agy needs a translating shim (its hook stdin/stdout
    // shape differs from Claude's); codex reuses the Claude `cth-hook` shim
    // verbatim (its hook payload + response contract are already Claude-shaped)
    // and is isolated to a per-agent CODEX_HOME so the user's global Codex
    // configuration is never mutated. Both share the HIVE_SOCK wiring below.
    const preArgs: string[] = [];
    // The initial message is cleared with the transcript. These private files
    // are engine instructions, so they survive both app and manual clears.
    const identity = this.sessionIdentity(meta.id);
    if (identity) {
      writeFileSync(join(dir, HIVE_IDENTITY_FILE), identity, 'utf8');
      if (meta.provider === 'cursor') preArgs.push('--plugin-dir', writeCursorIdentity(dir, identity));
    }
    let degraded: string | undefined;
    let computerUseOn = false;
    // Wider access: Antigravity's workspace grows by every drive (agy --add-dir,
    // repeatable). Its tools already run without asking (--dangerously-skip-permissions).
    if (meta.provider === 'antigravity') for (const d of wideDirs) preArgs.push('--add-dir', d);
    // Dispatch on the structured bridge descriptor (the foundation's `bridgeOf`
    // derives {kind:'hooks'} from the legacy `hookBridge` for agy/codex, and
    // returns the explicit {kind:'proxy'} for qwen). Two ways a hookless CLI
    // becomes a hive citizen:
    //   - 'hooks' → install a config-file hook shim (agy translator / codex verbatim).
    //   - 'proxy' → spawn a loopback reverse-proxy sidecar that observes the CLI's
    //               LLM traffic and SYNTHESIZES the same HIVE_SOCK payloads.
    const desc = bridgeOf(meta.provider);
    const sock = this.sockPath();
    if (desc && sock) {
      env.HIVE_SOCK = sock;
      try {
        if (desc.kind === 'hooks') {
          if (desc.shim === 'agy') this.installAgyHooks();
          else if (desc.shim === 'codex') {
            // Auto mode keeps codex's OS sandbox (`-a never -s workspace-write`,
            // agentProvider.ts). workspace-write only covers cwd, so the agent
            // folder (inbox/.done, memory.md, outbox) and the shared hive root
            // (research deliverables, the board for god) must be extra writable
            // roots. They go into this agent's own config.toml as
            // `sandbox_workspace_write.writable_roots` (#625), NOT as --add-dir:
            // Codex exits at launch on "Ignoring --add-dir" when the sandbox is
            // read-only (auto mode off), and refuses --add-dir next to --remote.
            // The config key applies whenever the sandbox is workspace-write, from
            // a flag, a trusted project or the user's own sandbox_mode, and is
            // ignored otherwise, so no argv sniffing is needed.
            const codexRoots = this.sandboxWritableDirs(meta, dir, root, opts.extraWritableDirs ?? []);
            const codex = this.installCodexHooks(dir, meta.id, meta.cwd, codexRoots, opts.computerUse === true);
            if (codex.computerUse === 'on') computerUseOn = true;
            else if (codex.computerUse === 'unavailable') {
              const note = `${meta.name} has computer use switched on, but the Codex desktop app's computer-use setup was not found in your Codex config. Open the Codex app once (with computer use on), then restart ${meta.name}.`;
              degraded = degraded ? `${degraded} ${note}` : note;
              this.degraded({ agentId: meta.id, name: meta.name, reason: 'computer-use-unavailable', message: note });
            }
            env.CODEX_HOME = codex.home;
            // Codex refuses to run hooks from a config dir without persisted
            // "hook trust" (normally an interactive gate). Our hooks.json is
            // hive-authored inside an isolated CODEX_HOME, so we bypass that gate
            // for this automated spawn — the flag's documented use ("automation
            // that already vets hook sources"). Without it the hooks silently
            // never fire. Must precede the positional prompt.
            preArgs.push('--dangerously-bypass-hook-trust');
            // Only when the user's config.toml sets writable_roots itself (so
            // ours could not be written) does the old --add-dir path remain:
            // merging someone's own list is not ours to guess.
            if (!codex.rootsInConfig) for (const d of codexRoots) preArgs.push('--add-dir', d);
          }
          else if (desc.shim === 'pi') {
            // Pi (earendil-works) has a rich pi.on(event) lifecycle. We drop a
            // bundled extension into a PER-AGENT PI_CODING_AGENT_DIR (so the user's
            // global ~/.pi is never touched) that posts cth-hook-shaped payloads to
            // HIVE_SOCK on tool_call/agent_end and auto-approves tools when the floor
            // is in auto mode. HIVE_AUTO_APPROVE (set in spawnAgentCore from
            // config.autoMode) gates the auto-allow — Pam guardrail #5.
            // LIVE-UNVERIFIED: the exact extension API surface needs BYOK keys to
            // prove; the renderer idle inbox-wake nudge is the guaranteed drain.
            env.PI_CODING_AGENT_DIR = this.installPiHooks(dir);
          }
          else if (desc.shim === 'opencode') {
            // OpenCode (anomalyco/opencode) has no Claude-shaped Stop hook, but its
            // plugin API exposes a real session.idle event (god Decision 1). We drop
            // a bundled plugin into a PER-AGENT OPENCODE config dir that posts
            // HIVE_SOCK payloads on tool.execute.before/after + session.idle — the
            // same Stop→drain semantics, provider-agnostic, no traffic interception.
            // LIVE-UNVERIFIED (plugin auto-load + session.idle firing); the renderer
            // idle inbox-wake nudge is the guaranteed drain fallback.
            env.OPENCODE_CONFIG_DIR = this.installOpenCodePlugin(dir, opts.theme);
          }
          else if (desc.shim === 'gemini') {
            // Point only this worker at a per-agent system settings file so
            // the bridge is trusted and ~/.gemini/settings.json stays untouched.
            env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = this.installGeminiHooks(dir);
          }
          else if (desc.shim === 'grok') {
            this.installGrokHooks();
          }
        } else if (desc.kind === 'proxy') {
          // Stable per-spawn session id, stamped on every synthesized payload so
          // recordSession (registry resume key) and the cost ledger persist.
          const spawnTs = String(Date.now());
          const sessionId = `proxy-${meta.id}-${createHash('sha1').update(root + meta.id + spawnTs).digest('hex').slice(0, 12)}`;
          env.HIVE_PROXY_SESSION = sessionId;
          // The CLI normally reads its upstream base URL from `baseUrlEnv`; capture
          // the user's configured value as the sidecar's UPSTREAM, then point the
          // CLI at the loopback proxy instead. Fall back to the cloud default if
          // the user hasn't set one.
          const upstream = process.env[desc.baseUrlEnv]
            || (desc.api === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1');
          // A loopback bind on port 0 fails only transiently (a busy moment, a
          // slow sidecar start past the 4s ceiling), so try a few times before
          // giving up: without this ONE bad moment at spawn cost the agent its
          // hive events for the whole session.
          const port = await this.startProxyBridgeWithRetry(meta.id, { sock, sessionId, api: desc.api, upstream });
          // Only redirect the CLI through the proxy if the sidecar actually bound a
          // port. On failure leave routing untouched → the CLI talks to its real
          // upstream directly (degraded: no synthesized hive events, but it still
          // runs). Deliberate degradation is fine; SILENT degradation is not, so
          // the failure goes to log.jsonl, the renderer and the spawn result.
          if (port > 0) {
            const loopback = `http://127.0.0.1:${port}`;
            if (meta.provider === 'crush') {
              // Crush has NO base-URL env override, so the generic env-rewrite is a
              // no-op for it. Route it instead via a per-agent CRUSH_GLOBAL_CONFIG
              // whose chosen provider's base_url points at the loopback proxy
              // (installCrushConfig — sibling of installCodexHooks). `upstream`
              // (captured above from the inert sentinel env or cloud default) is the
              // proxy's real target. Per-agent CRUSH_GLOBAL_DATA isolates session
              // state from the user's global ~/.config/crush.
              const crush = this.installCrushConfig(dir, loopback, desc.api, opts.theme);
              env.CRUSH_GLOBAL_CONFIG = dir;
              env.CRUSH_GLOBAL_DATA = crush.data;
            } else {
              env[desc.baseUrlEnv] = loopback;
            }
          }
          else {
            degraded = `${meta.name} is running without hive events: its proxy bridge did not bind after ${PROXY_BIND_ATTEMPTS} attempts. Live status, cost and inbox wake will not work for this session. Respawn the agent to try again.`;
            console.error(`[hive] proxy bridge for ${meta.id} did not bind — spawning without hive events`);
            this.appendLog({ kind: 'proxy-degraded', agentId: meta.id, name: meta.name, provider: meta.provider, attempts: PROXY_BIND_ATTEMPTS });
            this.degraded({ agentId: meta.id, name: meta.name, reason: 'proxy-bind', message: degraded });
          }
        }
      } catch (e) { console.error(`[hive] install ${desc.kind} bridge failed:`, e); }
    }
    // Inject the protocol text whichever way the CLI accepts it.
    // type-into-tui (Crush): the bare TUI reads a positional as a Cobra subcommand
    // → `Unknown command`. So DROP the positional and hand the protocol back as
    // seedPrompt; the renderer types it into the TUI after boot (ondev-b).
    // Plan F T2: a hook line that cannot run on this machine is told once, on
    // the first spawn of that provider after it was found.
    const hookNotice = meta.provider ? this.takeHookLineNotice(meta.provider) : undefined;
    if (hookNotice) {
      degraded = degraded ? `${degraded} ${hookNotice}` : hookNotice;
      this.degraded({ agentId: meta.id, name: meta.name, reason: 'hook-command', message: hookNotice });
    }
    const deg = degraded ? { degraded } : {};
    // One line for an agent with computer use (Codex only): what it is for.
    const seed = computerUseOn ? `${prompt}\n\n${COMPUTER_USE_PROMPT_LINE}` : prompt;
    if (preset.seedDelivery === 'type-into-tui') return { args: [...preArgs], env, seedPrompt: seed, ...deg };
    // If a provider somehow exposes neither a flag nor a positional prompt, spawn bare.
    if (flag) return { args: [...preArgs, flag, seed], env, ...deg };
    if (preset.positionalInitialPrompt) return { args: [...preArgs, seed], env, ...deg };
    return { args: preArgs, env, ...deg };
  }

  // Stage 7A — first-party Claude Code telemetry → the embedded loopback OTLP
  // collector (telemetry.ts). Pure env, no --settings change. Only injected
  // for Claude Code once the collector is up (otelEndpoint set), so telemetry-
  // off installs and non-Claude providers spawn exactly as before.
  if (claudeProvider && this._otelEndpoint) {
    env.CLAUDE_CODE_ENABLE_TELEMETRY = '1';
    env.OTEL_METRICS_EXPORTER = 'otlp';
    env.OTEL_LOGS_EXPORTER = 'otlp';
    env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    env.OTEL_EXPORTER_OTLP_ENDPOINT = this._otelEndpoint;
    // Per-signal settings override the shared endpoint, including inherited ones.
    env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT = `${this._otelEndpoint}/v1/metrics`;
    env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT = `${this._otelEndpoint}/v1/logs`;
    env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL = 'http/json';
    env.OTEL_EXPORTER_OTLP_LOGS_PROTOCOL = 'http/json';
    env.OTEL_TRACES_EXPORTER = 'none';
    env.OTEL_METRIC_EXPORT_INTERVAL = '5000'; // 5s — near-live without spamming
    env.OTEL_LOGS_EXPORT_INTERVAL = '2000';
    env.OTEL_RESOURCE_ATTRIBUTES = `agent.id=${meta.id},agent.name=${meta.name}`;
  }
  const args: string[] = [];
  if (!claudeProvider) return { args, env };

  // 9 Dec 2026: the brief goes in a file, not on argv. God's grew past Windows' 32,767-character
  // command line (CreateProcess error 206) and he could not start at all. Claude Code 2.1.337 reads
  // `--append-system-prompt-file`; the same bytes each spawn, so the prompt cache still holds.
  // If the file cannot be written, fall back to the inline flag.
  const brief = this.injectedPrompt(meta, dir, root, opts.semanticMemory ?? false, opts.knowledgeGraph ?? false, opts.kgCliPath);
  try {
    const briefPath = join(dir, 'system-prompt.md');
    let same = false;
    try { same = readFileSync(briefPath, 'utf8') === brief; } catch { /* not there yet */ }
    if (!same) writeFileSync(briefPath, brief, 'utf8');
    args.push('--append-system-prompt-file', briefPath);
  } catch {
    args.push('--append-system-prompt', brief);
  }
  // Owner, 2026-12-09 (faster turns): god's fast "dispatcher" subagent (shared/godHelper.ts, rule 20 of
  // its brief). Read from the same setting as the rule, at this spawn, so the two never disagree.
  if (meta.isGod) {
    let helper: ReturnType<typeof godHelperFor> = null;
    try { helper = godHelperFor(meta.provider, readConfig().godHelperModel); } catch { helper = godHelperFor(meta.provider, undefined); }
    if (helper) args.push('--agents', godHelperAgentsJson(helper, root));
  }
  // Claude in Chrome for this agent (config.agentChrome; Claude Code 2.1.337 `--chrome`).
  if (opts.chrome && !args.some((a) => a === '--chrome' || a === '--no-chrome')) args.push('--chrome');

  // Phase 1 — autonomy: attach lifecycle hooks via --settings (no edits to the
  // user's repo) so the agent reports activity and drains its inbox on Stop.
  const sock = this.sockPath();
  const shim = this.shimPath();
  if (sock && shim) {
    env.HIVE_SOCK = sock;
    // Claude Code routes an http hook through HTTP_PROXY / HTTPS_PROXY like any
    // other request, token header included. Loopback always bypasses the proxy;
    // the user's own NO_PROXY entries are kept.
    const noProxy = withLoopbackNoProxy(process.env.NO_PROXY ?? process.env.no_proxy);
    env.NO_PROXY = noProxy;
    env.no_proxy = noProxy;
    const transport = opts.hookTransport;
    const httpHook = transport?.path === 'http' ? httpHookEntry(transport.port, meta.id) : undefined;
    if (transport?.path === 'http') env[HOOK_TOKEN_ENV] = transport.token;
    // One line per spawn that fell back, so a slow floor can be explained later.
    if (transport?.path === 'command') {
      this.appendLog({ kind: 'hook-transport', agentId: meta.id, path: 'command', reason: transport.reason });
    }
    const settingsPath = join(dir, 'settings.json');
    const settings = this.hookSettings(shim, meta.cwd, opts.mcpDefaults, opts.theme, this.sandboxWritableDirs(meta, dir, root, opts.extraWritableDirs ?? []), opts.outputStyle, httpHook, opts.customMcp, opts.skillsOff, wideDirs);
    this.writeJson(settingsPath, settings);
    args.push('--settings', settingsPath);
    // Claude Code starts no MCP server named in a --settings file (F10, read from a running session's own list);
    // the same file given to --mcp-config does. With `=`: the spaced form also takes the words after it as files.
    if ((settings as { mcpServers?: unknown }).mcpServers) args.push(`--mcp-config=${settingsPath}`);
  }
  return { args, env };
}
