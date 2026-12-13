/**
 * Settings, «الصلاة» (spec 2026-12-10-office-prayer-design.md, "Settings"): the office prayer and the adhan
 * switches, the volume with a preview, which prayers get the adhan, the two recordings (bundled or the owner's
 * file), the city, the method, the Asr school, today's times and «جرّب الآن». Saves on its own route
 * (main/ipc/prayerIpc.ts) at each change, like the phone alerts section: nothing waits for the sheet's Save.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from '../PixelButton';
import { FieldRow, monoInput } from './primitives';
import { SettingSwitch } from './SettingSwitch';
import { CITIES, METHODS, PRAYERS, formatTime, type MethodId, type PrayerName } from '@shared/prayerTimes';
import { placeOf, type PrayerConfig } from '@shared/prayerConfig';
import { previewAdhan, stopAdhan, adhanPlaying } from '@/shell/prayer/startPrayer';

type View = Awaited<ReturnType<typeof window.cth.prayerGet>>;
type Patch = Omit<PrayerConfig, 'fajrFile' | 'mainFile'>;

const text = { fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' } as const;
const sub = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' } as const;

function Switch({ on, onChange, label, desc, busy }: { on: boolean; onChange: (v: boolean) => void; label: string; desc: string; busy: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={text}>{label}</span>
        <span style={sub}>{desc}</span>
      </div>
      <SettingSwitch on={on} onChange={onChange} label={label} disabled={busy} />
    </div>
  );
}

export function PrayerSection() {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<View | null>(null);
  const [busyState, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [custom, setCustom] = useState({ lat: '', lng: '', tz: '' });
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    void window.cth.prayerGet().then((v) => {
      setView(v);
      if (v.config.custom) setCustom({ lat: String(v.config.custom.lat), lng: String(v.config.custom.lng), tz: v.config.custom.tz });
    }).catch(() => {});
    const id = window.setInterval(() => setPlaying(adhanPlaying()), 500);
    return () => window.clearInterval(id);
  }, []);

  if (!view) return null;
  const busy = busyState || view.floor;   // a floor follows the main install's settings: read only
  const c = view.config;
  const save = async (patch: Patch): Promise<void> => {
    setBusy(true);
    try { setView(await window.cth.prayerSave(patch)); } finally { setBusy(false); }
  };
  const choose = async (slot: 'fajr' | 'main'): Promise<void> => {
    setBusy(true);
    try {
      const r = await window.cth.prayerChooseFile(slot);
      if (r.ok) setView(await window.cth.prayerGet());
      else if (r.error && r.error !== 'cancelled') setNote(r.error);
    } finally { setBusy(false); }
  };
  const clear = async (slot: 'fajr' | 'main'): Promise<void> => { setBusy(true); try { setView(await window.cth.prayerClearFile(slot)); } finally { setBusy(false); } };
  const saveCustom = (): void => {
    const lat = Number(custom.lat), lng = Number(custom.lng);
    void save({ cityId: 'custom', custom: { lat, lng, tz: custom.tz.trim() } });
  };
  const tz = placeOf(c).tz;
  const locale = i18n.language || 'en';
  const today: Array<{ key: string; at: number }> = [
    { key: 'fajr', at: view.today.times.fajr }, { key: 'sunrise', at: view.today.sunrise },
    ...PRAYERS.filter((p) => p !== 'fajr').map((p) => ({ key: p, at: view.today.times[p] }))
  ];
  const nameOf = (p: string): string => t(p === 'dhuhr' && view.today.friday ? 'prayer.name.jumuah' : `prayer.name.${p}`);

  return (
    <div data-setting-field="prayer" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ ...text, fontWeight: 700 }}>🕌 {t('prayer.settings.title')}</span>
        <span style={sub}>{t('prayer.settings.intro')}</span>
      </div>

      {view.floor && <span role="note" style={{ ...sub, color: 'var(--cth-ink-700)' }}>{t('prayer.settings.floorNote')}</span>}
      <Switch on={c.simulate} busy={busy} onChange={(v) => void save({ simulate: v })} label={t('prayer.settings.simulate')} desc={t('prayer.settings.simulateDesc')} />
      <Switch on={c.adhan} busy={busy} onChange={(v) => void save({ adhan: v })} label={t('prayer.settings.adhan')} desc={t('prayer.settings.adhanDesc')} />

      <FieldRow label={t('prayer.settings.volume')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <input type="range" min={0} max={100} value={Math.round(c.volume * 100)} disabled={busy}
            onChange={(e) => setView({ ...view, config: { ...c, volume: Number(e.target.value) / 100 } })}
            onMouseUp={(e) => void save({ volume: Number((e.target as HTMLInputElement).value) / 100 })}
            onKeyUp={(e) => void save({ volume: Number((e.target as HTMLInputElement).value) / 100 })} />
          <span style={sub}>{Math.round(c.volume * 100)}%</span>
          {playing
            ? <PixelButton size="sm" variant="secondary" onClick={() => { stopAdhan(); setPlaying(false); }}>{t('prayer.settings.stop')}</PixelButton>
            : <PixelButton size="sm" variant="secondary" onClick={() => { void previewAdhan('main').then(() => setPlaying(adhanPlaying())); }}>{t('prayer.settings.preview')}</PixelButton>}
        </div>
      </FieldRow>

      <FieldRow label={t('prayer.settings.which')}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          {PRAYERS.map((p: PrayerName) => (
            <label key={p} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--cth-ink-900)', cursor: 'pointer' }}>
              <input type="checkbox" checked={c.prayers[p]} disabled={busy || !c.adhan} onChange={(e) => void save({ prayers: { ...c.prayers, [p]: e.target.checked } })} />
              {t(`prayer.name.${p}`)}
            </label>
          ))}
        </div>
      </FieldRow>

      <FieldRow label={t('prayer.settings.recordings')} note={<span style={sub}>{t('prayer.settings.credits')}</span>}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {(['fajr', 'main'] as const).map((slot) => {
            const file = slot === 'fajr' ? c.fajrFile : c.mainFile;
            return (
              <div key={slot} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ ...text, minWidth: 110 }}>{t(slot === 'fajr' ? 'prayer.settings.recFajr' : 'prayer.settings.recMain')}</span>
                <span style={sub}>{file ? t('prayer.settings.chosen') : t(slot === 'fajr' ? 'prayer.settings.recDefaultFajr' : 'prayer.settings.recDefaultMain')}</span>
                <PixelButton size="sm" variant="secondary" disabled={busy} onClick={() => void choose(slot)}>{t('prayer.settings.choose')}</PixelButton>
                {file && <PixelButton size="sm" variant="ghost" disabled={busy} onClick={() => void clear(slot)}>{t('prayer.settings.reset')}</PixelButton>}
              </div>
            );
          })}
        </div>
      </FieldRow>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <FieldRow label={t('prayer.settings.city')}>
          <select value={c.cityId} disabled={busy} style={monoInput}
            onChange={(e) => { if (e.target.value === 'custom') setView({ ...view, config: { ...c, cityId: 'custom' } }); else void save({ cityId: e.target.value }); }}>
            {CITIES.map((city) => <option key={city.id} value={city.id}>{t(`prayer.city.${city.id}`)}</option>)}
            <option value="custom">{t('prayer.settings.custom')}</option>
          </select>
        </FieldRow>
        <FieldRow label={t('prayer.settings.method')}>
          <select value={c.method} disabled={busy} style={monoInput} onChange={(e) => void save({ method: e.target.value as MethodId })}>
            {METHODS.map((m) => <option key={m} value={m}>{t(`prayer.method.${m}`)}</option>)}
          </select>
        </FieldRow>
        <FieldRow label={t('prayer.settings.asr')}>
          <select value={c.asr} disabled={busy} style={monoInput} onChange={(e) => void save({ asr: e.target.value === 'hanafi' ? 'hanafi' : 'shafi' })}>
            <option value="shafi">{t('prayer.settings.asrShafi')}</option>
            <option value="hanafi">{t('prayer.settings.asrHanafi')}</option>
          </select>
        </FieldRow>
      </div>
      {c.cityId === 'custom' && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <FieldRow label={t('prayer.settings.lat')}><input dir="ltr" value={custom.lat} onChange={(e) => setCustom({ ...custom, lat: e.target.value })} style={monoInput} /></FieldRow>
          <FieldRow label={t('prayer.settings.lng')}><input dir="ltr" value={custom.lng} onChange={(e) => setCustom({ ...custom, lng: e.target.value })} style={monoInput} /></FieldRow>
          <FieldRow label={t('prayer.settings.tz')}><input dir="ltr" value={custom.tz} placeholder="Africa/Cairo" onChange={(e) => setCustom({ ...custom, tz: e.target.value })} style={monoInput} /></FieldRow>
          <PixelButton size="sm" variant="primary" disabled={busy} onClick={saveCustom}>{t('common.save')}</PixelButton>
        </div>
      )}

      <FieldRow label={t('prayer.settings.today')}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {today.map((r) => (
            <span key={r.key} style={{ ...sub, padding: '4px 8px', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', color: 'var(--cth-ink-900)', opacity: r.key === 'sunrise' ? 0.7 : 1 }}>
              {nameOf(r.key)} <b dir="ltr">{formatTime(r.at, tz, locale)}</b>
            </span>
          ))}
        </div>
      </FieldRow>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <PixelButton size="sm" variant="secondary" disabled={busy || (!c.simulate && !c.adhan)}
          onClick={() => { void window.cth.prayerTryNow().then((s) => setNote(s ? t('prayer.settings.tryNowDone') : '')); }}>
          {t('prayer.settings.tryNow')}
        </PixelButton>
        {note && <span role="status" style={sub}>{note}</span>}
      </div>
    </div>
  );
}
