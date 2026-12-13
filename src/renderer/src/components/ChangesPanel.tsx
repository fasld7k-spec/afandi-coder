import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { fileStats, hunkKey, type DiffFile, type DiffHunk } from '@shared/diffModel';
import { formatAgo } from '@shared/ago';
import { useFmtNum } from '@/design/digits';
import { PixelButton } from './PixelButton';
import './changes.css';

/**
 * The Changes pane and the Rewind list (main/checkpoints.ts), in one dialog:
 *  - Changes: the agent's folder against its base (its worktree's base branch, HEAD, or the
 *    checkpoint at the card's start), by file and hunk, each with Accept (mark reviewed) and Revert.
 *  - Rewind: the checkpoints taken as each turn began; pick one, see the files, restore them. The
 *    folder is checkpointed first, so a restore can be undone. Refused while the agent is mid-turn.
 * Code reads left to right whatever the UI language: every path and diff line is dir="ltr".
 */

type BaseSpec = { kind: 'auto' } | { kind: 'checkpoint'; id: string } | { kind: 'since'; at: number };
type ReviewFile = DiffFile & { accepted: boolean; acceptedHunks: boolean[]; big?: true };
type ReviewOk = { ok: true; base: { kind: 'branch' | 'head' | 'checkpoint'; label: string; at?: number }; files: ReviewFile[]; truncated: boolean };
type Checkpoint = { id: string; at: number; prompt?: string; reason: string; files: string[] };
type Entry = { path: string; status: 'added' | 'deleted' | 'modified'; big?: true };

export interface ChangesButtonProps {
  agentId: string;
  /** A card's start (epoch ms): compare against the checkpoint taken then. */
  sinceMs?: number;
  className?: string;
}

