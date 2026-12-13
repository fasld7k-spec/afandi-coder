// The colour of the provider account an agent spends from (shared/accountColors.ts): a dot
// for rows (the sidebar, the Employees table, whose cell already names the engine), and the
// legend over the table, a chip with each account's name. Every one says "Shared quota:
// <account>" on hover.

import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { accountCss, type AccountSwatch } from '@shared/accountColors';
import { accountSwatchList, swatchForAgent, useAccountsVersion } from '@/store/accountColors';

type AgentLike = { id: string; provider?: string; command?: string };

/** The agent's account swatch, re-read when config's accounts change. */
export function useAgentAccount(agent: AgentLike | null | undefined): AccountSwatch | null {
  useAccountsVersion();
  return agent ? swatchForAgent(agent) : null;
}

export function useSharedQuotaTitle(): (s: AccountSwatch) => string {
  const { t } = useTranslation();
  return (s) => t('accountColor.sharedQuota', { account: s.label, defaultValue: 'Shared quota: {{account}}' });
}

/** A small round mark in the account's colour. */
export function AccountDot({ swatch, size = 8, style }: { swatch: AccountSwatch; size?: number; style?: CSSProperties }) {
  const title = useSharedQuotaTitle()(swatch);
  return (
    <span
      role="img"
      aria-label={title}
      title={title}
      data-account={swatch.key}
      style={{
        display: 'inline-block', width: size, height: size, flexShrink: 0, borderRadius: '50%',
        background: accountCss(swatch), boxShadow: 'inset 0 0 0 1px rgba(0, 0, 0, 0.18)', ...style
      }}
    />
  );
}

/** The account's name on a tint of its colour, with a stripe of the colour itself (the key the legend gives the dots). */
function AccountChip({ swatch }: { swatch: AccountSwatch }) {
  const title = useSharedQuotaTitle()(swatch);
  const c = accountCss(swatch);
  return (
    <span
      title={title}
      data-account={swatch.key}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, paddingInline: 6, maxWidth: 140,
        fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)', color: 'var(--mc-text-2)',
        borderInlineStart: `3px solid ${c}`,
        background: `color-mix(in srgb, ${c} 16%, var(--cth-cream-50))`
      }}
    >
      <bdi style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{swatch.label}</bdi>
    </span>
  );
}

/** "Shared quotas:" and one chip per account that has an agent here, with how many. */
export function AccountLegend({ agents }: { agents: readonly AgentLike[] }) {
  const { t } = useTranslation();
  useAccountsVersion();
  const count = new Map<string, number>();
  for (const a of agents) {
    const s = swatchForAgent(a);
    if (s) count.set(s.key, (count.get(s.key) ?? 0) + 1);
  }
  const used = accountSwatchList().filter((s) => count.has(s.key));
  if (!used.length) return null;
  return (
    <div data-account-legend style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingBlock: 4, paddingInline: 12 }}>
      <span style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' }}>
        {t('accountColor.legend', { defaultValue: 'Shared quotas' })}
      </span>
      {used.map((s) => (
        <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
          <AccountChip swatch={s} />
          <span style={{ fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', color: 'var(--mc-text-3)' }}>
            <bdi>×{count.get(s.key)}</bdi>
          </span>
        </span>
      ))}
    </div>
  );
}
