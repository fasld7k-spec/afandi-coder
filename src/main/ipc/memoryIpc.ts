/** IPC for skills, memory, the knowledge graph and prompt history (split out of main/index.ts). */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { readConfig } from '../config';
import { readToolsStatus } from '../toolsStatus';
import { installSkill, listLocalSkills, loadCatalog, uninstallSkill, type LocalSkill } from '../skills';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type MemoryIpcDeps = Pick<MainContext, 'knowledge' | 'memory' | 'persist' | 'reflector' | 'skillsResourceDir'>;

export function registerMemoryIpc(deps: MemoryIpcDeps): void {
  ipcMain.handle('tools:status', () => readToolsStatus(deps.memory));
  ipcMain.handle('skills:local', (_evt, cwd: unknown): LocalSkill[] => {
    const cfg = readConfig();
    const cwds = [...(typeof cwd === 'string' && cwd ? [cwd] : []), ...(cfg.registeredRepos ?? [])];
    try { return listLocalSkills({ cwds, bundledDir: deps.skillsResourceDir() }); } catch (e) { console.error('[skills] local scan failed:', e); return []; }
  });
  ipcMain.handle('skills:catalog', (_evt, force: unknown) =>
    loadCatalog(join(app.getPath('userData'), 'skill-catalog.json'), { force: force === true }));
  ipcMain.handle('skills:install', (_evt, url: unknown, name: unknown) => {
    if (typeof url !== 'string' || typeof name !== 'string') return { ok: false as const, error: 'bad request' };
    return installSkill(url, name);
  });
  ipcMain.handle('skills:uninstall', (_evt, path: unknown) => {
    if (typeof path !== 'string') return { ok: false as const, error: 'bad request' };
    return uninstallSkill(path, { cwds: readConfig().registeredRepos ?? [] });
  });
  ipcMain.handle('hive:memoryStatus', () => deps.memory.refresh());
  ipcMain.handle('hive:searchMemory', (_evt, query: unknown, wing: unknown) => {
    if (typeof query !== 'string' || !query.trim()) return { ok: false, output: '', error: 'empty query' };
    return deps.memory.search(query, { wing: typeof wing === 'string' ? wing : undefined });
  });
  ipcMain.handle('hive:memoryWakeUp', (_evt, wing: unknown) => deps.memory.wakeUp(typeof wing === 'string' ? wing : undefined));
  ipcMain.handle('hive:mineNow', () => { deps.memory.mineNow(); return { ok: true }; });
  ipcMain.handle('memory:reflectNow', (_evt, id: unknown) => deps.reflector.reflectNow(typeof id === 'string' && id ? id : undefined));
  ipcMain.handle('kg:status', () => deps.knowledge.status());
  ipcMain.handle('kg:list', () => deps.knowledge.list());
  ipcMain.handle('kg:search', (_evt, query: unknown, limit: unknown) => {
    if (typeof query !== 'string' || !query.trim()) return [];
    return deps.knowledge.search(query, typeof limit === 'number' ? limit : undefined);
  });
  ipcMain.handle('kg:get', (_evt, id: unknown) => (typeof id === 'string' && id ? deps.knowledge.get(id) : null));
  ipcMain.handle('kg:remove', (_evt, id: unknown) => ({ ok: typeof id === 'string' && id ? deps.knowledge.remove(id) : false }));
  ipcMain.handle('kg:ingestFiles', (_evt, payload: unknown) => {
    const p = (payload ?? {}) as { paths?: unknown; tags?: unknown };
    const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === 'string') : [];
    const tags = Array.isArray(p.tags) ? p.tags.filter((x): x is string => typeof x === 'string') : undefined;
    const results = paths.map((srcPath) => {
      try {
        const r = deps.knowledge.ingestFile(srcPath, { tags });
        return { ok: true as const, srcPath, docId: r.docId, chunkCount: r.chunkCount };
      } catch (e) {
        return { ok: false as const, srcPath, error: e instanceof Error ? e.message : String(e) };
      }
    });
    return { results };
  });
  ipcMain.handle('history:add', (_evt, payload: unknown) => {
    const p = (payload ?? {}) as { agentId?: unknown; cwd?: unknown; text?: unknown };
    if (typeof p.agentId !== 'string' || typeof p.text !== 'string') return { ok: false, error: 'invalid args' };
    try {
      deps.persist.addHistory({ agentId: p.agentId, cwd: typeof p.cwd === 'string' ? p.cwd : null, text: p.text });
      return { ok: true };
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  });
  ipcMain.handle('history:list', (_evt, agentId: unknown, limit: unknown) =>
    deps.persist.listHistory(typeof agentId === 'string' && agentId ? agentId : undefined, typeof limit === 'number' ? limit : undefined));
  ipcMain.handle('history:search', (_evt, query: unknown, limit: unknown) =>
    deps.persist.searchHistory(typeof query === 'string' ? query : '', typeof limit === 'number' ? limit : undefined));
  ipcMain.handle('skills:reveal', (_evt, path: unknown) => {
    if (typeof path !== 'string' || !path.trim()) return { ok: false, error: 'bad request' };
    const skillRoots = [join(homedir(), '.claude', 'skills'), join(homedir(), '.config', 'opencode')];
    const target = resolve(path);
    const inRoot = skillRoots.some((r) => target.startsWith(resolve(r) + sep))
      || (readConfig().registeredRepos ?? []).some((c) => target.startsWith(resolve(c) + sep));
    if (!inRoot) return { ok: false, error: 'outside a managed skills directory' };
    shell.showItemInFolder(target);
    return { ok: true };
  });
  // Open a multi-file picker and ingest the chosen artifacts in one round-trip.
  ipcMain.handle('kg:addFiles', async (evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    if (!win) return { ok: false as const, error: 'no window' };
    const res = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      title: 'Add documents to the Knowledge Graph'
    });
    if (res.canceled || res.filePaths.length === 0) return { ok: false as const, error: 'cancelled' };
    const results = res.filePaths.map((srcPath) => {
      try {
        const r = deps.knowledge.ingestFile(srcPath);
        return { ok: true as const, srcPath, docId: r.docId, chunkCount: r.chunkCount };
      } catch (e) {
        return { ok: false as const, srcPath, error: e instanceof Error ? e.message : String(e) };
      }
    });
    return { ok: true as const, results };
  });
}