/** The entry point: a small button that opens the dialog. */
export function ChangesButton({ agentId, sinceMs, className }: ChangesButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // One object per start time: the dialog reloads when the base changes, not on every render.
  const base = useMemo<BaseSpec>(() => (sinceMs ? { kind: 'since', at: sinceMs } : { kind: 'auto' }), [sinceMs]);
  return (
    <>
      <button type="button" className={className ?? 'mc-changes-open'} onClick={() => setOpen(true)} title={t('changes.openTitle', { defaultValue: 'Review the changes and rewind' })}>
        {t('changes.open', { defaultValue: 'Changes' })}
      </button>
      {open && <ChangesDialog agentId={agentId} base={base} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ChangesDialog({ agentId, base, onClose }: { agentId: string; base: BaseSpec; onClose: () => void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'changes' | 'rewind'>('changes');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="mc-changes-scrim" onClick={onClose}>
      <div className="mc-changes-dialog" role="dialog" aria-modal="true" aria-label={t('changes.title', { defaultValue: 'Changes' })} onClick={(e) => e.stopPropagation()}>
        <header className="mc-changes-head">
          <div className="mc-changes-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'changes'} onClick={() => setTab('changes')}>{t('changes.tabChanges', { defaultValue: 'Changes' })}</button>
            <button type="button" role="tab" aria-selected={tab === 'rewind'} onClick={() => setTab('rewind')}>{t('changes.tabRewind', { defaultValue: 'Rewind' })}</button>
          </div>
          <button type="button" className="mc-changes-close" onClick={onClose} aria-label={t('common.close', { defaultValue: 'Close' })}>×</button>
        </header>
        <div className="mc-changes-body">
          {tab === 'changes' ? <ReviewView agentId={agentId} base={base} /> : <RewindView agentId={agentId} />}
        </div>
      </div>
    </div>
  );
}

/** Said when a write was refused because the agent is mid-turn, with the way out. */
function BusyNote({ agentId, onRetry }: { agentId: string; onRetry: () => void }) {
  const { t } = useTranslation();
  const [stopping, setStopping] = useState(false);
  return (
    <div className="mc-changes-note" data-tone="warn" role="alert">
      <span>{t('changes.busy', { defaultValue: 'The agent is in the middle of a turn. Stop it first, then try again.' })}</span>
      <PixelButton size="sm" variant="secondary" disabled={stopping} onClick={async () => { setStopping(true); try { await window.cth.controlHalt(agentId); } finally { setStopping(false); } }}>
        {t('changes.stopAgent', { defaultValue: 'Stop the agent' })}
      </PixelButton>
      <PixelButton size="sm" variant="ghost" onClick={onRetry}>{t('changes.retry', { defaultValue: 'Try again' })}</PixelButton>
    </div>
  );
}

function errorWords(t: TFunction, error: string): string {
  const known: Record<string, string> = {
    'no-checkpoint': 'No checkpoint covers that point yet. Checkpoints are taken as each turn begins.',
    'no-cwd': 'This agent has no working folder the app can read.',
    'no-store': 'Nothing is recorded for this agent yet.',
    'cwd-changed': 'The agent works in another folder now.',
    stale: 'The file changed since this view was read. Refresh and try again.',
    'not-text': 'This file is not plain text, so it cannot be changed hunk by hunk.',
    'could-not-save-current': 'The current state could not be saved first, so nothing was restored.',
    'not-recorded': 'No checkpoint was taken: the folder is too large, or not one Afandi Coder records.'
  };
  return known[error] ? t(`changes.error.${error}`, { defaultValue: known[error] }) : t('changes.error.other', { defaultValue: 'That did not work: {{error}}', error });
}

// ─── Changes ─────────────────────────────────────────────────────────────────

function ReviewView({ agentId, base }: { agentId: string; base: BaseSpec }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const [data, setData] = useState<ReviewOk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await window.cth.changesReview(agentId, base);
      if (r.ok) { setData(r as ReviewOk); setError(null); } else { setError((r as { error: string }).error); }
    } catch (e) { setError(String(e)); } finally { setLoading(false); }
  }, [agentId, base]);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(false);
    const r = await fn();
    if (!r.ok) { if (r.error === 'busy') setBusy(true); else setError(r.error ?? 'failed'); return; }
    await load();
  };
  const accept = (path: string, hunk?: DiffHunk) => act(() => window.cth.changesAccept(agentId, path, hunk ? { key: hunkKey(path, hunk) } : undefined));
  const revert = (path: string, hunk?: DiffHunk) => act(() => window.cth.changesRevert(agentId, base, path, hunk ? { key: hunkKey(path, hunk) } : undefined));

  const baseWord = data ? (data.base.kind === 'branch'
    ? t('changes.baseBranch', { defaultValue: 'Against the branch {{branch}}', branch: data.base.label })
    : data.base.kind === 'head'
      ? t('changes.baseHead', { defaultValue: 'Against the last commit' })
      : t('changes.baseCheckpoint', { defaultValue: 'Since {{when}}', when: data.base.at ? new Date(data.base.at).toLocaleString() : '' })) : '';
  const totals = useMemo(() => (data?.files ?? []).reduce((acc, f) => { const s = fileStats(f); return { added: acc.added + s.added, removed: acc.removed + s.removed }; }, { added: 0, removed: 0 }), [data]);

  return (
    <div className="mc-changes-review">
      <div className="mc-changes-bar">
        <span className="mc-changes-base">{baseWord}</span>
        {data && <span className="mc-changes-count">{t('changes.fileCount', { defaultValue: '{{n}} files', count: data.files.length, n: fmt(data.files.length) })} <span className="mc-diff-add">+{fmt(totals.added)}</span> <span className="mc-diff-del">−{fmt(totals.removed)}</span></span>}
        <PixelButton size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>{t('changes.refresh', { defaultValue: 'Refresh' })}</PixelButton>
      </div>
      {busy && <BusyNote agentId={agentId} onRetry={() => setBusy(false)} />}
      {error && <div className="mc-changes-note" data-tone="danger" role="alert">{errorWords(t, error)}</div>}
      {data?.truncated && <div className="mc-changes-note" data-tone="warn">{t('changes.truncated', { defaultValue: 'The diff is too large to show in full.' })}</div>}
      {loading && !data && <div className="mc-changes-empty">{t('changes.loading', { defaultValue: 'Reading the changes…' })}</div>}
      {data && data.files.length === 0 && <div className="mc-changes-empty">{t('changes.none', { defaultValue: 'No changes.' })}</div>}
      {data?.files.map((f) => <FileDiff key={f.path} file={f} onAccept={accept} onRevert={revert} />)}
    </div>
  );
}

/** A button that asks once more before it acts. */
function ConfirmButton({ label, confirmLabel, onConfirm, variant = 'secondary' }: { label: string; confirmLabel: string; onConfirm: () => void; variant?: 'secondary' | 'destructive' | 'ghost' }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const id = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(id); }, [armed]);
  return (
    <PixelButton size="sm" variant={armed ? 'destructive' : variant} onClick={() => { if (armed) { setArmed(false); onConfirm(); } else setArmed(true); }}>
      {armed ? confirmLabel : label}
    </PixelButton>
  );
}

