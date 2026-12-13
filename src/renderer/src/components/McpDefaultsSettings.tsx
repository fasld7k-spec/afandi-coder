import { useTranslation } from 'react-i18next';
import type { HarnessConfig } from '@/store/config';
import { MCP_CATALOG, type McpTier } from '@shared/mcpCatalog';
import { useConfigValue, useSettingsDraft } from './settings/SettingsFrame';
import { SettingSwitch } from './settings/SettingSwitch';

export interface McpDefaultsSettingsProps {
  config: HarnessConfig;
}

const TIER_ORDER: McpTier[] = ['safe-readonly', 'write', 'secret'];
const TIER_LABEL: Record<McpTier, [string, string]> = {
  'safe-readonly': ['mcpDefaults.tiers.safeReadonly', 'Safe and read only (on by default)'],
  'write': ['mcpDefaults.tiers.write', 'Write access (consent required)'],
  'secret': ['mcpDefaults.tiers.secret', 'Needs a secret or API key (consent required)']
};
const TIER_NOTE: Record<McpTier, [string, string]> = {
  'safe-readonly': ['mcpDefaults.tiers.safeReadonlyNote', 'These servers read data only, need no secrets, and are scoped to the agent workspace. They are on for every new agent.'],
  'write': ['mcpDefaults.tiers.writeNote', 'These servers can change things beyond the workspace. Off by default: turn one on only after reviewing it.'],
  'secret': ['mcpDefaults.tiers.secretNote', 'These servers need an API key or credentials. Off by default: add your credentials and turn one on after consent.']
};

const labelStyle: React.CSSProperties = {
  fontFamily: 'var(--cth-font-display)',
  fontSize: 8,
  lineHeight: '12px',
  color: 'var(--cth-ink-500)',
  textTransform: 'uppercase'
};

/* The floor's defaults go through the page's one draft (redesign 2026-12,
   blueprint 3.12): a click stages the change and the footer Save writes it
   with everything else. Drawn outside Settings (no draft), useConfigValue
   writes at once, as this did before. */
export function McpDefaultsSettings({ config }: McpDefaultsSettingsProps) {
  const { t } = useTranslation();
  const draft = useSettingsDraft();
  const [defaults, setDefaults] = useConfigValue(config, 'mcpDefaults', {});
  const staged = draft?.patch().mcpDefaults !== undefined;

  const enabledFor = (id: string): boolean =>
    defaults[id]?.enabled ?? MCP_CATALOG.find((e) => e.id === id)?.defaultEnabled ?? false;

  const toggle = (id: string) => {
    setDefaults({ ...defaults, [id]: { enabled: !enabledFor(id) } });
  };

  const byTier = (tier: McpTier) => MCP_CATALOG.filter((e) => e.tier === tier);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <div style={{ ...labelStyle, marginBottom: 6 }}>{t('mcpDefaults.title', 'Default MCP servers')}</div>
        <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
          {t('mcpDefaults.desc', 'These servers are merged into each new agent\'s session settings. Safe servers are on by default; write and secret servers are off until you consent. Changes take effect the next time an agent starts; running agents are not affected.')}
        </span>
      </div>

      {TIER_ORDER.map((tier) => {
        const entries = byTier(tier);
        if (entries.length === 0) return null;
        const isConsent = tier !== 'safe-readonly';
        return (
          <div key={tier} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span style={{
                fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px',
                color: isConsent ? 'var(--mc-danger-ink)' : 'var(--cth-ink-500)',
                textTransform: 'uppercase'
              }}>
                {t(TIER_LABEL[tier][0], TIER_LABEL[tier][1])}
              </span>
              <span style={{ fontSize: 11, lineHeight: '15px', color: 'var(--cth-ink-400, var(--cth-ink-500))' }}>
                {t(TIER_NOTE[tier][0], TIER_NOTE[tier][1])}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {entries.map((entry) => {
                const on = enabledFor(entry.id);
                return (
                  <div
                    key={entry.id}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      gap: 12, padding: '7px 10px',
                      background: 'var(--cth-paper-100)',
                      boxShadow: `inset 0 0 0 1px ${isConsent && on ? 'var(--mc-danger-ink)' : 'var(--cth-ink-300)'}`
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, flex: 1, minWidth: 0 }}>
                      <span style={{ fontSize: 12, lineHeight: '18px', color: 'var(--cth-ink-900)', fontWeight: 600 }}>
                        {entry.label}
                        <code style={{
                          marginInlineStart: 6,
                          fontFamily: 'var(--cth-font-mono)',
                          fontSize: 11,
                          color: 'var(--cth-ink-500)',
                          fontWeight: 400
                        }}>{entry.id}</code>
                      </span>
                      <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)', wordBreak: 'break-word' }}>
                        {entry.description}
                      </span>
                    </div>
                    <SettingSwitch on={on} onChange={() => toggle(entry.id)} label={entry.label} />
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {staged && (
        <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('settings.frame.onSave')}</span>
      )}
    </div>
  );
}
