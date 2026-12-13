/**
 * Which Claude account folder a Claude run signs in with, so runs that share one start one after another
 * (main/accountStartGate.ts). Each Claude Code process refreshes its account's OAuth token at start from the one
 * shared `.credentials.json` in that folder; several refreshing one rotating refresh token at once got the login
 * revoked (owner, 2026-12-12).
 *
 * The key is `claude-config:<folder>`, the folder lower-cased, with backslashes and no trailing one, so every way of
 * reaching one folder gives one key:
 *  - a `claude-account.cjs <N>` launcher → `<home>\.claude-<N>` (the launcher's own rule: home is USERPROFILE, else
 *    the user's home folder; it sets CLAUDE_CONFIG_DIR itself, whatever the env says);
 *  - a Claude command (provider claude, or the first word is `claude` / `claude.exe` / `claude.cmd`) → the
 *    CLAUDE_CONFIG_DIR of the spawn env, or `<home>\.claude` without one;
 *  - anything else → null (no gate).
 */

const LAUNCHER_RE = /claude-account\.c?js["']?\s+["']?(\d+)/i;
const CLAUDE_BINARIES = new Set(['claude', 'claude.exe', 'claude.cmd']);

/** The first word of a command line, a quoted one whole. */
function firstWord(command: string): string {
  const s = command.trim();
  if (s.startsWith('"') || s.startsWith("'")) {
    const end = s.indexOf(s[0], 1);
    return end > 0 ? s.slice(1, end) : s.slice(1);
  }
  return s.split(/\s+/)[0] ?? '';
}

/** One spelling per folder: backslashes, none doubled (a leading UNC pair kept), no trailing one (a drive root keeps
 *  its own), lower-case. */
export function normalizeConfigFolder(folder: string): string {
  let f = folder.trim().replace(/\//g, '\\').replace(/(?<!^)\\{2,}/g, '\\');
  while (f.length > 1 && f.endsWith('\\') && !/^[a-z]:\\$/i.test(f)) f = f.slice(0, -1);
  return f.toLowerCase();
}

/** `home`: the user's home folder when the env carries no USERPROFILE (os.homedir() in the app). */
export function claudeAccountKey(command: string, env: Record<string, string | undefined>, provider?: string, home?: string): string | null {
  const base = env.USERPROFILE?.trim() || home?.trim() || '~';
  const launcher = LAUNCHER_RE.exec(command);
  if (launcher) return `claude-config:${normalizeConfigFolder(`${base}\\.claude-${launcher[1]}`)}`;
  const leaf = (firstWord(command).split(/[\\/]/).pop() ?? '').toLowerCase();
  if (provider !== 'claude' && !CLAUDE_BINARIES.has(leaf)) return null;
  const dir = env.CLAUDE_CONFIG_DIR?.trim();
  return `claude-config:${normalizeConfigFolder(dir || `${base}\\.claude`)}`;
}
