/**
 * The chat pane's rows (HistoryView, chat variant). Pure: no React, no window.
 *
 * Consecutive tool calls fold into ONE row ("⚙ 7 tools · Bash, Edit…") that
 * opens on a click. Grouping happens BEFORE the virtual window is computed, so
 * the list measures and mounts rows, not items. A row's key is its first item's
 * id: a group that grows at its end (the agent still working) keeps its key, its
 * measured height and its open state.
 */
import type { HistoryItem } from '@shared/history';

export type ChatRow =
  | { id: string; kind: 'item'; item: HistoryItem }
  | { id: string; kind: 'tools'; items: HistoryItem[] };

/** Every item its own row (the History tab). */
export function singleRows(items: readonly HistoryItem[]): ChatRow[] {
  return items.map((item) => ({ id: item.id, kind: 'item', item }));
}

/** Runs of tool items become one `tools` row; everything else stays one row per item. */
export function groupChatRows(items: readonly HistoryItem[]): ChatRow[] {
  const rows: ChatRow[] = [];
  let run: HistoryItem[] | null = null;
  for (const item of items) {
    if (item.kind === 'tool') {
      if (run) run.push(item);
      else { run = [item]; rows.push({ id: item.id, kind: 'tools', items: run }); }
    } else {
      run = null;
      rows.push({ id: item.id, kind: 'item', item });
    }
  }
  return rows;
}

/** The row holding this item id (a group is found by any of its items), or -1. */
export function rowIndexOfItem(rows: readonly ChatRow[], itemId: string): number {
  return rows.findIndex((r) => r.id === itemId || (r.kind === 'tools' && r.items.some((i) => i.id === itemId)));
}

/** A tool line's name: "Bash: npm test" → "Bash", "web search: x" → "web search". */
export function toolName(text: string): string {
  const at = text.indexOf(':');
  const name = (at > 0 ? text.slice(0, at) : text).trim();
  return name.length > 32 ? `${name.slice(0, 31)}…` : name || 'tool';
}

/** The distinct tool names of a group, in first-use order, at most `max`, and whether there were more. */
export function toolNames(items: readonly HistoryItem[], max = 3): { names: string[]; more: boolean } {
  const seen: string[] = [];
  for (const i of items) {
    const n = toolName(i.text);
    if (!seen.includes(n)) seen.push(n);
  }
  return { names: seen.slice(0, max), more: seen.length > max };
}

/** A prompt is folded past this many lines (or this many characters, for long unbroken text). */
export const PROMPT_LINES = 12;
export const PROMPT_CHARS = 1200;

export function isLongPrompt(text: string, lines = PROMPT_LINES, chars = PROMPT_CHARS): boolean {
  return text.length > chars || text.split('\n').length > lines;
}

/** Text the APP typed into the agent (a wake, the roster): shown folded to one line until opened. In shared, so
 *  the main process's chat recorder knows it too. */
export { isAppPrompt } from '@shared/chatLog';

/** The first non-empty line, cut to `max` characters: the folded app prompt's summary. */
export function firstLine(text: string, max = 140): string {
  const line = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** HH:MM in local time, or '' when the record had no timestamp. */
export function clockHM(at: number | null): string {
  if (at === null || !Number.isFinite(at)) return '';
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}
