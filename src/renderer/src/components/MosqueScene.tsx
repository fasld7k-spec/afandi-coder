/**
 * THE MOSQUE (overlay `mosque`, spec 2026-12-10-office-prayer-design.md, "The big mosque scene").
 *
 * A Cairo prayer hall rendered in Blender (tools/office-art/build_mosque.py) with the office's worshippers drawn
 * on top: the same people, rows and pose at the same moment as the floor (store/prayerStore.ts). Outside prayer
 * the hall is empty and lit by the time of day. A side panel lists today's times, marks the next prayer and
 * counts down to it. Opened from the musalla on the floor or the prayer banner, never by itself.
 *
 * Drawn on a plain 2D canvas: the poses are canvases already (prayerArt.ts), so no second WebGL context.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import mosqueUrl from '@/assets/office/mosque.png?url';
import mosqueMetaRaw from '@/assets/office/mosque.json';
import { useStore } from '@/store/store';
import { usePrayerStore } from '@/store/prayerStore';
import { PixelButton } from '@/components/PixelButton';
import { OFFICE_THEME } from '@/scene/office/themeRegistry';
import { mosquePlaces, type MosqueMeta } from '@/scene/office/mosqueModel';
import { poseAt, stageAt, type Pose } from '@/scene/office/prayerPlan';
import { paintPrayerFrame, PRAYER_W, PRAYER_H } from '@/scene/office/prayerArt';
import { paintHDFrame, HD_W, HD_H } from '@/scene/office/sceneArtHD';
import { resolveRecipe } from '@/scene/office/portraitArt';
import { daylight } from '@/scene/office/daylight';
import { prayerNameKey } from '@/shell/prayer/PrayerBanner';
import { placeOf, type CleanPrayerConfig } from '@shared/prayerConfig';
import { formatTime, PRAYERS, type PrayerDay, type PrayerName } from '@shared/prayerTimes';

const META = mosqueMetaRaw as unknown as MosqueMeta;
/** A standing figure fills about this many of a frame's 128 px. */
const FIGURE_PX = 124;
const PERSON_M = 1.75;

type View = { config: CleanPrayerConfig; today: PrayerDay; next: { prayer: PrayerName; at: number; friday: boolean } | null };

/** Frames painted once per character, pose and scarf. */
const frameCache = new Map<string, HTMLCanvasElement>();
function frameFor(character: string, pose: Pose | null, scarf: boolean): HTMLCanvasElement {
  const key = `${character}|${pose ?? 'stand'}|${scarf ? 1 : 0}`;
  let c = frameCache.get(key);
  if (c) return c;
  c = document.createElement('canvas');
  const recipe = resolveRecipe(character);
  if (pose) { c.width = PRAYER_W; c.height = PRAYER_H; paintPrayerFrame(c, recipe, pose, scarf); }
  else { c.width = HD_W; c.height = HD_H; paintHDFrame(c, recipe, 0, false); }
  frameCache.set(key, c);
  return c;
}

