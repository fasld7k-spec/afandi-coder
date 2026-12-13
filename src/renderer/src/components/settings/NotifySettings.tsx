/**
 * What the desktop notifier tells the owner (main/notifier.ts): each category on or off, its
 * sound, and the quiet hours. Staged on the Settings page's one draft as one `notify` object,
 * like every other row, so a click lights Save instead of writing at once.
 */
import { useTranslation } from 'react-i18next';
import { PixelButton } from '../PixelButton';
import { classicInput } from './classicBits';
import { SettingSwitch } from './SettingSwitch';
import type { SettingsDraft } from './draftStore';

type Category = 'needsYou' | 'done' | 'problems' | 'limits' | 'info';
const CATEGORIES: readonly Category[] = ['needsYou', 'done', 'problems', 'limits', 'info'];

interface NotifyConfig {
  categories?: Partial<Record<Category, boolean>>;
  sound?: Partial<Record<Category, boolean>>;
  quiet?: { on?: boolean; start?: string; end?: string; allowNeedsYou?: boolean };
}
interface Full {
  categories: Record<Category, boolean>;
  sound: Record<Category, boolean>;
  quiet: { on: boolean; start: string; end: string; allowNeedsYou: boolean };
}

/** The same defaults as main/notifier.ts DEFAULT_NOTIFY_PREFS. */
const DEFAULTS: Full = {
  categories: { needsYou: true, done: true, problems: true, limits: true, info: false },
  sound: { needsYou: true, done: false, problems: true, limits: false, info: false },
  quiet: { on: false, start: '22:00', end: '08:00', allowNeedsYou: true }
};
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function full(raw: NotifyConfig | undefined): Full {
  const r = raw ?? {};
  const pick = (o: Partial<Record<Category, boolean>> | undefined, d: Record<Category, boolean>): Record<Category, boolean> => {
    const out = { ...d };
    for (const c of CATEGORIES) if (typeof o?.[c] === 'boolean') out[c] = o[c] as boolean;
    return out;
  };
  const q = r.quiet ?? {};
  return {
    categories: pick(r.categories, DEFAULTS.categories),
    sound: pick(r.sound, DEFAULTS.sound),
    quiet: {
      on: typeof q.on === 'boolean' ? q.on : DEFAULTS.quiet.on,
      start: typeof q.start === 'string' && HHMM.test(q.start) ? q.start : DEFAULTS.quiet.start,
      end: typeof q.end === 'string' && HHMM.test(q.end) ? q.end : DEFAULTS.quiet.end,
      allowNeedsYou: typeof q.allowNeedsYou === 'boolean' ? q.allowNeedsYou : DEFAULTS.quiet.allowNeedsYou
    }
  };
}

const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } as const;
const label = { fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' } as const;
const note = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' } as const;

export function NotifySettings({ draft, saved, masterOn }: { draft: SettingsDraft; saved: NotifyConfig | undefined; masterOn: boolean }) {
  const { t } = useTranslation();
  const savedFull = full(saved);
  const cur = full(draft.value<NotifyConfig | undefined>('notify', saved));
  const put = (next: Full): void => {
    if (JSON.stringify(next) === JSON.stringify(savedFull)) draft.unstage(['notify']);
    else draft.stage({ notify: next });
  };
  const flip = (part: 'categories' | 'sound', c: Category): void => put({ ...cur, [part]: { ...cur[part], [c]: !cur[part][c] } });
  const quiet = (patch: Partial<Full['quiet']>): void => put({ ...cur, quiet: { ...cur.quiet, ...patch } });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, opacity: masterOn ? 1 : 0.6 }}>
      <span style={note}>{t('notify.settings.categoriesDesc')}</span>
      {CATEGORIES.map((c) => (
        <div key={c} style={row}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={label}>{t(`notify.settings.category.${c}`)}</span>
            <span style={note}>{t(`notify.settings.categoryDesc.${c}`)}</span>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <PixelButton
              variant={cur.sound[c] ? 'primary' : 'secondary'} size="sm" disabled={!cur.categories[c]}
              title={t('notify.settings.soundFor', { category: t(`notify.settings.category.${c}`) })}
              onClick={() => flip('sound', c)}
            >
              {cur.sound[c] ? t('notify.settings.sound') : t('notify.settings.silent')}
            </PixelButton>
            <SettingSwitch on={cur.categories[c]} onChange={() => flip('categories', c)} label={t(`notify.settings.category.${c}`)} />
          </div>
        </div>
      ))}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
        <div style={row}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={label}>{t('notify.settings.quiet')}</span>
            <span style={note}>{t('notify.settings.quietDesc')}</span>
          </div>
          <SettingSwitch on={cur.quiet.on} onChange={(v) => quiet({ on: v })} label={t('notify.settings.quiet')} />
        </div>
        {cur.quiet.on && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ ...note, display: 'flex', alignItems: 'center', gap: 6 }}>
                {t('notify.settings.from')}
                <input type="time" value={cur.quiet.start} onChange={(e) => { if (HHMM.test(e.target.value)) quiet({ start: e.target.value }); }} style={{ ...classicInput, width: 110 }} />
              </label>
              <label style={{ ...note, display: 'flex', alignItems: 'center', gap: 6 }}>
                {t('notify.settings.to')}
                <input type="time" value={cur.quiet.end} onChange={(e) => { if (HHMM.test(e.target.value)) quiet({ end: e.target.value }); }} style={{ ...classicInput, width: 110 }} />
              </label>
            </div>
            <div style={row}>
              <span style={label}>{t('notify.settings.allowNeedsYou')}</span>
              <SettingSwitch on={cur.quiet.allowNeedsYou} onChange={(v) => quiet({ allowNeedsYou: v })} label={t('notify.settings.allowNeedsYou')} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
