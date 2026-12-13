/**
 * The office gateway's registration (design 2026-12-11-office-gateway-design.md): the `afandi` MCP server's
 * script on disk, and its user-scope entry in the owner's Claude Code config (`~/.claude.json`), so every
 * Claude Code session on this computer loads it.
 *
 * The entry runs the app's own executable as node (ELECTRON_RUN_AS_NODE=1) on the script, and holds paths
 * only, never the token. It is added or replaced with the `claude` CLI (`claude mcp add --scope user`), never
 * by writing `~/.claude.json` here: Claude Code owns that file. `~/.claude.json` is only read, to skip the CLI
 * when the entry already matches. The command line is built for cmd.exe (claude is an npm .cmd on Windows):
 * a path with a quote or a cmd metacharacter is refused rather than escaped. No electron import.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export const MCP_NAME = 'afandi';
const VERSION_TOKEN = '__AFANDI_VERSION__';

export interface McpEntry { type: 'stdio'; command: string; args: string[]; env: { ELECTRON_RUN_AS_NODE: '1' } }

/** Write the script with the version baked in; true when the file was written (its content changed). */
export function writeMcpScript(file: string, script: string, version: string): boolean {
  const body = script.split(VERSION_TOKEN).join(version);
  try { if (readFileSync(file, 'utf8') === body) return false; } catch { /* not there yet */ }
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  let made = false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const fd = openSync(tmp, 'wx', 0o600);
    made = true;
    try { writeSync(fd, body); } finally { closeSync(fd); }
    renameSync(tmp, file);
    return true;
  } catch {
    if (made) { try { rmSync(tmp, { force: true }); } catch { /* noop */ } }
    return false;
  }
}

export function mcpEntryFor(execPath: string, scriptPath: string): McpEntry {
  return { type: 'stdio', command: execPath, args: [scriptPath], env: { ELECTRON_RUN_AS_NODE: '1' } };
}

/** The `afandi` entry of a parsed `~/.claude.json`, if any. */
export function entryOf(claudeJson: unknown): unknown {
  const servers = (claudeJson as { mcpServers?: unknown } | null | undefined)?.mcpServers;
  return servers && typeof servers === 'object' ? (servers as Record<string, unknown>)[MCP_NAME] : undefined;
}

export function sameEntry(a: unknown, b: McpEntry): boolean {
  if (!a || typeof a !== 'object') return false;
  const e = a as { type?: unknown; command?: unknown; args?: unknown; env?: unknown };
  if ((e.type ?? 'stdio') !== 'stdio' || e.command !== b.command) return false;
  if (!Array.isArray(e.args) || e.args.length !== b.args.length || e.args.some((x, i) => x !== b.args[i])) return false;
  const env = (e.env && typeof e.env === 'object' ? e.env : {}) as Record<string, unknown>;
  const keys = Object.keys(env);
  return keys.length === 1 && env.ELECTRON_RUN_AS_NODE === '1';
}

/** A path that can sit inside double quotes on a cmd.exe line as is. */
export function safeForCmd(p: string): boolean {
  return /^[^"%^&|<>\r\n]+$/.test(p);
}

export function addCommandLine(claudeCmd: string, e: McpEntry): string | null {
  if (![claudeCmd, e.command, ...e.args].every(safeForCmd)) return null;
  return `"${claudeCmd}" mcp add --scope user ${MCP_NAME} -e ELECTRON_RUN_AS_NODE=1 -- ${[e.command, ...e.args].map((x) => `"${x}"`).join(' ')}`;
}

export function removeCommandLine(claudeCmd: string): string {
  return `"${claudeCmd}" mcp remove --scope user ${MCP_NAME}`;
}

/** The names to look up for the `claude` CLI. On Windows the npm install also leaves an extensionless shell
 *  shim named `claude`, which cmd.exe cannot run: only the .exe (native installer) or the .cmd (npm). */
export function claudeCandidates(platform: string): string[] {
  return platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
}

export function pickClaude(found: Map<string, string | null>, platform: string): string | null {
  for (const name of claudeCandidates(platform)) { const p = found.get(name); if (p) return p; }
  return null;
}

export interface RegisterDeps {
  readClaudeJson(): unknown;
  claudePath(): Promise<string | null>;
  run(commandLine: string): Promise<{ code: number }>;
  log(e: Record<string, unknown>): void;
}

export type RegisterResult = 'unchanged' | 'added' | 'removed' | 'no-claude' | 'unsafe-path' | 'failed';

/** Make the user-scope entry match the switch: `on` and missing or different → (remove and) add; off and
 *  present → remove. One log line per call that does anything or cannot. */
export async function ensureRegistered(deps: RegisterDeps, entry: McpEntry, on: boolean): Promise<RegisterResult> {
  const done = (result: RegisterResult): RegisterResult => {
    try { deps.log({ kind: 'gateway-register', result }); } catch { /* a log never stops it */ }
    return result;
  };
  let current: unknown;
  try { current = entryOf(deps.readClaudeJson()); } catch { current = undefined; }
  if (on && sameEntry(current, entry)) return 'unchanged';
  if (!on && current === undefined) return 'unchanged';
  const claude = await deps.claudePath();
  if (!claude) return done('no-claude');
  if (!on) {
    const r = await deps.run(removeCommandLine(claude));
    return done(r.code === 0 ? 'removed' : 'failed');
  }
  const add = addCommandLine(claude, entry);
  if (!add) return done('unsafe-path');
  if (current !== undefined) await deps.run(removeCommandLine(claude));
  const r = await deps.run(add);
  return done(r.code === 0 ? 'added' : 'failed');
}
