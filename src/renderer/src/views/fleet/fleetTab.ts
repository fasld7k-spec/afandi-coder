// The Team view's tab (the Fleet view, «الفريق»), and the door to it from
// outside the view (the floor's calendar, a Command-Center request for the
// timers or the temps, every door to Projects). No React and no store, so the
// store can open a tab without importing the view.

import { takeOpensOnProjects } from '@/store/nav';

export type FleetTab = 'employees' | 'projects' | 'workers' | 'triggers' | 'archive';
export const FLEET_TABS: readonly FleetTab[] = ['employees', 'projects', 'workers', 'triggers', 'archive'];
/** The tab last picked, kept for the session. */
export const FLEET_TAB_KEY = 'cth.mission.fleetTab';
/** Announced to a Fleet already on screen. */
export const OPEN_FLEET_TAB_EVENT = 'mc:fleet-tab';

export function isFleetTab(v: unknown): v is FleetTab {
  return typeof v === 'string' && (FLEET_TABS as readonly string[]).includes(v);
}

/** The tab the Fleet opens on: the one kept for the session, else Employees. */
export function readFleetTab(): FleetTab {
  // A nav saved on the old Projects view lands on its tab, not the last one used.
  if (takeOpensOnProjects()) {
    keepFleetTab('projects');
    return 'projects';
  }
  try {
    const v = window.sessionStorage.getItem(FLEET_TAB_KEY);
    if (isFleetTab(v)) return v;
  } catch { /* storage unavailable */ }
  return 'employees';
}

export function keepFleetTab(tab: FleetTab): void {
  try { window.sessionStorage.setItem(FLEET_TAB_KEY, tab); } catch { /* the view still works */ }
}

/** Ask the Fleet to show `tab`: kept for the session (read when the view
 *  mounts) and announced to a Fleet already on screen. Call it before
 *  navigate({ view: 'fleet' }), e.g. the floor's calendar opens Timers. */
export function openFleetTab(tab: FleetTab): void {
  keepFleetTab(tab);
  window.dispatchEvent(new CustomEvent<FleetTab>(OPEN_FLEET_TAB_EVENT, { detail: tab }));
}
