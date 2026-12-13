/**
 * Claude Code hook settings, default MCP servers, bundled skills and the sandbox's writable folders.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { existsSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeClaudeOutputStyle } from '../../shared/outputStyle';
import { MCP_CATALOG } from '../../shared/mcpCatalog';
import { cleanCustomMcp, customMcpKey, customMcpSpec, type AgentCustomMcpServer } from '../../shared/agentMcp';
import { skillsOffSettings } from '../../shared/agentSkills';
import { PROMPT_HOOK_TIMEOUT_S, httpHookHost } from '../hookTransport';
import type { McpDefaultsMap, AgentMeta } from './types';
import { gitWorkTreeWritableDirs, userDataDeny } from './sandbox';
import type { HiveManager } from '../hive';

/** Claude Code settings that route every relevant hook through the shim, plus
 *  (W3) the default MCP bundle merged into this PER-SESSION settings file. cwd
 *  scopes the filesystem/git servers; cfg (the consent map) gates which servers
 *  are written. Claude-only — this is invoked solely on the Claude spawn path. */
/**
 * Directories a sandboxed agent may write: its assigned project cwd first
 * (#449: once `sandbox.filesystem.allowWrite` is present it is the whole
 * answer, so leaving cwd out made git, builds and rm inside the project fail
 * with EPERM), then its own agent folder (hive housekeeping) and the hive root
 * (research deliverables; the board and tasks.json for god; outbox delivery is
 * done by main, not the agent). This is what lets auto mode keep the OS
 * sandbox on: the old full-bypass posture existed only because these paths
 * sit outside the project cwd.
 */
export function sandboxWritableDirs(this: HiveManager, meta: AgentMeta, dir: string, root: string, extra?: string[]): string[] {
  // A git work tree keeps its index, HEAD and FETCH_HEAD under <store>/.git/worktrees/<name>, and the
  // objects and refs under <store>/.git, outside its own folder: without them a sandboxed agent can
  // neither fetch nor commit. Only those, never hooks/ or config.
  const out = [meta.cwd, ...gitWorkTreeWritableDirs(meta.cwd), dir, root, ...(extra ?? [])].filter((d): d is string => typeof d === 'string' && d.length > 0);
  return Array.from(new Set(out));
}

