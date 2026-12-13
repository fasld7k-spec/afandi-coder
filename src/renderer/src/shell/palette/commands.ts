/**
 * THE PALETTE'S COMMANDS (Mission Control, blueprint 3.10).
 *
 * One registry of what the palette can DO, as rows: the "Go to" group (every
 * place of the office) and the "Commands" group (hire, a meeting,
 * settings, the folds, focus mode, the floor lenses, the theme, the saved
 * layouts, quit). Each `run` makes the same call the shell's own door makes;
 * nothing here is a new capability:
 *   hire / meeting / settings            the overlay stack (OverlayHost opens
 *                                        the existing modals)
 *   rail / inbox folds                   setRailCollapsed / setInboxCollapsed,
 *                                        as Ctrl+[ and the inbox's fold button
 *   focus mode                           FOCUS_MODE_EVENT, the workspace's own door
 *   lenses                               setFloorLens, as the LensBar
 *   theme                                App's title-bar flip (theme, running
 *                                        TUIs, the config's terminalTheme)
 *   saved layouts                        the Ctrl+Alt+1/2/3 chord the layouts
 *                                        listen for, sent from the page
 *   quit                                 window.close(): main's close handler
 *                                        asks first when terminals are running
 *
 * Labels come from i18n; every row also carries its English label as a
 * keyword, so an Arabic interface still finds "board" or "settings".
 */
import { useStore, FLOOR_LENSES, type FloorLens } from '@/store/store';
import type { NavView } from '@/store/nav';
import { askStop, isStopped, resumeStop } from '@/components/StopControl';
import { MANAGER_MODES } from '@shared/managerMode';
import { SAVINGS_MODES } from '@shared/savingsMode';
import { appTheme, toggleAppTheme } from '@/design/theme';
import { notifyThemeChangeAll } from '@/components/terminalPool';
import { FOCUS_MODE_EVENT } from '../agentActions';
import { OFFICE_PLACES, type Tr } from '../railModel';

export type PaletteGroup = 'goto' | 'agents' | 'tasks' | 'projects' | 'commands' | 'settings' | 'files';

/** The order the groups are drawn in (blueprint 3.10). */
export const PALETTE_GROUPS: readonly PaletteGroup[] = ['goto', 'agents', 'tasks', 'projects', 'commands', 'settings', 'files'];

export interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  /** A second, quieter line: a role, a folder, a status. */
  detail?: string;
  /** More words the row is found by (its English label, an id, a role). */
  keywords?: readonly string[];
  /** A key chord drawn at the row's end. */
  shortcut?: string;
  /** A small tag at the row's end (a setting that applies at once). */
  badge?: string;
  run: () => void;
}

/** The places a person can go to from anywhere: the office's, as the rail
 *  lists them (the workspace needs an agent: the Agents group; Projects is a
 *  tab of the team, and every project has its own row in the Projects group). */
export const GOTO_VIEWS: readonly NavView[] = OFFICE_PLACES;

export type SavedLayout = 'watch' | 'work' | 'review';
const SAVED_LAYOUTS: readonly SavedLayout[] = ['watch', 'work', 'review'];

/** Ask for a saved layout with the chord its owner listens for (Ctrl+Alt+1/2/3).
 *  Sent from <body> so a listener on the document or the window hears it, and
 *  never from a field, where a shortcut would stand down. */
export function requestSavedLayout(layout: SavedLayout): void {
  const n = SAVED_LAYOUTS.indexOf(layout) + 1;
  if (n < 1) return;
  const target = document.body ?? document.documentElement;
  target.dispatchEvent(new KeyboardEvent('keydown', {
    key: String(n), code: `Digit${n}`, ctrlKey: true, altKey: true, bubbles: true, cancelable: true
  }));
}

/** App's title-bar flip, step for step (App.tsx flipTheme). */
export function flipAppTheme(): void {
  const next = toggleAppTheme();
  notifyThemeChangeAll(next === 'dark' ? 'dark' : 'light');
  void window.cth.updateConfig({ terminalTheme: next });
}

function chord(isMac: boolean, key: string, opts: { shift?: boolean; alt?: boolean } = {}): string {
  const mod = isMac ? '⌘' : 'Ctrl';
  const alt = opts.alt ? (isMac ? '⌥' : 'Alt') : '';
  const shift = opts.shift ? (isMac ? '⇧' : 'Shift') : '';
  return [mod, alt, shift, key].filter(Boolean).join(isMac ? '' : '+');
}

export interface CommandContext {
  t: Tr;
  /** The same keys in English, for the keywords. */
  en: Tr;
  isMac: boolean;
}

