import { useSyncExternalStore } from 'react';
import i18n, { isRtlLanguage } from '@/i18n';
import { createChatPaneStore } from './chatPaneStore';

/**
 * Show the readable chat pane beside the agent's terminal? On by default for an
 * RTL app language (the terminal cannot show Claude Code's Arabic right), off
 * otherwise; the «ع» button forces it either way. Logic is in chatPaneStore.ts.
 */
const store = createChatPaneStore({
  storage: () => window.localStorage,
  languageRtl: () => isRtlLanguage(i18n.language)
});

try { i18n.on('languageChanged', () => store.languageChanged()); } catch { /* i18n not ready */ }

export const isChatPaneOn = (): boolean => store.isOn();
export const isChatPaneFollowingLanguage = (): boolean => store.isFollowingLanguage();
export const setChatPaneOn = (next: boolean): void => store.set(next);
export const clearChatPaneOverride = (): void => store.clear();
export const subscribeChatPane = (cb: () => void): (() => void) => store.subscribe(cb);

/** The current value, re-rendering on change. */
export function useChatPaneOn(): boolean {
  return useSyncExternalStore(subscribeChatPane, isChatPaneOn, isChatPaneOn);
}
