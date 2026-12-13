/**
 * The status line agents open an update with (agentPrompt REPLY FORMAT):
 * `**<stage>** · <card> · <progress>`. Shared: the chat pane's header and
 * bubbles (renderer chatStatus.ts re-exports it) and the chat log's finish
 * messages (chatLog.ts finishWords) read it the same way. Pure.
 */

/**
 * Returns the bold stage, the other parts, and the message without that
 * line; null when the text does not open with one (a bold line needs at least
 * one "·" part to count). Only the first non-empty line counts.
 */
export interface StatusLine { stage: string; parts: string[]; body: string }

const STATUS_LINE = /^\*\*([^*\n]{1,48})\*\*[ \t]*(?:[·•|][ \t]*(.*))?$/;

export function parseStatusLine(text: string): StatusLine | null {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.trim() !== '');
  if (i < 0) return null;
  const m = STATUS_LINE.exec(lines[i].trim());
  if (!m) return null;
  const stage = m[1].trim();
  if (!stage) return null;
  const parts = (m[2] ?? '').split(/[ \t]*[·•|][ \t]*/).map((p) => p.trim()).filter(Boolean);
  // A bold heading alone ("**Summary**") is not a status line: it needs a "·" part.
  if (parts.length === 0) return null;
  const body = lines.slice(i + 1).join('\n').replace(/^\s*\n/, '');
  return { stage, parts, body };
}