function FileDiff({ file, onAccept, onRevert }: { file: ReviewFile; onAccept: (p: string, h?: DiffHunk) => void; onRevert: (p: string, h?: DiffHunk) => void }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const [open, setOpen] = useState(!file.accepted);
  const s = fileStats(file);
  return (
    <section className="mc-diff-file" data-accepted={file.accepted || undefined}>
      <div className="mc-diff-file-head">
        <button type="button" className="mc-diff-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'}</button>
        <span className="mc-diff-status" data-status={file.status}>{t(`changes.status.${file.status}`, { defaultValue: file.status })}</span>
        <bdi className="mc-diff-path" dir="ltr" title={file.path}>{file.path}</bdi>
        <span className="mc-diff-stat"><span className="mc-diff-add">+{fmt(s.added)}</span> <span className="mc-diff-del">−{fmt(s.removed)}</span></span>
        {file.accepted && <span className="mc-diff-reviewed">{t('changes.reviewed', { defaultValue: 'Reviewed' })}</span>}
        <span className="mc-diff-actions">
          {!file.accepted && <PixelButton size="sm" variant="ghost" onClick={() => onAccept(file.path)}>{t('changes.accept', { defaultValue: 'Accept' })}</PixelButton>}
          <ConfirmButton label={t('changes.revertFile', { defaultValue: 'Revert file' })} confirmLabel={t('changes.revertConfirm', { defaultValue: 'Revert? Click again' })} onConfirm={() => onRevert(file.path)} />
        </span>
      </div>
      {open && (
        file.big ? <div className="mc-changes-empty">{t('changes.big', { defaultValue: 'Too large to show.' })}</div>
          : file.binary ? <div className="mc-changes-empty">{t('changes.binary', { defaultValue: 'A binary file: no text to show.' })}</div>
            : file.hunks.map((h, i) => (
              <HunkView key={i} hunk={h} accepted={file.acceptedHunks[i]} onAccept={() => onAccept(file.path, h)} onRevert={() => onRevert(file.path, h)} />
            ))
      )}
    </section>
  );
}

