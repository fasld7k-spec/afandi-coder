/**
 * «حان الآن موعد صلاة …» (spec 2026-12-10-office-prayer-design.md, "The banner").
 *
 * A slim bar near the top while a prayer is on (from the adhan to the end of the prayer), with two buttons:
 * open the mosque scene, and stop the adhan's sound (the prayer on the floor carries on). It never opens the
 * mosque by itself, and steps aside while the mosque is open.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePrayerStore } from '@/store/prayerStore';
import { useStore } from '@/store/store';
import { stageAt } from '@/scene/office/prayerPlan';
import { PixelButton } from '@/components/PixelButton';
import { adhanPlaying, stopAdhan } from './startPrayer';

/** The i18n key of a prayer's name (Friday's dhuhr is Jumu'ah). */
export function prayerNameKey(prayer: string, friday: boolean): string {
  return `prayer.name.${prayer === 'dhuhr' && friday ? 'jumuah' : prayer}`;
}

export function PrayerBanner() {
  const { t } = useTranslation();
  const current = usePrayerStore((s) => s.current);
  const mosqueOpen = useStore((s) => s.nav.overlays.some((o) => o.kind === 'mosque'));
  const [, tick] = useState(0);
  useEffect(() => {
    if (!current) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [current]);
  if (!current || mosqueOpen) return null;
  const stage = stageAt(current.timeline, Date.now() - current.startedAt);
  if (stage === 'returning' || stage === 'done') return null;
  const name = t(prayerNameKey(current.start.prayer, current.start.friday));
  return (
    <div style={{ position: 'fixed', top: 48, insetInlineStart: 0, insetInlineEnd: 0, zIndex: 880, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
      <div role="status" data-prayer-banner={current.start.prayer} style={{
        pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 12, padding: '6px 12px',
        fontFamily: 'var(--cth-font-ui)', fontSize: 13, fontWeight: 700,
        background: '#1d2f5c', color: '#f3e3b5',
        boxShadow: 'inset 0 0 0 1px #c9a24e, var(--cth-shadow-hard)'
      }}>
        <span aria-hidden="true">🕌</span>
        <span>{t('prayer.banner.now', { name })}</span>
        <PixelButton size="sm" variant="primary" onClick={() => useStore.getState().openOverlay('mosque')}>
          {t('prayer.banner.openMosque')}
        </PixelButton>
        {adhanPlaying() && (
          <PixelButton size="sm" variant="secondary" onClick={() => { stopAdhan(); tick((n) => n + 1); }}>
            {t('prayer.banner.stopAdhan')}
          </PixelButton>
        )}
      </div>
    </div>
  );
}
