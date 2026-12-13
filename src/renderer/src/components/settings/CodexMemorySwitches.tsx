/**
 * Settings, Memory & Maintenance: a switch per Codex agent that copies what Codex remembers by itself into search.
 * Off for every agent until a person turns it on, because a Codex memory can hold a person's or a customer's
 * details. What is copied, from where, and why: shared/codexMemory.ts.
 *
 * Only Codex agents are listed, and nothing is drawn when there is none. Inside Settings a click is staged on the
 * page's one draft (redesign 2026-12, blueprint 3.12) and the footer Save applies it: on, the next mine pass writes
 * codex-memory.md; off, main removes it then. Drawn outside Settings (no draft), the switch acts at once.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HarnessConfig } from '@/store/config';
import { useStore } from '@/store/store';
import { codexMemoryOnList } from '@shared/codexMemory';
import { SettingSwitch } from './SettingSwitch';
import { useSettingsDraft } from './SettingsFrame';

const taskId = (agentId: string): string => `codexMemory:${agentId}`;

export function CodexMemorySwitches({ config }: { config: HarnessConfig }) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const codex = useMemo(() => agents.filter((a) => a.provider === 'codex'), [agents]);
  const [on, setOn] = useState<string[]>(() => codexMemoryOnList(config.agentCodexMemoryOn));
  useEffect(() => { setOn(codexMemoryOnList(config.agentCodexMemoryOn)); }, [config.agentCodexMemoryOn]);
  const [busy, setBusy] = useState<string | null>(null);
  const draft = useSettingsDraft();
  /** Staged switches, agent id to the state Save will set. */
  const [want, setWant] = useState<Record<string, boolean>>({});

  if (codex.length === 0) return null;

  const apply = (agentId: string, next: boolean): Promise<void> =>
    Promise.resolve()
      .then(() => window.cth.setAgentCodexMemory(agentId, next))
      .then((c) => {
        setOn(codexMemoryOnList(c?.agentCodexMemoryOn));
        setWant((w) => { const n = { ...w }; delete n[agentId]; return n; });
      });

  const flip = (agentId: string, next: boolean) => {
    if (draft) {
      const saved = on.includes(agentId);
      if (next === saved) {
        draft.setTask(taskId(agentId), null);
        setWant((w) => { const n = { ...w }; delete n[agentId]; return n; });
      } else {
        draft.setTask(taskId(agentId), () => apply(agentId, next));
        setWant((w) => ({ ...w, [agentId]: next }));
      }
      return;
    }
    setBusy(agentId);
    Promise.resolve()
      .then(() => window.cth.setAgentCodexMemory(agentId, next))
      .then((c) => setOn(codexMemoryOnList(c?.agentCodexMemoryOn)), () => undefined)
      .finally(() => setBusy(null));
  };

  return (
    <div data-codex-memory style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>{t('settings.memory.codex.title')}</span>
        <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>{t('settings.memory.codex.desc')}</span>
      </div>
      {codex.map((a) => {
        // A staged switch shows what Save will set; one the draft dropped (Undo) shows the saved state.
        const staged = draft?.hasTask(taskId(a.id)) === true && a.id in want;
        const isOn = staged ? want[a.id] : on.includes(a.id);
        return (
          <div
            key={a.id}
            data-codex-memory-agent={a.id}
            data-on={isOn ? '1' : '0'}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 10px',
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', background: 'var(--cth-cream-100)',
            }}
          >
            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--cth-ink-900)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
              <span style={{ fontSize: 11.5, color: 'var(--cth-ink-500)' }}>{staged ? t('settings.frame.onSave') : isOn ? t('settings.memory.codex.on') : t('settings.memory.codex.off')}</span>
            </span>
            <span style={{ opacity: busy === a.id ? 0.5 : 1 }}>
              <SettingSwitch on={isOn} disabled={busy === a.id} onChange={(v) => flip(a.id, v)} label={a.name} />
            </span>
          </div>
        );
      })}
    </div>
  );
}