function HunkView({ hunk, accepted, onAccept, onRevert }: { hunk: DiffHunk; accepted: boolean; onAccept: () => void; onRevert: () => void }) {
  const { t } = useTranslation();
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  return (
    <div className="mc-diff-hunk" data-accepted={accepted || undefined}>
      <div className="mc-diff-hunk-head">
        <code dir="ltr">@@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount} @@ {hunk.section}</code>
        <span className="mc-diff-actions">
          {accepted ? <span className="mc-diff-reviewed">{t('changes.reviewed', { defaultValue: 'Reviewed' })}</span>
            : <PixelButton size="sm" variant="ghost" onClick={onAccept}>{t('changes.accept', { defaultValue: 'Accept' })}</PixelButton>}
          <ConfirmButton variant="ghost" label={t('changes.revert', { defaultValue: 'Revert' })} confirmLabel={t('changes.revertConfirm', { defaultValue: 'Revert? Click again' })} onConfirm={onRevert} />
        </span>
      </div>
      <div className="mc-diff-lines" dir="ltr" role="table">
        {hunk.lines.map((l, i) => {
          const o = l.kind === 'add' ? '' : String(oldNo++);
          const n = l.kind === 'del' ? '' : String(newNo++);
          return (
            <div key={i} className="mc-diff-line" data-kind={l.kind} role="row">
              <span className="mc-diff-no" role="cell">{o}</span>
              <span className="mc-diff-no" role="cell">{n}</span>
              <span className="mc-diff-mark" role="cell" aria-hidden>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
              <span className="mc-diff-text" role="cell">{l.text.replace(/\r$/, '')}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Rewind ──────────────────────────────────────────────────────────────────

function RewindView({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const [list, setList] = useState<Checkpoint[] | null>(null);
  const [picked, setPicked] = useState<{ cp: Checkpoint; files: Entry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState<{ restored: number; skipped: number; undoId: string | null } | null>(null);
  const load = useCallback(async () => { try { setList(await window.cth.checkpointsList(agentId) as Checkpoint[]); } catch (e) { setError(String(e)); } }, [agentId]);
  useEffect(() => { void load(); }, [load]);

  const pick = async (cp: Checkpoint) => {
    setError(null); setDone(null); setBusy(false);
    const r = await window.cth.checkpointsPreview(agentId, cp.id);
    if (!r.ok) { setError((r as { error: string }).error); return; }
    setPicked({ cp, files: (r as { files: Entry[] }).files });
  };
  const restore = async (id: string) => {
    setWorking(true); setError(null); setBusy(false);
    try {
      const r = await window.cth.checkpointsRestore(agentId, id);
      if (!r.ok) { const err = (r as { error: string }).error; if (err === 'busy') setBusy(true); else setError(err); return; }
      const ok = r as { restored: string[]; skipped: string[]; undoId: string | null };
      setDone({ restored: ok.restored.length, skipped: ok.skipped.length, undoId: ok.undoId });
      setPicked(null);
      await load();
    } finally { setWorking(false); }
  };

  const now = Date.now();
  return (
    <div className="mc-rewind">
      <div className="mc-changes-bar">
        <p className="mc-changes-hint" style={{ flex: 1 }}>{t('rewind.hint', { defaultValue: 'A checkpoint of the folder is taken as each turn begins. The newest 50 are kept.' })}</p>
        <PixelButton size="sm" variant="ghost" disabled={working} onClick={async () => {
          setWorking(true);
          try { const r = await window.cth.checkpointsSnapshot(agentId); if (!r.ok) setError((r as { error: string }).error); await load(); } finally { setWorking(false); }
        }}>{t('rewind.snapshotNow', { defaultValue: 'Checkpoint now' })}</PixelButton>
      </div>
      {busy && <BusyNote agentId={agentId} onRetry={() => setBusy(false)} />}
      {error && <div className="mc-changes-note" data-tone="danger" role="alert">{errorWords(t, error)}</div>}
      {done && (
        <div className="mc-changes-note" data-tone="ok" role="status">
          <span>{t('rewind.restored', { defaultValue: 'Restored {{n}} files.', n: fmt(done.restored) })}{done.skipped > 0 ? ' ' + t('rewind.skipped', { defaultValue: '{{n}} could not be written.', n: fmt(done.skipped) }) : ''}</span>
          {done.undoId && <PixelButton size="sm" variant="secondary" disabled={working} onClick={() => void restore(done.undoId!)}>{t('rewind.undo', { defaultValue: 'Undo the restore' })}</PixelButton>}
        </div>
      )}
      {picked && (
        <div className="mc-rewind-confirm" role="alertdialog" aria-label={t('rewind.confirmTitle', { defaultValue: 'Restore files to this point?' })}>
          <h3>{t('rewind.confirmTitle', { defaultValue: 'Restore files to this point?' })}</h3>
          {picked.files.length === 0
            ? <p>{t('rewind.nothing', { defaultValue: 'The folder already matches this point.' })}</p>
            : (
              <>
                <p>{t('rewind.confirmBody', { defaultValue: 'These {{n}} files go back to how they were at {{when}}. The current state is saved first, so you can undo this.', n: fmt(picked.files.length), when: new Date(picked.cp.at).toLocaleString() })}</p>
                <ul className="mc-rewind-files">
                  {picked.files.slice(0, 200).map((f) => (
                    <li key={f.path}><span className="mc-diff-status" data-status={f.status}>{t(`rewind.will.${f.status}`, { defaultValue: f.status === 'added' ? 'remove' : f.status === 'deleted' ? 'bring back' : 'restore' })}</span> <bdi dir="ltr">{f.path}</bdi></li>
                  ))}
                  {picked.files.length > 200 && <li>{t('rewind.more', { defaultValue: '…and {{n}} more', n: fmt(picked.files.length - 200) })}</li>}
                </ul>
              </>
            )}
          <div className="mc-rewind-buttons">
            <PixelButton size="sm" variant="secondary" onClick={() => setPicked(null)}>{t('common.cancel', { defaultValue: 'Cancel' })}</PixelButton>
            {picked.files.length > 0 && (
              <PixelButton size="sm" variant="destructive" disabled={working} onClick={() => void restore(picked.cp.id)}>
                {t('rewind.restore', { defaultValue: 'Restore files to this point' })}
              </PixelButton>
            )}
          </div>
        </div>
      )}
      {list && list.length === 0 && <div className="mc-changes-empty">{t('rewind.empty', { defaultValue: 'No checkpoints yet. One is taken when the agent starts its next turn.' })}</div>}
      <ol className="mc-rewind-list">
        {list?.map((cp) => (
          <li key={cp.id} className="mc-rewind-item" data-picked={picked?.cp.id === cp.id || undefined}>
            <button type="button" onClick={() => void pick(cp)}>
              <span className="mc-rewind-time" title={new Date(cp.at).toLocaleString()}>{fmt(formatAgo(cp.at, now))}</span>
              <span className="mc-rewind-prompt" dir="auto">{cp.reason === 'before-restore' ? t('rewind.beforeRestore', { defaultValue: 'Before a restore' }) : cp.prompt ?? t('rewind.noPrompt', { defaultValue: '(no prompt)' })}</span>
              {cp.files.length > 0 && (
                <span className="mc-rewind-files-line" dir="ltr" title={cp.files.join('\n')}>
                  {cp.files.slice(0, 3).join(', ')}{cp.files.length > 3 ? ` +${cp.files.length - 3}` : ''}
                </span>
              )}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
