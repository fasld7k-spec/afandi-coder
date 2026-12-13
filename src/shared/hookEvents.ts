/** Renderer-facing hook event shared across the Electron IPC boundary. */
export interface HookEvent {
  agentId?: string;
  event: string;
  tool?: string;
  notificationType?: string;
  source?: string;
  message?: string;
  blocked?: boolean;
  /** UserPromptSubmit only: the last 48 characters of the prompt, whitespace
   *  and pasted content tags removed (promptTail). Lets a queued message marked
   *  stuck be released when its proof arrives late (autosend, 0.5.5). Never
   *  the prompt itself. */
  promptTail?: string;
  /** TodoWrite (Claude Code) and update_plan (Codex) only: how many items of
   *  the agent's to-do list are done, of how many. Counts only, never the
   *  items' text (shared/todoProgress.ts). The voice's mood reads it. */
  todo?: { done: number; total: number };
}

const OPTIONAL_STRING_FIELDS = ['tool', 'notificationType', 'source', 'message', 'promptTail'] as const;

/** Validate an untrusted payload before it crosses the Electron IPC boundary. */
export function validateHookEvent(value: unknown): value is HookEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;

  const candidate = value as Record<string, unknown>;
  if (typeof candidate.event !== 'string' || candidate.event.length === 0) return false;
  if (
    candidate.agentId !== undefined &&
    (typeof candidate.agentId !== 'string' || candidate.agentId.length === 0)
  ) return false;

  for (const field of OPTIONAL_STRING_FIELDS) {
    if (candidate[field] !== undefined && typeof candidate[field] !== 'string') return false;
  }

  if (candidate.todo !== undefined && !isTodoCount(candidate.todo)) return false;

  return candidate.blocked === undefined || typeof candidate.blocked === 'boolean';
}

/** A to-do count as it may cross: exactly { done, total }, whole numbers, 0 <= done <= total. */
function isTodoCount(v: unknown): boolean {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'done' && k !== 'total')) return false;
  const { done, total } = o;
  return typeof done === 'number' && typeof total === 'number'
    && Number.isInteger(done) && Number.isInteger(total)
    && done >= 0 && done <= total;
}
