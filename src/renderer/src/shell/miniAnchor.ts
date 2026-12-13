/**
 * The terminal area the live floor tile sits in (miniTile.ts): the workspace's
 * TerminalPanel publishes its terminal box (or, with no session, its panel)
 * here, and Stage, which owns the floor box, measures it. A tiny external
 * store, read with useSyncExternalStore.
 */
let anchor: HTMLElement | null = null;
const listeners = new Set<() => void>();

export function getMiniAnchor(): HTMLElement | null {
  return anchor;
}

export function subscribeMiniAnchor(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function publish(next: HTMLElement | null): void {
  if (anchor === next) return;
  anchor = next;
  for (const fn of listeners) fn();
}

/** A callback ref for the element that is the terminal area. It lets go only
 *  of its own element, so a later anchor is never cleared by an earlier one. */
export function miniAnchorRef(): (node: HTMLElement | null) => void {
  let mine: HTMLElement | null = null;
  return (node) => {
    if (node) {
      mine = node;
      publish(node);
    } else {
      if (mine && anchor === mine) publish(null);
      mine = null;
    }
  };
}