export function hookSettings(this: HiveManager, shim: string, cwd: string, cfg: McpDefaultsMap, theme?: 'light' | 'dark', writableDirs: string[] = [], outputStyle?: string, httpHook?: Record<string, unknown>, customMcp?: AgentCustomMcpServer[], skillsOff?: string[], fullAccessDirs: string[] = []): unknown {
  // Bundled node, NOT bare `node` — see nodeLauncherPath(). Claude runs each of
  // these through `sh -c` with a stripped PATH, where `node` is often absent.
  //
  // Claude Code on Windows runs command hooks through Git Bash, not cmd.exe, so
  // neither Windows shape the other providers use works here: the unquoted
  // short path loses every backslash to bash, and the quoted hive-node.cmd
  // form makes bash hop through cmd.exe, whose /c "A" "B" quote stripping
  // splits at the space in "Munder Difflin". A bash hosted hook gets a bash
  // shaped command (nodeRunSh): the POSIX launcher, forward slashes, double
  // quotes. Since 0.5.5 (#175) most events go over HTTP, but SessionStart and
  // statusLine still run this command.
  const cmd = process.platform === 'win32' ? this.nodeRunSh(shim) : this.nodeRun(shim);
  // 0.5.5 perf, item 6: with an http entry every event that allows one POSTs to
  // the HookServer with no process start. `commandOnly` is for the events Claude
  // Code runs only as commands (SessionStart; statusLine is built below).
  const entry = (matcher?: string, commandOnly = false) => ({
    ...(matcher ? { matcher } : {}),
    hooks: [httpHook && !commandOnly ? httpHook : { type: 'command', command: cmd }]
  });
  const mcpServers = this.buildDefaultMcpServers(cwd, cfg, customMcp);
  const hookHost = httpHookHost(httpHook);
  // 0.5.6: skills a person turned off for THIS agent (shared/agentSkills.ts).
  // Deny rules hold in every permission mode and add to the person's own
  // rules; the overrides keep the skill out of the agent's list. Nothing at
  // all is written when no skill is off.
  const off = skillsOffSettings(skillsOff ?? []);
  // The app's data folder: config.json with the add switch, the secrets and the person's add log,
  // out of reach of the agent's own Write and Edit tools in every mode, bypass included, as the sandbox keeps
  // it out of reach of its shell (Creed's reads of 23841c0a and 97943d00).
  const deny = [...off.deny, ...userDataDeny([cwd, ...writableDirs])];
  // Wider access (config.agentFullAccess): every drive joins the folders the Edit and Write tools may
  // use, and the OS sandbox block below is left out, so Bash reaches the whole disk and the network.
  // The deny rules above still hold. Never written over the person's own sandbox setting: only ours goes.
  const wide = fullAccessDirs.length > 0;
  const allDirs = wide ? Array.from(new Set([...writableDirs, ...fullAccessDirs])) : writableDirs;
  const permissions = {
    ...(allDirs.length ? { additionalDirectories: allDirs } : {}),
    ...(deny.length ? { deny } : {})
  };
  return {
    // Match the TUI's truecolor palette to the harness terminal theme —
    // PER SESSION, so the user's global Claude theme (their own terminals
    // outside the app) is never touched.
    //
    // 'auto', not the literal light/dark. Pinning the value matched the theme at
    // SPAWN and then ignored every change: Claude Code supports DEC 2031 theme
    // notifications, but a pinned theme has nothing to reconsider, so flipping
    // the app left a running agent painting its message blocks in the old
    // palette (black highlight on a cream terminal). 'auto' is the value that
    // listens. The terminal reports the current theme the moment the CLI enables
    // 2031, so startup still matches without pinning anything.
    ...(theme ? { theme: 'auto' } : {}),
    // 0.5.3 feature 19: Claude Code's own output style, Concise unless the user
    // chose another (shared/outputStyle.ts). Per session settings only, so a
    // person's own `claude` outside the app keeps whatever style they set.
    outputStyle: normalizeClaudeOutputStyle(outputStyle),
    // W3 — default skills/MCP bundle. Written into the PER-SESSION settings file
    // only (never ~/.claude), so the user's own MCP servers are never clobbered;
    // Claude merges this additively. Omitted entirely when empty so a settings
    // file with no enabled servers is unchanged from before.
    ...(Object.keys(mcpServers).length ? { mcpServers } : {}),
    // The status line gets the session status JSON after every response —
    // including context_window.{total_input_tokens,context_window_size},
    // the only clean programmatic source for the session's REAL context
    // window. The shim prints a compact in-terminal gauge and forwards the
    // payload to the harness (agent-card context gauge, exact limit).
    statusLine: { type: 'command', command: `${cmd} --status`, padding: 0 },
    // Native OS sandbox for Bash subprocesses (macOS Seatbelt / Linux bubblewrap).
    // Auto mode spawns with `--permission-mode bypassPermissions`, which only
    // silences PROMPTS; the sandbox is a separate, opt-in layer that was never
    // switched on. Verified live (claude 2.1.239): with this block, bypass mode
    // still writes cwd and the listed dirs but `touch $HOME/x` fails with
    // "Operation not permitted". Two layers are needed: `sandbox.filesystem`
    // governs Bash children, `permissions.additionalDirectories` governs the
    // Edit/Write tools; with only one the agent deadlocks on its own inbox.
    // failIfUnavailable stays false: a platform without a sandbox (Windows)
    // runs as before rather than refusing to spawn.
    // `network.allowedDomains` (0.5.6, #674): in Claude Code's own `auto`
    // permission mode the sandbox proxy also carries the http hooks, and it
    // answers 403 for a host that is not listed, so every hook failed. Only
    // the hook listener's host and port are listed, and only on the http path.
    // `allowLocalBinding` (F11, F26): on this computer a shell reaches the app's own ports directly, the
    // broker, the gateway and md-limits. Listing a port does not do it, tried on 2.1.316:
    // curl and node skip the proxy for 127.0.0.1 and the sandbox refuses them.
    ...(writableDirs.length && !wide
      ? {
          sandbox: {
            enabled: true,
            filesystem: { allowWrite: writableDirs },
            network: { allowLocalBinding: true, ...(hookHost ? { allowedDomains: [hookHost] } : {}) }
          }
        }
      : {}),
    ...(Object.keys(permissions).length ? { permissions } : {}),
    ...(off.deny.length ? { skillOverrides: off.skillOverrides } : {}),
    hooks: {
      Stop: [entry()],
      SubagentStop: [entry()],
      PreToolUse: [entry('*')],
      PostToolUse: [entry('*')],
      UserPromptSubmit: [httpHook ? { hooks: [{ ...httpHook, timeout: PROMPT_HOOK_TIMEOUT_S }] } : entry()],
      Notification: [entry()],
      SessionStart: [entry(undefined, true)],
      // #5C: surface mid-`/compact` so an agent boxing up its context reads as
      // 'compacting' on the floor instead of looking frozen.
      PreCompact: [entry()],
      PostCompact: [entry()]
    }
  };
}

