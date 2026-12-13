import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { prefillOrder } from '@/inbox/useInbox';
import { PixelButton } from '@/components/PixelButton';

/**
 * IMPORT A GITHUB ISSUE onto the board (blueprint 3.7: GitHub issues are a
 * source on the board). The chip in the board's filter bar opens a small sheet:
 * pick one of the registered repos, fetch its open issues (the Command Center's
 * `window.cth.githubIssues`), and "Send to god" puts the issue in the order line,
 * addressed to the orchestrator, who turns it into cards. Nothing is sent on its
 * own: the person reads the order and presses Enter, the same path as every
 * other order (and the classic Command Center's "assign", which also goes
 * through the god).
 */

interface Issue {
  number: number;
  title: string;
  body: string;
  url: string;
  labels: string[];
}

const BODY_CHARS = 200;
const MAX_ISSUES = 10;

const panel: CSSProperties = {
  position: 'absolute', insetBlockStart: 'calc(100% + 4px)', insetInlineEnd: 0, zIndex: 20,
  width: 360, maxWidth: 'calc(100vw - 32px)', maxHeight: 420, overflowY: 'auto',
  display: 'flex', flexDirection: 'column', gap: 8, padding: 12,
  background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-2)', color: 'var(--mc-text-1)',
  fontSize: 'var(--mc-fs-small)', textAlign: 'start'
};
const row: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 4, paddingBlock: 6, paddingInline: 8,
  boxShadow: 'inset 0 0 0 1px var(--mc-divider)'
};
const muted: CSSProperties = { color: 'var(--mc-text-3)', margin: 0 };
const label: CSSProperties = {
  fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', paddingInline: 4,
  background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--mc-divider)', color: 'var(--mc-text-2)'
};

export function IssueImport() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [repos, setRepos] = useState<string[]>([]);
  const [repo, setRepo] = useState('');
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLSpanElement>(null);

  // The registered repos, read when the sheet opens.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void Promise.resolve(window.cth.getConfig())
      .then((c) => { if (alive) setRepos(Array.isArray(c?.registeredRepos) ? c.registeredRepos : []); })
      .catch(() => { if (alive) setRepos([]); });
    return () => { alive = false; };
  }, [open]);

  // Escape or a click elsewhere closes it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && e.target instanceof Node && !boxRef.current.contains(e.target)) setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  const chosen = repo || repos[0] || '';

  const fetchIssues = async () => {
    if (!chosen || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await window.cth.githubIssues(chosen);
      if (res.ok) setIssues((res.issues ?? []).slice(0, MAX_ISSUES));
      else { setIssues([]); setError(res.error ?? t('board.issues.failed')); }
    } catch (e) {
      setIssues([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const send = (issue: Issue) => {
    prefillOrder(t('board.issues.orderText', {
      number: issue.number,
      title: issue.title,
      body: (issue.body ?? '').slice(0, BODY_CHARS),
      url: issue.url
    }));
    setOpen(false);
  };

  return (
    <span ref={boxRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        className="mc-board-chip"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
      >
        {t('board.issues.import')}
      </button>
      {open && (
        <div role="dialog" aria-label={t('board.issues.title')} style={panel}>
          <strong>{t('board.issues.title')}</strong>
          {repos.length === 0 ? (
            <p style={muted}>{t('commandCenter.noRepos')}</p>
          ) : (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <select
                className="mc-board-select"
                value={chosen}
                aria-label={t('board.issues.repo')}
                onChange={(e) => { setRepo(e.target.value); setIssues(null); setError(null); }}
                style={{ flex: 1, minWidth: 0 }}
              >
                {repos.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
              <PixelButton variant="primary" size="sm" onClick={() => { void fetchIssues(); }} disabled={loading}>
                {loading ? t('commandCenter.fetching') : t('commandCenter.fetchIssues')}
              </PixelButton>
            </div>
          )}
          {error && <p style={{ ...muted, color: 'var(--mc-text-2)', wordBreak: 'break-word' }} role="alert">{error}</p>}
          {!error && !loading && issues !== null && issues.length === 0 && <p style={muted}>{t('board.issues.none')}</p>}
          {(issues ?? []).map((issue) => (
            <div key={issue.number} style={row}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }} dir="auto">
                  <bdi><strong>#{issue.number}</strong></bdi> {issue.title}
                </span>
                <PixelButton variant="secondary" size="sm" onClick={() => send(issue)}>
                  {t('board.issues.toGod')}
                </PixelButton>
              </div>
              {issue.labels.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {issue.labels.map((l) => <span key={l} style={label}><bdi>{l}</bdi></span>)}
                </div>
              )}
            </div>
          ))}
          <p style={muted}>{t('board.issues.hint')}</p>
        </div>
      )}
    </span>
  );
}
