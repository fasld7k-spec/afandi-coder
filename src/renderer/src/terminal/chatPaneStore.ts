/**
 * The chat pane switch, without React or i18n so the tests can load it.
 * Same three states as arabicSetting.ts: unset follows the app language
 * (on for an RTL language), then forced on or forced off. A forced choice
 * outlives a language switch. Storage errors (private mode) are ignored.
 */
export const CHAT_PANE_KEY = 'cth.chatPane';

export interface ChatPaneDeps {
  /** The storage to use, or null when there is none. May throw. */
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** True when the current app language is right to left. */
  languageRtl: () => boolean;
}

export interface ChatPaneStore {
  isOn(): boolean;
  isFollowingLanguage(): boolean;
  set(next: boolean): void;
  clear(): void;
  subscribe(cb: () => void): () => void;
  /** Tell listeners the language changed (the unset value may flip). */
  languageChanged(): void;
}

export function createChatPaneStore(deps: ChatPaneDeps): ChatPaneStore {
  const listeners = new Set<() => void>();
  const notify = (): void => { for (const cb of [...listeners]) cb(); };

  let override: boolean | null = null;
  try {
    const v = deps.storage()?.getItem(CHAT_PANE_KEY);
    if (v === '1') override = true;
    else if (v === '0') override = false;
  } catch { /* no storage: follow the language */ }

  const languageDefault = (): boolean => {
    try { return deps.languageRtl(); } catch { return false; }
  };

  return {
    isOn: () => override ?? languageDefault(),
    isFollowingLanguage: () => override === null,
    set(next) {
      override = next;
      // Always written, so it outlives a later language switch.
      try { deps.storage()?.setItem(CHAT_PANE_KEY, next ? '1' : '0'); } catch { /* private mode */ }
      notify();
    },
    clear() {
      override = null;
      try { deps.storage()?.removeItem(CHAT_PANE_KEY); } catch { /* private mode */ }
      notify();
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
    languageChanged() {
      if (override === null) notify();
    }
  };
}
