/**
 * The Claude account launcher (`node …/claude-account.cjs N`, HarnessAgents/bin) as a card's command line, and the
 * engine a roster card runs on. Shared by the meeting health check (main/meetingHealth.ts), the office gateway
 * (main/gatewayService.ts) and the rows written for employees who never started here (main/roster.ts).
 * Dependency-free apart from the command-line reader and the provider inference.
 */
import { inferAgentProvider, type AgentProvider } from './agentProvider';
import { tokenizeCommand } from './commandLine';

/**
 * The launcher's accounts that sign in with a login of their own (N → `<home>\.claude-N`, read by
 * `claude auth status`). Account 3 signs in with an API key helper (it spends a paid key); any other N never starts.
 */
export const CLAUDE_LAUNCHER_LOGINS: ReadonlySet<string> = new Set(['1', '2']);

/** The Claude account launcher's account number (`node …claude-account.cjs N`), or null for any other line. */
export function claudeAccountOf(command: string | undefined): string | null {
  const words = tokenizeCommand(command ?? '');
  const leaf = (w: string | undefined): string => (w ?? '').split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase() ?? '';
  if (leaf(words[0]) !== 'node' || !/^claude-account\.c?js$/i.test((words[1] ?? '').split(/[\\/]/).pop() ?? '')) return null;
  return words[2] ?? null;
}

/**
 * The engine a card (or a registry row with its card's command) runs on, as its start resolves it: the launcher is
 * claude; otherwise an explicit provider wins, else the command's program (inferAgentProvider). A card with neither
 * reads claude, as its start would.
 */
export function cardEngine(command: string | undefined, provider?: unknown): AgentProvider {
  if (claudeAccountOf(command) !== null) return 'claude';
  return inferAgentProvider(command, provider);
}
