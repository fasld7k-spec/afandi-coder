/**
 * FULL BUILD PER AGENT: the files each agent wrote during its build (owner, 10 Dec 2026, item 3). In a working folder
 * another live agent shares, git status counts their edits too, so the Stop handler's progress signature uses these
 * files instead (agentBuildStore.ts filesTreeSig, through AgentBuildDeps.touchedFiles).
 *
 * Fed from the PostToolUse hook next to checkpoints.noteTool (index.ts, setCheckpointObserver), with the same
 * `toolFiles` reading of a tool call (read-only tools left out). Kept only while the agent's switch is on, at most
 * AGENT_BUILD_FILES_MAX paths per build; a switch that is off, or a new build (another `since`: a fresh start or a
 * Resume), starts empty. In memory only. Never throws. test/agent-build-wiring.test.cjs.
 */
import { realpathSync } from 'node:fs';
import { toolFiles } from './checkpoints';
import { readAgentBuilds } from './agentBuildStore';

export const AGENT_BUILD_FILES_MAX = 500;

/** Tools that only read: `toolFiles` takes a path from any tool call, and a file the agent only read would make another
 *  agent's edit of it look like this agent's progress. Lower case, every engine's names. */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'read', 'notebookread', 'glob', 'grep', 'ls', 'webfetch', 'websearch',
  'read_file', 'read_many_files', 'list_directory', 'search_file_content', 'glob_search', 'grep_search',
  'view_file', 'list_dir', 'find_by_name', 'codebase_search', 'view',
]);
/** Endings of a read-only tool's name, any engine or MCP server (`mcp__fs__read_file`, `NotebookRead`, `web_search`). */
const READ_ONLY_ENDINGS = ['read_file', 'read', 'grep', 'glob', 'list_files', 'search'];

export function readOnlyTool(tool: unknown): boolean {
  if (typeof tool !== 'string') return false;
  const t = tool.toLowerCase();
  return READ_ONLY_TOOLS.has(t) || READ_ONLY_ENDINGS.some((e) => t.endsWith(e));
}

export interface AgentBuildFilesDeps {
  /** The hive root (agent-builds.json lives there). */
  root(): string | null;
  /** The agent's working folder. */
  cwdOf(agentId: string): string | null | undefined;
}

export class AgentBuildFiles {
  private byAgent = new Map<string, { since: string; files: Set<string> }>();

  constructor(private deps: AgentBuildFilesDeps) {}

  /** The `since` of the agent's running build (on, paused or not), else null. */
  private buildSince(agentId: string): string | null {
    const root = this.deps.root();
    if (!root) return null;
    const s = readAgentBuilds(root)[agentId];
    return s?.on ? s.since : null;
  }

  /** A tool call ran (PostToolUse): remember the files it says it wrote, while the agent's switch is on. */
  note(agentId: string, tool: unknown, input: unknown): void {
    try {
      if (readOnlyTool(tool)) return;
      const cwd = this.deps.cwdOf(agentId);
      if (!cwd) return;
      let files = toolFiles(tool, input, cwd);
      if (!files.length) {
        let real = cwd;
        try { real = realpathSync(cwd); } catch { /* as given */ }
        if (real !== cwd) files = toolFiles(tool, input, real);
      }
      // Only a write reads the switch (one small file), so a read or a shell call costs nothing here.
      if (!files.length) return;
      const since = this.buildSince(agentId);
      if (!since) { this.byAgent.delete(agentId); return; }
      let e = this.byAgent.get(agentId);
      if (!e || e.since !== since) { e = { since, files: new Set() }; this.byAgent.set(agentId, e); }
      for (const f of files) if (e.files.size < AGENT_BUILD_FILES_MAX) e.files.add(f);
    } catch { /* best effort: the signature falls back to what it had */ }
  }

  /** The files the agent wrote during the build it runs now; empty when its switch is off or the build is new. */
  files(agentId: string): string[] {
    try {
      const e = this.byAgent.get(agentId);
      if (!e) return [];
      if (this.buildSince(agentId) !== e.since) { this.byAgent.delete(agentId); return []; }
      return [...e.files];
    } catch { return []; }
  }
}
