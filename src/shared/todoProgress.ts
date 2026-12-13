// An agent's to-do list progress, read from the tool call that writes it:
// Claude Code's TodoWrite ({ todos: [{ content, status }] }) and Codex's
// update_plan ({ plan: [{ step, status }] }). Counts only: the items' text never
// leaves here (core/hookServer.ts emit sends { done, total } to the renderer,
// where the voice's mood reads it). Pure, pinned by test/todo-progress.test.cjs.

export interface TodoCount { done: number; total: number }

/** The tools that carry a to-do list, and the key of the list in their input. */
const LIST_KEY: Record<string, string> = { TodoWrite: 'todos', update_plan: 'plan' };

/** Whether this tool call writes a to-do list. */
export function isTodoTool(toolName: unknown): boolean {
  return typeof toolName === 'string' && Object.prototype.hasOwnProperty.call(LIST_KEY, toolName);
}

/** { done, total } for a TodoWrite / update_plan call, or null for any other
 *  tool or an input without a list. An item counts as done when its status is
 *  'completed' (both CLIs' word; 'done' is accepted too). An empty list is
 *  { done: 0, total: 0 }: the list was cleared. */
export function todoCounts(toolName: unknown, toolInput: unknown): TodoCount | null {
  if (!isTodoTool(toolName)) return null;
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  const list = (toolInput as Record<string, unknown>)[LIST_KEY[toolName as string]];
  if (!Array.isArray(list)) return null;
  let total = 0;
  let done = 0;
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    total++;
    const st = (item as Record<string, unknown>).status;
    if (st === 'completed' || st === 'done') done++;
  }
  return { done, total };
}
