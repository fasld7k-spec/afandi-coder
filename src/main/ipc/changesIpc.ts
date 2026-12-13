/** IPC for Rewind (checkpoints) and the Changes pane (main/checkpoints.ts). */
import { ipcMain } from 'electron';
import type { MainContext } from '../index';
import type { BaseSpec, CheckpointStore } from '../checkpoints';

type ChangesIpcDeps = Pick<MainContext, 'control' | 'workerWake' | 'hive'>;

/** What the renderer sends as a base: checked here, never trusted. */
function baseSpecOf(v: unknown): BaseSpec {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (o.kind === 'checkpoint' && typeof o.id === 'string' && /^[a-z0-9-]{1,40}$/.test(o.id)) return { kind: 'checkpoint', id: o.id };
  if (o.kind === 'since' && typeof o.at === 'number' && Number.isFinite(o.at)) return { kind: 'since', at: o.at };
  return { kind: 'auto' };
}

const str = (v: unknown, max = 4096): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
const hunkOf = (v: unknown): { key: string } | undefined => {
  const key = v && typeof v === 'object' ? (v as { key?: unknown }).key : undefined;
  return typeof key === 'string' && /^[0-9a-f]{8,20}$/.test(key) ? { key } : undefined;
};

export function registerChangesIpc(deps: ChangesIpcDeps, store: CheckpointStore): void {
  /** May the app write into this agent's folder now? Not while a turn is running, unless the
   *  agent is stopped (halt) or paused: its tools are refused then. */
  const mayWrite = (agentId: string): boolean => {
    const c = deps.control.snapshot(agentId);
    if (c.halted || c.paused) return true;
    return !deps.workerWake.openTurn(agentId);
  };
  /** Write with the agent's tools refused for the duration, then put its pause back as it was. */
  const whilePaused = async <T>(agentId: string, fn: () => Promise<T>): Promise<T> => {
    const was = deps.control.snapshot(agentId).paused;
    deps.control.pause(agentId, true);
    try { return await fn(); } finally { if (!was) deps.control.pause(agentId, false); }
  };
  const known = (agentId: unknown): agentId is string =>
    typeof agentId === 'string' && !!deps.hive.registry().agents[agentId];

  ipcMain.handle('checkpoints:list', (_e, agentId: unknown) => (known(agentId) ? store.list(agentId) : []));
  ipcMain.handle('checkpoints:snapshot', async (_e, agentId: unknown) => {
    if (!known(agentId)) return { ok: false, error: 'unknown-agent' };
    const cp = await store.snapshot(agentId, { reason: 'manual' });
    return cp ? { ok: true, checkpoint: cp } : { ok: false, error: 'not-recorded' };
  });
  ipcMain.handle('checkpoints:preview', (_e, agentId: unknown, id: unknown) => {
    const cid = str(id, 40);
    if (!known(agentId) || !cid) return { ok: false, error: 'bad-args' };
    return store.preview(agentId, cid);
  });
  ipcMain.handle('checkpoints:restore', async (_e, agentId: unknown, id: unknown, onlyPaths: unknown) => {
    const cid = str(id, 40);
    if (!known(agentId) || !cid) return { ok: false, error: 'bad-args' };
    if (!mayWrite(agentId)) return { ok: false, error: 'busy' };
    const only = Array.isArray(onlyPaths) ? onlyPaths.filter((p): p is string => typeof p === 'string').slice(0, 5000) : undefined;
    return whilePaused(agentId, () => store.restore(agentId, cid, only));
  });

  ipcMain.handle('changes:review', (_e, agentId: unknown, base: unknown) => {
    if (!known(agentId)) return { ok: false, error: 'unknown-agent' };
    return store.review(agentId, baseSpecOf(base));
  });
  ipcMain.handle('changes:accept', (_e, agentId: unknown, path: unknown, hunk: unknown) => {
    const p = str(path);
    if (!known(agentId) || !p) return { ok: false, error: 'bad-args' };
    return store.accept(agentId, p, hunkOf(hunk));
  });
  ipcMain.handle('changes:revert', async (_e, agentId: unknown, base: unknown, path: unknown, hunk: unknown) => {
    const p = str(path);
    if (!known(agentId) || !p) return { ok: false, error: 'bad-args' };
    if (!mayWrite(agentId)) return { ok: false, error: 'busy' };
    return whilePaused(agentId, () => store.revert(agentId, baseSpecOf(base), p, hunkOf(hunk)));
  });
}
