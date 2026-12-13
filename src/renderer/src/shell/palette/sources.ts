/**
 * WHERE THE PALETTE'S ROWS COME FROM (Mission Control, blueprint 3.10).
 *
 *   agents    the roster in the store; Enter opens the agent's workspace (the
 *             rail's own open: select, then navigate)
 *   tasks     the shared task ledger (store/taskLedger); Enter opens the card
 *             (openTaskDetail)
 *   projects  the rail's projects; Enter sets the lens and opens the projects view
 *   settings  every field of the settings index (components/settings/
 *             settingsIndex.ts); Enter opens Settings on that field
 *             (openOverlay('settings', { section, field }))
 *   files     the IDE's own file index (shared/ideFileIndex collectFiles, the
 *             walk useWorkspaceSearch and the quick open read) over the folder
 *             in view; Enter opens the file in the IDE (openFileInIde)
 *
 * Builders only: the Palette subscribes to the data and ranks the rows.
 */
import { useStore, type Agent } from '@/store/store';
import type { HiveTask } from '@/store/taskLedger';
import { settingsIndex, SECTION_LABEL_KEYS } from '@/components/settings/settingsIndex';
import { collectFiles, type FileIndex, type IndexEntry } from '@shared/ideFileIndex';
import type { RailProject, Tr } from '../railModel';
import type { PaletteItem } from './commands';

export function agentItems(agents: readonly Agent[], projects: readonly RailProject[]): PaletteItem[] {
  return agents.filter((a) => !a.archived).map((a) => {
    const team = projects.filter((p) => p.members.includes(a.id)).map((p) => p.name);
    return {
      id: `agent:${a.id}`,
      group: 'agents' as const,
      label: a.name,
      ...(a.description ? { detail: a.description } : {}),
      keywords: [...team, a.character, a.id],
      run: () => {
        const st = useStore.getState();
        st.select(a.id);
        st.navigate({ view: 'workspace', agentId: a.id });
      }
    };
  });
}

/** Open cards first, done ones after; the ledger's order inside each. */
export function taskItems(tasks: readonly HiveTask[], agents: readonly Agent[], t: Tr): PaletteItem[] {
  const nameOf = (id: string | undefined): string | undefined => (id ? agents.find((a) => a.id === id)?.name ?? id : undefined);
  const open = tasks.filter((task) => task.status !== 'done');
  const done = tasks.filter((task) => task.status === 'done');
  return [...open, ...done].map((task) => {
    const who = nameOf(task.assignee);
    const status = t(`palette.status.${task.status}`);
    return {
      id: `task:${task.id}`,
      group: 'tasks' as const,
      label: task.title || task.id,
      detail: who ? `${status} · ${who}` : status,
      keywords: [task.id, ...(who ? [who] : [])],
      run: () => useStore.getState().openTaskDetail(task.id)
    };
  });
}

export function projectItems(projects: readonly RailProject[]): PaletteItem[] {
  return projects.filter((p) => !p.archived).map((p) => ({
    id: `project:${p.id}`,
    group: 'projects' as const,
    label: p.name,
    ...(p.cwd ? { detail: p.cwd } : {}),
    keywords: [p.id],
    run: () => {
      const st = useStore.getState();
      st.setLens(p.id);
      st.navigate({ view: 'projects', lensProjectId: p.id });
    }
  }));
}

export function settingsItems(t: Tr, en: Tr): PaletteItem[] {
  return settingsIndex.map((entry) => {
    const label = t(entry.labelKey);
    const sectionKey = (SECTION_LABEL_KEYS as Record<string, string>)[entry.section];
    const section = sectionKey ? t(sectionKey, { defaultValue: entry.section }) : entry.section;
    return {
      id: `setting:${entry.section}:${entry.field}`,
      group: 'settings' as const,
      label,
      detail: section,
      keywords: [en(entry.labelKey), ...(entry.keywords ?? []), entry.field],
      ...(entry.instant ? { badge: t('palette.instant') } : {}),
      run: () => { useStore.getState().openOverlay('settings', { section: entry.section, field: entry.field }); }
    };
  });
}

/* ---- files ------------------------------------------------------------------ */

/** The folder the palette's Files group searches: the project in the lens,
 *  else the agent whose workspace is open, else the selected agent, else
 *  Eng. Sayed's. Null when there is none. */
export function fileRoot(projects: readonly RailProject[]): string | null {
  const st = useStore.getState();
  const lens = st.nav.lensProjectId ? projects.find((p) => p.id === st.nav.lensProjectId) : undefined;
  if (lens?.cwd) return lens.cwd;
  const live = st.agents.filter((a) => !a.archived);
  const byId = (id: string | null | undefined) => (id ? live.find((a) => a.id === id) : undefined);
  const agent = (st.nav.view === 'workspace' ? byId(st.nav.agentId) : undefined)
    ?? byId(st.selectedId)
    ?? live.find((a) => a.isGod);
  return agent?.cwd || null;
}

/** One index per folder for the palette's life on screen: read once, kept. */
const indexCache = new Map<string, Promise<FileIndex>>();

export function loadFileIndex(root: string): Promise<FileIndex> {
  const hit = indexCache.get(root);
  if (hit) return hit;
  const p = collectFiles(async (rel) => {
    const res = await window.cth.listDir(root, rel);
    return res.ok ? { ok: true, entries: res.entries } : { ok: false, error: res.error };
  }).catch((): FileIndex => {
    indexCache.delete(root);
    return { entries: [], truncated: false, dirsScanned: 0 };
  });
  indexCache.set(root, p);
  // Files change: a later palette reads the folder again.
  window.setTimeout(() => { if (indexCache.get(root) === p) indexCache.delete(root); }, 60_000);
  return p;
}

function joinPath(root: string, rel: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const base = root.replace(/[\\/]+$/, '');
  return `${base}${sep}${sep === '\\' ? rel.replace(/\//g, '\\') : rel}`;
}

export function fileItems(entries: readonly IndexEntry[], root: string): PaletteItem[] {
  return entries.map((e) => ({
    id: `file:${e.rel}`,
    group: 'files' as const,
    label: e.name,
    ...(e.dir ? { detail: e.dir } : {}),
    keywords: [e.rel],
    run: () => useStore.getState().openFileInIde(joinPath(root, e.rel), undefined, root)
  }));
}
