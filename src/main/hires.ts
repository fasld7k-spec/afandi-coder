/** Hire links: a hire manifest from a deep link or a file, delivered to the window when it is ready (split out of main/index.ts). */
import { fetchHireManifest } from './hire';
import { parseHireDeepLink, type HireManifest } from '../shared/hire';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type HiresDeps = Pick<MainContext, 'mainWindow' | 'rendererReadyForHires'>;

/** What this module reads of index.ts's state, set once before anything here runs (see index.ts). */
let deps!: HiresDeps;
export function initHires(main: HiresDeps): void {
  deps = main;
}

// ─── Shareable hires: munderdifflin:// deep link + file import ──────────────
// A hire manifest NEVER auto-spawns: it is validated, then handed to the
// renderer, which pre-fills the Add-Agent modal for human review. See
// src/shared/hire.ts for the spec + security model.

/** Manifests that arrived before the renderer was ready to receive them.
 *  The renderer PULLS these via hire:drainPending once its subscription is
 *  mounted — main never pushes blind, so a fast-loading packaged renderer
 *  can't lose a deep link to a startup race. */
export const pendingHires: HireManifest[] = [];
function deliverHire(manifest: HireManifest): void {
  if (deps.rendererReadyForHires && deps.mainWindow && !deps.mainWindow.isDestroyed()) {
    deps.mainWindow.show();
    deps.mainWindow.focus();
    deps.mainWindow.webContents.send('hire:import', manifest);
  } else {
    pendingHires.push(manifest);
    if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
      deps.mainWindow.show();
      deps.mainWindow.focus();
    }
  }
}
async function handleHireLink(link: string): Promise<void> {
  const src = parseHireDeepLink(link);
  if (!src) { console.warn('[hire] ignoring malformed deep link'); return; }
  const res = await fetchHireManifest(src);
  if (!res.ok) {
    console.error('[hire] deep link rejected:', res.error);
    if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
      deps.mainWindow.webContents.send('hire:error', { error: res.error });
    }
    return;
  }
  deliverHire(res.manifest);

}
export function handleDeepLink(link: string): void {
  void handleHireLink(link);
}
