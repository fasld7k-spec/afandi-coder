import { ipcRenderer } from 'electron';
import type { HiveTask, ScheduledMission } from '../index';

/** The task board, scheduled missions, and search across hive files. Part of `window.cth` (see ../index.ts). */
export const tasksApi = {
  // ─── Task kanban (hive/tasks.json) ───────────────────────────────────────
  /** Atomically append one card against the latest main-process ledger. */
  hiveAddTask: (task: HiveTask): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:addTask', task),
  /** Atomically patch one named card without replacing unrelated cards/fields. */
  hivePatchTask: (
    id: string,
    patch: Partial<Omit<HiveTask, 'id'>>
  ): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('hive:patchTask', id, patch),
  /** Patch many cards in one write and one commit; `applied` names the ones
   *  that were patched (a card that is gone is skipped). */
  hivePatchTasks: (
    patches: Array<{ id: string; patch: Partial<Omit<HiveTask, 'id'>> }>
  ): Promise<{ ok: boolean; applied: string[]; error?: string }> => ipcRenderer.invoke('hive:patchTasks', patches),
  /** Answer or dismiss ONE Ask Me entry on the on-disk card: the open
   *  entry with that q (and askedAt, else nth: how many earlier entries share
   *  the q). Only that entry changes. 'gone' when there is none, the card is
   *  done, or an answer's `labels` (the options the card showed) no longer
   *  match: keep the draft. 'invalid' for a bad change or `chosen` (RAW option
   *  positions, one unless the entry is multi). */
  hiveAnswerQuestion: (
    taskId: string,
    ref: { q: string; askedAt?: string; nth?: number; labels?: string[] },
    change: { a: string; answeredAt: string; chosen?: number[] } | { dismissedAt: string }
  ): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('hive:answerQuestion', taskId, ref, change),
  /** The batch form (Dismiss all): one read, one write, one commit; `applied` names the cards done. */
  hiveAnswerQuestions: (
    items: Array<{ taskId: string; ref: { q: string; askedAt?: string; nth?: number; labels?: string[] }; change: { a: string; answeredAt: string; chosen?: number[] } | { dismissedAt: string } }>
  ): Promise<{ ok: boolean; applied: string[]; error?: string }> => ipcRenderer.invoke('hive:answerQuestions', items),
  /** Atomically remove one named card from the latest main-process ledger. */
  hiveDeleteTask: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:deleteTask', id),

  // ─── Scheduled missions (recurring auto-dispatch) ──────────────────────────
  listMissions: (): Promise<ScheduledMission[]> => ipcRenderer.invoke('missions:list'),
  saveMissions: (missions: ScheduledMission[]): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('missions:save', missions),
  /** Fires when the scheduler stamps a mission's lastFiredAt (a beat/dispatch),
   *  so the SCHEDULES panel can refresh "last fired" without a reload. */
  onMissionsUpdated: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('missions:updated', listener);
    return () => ipcRenderer.removeListener('missions:updated', listener);
  },

  // ─── Full-text search across hive files (board, tasks, memory) ─────────────
  textSearch: (q: string): Promise<{ ok: boolean; results: Array<{ source: string; excerpt: string }> }> =>
    ipcRenderer.invoke('hive:textSearch', q),
};
