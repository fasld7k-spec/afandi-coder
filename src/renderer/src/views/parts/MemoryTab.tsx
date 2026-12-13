import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from '@/components/PixelButton';
import { useStore } from '@/store/store';
import { isComposingKey } from '@shared/imeGuard';
import { Muted, Pre, Scroll, Section, Select, textareaStyle } from './panelBits';

export interface MemoryTabProps {
  /** Whose memory file shows first. Defaults to the orchestrator. */
  godId?: string;
  /** Controlled selection (the Command Center's graph tab jumps to an agent). */
  who?: string;
  onWho?: (id: string) => void;
}

/**
 * The memory tab (moved out of CommandCenterPanel.tsx in the fleet split,
 * blueprint 3.7): full-text search over the hive's files, semantic search over
 * memory, and one agent's memory file. Takes no props where it stands alone
 * (the Knowledge view); the Command Center passes its god id and the graph
 * tab's controlled selection.
 */
export function MemoryTab({ godId, who: controlledWho, onWho }: MemoryTabProps = {}) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const fallbackId = godId ?? agents.find((a) => a.isGod)?.id ?? agents[0]?.id ?? '';
  // Selection is controllable from the graph tab; falls back to local state.
  const [internalWho, setInternalWho] = useState<string | null>(null);
  const who = controlledWho ?? internalWho ?? fallbackId;
  const setWho = onWho ?? setInternalWho;
  const [mem, setMem] = useState('');
  const [query, setQuery] = useState('');
  const [searchOut, setSearchOut] = useState('');
  const [busy, setBusy] = useState(false);
  // Full-text search across hive files (board, tasks, memory) — additive.
  const [textQuery, setTextQuery] = useState('');
  const [textResults, setTextResults] = useState<Array<{ source: string; excerpt: string }>>([]);
  const [textSearched, setTextSearched] = useState(false);
  const [textBusy, setTextBusy] = useState(false);

  useEffect(() => {
    if (!who) { setMem(''); return; }
    window.cth.hiveMemory(who).then(setMem).catch(() => setMem(''));
  }, [who]);

  const search = async () => {
    if (!query.trim()) return;
    setBusy(true);
    try {
      const res = await window.cth.searchMemory(query.trim());
      setSearchOut(res.ok ? (res.output || t('commandCenter.searchNoMatch')) : `${t('commandCenter.dispatchFailed', { error: res.error })}`);
    } finally { setBusy(false); }
  };

  const textSearch = async () => {
    if (!textQuery.trim()) return;
    setTextBusy(true);
    try {
      const res = await window.cth.textSearch(textQuery.trim());
      setTextResults(res.ok ? res.results.slice(0, 10) : []);
    } catch { setTextResults([]); }
    finally { setTextBusy(false); setTextSearched(true); }
  };

  return (
    <Scroll>
      <Section title={t('commandCenter.textSearch')}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            value={textQuery}
            onChange={(e) => setTextQuery(e.target.value)}
            onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter') textSearch(); }}
            placeholder={t('commandCenter.textSearchPlaceholder')}
            style={{ ...textareaStyle, height: 30 }}
          />
          <PixelButton variant="primary" size="sm" onClick={textSearch} disabled={textBusy || !textQuery.trim()}>
            {textBusy ? '…' : t('common.search')}
          </PixelButton>
        </div>
        {textResults.length > 0 && (
          <div style={{ marginTop: 6 }}>
            {textResults.map((r, i) => (
              <div key={i} style={{ marginBottom: 4 }}>
                <div style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)' }}>{r.source}</div>
                <Pre>{r.excerpt}</Pre>
              </div>
            ))}
          </div>
        )}
        {textSearched && textResults.length === 0 && <Muted>{t('commandCenter.nothingMatched')}</Muted>}
      </Section>

      <Section title={t('commandCenter.semanticSearch')}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter') search(); }}
            placeholder={t('commandCenter.semanticPlaceholder')}
            style={{ ...textareaStyle, height: 30 }}
          />
          <PixelButton variant="primary" size="sm" onClick={search} disabled={busy || !query.trim()}>
            {busy ? '…' : t('common.search')}
          </PixelButton>
        </div>
        {searchOut && <Pre>{searchOut}</Pre>}
      </Section>

      <Section title={t('commandCenter.memoryFile')}>
        <Select value={who} onChange={setWho}>
          {agents.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
        </Select>
        <Pre>{mem || t('commandCenter.noMemory')}</Pre>
      </Section>
    </Scroll>
  );
}
