/**
 * The first line of every agent's brief (main/hive/agentPrompt.ts injectedPrompt). Engines that are not Claude
 * Code (Codex, Grok, Antigravity, Pi, OpenCode, Copilot, Crush) get the whole brief as their session's first
 * prompt, so it shows in their transcript as a user line; the chat view tells it is the app's by this line
 * (shared/chatLog.ts looksAppTyped). The brief and the check use the same text, so they cannot drift apart.
 */
const BRIEF_HEAD_START = 'You are "';
const BRIEF_HEAD_END = ', an autonomous agent in a collaborating office of AI agents.';

/** The brief's first line for this agent. */
export function briefHeadLine(name: string, id: string): string {
  return `${BRIEF_HEAD_START}${name}" (${id})${BRIEF_HEAD_END}`;
}

/** True when `text` is an agent's brief: its first line is briefHeadLine's, whatever follows it. */
export function isAgentBrief(text: string): boolean {
  const first = text.trim().split(/\r?\n/)[0].trim();
  return first.startsWith(BRIEF_HEAD_START) && first.endsWith(BRIEF_HEAD_END);
}
