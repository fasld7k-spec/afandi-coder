/**
 * The inbox's keys (blueprint 3.3), as a pure mapping from a key press to what
 * it means. No React, no DOM: InboxPanel asks this, then acts; the mapping is
 * pinned by test/inbox-keys.test.cjs.
 *
 *   J / K (or the arrows)  move down / up
 *   Enter / Space          open or fold the row in place (on a row or the
 *                          list; on any other button they press that button)
 *   1-9                    pick that choice on the open row
 *   Ctrl+Enter             send the answer (also from inside the note box)
 *   A / X                  approve / reject
 *   R                      reply
 *   E                      archive
 *   S                      the snooze menu; then 1-4 picks: 1 hour, until the
 *                          agent is idle, until the task is done, tomorrow 9:00
 *   P                      pin
 *   Esc                    close the menu, leave the note box, or fold the row
 *
 * Letters are matched on the PHYSICAL key as well (`code`), because on the
 * Arabic layout J types another letter; digits also accept the Arabic-Indic
 * and Persian digits. A terminal never gives up its keys, and inside a text
 * field only Ctrl+Enter and Esc mean anything here.
 */

export type SnoozeChoice = 'hour' | 'agentIdle' | 'taskDone' | 'tomorrow';

/** The snooze menu, in the order its digits pick. */
export const SNOOZE_CHOICES: readonly SnoozeChoice[] = ['hour', 'agentIdle', 'taskDone', 'tomorrow'];

export type InboxKeyAction =
  | { type: 'move'; delta: 1 | -1 }
  | { type: 'toggle' }
  | { type: 'pick'; index: number }
  | { type: 'send' }
  | { type: 'approve' }
  | { type: 'reject' }
  | { type: 'reply' }
  | { type: 'archive' }
  | { type: 'snoozeMenu' }
  | { type: 'snooze'; choice: SnoozeChoice }
  | { type: 'pin' }
  | { type: 'close' };

/** The parts of a KeyboardEvent the mapping reads. */
export interface InboxKeyEvent {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
}

export interface InboxKeyContext {
  /** Where the key landed: a text field, a terminal, or neither. */
  typing: 'field' | 'xterm' | null;
  /** The snooze menu is open on the current row. */
  snoozeMenuOpen?: boolean;
  /** The current row is open (digits pick only then). */
  expanded?: boolean;
  /** Focus is on a control of its own (a button, a choice, a menu item) that
   *  is not a row: Enter and Space belong to that control, not to "open". */
  onControl?: boolean;
}

/** 1-9 from the key or the physical key, or null. Arabic-Indic (U+0661..0669)
 *  and Persian (U+06F1..06F9) digits count too. */
export function digitOf(e: InboxKeyEvent): number | null {
  const code = e.code ?? '';
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(code);
  if (m) return Number(m[1]);
  const k = e.key;
  if (k.length === 1) {
    if (k >= '1' && k <= '9') return k.charCodeAt(0) - 48;
    const c = k.charCodeAt(0);
    if (c >= 0x0661 && c <= 0x0669) return c - 0x0660;
    if (c >= 0x06f1 && c <= 0x06f9) return c - 0x06f0;
  }
  return null;
}

/** The latin letter of the physical key (KeyJ -> 'j'), else of the key itself. */
export function letterOf(e: InboxKeyEvent): string | null {
  const m = /^Key([A-Z])$/.exec(e.code ?? '');
  if (m) return m[1].toLowerCase();
  const k = e.key;
  if (k.length === 1 && /[a-z]/i.test(k)) return k.toLowerCase();
  return null;
}

const LETTERS: Record<string, InboxKeyAction> = {
  j: { type: 'move', delta: 1 },
  k: { type: 'move', delta: -1 },
  a: { type: 'approve' },
  x: { type: 'reject' },
  r: { type: 'reply' },
  e: { type: 'archive' },
  s: { type: 'snoozeMenu' },
  p: { type: 'pin' }
};

/** What a key press means in the inbox, or null when it is not the inbox's. */
export function inboxKeyAction(e: InboxKeyEvent, ctx: InboxKeyContext): InboxKeyAction | null {
  if (e.isComposing) return null;
  if (ctx.typing === 'xterm') return null;
  const mod = !!(e.ctrlKey || e.metaKey);
  if (mod && !e.altKey && !e.shiftKey && e.key === 'Enter') return { type: 'send' };
  if (ctx.typing === 'field') return e.key === 'Escape' && !mod && !e.altKey ? { type: 'close' } : null;
  if (mod || e.altKey) return null;

  if (e.key === 'Escape') return { type: 'close' };

  if (ctx.snoozeMenuOpen) {
    const d = digitOf(e);
    if (d !== null && !e.shiftKey) return d <= SNOOZE_CHOICES.length ? { type: 'snooze', choice: SNOOZE_CHOICES[d - 1] } : null;
    if (!e.shiftKey && letterOf(e) === 's') return { type: 'snoozeMenu' };
    return null;
  }

  if (e.key === 'ArrowDown') return { type: 'move', delta: 1 };
  if (e.key === 'ArrowUp') return { type: 'move', delta: -1 };
  if (e.shiftKey) return null;
  if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') return ctx.onControl ? null : { type: 'toggle' };

  const d = digitOf(e);
  if (d !== null) return ctx.expanded ? { type: 'pick', index: d - 1 } : null;

  const l = letterOf(e);
  return l ? LETTERS[l] ?? null : null;
}

/** "Tomorrow at 9:00" as the snooze menu writes it (in the person's digits). */
export const TOMORROW_TIME = '9:00';

/** The time "tomorrow 9:00" means, local time. */
export function tomorrowAt9(now: number): number {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}
