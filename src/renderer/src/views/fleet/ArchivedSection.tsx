import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from '@/components/PixelButton';
import { SpritePortrait } from '@/components/SpritePortrait';
import { Icon } from '@/components/Icon';
import { useStore } from '@/store/store';
import { useReopenAgent } from '@/hooks/useReopenAgent';
import { Muted, Section } from '../parts/panelBits';

/**
 * Archived agents — retained + flagged, kept off the floor (moved out of
 * CommandCenterPanel.tsx in the fleet split, blueprint 3.7).
 *
 * In the Command Center's Floor tab it is a folded section that is not drawn
 * at all while nobody is archived. `standalone` is the Fleet view's Archive
 * tab: open from the start, and it says so when the archive is empty.
 */
export function ArchivedSection({ standalone = false }: { standalone?: boolean } = {}) {
  const { t } = useTranslation();
  const archivedAgents = useStore((s) => s.archivedAgents);
  const removeArchivedAgent = useStore((s) => s.removeArchivedAgent);
  const [open, setOpen] = useState(standalone);
  // Reopen puts a closed agent back on the floor: same id, same cwd, prior
  // session resumed. Closing an agent RETAINS it, but the only button here
  // used to be forget, so the record had no way back (#447). The logic is
  // in hooks/useReopenAgent.ts.
  const { reopen, reopening, errors } = useReopenAgent();
  if (archivedAgents.length === 0) {
    return standalone ? <Muted>{t('fleet.archive.empty')}</Muted> : null;
  }

  return (
    <Section title={t('commandCenter.archived', { count: archivedAgents.length })}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 4,
          padding: '2px 8px 1px', border: 'none', cursor: 'pointer',
          background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
          fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-900)',
          marginBottom: open ? 6 : 0
        }}
      >{open ? '▾' : '▸'} {open ? t('commandCenter.hideClosed') : t('commandCenter.showClosed')}</button>
      {open && archivedAgents.map((a) => (
        <div key={a.id} style={{
          display: 'flex', flexDirection: 'column', gap: 4,
          padding: 6, marginBottom: 6, opacity: 0.7,
          background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{
              width: 24, height: 24, background: `var(--cth-${a.accent}-light)`,
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
              display: 'flex', alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden', flexShrink: 0
            }}>
              <SpritePortrait character={a.character} scale={1} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-700)' }}>{a.name}</div>
              <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', wordBreak: 'break-all' }}><bdi>{a.cwd}</bdi></div>
            </div>
            {/* God has its own boot path (useHive); only workers reopen here. */}
            {!a.isGod && (
              <PixelButton
                size="sm"
                onClick={() => void reopen(a)}
                disabled={reopening !== null}
                title={t('commandCenter.reopenTitle')}
              >{reopening === a.id ? t('commandCenter.reopening') : t('commandCenter.reopen')}</PixelButton>
            )}
            <button
              onClick={() => removeArchivedAgent(a.id)}
              title={t('commandCenter.forgetTitle')}
              aria-label={t('commandCenter.forgetTitle')}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--cth-ink-500)', flexShrink: 0 }}
            ><Icon name="x" /></button>
          </div>
          {errors[a.id] && (
            <div style={{ fontSize: 11, color: 'var(--cth-coral)', wordBreak: 'break-word' }}>{errors[a.id]}</div>
          )}
        </div>
      ))}
    </Section>
  );
}
