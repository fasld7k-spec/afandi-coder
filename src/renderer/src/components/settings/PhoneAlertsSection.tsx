/**
 * Settings, General: phone alerts (shared/phoneAlerts.ts). Off by default; nothing is sent until the
 * owner turns it on and fills in ntfy (server and a private topic) or a Telegram bot (token and chat
 * id). The topic and the token are write-only: the window is told only whether each is kept.
 * Saves on its own (not the page's draft): each Save here applies at once.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from '../PixelButton';
import { FieldRow, monoInput } from './primitives';
import { SettingSwitch } from './SettingSwitch';

type Kind = 'needsHuman' | 'fullBuildDone' | 'blocked' | 'plansOut';
const KINDS: Kind[] = ['needsHuman', 'fullBuildDone', 'blocked', 'plansOut'];
const KIND_TEXT: Record<Kind, string> = {
  needsHuman: 'Mail flagged for you',
  fullBuildDone: 'Full Build final report',
  blocked: 'An agent waiting on your decision',
  plansOut: 'Out of plan with no twin left'
};
type View = Awaited<ReturnType<typeof window.cth.phoneAlertsGet>>;

export function PhoneAlertsSection() {
  const { t } = useTranslation();
  const [view, setView] = useState<View | null>(null);
  const [server, setServer] = useState('https://ntfy.sh');
  const [topic, setTopic] = useState('');
  const [chat, setChat] = useState('');
  const [token, setToken] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const show = (v: View): void => {
    setView(v);
    setServer(v.ntfyServer || 'https://ntfy.sh');
    setChat(v.telegramChatId);
    setTopic('');
    setToken('');
  };
  useEffect(() => { void window.cth.phoneAlertsGet().then(show).catch(() => undefined); }, []);

  const save = async (patch: Parameters<typeof window.cth.phoneAlertsSave>[0]): Promise<void> => {
    setBusy(true);
    setNote('');
    try {
      const r = await window.cth.phoneAlertsSave(patch);
      if (r.ok && r.view) { show(r.view); setNote(t('settings.phoneAlerts.saved', { defaultValue: 'Saved.' })); }
      else setNote(t(`settings.phoneAlerts.error.${r.error ?? 'store'}`, { defaultValue: 'That could not be saved. Check the field.' }));
    } catch {
      setNote(t('settings.phoneAlerts.error.store', { defaultValue: 'That could not be saved. Check the field.' }));
    } finally { setBusy(false); }
  };
  const saveFields = (): Promise<void> => save({
    ntfyServer: server.trim(),
    ...(topic.trim() ? { ntfyTopic: topic.trim() } : {}),
    telegramChatId: chat.trim(),
    ...(token.trim() ? { telegramToken: token.trim() } : {})
  });
  const test = async (): Promise<void> => {
    setBusy(true);
    setNote('');
    try {
      const r = await window.cth.phoneAlertsTest();
      setNote(r.ok
        ? t('settings.phoneAlerts.testSent', { defaultValue: 'Test sent to {{to}}.', to: r.sent.join(', ') })
        : r.skipped === 'no-channel'
          ? t('settings.phoneAlerts.testNoChannel', { defaultValue: 'Fill in ntfy or Telegram and save first.' })
          : t('settings.phoneAlerts.testFailed', { defaultValue: 'The test did not go through: {{why}}', why: r.errors.join('; ') }));
    } catch {
      setNote(t('settings.phoneAlerts.testFailed', { defaultValue: 'The test did not go through: {{why}}', why: '' }));
    } finally { setBusy(false); }
  };

  if (!view) return null;
  const kept = t('settings.phoneAlerts.kept', { defaultValue: 'kept (type to replace)' });
  return (
    <div data-setting-field="phoneAlerts" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>
            {t('settings.phoneAlerts.title', { defaultValue: 'Phone alerts' })}
          </span>
          <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
            {t('settings.phoneAlerts.desc', { defaultValue: 'A short title to your phone when something needs you. Sent to ntfy or Telegram, never code, files or secrets.' })}
          </span>
        </div>
        <SettingSwitch on={view.enabled} disabled={busy} onChange={(v) => void save({ enabled: v })}
          label={t('settings.phoneAlerts.title', { defaultValue: 'Phone alerts' })} />
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <FieldRow label={t('settings.phoneAlerts.ntfyServer', { defaultValue: 'ntfy server' })}>
          <input dir="ltr" value={server} onChange={(e) => setServer(e.target.value)} style={monoInput} />
        </FieldRow>
        <FieldRow
          label={t('settings.phoneAlerts.ntfyTopic', { defaultValue: 'ntfy topic (private)' })}
          info={t('settings.phoneAlerts.topicInfo', { defaultValue: 'Anyone who knows the topic can read it: pick a long random one. It is stored encrypted and never shown again.' })}
        >
          <input dir="ltr" type="password" autoComplete="off" value={topic} placeholder={view.hasNtfyTopic ? kept : ''} onChange={(e) => setTopic(e.target.value)} style={monoInput} />
        </FieldRow>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <FieldRow label={t('settings.phoneAlerts.telegramToken', { defaultValue: 'Telegram bot token (optional)' })}>
          <input dir="ltr" type="password" autoComplete="off" value={token} placeholder={view.hasTelegramToken ? kept : ''} onChange={(e) => setToken(e.target.value)} style={monoInput} />
        </FieldRow>
        <FieldRow label={t('settings.phoneAlerts.telegramChat', { defaultValue: 'Telegram chat id' })}>
          <input dir="ltr" value={chat} onChange={(e) => setChat(e.target.value)} style={monoInput} />
        </FieldRow>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        {KINDS.map((k) => (
          <label key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--cth-ink-900)', cursor: 'pointer' }}>
            <input type="checkbox" checked={view.kinds[k]} disabled={busy} onChange={(e) => void save({ kinds: { [k]: e.target.checked } })} />
            {t(`settings.phoneAlerts.kind.${k}`, { defaultValue: KIND_TEXT[k] })}
          </label>
        ))}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <PixelButton variant="primary" size="sm" disabled={busy} onClick={() => void saveFields()}>{t('common.save')}</PixelButton>
        <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => void test()}>
          {t('settings.phoneAlerts.test', { defaultValue: 'Send test' })}
        </PixelButton>
        {view.hasNtfyTopic && (
          <PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => void save({ ntfyTopic: '' })}>
            {t('settings.phoneAlerts.removeTopic', { defaultValue: 'Remove topic' })}
          </PixelButton>
        )}
        {view.hasTelegramToken && (
          <PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => void save({ telegramToken: '' })}>
            {t('settings.phoneAlerts.removeToken', { defaultValue: 'Remove token' })}
          </PixelButton>
        )}
        {note && <span role="status" style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{note}</span>}
      </div>
    </div>
  );
}