/** The "Go to" group. */
export function gotoItems({ t, en }: CommandContext): PaletteItem[] {
  return GOTO_VIEWS.map((view) => ({
    id: `goto:${view}`,
    group: 'goto' as const,
    label: t(`mission.rail.views.${view}`),
    // Projects is a tab of the team: typing it finds the Team row even with no project yet.
    keywords: [en(`mission.rail.views.${view}`), view, ...(view === 'fleet' ? ['projects', en('fleet.tabs.projects'), t('fleet.tabs.projects')] : [])],
    run: () => useStore.getState().navigate({ view })
  }));
}

/** The "Commands" group. */
export function commandItems({ t, en, isMac }: CommandContext): PaletteItem[] {
  const out: PaletteItem[] = [];
  const add = (id: string, key: string, run: () => void, extra: { opts?: Record<string, unknown>; shortcut?: string; keywords?: string[] } = {}) => {
    out.push({
      id: `cmd:${id}`,
      group: 'commands',
      label: t(key, extra.opts),
      keywords: [en(key, extra.opts), id, ...(extra.keywords ?? [])],
      ...(extra.shortcut ? { shortcut: extra.shortcut } : {}),
      run
    });
  };
  const st = () => useStore.getState();

  add('hire', 'palette.cmd.hire', () => { st().openOverlay('hire'); }, { keywords: ['agent', 'new'] });
  add('meeting', 'palette.cmd.meeting', () => {
    const projectId = st().nav.lensProjectId;
    st().openOverlay('meeting', projectId ? { projectId } : undefined);
  });
  add('settings', 'palette.cmd.settings', () => { st().openOverlay('settings'); }, { keywords: ['preferences', 'options'] });
  // The Office controls' modes (office cleanup 2026-12-10): Stop all asks first,
  // as its button does; a mode or a level is written at once, as the switches do.
  const allStopped = isStopped({ kind: 'all' });
  add('stopAll', allStopped ? 'palette.cmd.resumeAll' : 'palette.cmd.stopAll', () => {
    if (allStopped) void resumeStop({ kind: 'all' });
    else askStop({ kind: 'all' });
  }, { keywords: ['stop', 'halt', 'resume', 'pause'] });
  for (const m of MANAGER_MODES) {
    add(`managerMode.${m}`, 'palette.cmd.managerMode', () => { void window.cth.updateConfig({ managerMode: m }).catch(() => undefined); }, {
      opts: { mode: t(`managerMode.mode.${m}`) },
      keywords: [en(`managerMode.mode.${m}`), 'manager', 'mode']
    });
  }
  for (const m of SAVINGS_MODES) {
    add(`savingsMode.${m}`, 'palette.cmd.savingsMode', () => { void window.cth.updateConfig({ savingsMode: m }).catch(() => undefined); }, {
      opts: { mode: t(`savingsMode.mode.${m}`) },
      keywords: [en(`savingsMode.mode.${m}`), 'savings', 'save']
    });
  }
  add('toggleRail', 'palette.cmd.toggleRail', () => {
    const s = st();
    s.setRailCollapsed(!s.nav.railCollapsed);
  }, { shortcut: chord(isMac, '[') });
  add('toggleInbox', 'palette.cmd.toggleInbox', () => { st().toggleInbox(); });
  add('focus', 'palette.cmd.focus', () => { window.dispatchEvent(new CustomEvent(FOCUS_MODE_EVENT)); }, { shortcut: 'F' });
  for (const lens of FLOOR_LENSES) {
    const name = t(`mission.lens.${lens}`);
    add(`lens.${lens}`, 'palette.cmd.lens', () => showLens(lens), {
      opts: { name },
      keywords: [en(`mission.lens.${lens}`), 'lens']
    });
  }
  add('lens.clear', 'mission.lens.clear', () => { st().setFloorLens(null); }, { keywords: ['lens'] });
  add('theme', appTheme() === 'dark' ? 'app.lightTheme' : 'app.darkTheme', flipAppTheme, { keywords: ['theme', 'dark', 'light'] });
  SAVED_LAYOUTS.forEach((layout, i) => {
    add(`layout.${layout}`, `palette.cmd.layout.${layout}`, () => requestSavedLayout(layout), {
      shortcut: chord(isMac, String(i + 1), { alt: true }),
      keywords: ['layout']
    });
  });
  add('quit', 'palette.cmd.quit', () => { window.close(); }, { keywords: ['exit', 'close'] });
  return out;
}

/** A lens is a floor thing: show the floor, then colour it. */
function showLens(lens: FloorLens): void {
  const s = useStore.getState();
  if (s.nav.view !== 'floor') s.navigate({ view: 'floor' });
  s.setFloorLens(lens);
}