/**
 * W3 — build the per-agent `mcpServers` map from the default catalog. Includes a
 * server only when it's enabled (catalog ∩ consent), scopes filesystem/git to the
 * agent cwd (never whole-disk), and namespaces every id `munder-<id>` so a server
 * of the same name in the user's own ~/.claude is never clobbered. A write/secret
 * server is included ONLY on an explicit `enabled:true` consent — never via a
 * default — so a malformed/partial config can't silently arm a keyed server.
 */
export function buildDefaultMcpServers(this: HiveManager,
  cwd: string,
  cfg: McpDefaultsMap,
  custom?: AgentCustomMcpServer[]
): Record<string, { command: string; args: string[]; env?: Record<string, string> }> {
  const out: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {};
  for (const e of MCP_CATALOG) {
    const consented = cfg?.[e.id]?.enabled;
    const enabled = consented ?? e.defaultEnabled;
    if (!enabled) continue;
    // Defense-in-depth: a write/secret server requires an EXPLICIT opt-in; it can
    // never ride in on a default (the catalog already ships these OFF, but this
    // guards a hand-edited/partial mcpDefaults map too).
    if (e.tier !== 'safe-readonly' && consented !== true) continue;
    // Replace the `<cwd>` placeholder (filesystem/git) with the agent cwd at merge
    // time so these stay strictly workspace-scoped.
    const args = e.spec.args.map((a) => (a === '<cwd>' ? cwd : a));
    // No `env`. The catalog's env block is the NAMES of the secrets a
    // server reads, each with an empty value; written here it would hand
    // the server an empty key over the one the agent's own environment
    // holds. The server reads the agent's environment, as a custom one does.
    out[`munder-${e.id}`] = { command: e.spec.command, args };
  }
  // 0.5.6, the agent file: this agent's own servers from outside the catalog.
  // Each came in a file and runs a command here, so the bar is the one a
  // write or secret server has: the literal `enabled: true`, never a default.
  // Checked again on the way in (a hand edited config), and written under a
  // key no catalog server can have. No `env`: the server reads the agent's.
  for (const raw of custom ?? []) {
    const server = cleanCustomMcp(raw);
    if (!server || server.enabled !== true) continue;
    out[customMcpKey(server.name)] = customMcpSpec(server, cwd);
  }
  return out;
}

/**
 * W3 — refresh an agent's bundled skills from the app-resources `skills/` dir.
 * Mirrors `identity.md`: overwritten every spawn so the shipped safe set tracks
 * the app. Best-effort and fully tolerant — a missing/empty source dir is a no-op
 * (Kevin populates the resource dir in lp-manifest), and any IO error is swallowed
 * so skill provisioning can never block a spawn.
 */
export function copyBundledSkills(this: HiveManager, srcDir: string, destDir: string): void {
  try {
    if (!existsSync(srcDir)) return;
    const copyTree = (from: string, to: string): void => {
      const entries = readdirSync(from, { withFileTypes: true });
      if (!entries.length) return;
      mkdirSync(to, { recursive: true });
      for (const ent of entries) {
        const s = join(from, ent.name);
        const d = join(to, ent.name);
        if (ent.isDirectory()) copyTree(s, d);
        else if (ent.isFile()) copyFileSync(s, d);
      }
    };
    copyTree(srcDir, destDir);
  } catch (e) { console.error('[hive] copyBundledSkills failed:', e); }
}
