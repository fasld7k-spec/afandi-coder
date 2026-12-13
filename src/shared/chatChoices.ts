/**
 * Tap-to-answer choices in the chat.
 *
 * An agent ends a reply to the owner with a fenced block of options:
 *
 *     ```choices
 *     *Approve and continue | Copies to D:\x
 *     Hold
 *     ```
 *
 * One option per line, `label | detail`; a leading `*` marks the recommended
 * one. The chat draws the options as buttons under the bubble; a tap sends the
 * option's text as the owner's words, and the next owner text after the bubble
 * says which one was picked. Mail options (shared/mailChoices.ts) are cleaned
 * there; this is the chat's own shape. Pure: no electron, no renderer code.
 */

export interface ChatChoice { label: string; detail?: string; recommended?: boolean }

/** A block keeps at most this many options; more are dropped. */
export const CHOICES_MAX = 8;

/** How agents are told to write the block (the manager's rule 8, the worker prompt, PROTOCOL.md): one text, so
 *  the three never drift. The last sentence is there because a label in markdown bold (`**Approve**`) is misread:
 *  its leading `*` is taken as the recommended mark. No backticks in it: PROTOCOL.md interpolates it. */
export const CHOICES_RULE = `When a message to the person ends with a decision for them, put the options LAST as a fenced block: three backticks and "choices" on the first line, then one option per line as "label | detail" (detail optional), "*" before the one you recommend, at most ${CHOICES_MAX}, then three backticks. The chat shows them as buttons; the person's pick comes back to you as their message. Write labels as plain text, no markdown.`;

/** A block's opening fence on a line of its own. */
const OPEN = /^[ \t]*```choices[ \t]*\r?$/gm;
/** A closing fence on a line of its own. */
const CLOSE = /^[ \t]*```[ \t]*\r?$/m;

/** One option from a block's line; null for a blank line or one with no label. */
function choiceOf(line: string): ChatChoice | null {
  let s = line.trim();
  if (!s) return null;
  const recommended = s.startsWith('*');
  if (recommended) s = s.slice(1).trim();
  const bar = s.indexOf('|');
  const label = (bar >= 0 ? s.slice(0, bar) : s).trim();
  if (!label) return null;
  const detail = bar >= 0 ? s.slice(bar + 1).trim() : '';
  const c: ChatChoice = { label };
  if (detail) c.detail = detail;
  if (recommended) c.recommended = true;
  return c;
}

/**
 * A reply's text and its choices: the LAST ```choices block, only when nothing
 * but whitespace follows its closing fence. `body` is the text before it,
 * trimmed at the end. No such block, or one with no valid line: `choices` is
 * null and `body` is the whole text unchanged.
 */
export function splitChoices(text: string): { body: string; choices: ChatChoice[] | null } {
  const none = { body: text, choices: null };
  let open: RegExpExecArray | null = null;
  OPEN.lastIndex = 0;
  for (let m = OPEN.exec(text); m; m = OPEN.exec(text)) open = m;
  if (!open) return none;
  const rest = text.slice(open.index + open[0].length);
  const close = CLOSE.exec(rest);
  if (!close || rest.slice(close.index + close[0].length).trim()) return none;
  const choices: ChatChoice[] = [];
  for (const line of rest.slice(0, close.index).split(/\r?\n/)) {
    const c = choiceOf(line);
    if (c) choices.push(c);
  }
  if (!choices.length) return none;
  return { body: text.slice(0, open.index).trimEnd(), choices: choices.slice(0, CHOICES_MAX) };
}

/** An option as the owner's words: `label`, or `label (detail)`. */
export function choiceText(c: ChatChoice): string {
  return c.detail ? `${c.label} (${c.detail})` : c.label;
}

/** The option the owner's first text after the bubble names (its choiceText or label), else null. */
export function pickedChoice(choices: readonly ChatChoice[], later: string | undefined): number | null {
  const said = later?.trim();
  if (!said) return null;
  const i = choices.findIndex((c) => choiceText(c) === said || c.label === said);
  return i >= 0 ? i : null;
}
