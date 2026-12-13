/**
 * The window's side of the desktop notifier (main/notifier.ts), mounted once in App:
 *  - a clicked toast (`notify:open`) goes to its agent, card, inbox or view (notifyRoute.ts);
 *  - main is told what this window shows, on every change, so it does not toast that thing;
 *  - main gets the chosen language's `notify` strings, now and on every language change.
 */
import { useEffect } from 'react';
import i18n from '@/i18n';
import { useStore } from '@/store/store';
import { inboxShown } from '@/store/nav';
import { isMissionLayout } from '@/inbox/useInbox';
import { navReport, routeNotifyTarget, type NotifyTarget } from './notifyRoute';

interface NotifyBridge {
  notifyNav?: (nav: { view?: string; agentId?: string; taskId?: string; inboxOpen?: boolean }) => void;
  notifyStrings?: (strings: unknown) => void;
  onNotifyOpen?: (cb: (t: NotifyTarget) => void) => () => void;
}
const bridge = (): NotifyBridge => (window.cth ?? {}) as unknown as NotifyBridge;

/** Open a notice's target (a toast click, or Open on it in the inbox). */
export function openNotifyTarget(t: NotifyTarget): void {
  const s = useStore.getState();
  routeNotifyTarget(t, {
    navigate: (to) => s.navigate(to as Parameters<typeof s.navigate>[0]),
    openTaskDetail: (id) => s.openTaskDetail(id)
  });
}

export function useNotifyBridge(): void {
  useEffect(() => {
    const b = bridge();
    const sendStrings = (): void => {
      try { b.notifyStrings?.(i18n.t('notify', { returnObjects: true })); } catch { /* main keeps English */ }
    };
    sendStrings();
    i18n.on('languageChanged', sendStrings);

    let last = '';
    const sendNav = (): void => {
      const nav = useStore.getState().nav;
      const regionOpen = isMissionLayout() && inboxShown(nav.inboxCollapsed, window.innerWidth, nav.view, nav.drawerOpen) !== 'folded';
      const report = navReport(nav, regionOpen);
      const key = JSON.stringify(report);
      if (key === last) return;
      last = key;
      try { b.notifyNav?.(report); } catch { /* old preload */ }
    };
    sendNav();
    const offStore = useStore.subscribe(sendNav);
    window.addEventListener('resize', sendNav);

    const offOpen = b.onNotifyOpen?.((t) => openNotifyTarget(t));
    return () => {
      i18n.off('languageChanged', sendStrings);
      offStore();
      window.removeEventListener('resize', sendNav);
      offOpen?.();
    };
  }, []);
}
