import { useEffect, useState } from 'react';

/**
 * THE HIVE'S ACTIVITY, as data (moved out of CommandCenterPanel's Activity tab
 * in the fleet split, blueprint 3.7). The Command Center's Activity tab and the
 * mission shell's Journal read the same events from here.
 *
 * The events are the raw lines of `<hive>/log.jsonl` (main's appendLog writes
 * `{ ts, kind, ...fields }`), the last LOG_COUNT of them, read every POLL_MS,
 * oldest first as the file holds them. Each keeps every field it had and gets
 * two it can be relied on for: `at` (epoch ms, 0 when the line had no stamp)
 * and `kind` (empty when the line had none).
 */
export type ActivityEvent = Record<string, unknown> & {
  /** The line's own `ts` when it is a number, else 0. */
  at: number;
  /** The line's own `kind` when it is a string, else ''. */
  kind: string;
};

/** How many log lines are read, as the Activity tab always read. */
export const LOG_COUNT = 60;
/** How often they are read again. */
export const POLL_MS = 3000;

/** One raw log line as an ActivityEvent. Lines that are not objects are dropped. */
export function toActivityEvent(raw: unknown): ActivityEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    ...r,
    at: typeof r.ts === 'number' && Number.isFinite(r.ts) ? r.ts : 0,
    kind: typeof r.kind === 'string' ? r.kind : ''
  };
}

/** The hive's recent events, live. `loading` holds until the first read answers. */
export function useActivityEvents(): { events: ActivityEvent[]; loading: boolean } {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const raw = await window.cth.hiveLog(LOG_COUNT);
        if (!alive) return;
        const list: ActivityEvent[] = [];
        for (const line of Array.isArray(raw) ? raw : []) {
          const e = toActivityEvent(line);
          if (e) list.push(e);
        }
        setEvents(list);
      } catch { /* noop: keep what is shown */ }
      if (alive) setLoading(false);
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return { events, loading };
}

/** The hive's board text (`hive:board`), read with the events on the same beat. */
export function useHiveBoardText(): string {
  const [board, setBoard] = useState('');
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const text = await window.cth.hiveBoard();
        if (alive) setBoard(text);
      } catch { /* noop */ }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return board;
}