function countdown(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

export function MosqueScene({ overlayId }: { overlayId: string }) {
  const { t, i18n } = useTranslation();
  const close = () => useStore.getState().closeOverlay(overlayId);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [now, setNow] = useState(Date.now());
  const current = usePrayerStore((s) => s.current);

  useEffect(() => {
    let alive = true;
    const load = () => { void window.cth.prayerGet?.().then((v) => { if (alive) setView(v); }).catch(() => {}); };
    load();
    const id = window.setInterval(() => { setNow(Date.now()); if (Date.now() % 30_000 < 1000) load(); }, 1000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const box = boxRef.current;
    if (!canvas || !box) return;
    const img = new Image();
    img.src = mosqueUrl;
    let raf = 0;
    let last = 0;
    const layout = OFFICE_THEME.prayer;
    const draw = (time: number) => {
      raf = requestAnimationFrame(draw);
      if (time - last < 66) return;          // ~15 frames a second is plenty for held poses
      last = time;
      const dpr = window.devicePixelRatio || 1;
      const cw = box.clientWidth, ch = box.clientHeight;
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx || !img.complete) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      const k = Math.min(cw / META.w, ch / META.h);
      const ox = (cw - META.w * k) / 2, oy = (ch - META.h * k) / 2;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, ox, oy, META.w * k, META.h * k);
      const cur = usePrayerStore.getState().current;
      const elapsed = cur ? Date.now() - cur.startedAt : 0;
      const stage = cur ? stageAt(cur.timeline, elapsed) : 'done';
      const inHall = stage === 'going' || stage === 'khutbah' || stage === 'praying';
      if (cur && cur.rows && layout && inHall) {
        const agents = useStore.getState().agents;
        const places = mosquePlaces(cur.rows, layout, META, stage === 'khutbah');
        const list = [...places.entries()].sort((a, b) => a[1].y - b[1].y);
        const s = (PERSON_M * META.pxPerMetre * k) / FIGURE_PX;
        for (const [id, p] of list) {
          const agent = agents.find((a) => a.id === id);
          if (!agent) continue;
          const isImam = id === cur.rows.imamId;
          const scarf = cur.rows.women.has(id);
          let pose: Pose | null;
          if (stage === 'going') pose = 'qiyam';
          else if (stage === 'khutbah') pose = isImam ? null : 'jalsa';
          else pose = poseAt(cur.timeline, elapsed, !isImam) ?? 'qiyam';
          const f = frameFor(agent.character, pose, scarf);
          ctx.globalAlpha = agent.status === 'ghost' ? 0.55 : 1;
          ctx.drawImage(f, ox + p.x * k - (f.width * s) / 2, oy + p.y * k - f.height * s, f.width * s, f.height * s);
        }
        ctx.globalAlpha = 1;
      } else {
        const dark = daylight(new Date()).dark;
        if (dark > 0.01) { ctx.fillStyle = `rgba(12, 14, 32, ${Math.min(0.6, dark * 0.9)})`; ctx.fillRect(ox, oy, META.w * k, META.h * k); }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  const tz = view ? placeOf(view.config).tz : 'Africa/Cairo';
  const locale = i18n.language || 'en';
  const stage = current ? stageAt(current.timeline, now - current.startedAt) : 'done';
  const praying = !!current && stage !== 'done' && stage !== 'returning';
  const cityName = view ? (view.config.cityId === 'custom' ? t('prayer.settings.custom') : t(`prayer.city.${view.config.cityId}`)) : '';
  const rows: Array<{ key: string; label: string; at: number }> = view
    ? [
        { key: 'fajr', label: t('prayer.name.fajr'), at: view.today.times.fajr },
        { key: 'sunrise', label: t('prayer.name.sunrise'), at: view.today.sunrise },
        ...PRAYERS.filter((p) => p !== 'fajr').map((p) => ({ key: p, label: t(prayerNameKey(p, view.today.friday)), at: view.today.times[p] }))
      ]
    : [];

  return (
    <div className="mc-scrim" onClick={close}>
      <div
        role="dialog" aria-modal="true" aria-label={t('prayer.mosque.title')} data-mosque-scene=""
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed', inset: '4vh 3vw', display: 'flex', background: '#efe6d6',
          boxShadow: 'inset 0 0 0 2px #c9a24e, var(--cth-shadow-hard)', fontFamily: 'var(--cth-font-ui)'
        }}
      >
        <div ref={boxRef} style={{ flex: 1, position: 'relative', minWidth: 0 }}>
          <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
        </div>
        <aside style={{ width: 260, padding: '18px 16px', background: '#1d2f5c', color: '#f3e3b5', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0, fontSize: 20 }}>🕌 {t('prayer.mosque.title')}</h2>
            <PixelButton size="sm" variant="secondary" onClick={close}>{t('prayer.mosque.close')}</PixelButton>
          </div>
          {cityName && <div style={{ fontSize: 13, opacity: 0.85 }}>{cityName}</div>}
          <div style={{ fontSize: 14, fontWeight: 700, color: '#e0bd62' }}>
            {praying && current
              ? t('prayer.mosque.praying', { name: t(prayerNameKey(current.start.prayer, current.start.friday)) })
              : view?.next
                ? t('prayer.mosque.next', { name: t(prayerNameKey(view.next.prayer, view.next.friday)), time: countdown(view.next.at - now) })
                : t('prayer.mosque.quiet')}
          </div>
          <div style={{ fontSize: 12, opacity: 0.8, marginTop: 4 }}>{t('prayer.mosque.today')}</div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {rows.map((r) => {
              const isNext = !!view?.next && view.next.at === r.at;
              return (
                <li key={r.key} data-next={isNext ? 'true' : undefined} style={{
                  display: 'flex', justifyContent: 'space-between', padding: '6px 10px', fontSize: 15,
                  background: isNext ? 'rgba(224, 189, 98, 0.22)' : 'rgba(255, 255, 255, 0.06)',
                  boxShadow: isNext ? 'inset 0 0 0 1px #e0bd62' : undefined, opacity: r.key === 'sunrise' ? 0.7 : 1
                }}>
                  <span>{r.label}</span>
                  <span dir="ltr">{formatTime(r.at, tz, locale)}</span>
                </li>
              );
            })}
          </ul>
        </aside>
      </div>
    </div>
  );
}
