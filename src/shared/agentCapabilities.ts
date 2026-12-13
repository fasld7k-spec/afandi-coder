/**
 * The wire types of the workspace's Skills & MCP tab (`hive:agentCapabilities`,
 * design/plan-2026-12-09.md Phase 6): what one agent has in its project, and
 * what it actually used, read from its own transcript.
 *
 * NAMES ONLY. A server is its name, where it came from, and the program it
 * starts (never its arguments, which can carry a key) or, for a remote one,
 * the host (never the path or query). No env value, header or token ever
 * travels in these types; main/agentCapabilities.ts builds every row field by
 * field rather than spreading a config object.
 */
import type { McpTier } from './mcpCatalog';

/** Where a server is configured.
 *  - `app`: the app's own catalog, written into the agent's settings file.
 *  - `app-custom`: a server from an agent file, same settings file.
 *  - `user`: ~/.claude.json, user scope (every project).
 *  - `local`: ~/.claude.json, this project only (projects[cwd]).
 *  - `project`: <cwd>/.mcp.json, shared with the repository.
 *  - `codex-user`: the Codex home's config.toml [mcp_servers].
 *  - `codex-project`: <cwd>/.codex/config.toml [mcp_servers]. */
export type CapMcpSource = 'app' | 'app-custom' | 'user' | 'local' | 'project' | 'codex-user' | 'codex-project';

export const CAP_MCP_SOURCES: readonly CapMcpSource[] = ['app', 'app-custom', 'local', 'project', 'user', 'codex-project', 'codex-user'];

export type CapTransport = 'stdio' | 'http' | 'sse' | 'unknown';

export interface CapMcpServer {
  /** The name the agent sees the server under (`munder-git`, `auggie`). */
  name: string;
  source: CapMcpSource;
  transport: CapTransport;
  /** stdio: the program only, no arguments. */
  command?: string;
  /** http/sse: the host only. */
  host?: string;
  /** App catalog servers: the id the per-agent switch uses. */
  catalogId?: string;
  label?: string;
  tier?: McpTier;
  /** Whether the agent gets it at its next start (app servers: the config;
   *  others: false only when the file says the server is disabled). */
  enabled: boolean;
  /** App catalog servers: the agent has its own row (not following the floor). */
  ownRow?: boolean;
  /** App servers: present in the settings file the agent was started with. */
  active?: boolean;
  /** `project` servers: Claude Code's approval for this folder. */
  approval?: 'approved' | 'denied' | 'unset';
  uses: number;
  lastUsed: number | null;
}

export interface CapSkill {
  /** The name the skill answers to (its SKILL.md name, else the folder). */
  name: string;
  /** The folder name, which is what a per-agent switch stores. */
  folder: string;
  scope: 'user' | 'project' | 'bundled';
  description: string;
  /** Turned off for this agent (config.agentSkillsOff). */
  off: boolean;
  uses: number;
  lastUsed: number | null;
}

export interface CapUsage {
  kind: 'skill' | 'mcp';
  name: string;
  uses: number;
  lastUsed: number | null;
  /** MCP: the distinct tools called on that server, at most a few. */
  tools?: string[];
}

export type CapUsageState =
  | { scanned: true; provider: string; complete: boolean; fromStart: boolean }
  | { scanned: false; reason: 'no-transcript' | 'unsupported-provider' | 'unreadable' | 'no-agent' };

export type AgentCapabilities =
  | {
      ok: true;
      provider: string;
      /** The folder name of the agent's project (not the full path). */
      folder: string;
      /** Per-agent switches exist for this engine (Claude Code only). */
      mcpToggle: boolean;
      skillsToggle: boolean;
      mcp: CapMcpServer[];
      skills: CapSkill[];
      used: CapUsage[];
      usage: CapUsageState;
    }
  | { ok: false; reason: 'no-agent' | 'no-hive' };

/** How a server name looks inside a tool name: Claude Code keeps letters,
 *  digits, `_` and `-` and turns anything else into `_`. Compared lower case. */
export function mcpNameKey(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_').toLowerCase();
}
