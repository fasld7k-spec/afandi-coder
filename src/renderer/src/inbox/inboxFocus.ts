// "Go to the inbox" (the rail's Inbox row, the palette, G I, a notification,
// the floor's ask-me) opens the region and puts focus on its list, so the
// inbox keys work at once. The request outlives the render that mounts the
// region (it may be folded when asked): the panel takes it when it mounts, or
// at once when it is already open. A request nobody takes soon goes stale.
// Import free, so the store can call it.

export const INBOX_FOCUS_EVENT = 'mc:inbox-focus';
const STALE_MS = 1500;
let askedAt = 0;

export function requestInboxFocus(): void {
  askedAt = Date.now();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(INBOX_FOCUS_EVENT));
}

/** True once per fresh request: the caller focuses the list. */
export function takeInboxFocus(): boolean {
  const fresh = askedAt > 0 && Date.now() - askedAt <= STALE_MS;
  askedAt = 0;
  return fresh;
}
