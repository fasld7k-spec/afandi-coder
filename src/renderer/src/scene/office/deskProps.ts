// What sits on a desk besides the monitor: a stack of used paper cups that
// grows with the agent's tool calls, sticky notes while it is blocked, and a
// green check card once it has finished a task. Pure; OfficeFloor draws it,
// test/desk-props.test.cjs pins it. The real coffee mug (Character's desk cup)
// is separate and not counted here.

export interface DeskPropsInput {
  /** The store status (StatusKind as text). */
  status: string;
  /** Tool calls this session (store toolCounts). */
  toolCalls?: number;
  /** Tasks this agent has finished on the ledger. */
  doneTasks?: number;
  /** How long the agent has been idle, ms (0 when busy). */
  idleMs?: number;
}

export interface DeskProps {
  /** Used paper cups stacked beside the monitor, 0..3. */
  cups: number;
  /** Sticky notes on the monitor's edge, 0..3. */
  notes: number;
  /** A small green check card: it has finished work. */
  check: boolean;
}

/** Tool calls it takes for one, two and three cups. */
export const CUP_STEPS = [40, 150, 400] as const;
/** After this long idle the desk has been tidied: no cups. */
export const TIDY_AFTER_MS = 30 * 60_000;

export function deskProps(i: DeskPropsInput): DeskProps {
  const calls = Number.isFinite(i.toolCalls) ? Math.max(0, i.toolCalls as number) : 0;
  let cups = 0;
  for (const step of CUP_STEPS) if (calls >= step) cups++;
  if ((i.idleMs ?? 0) >= TIDY_AFTER_MS) cups = 0;
  const notes = i.status === 'blocked' ? 2 : i.status === 'looping' ? 1 : 0;
  const check = (i.doneTasks ?? 0) >= 1 && i.status !== 'blocked';
  return { cups, notes, check };
}

/** A key that changes only when what is drawn changes. */
export function deskPropsKey(p: DeskProps): string {
  return `${p.cups}${p.notes}${p.check ? 1 : 0}`;
}
