/**
 * THE INBOX (Mission Control, phase 3; blueprint 3.3): one prioritized list
 * of what wants the person, in the shell's inbox region (on the floor, a
 * drawer over it; office cleanup 2026-12-10: the one inbox, no stage view).
 * It replaces ASK ME there and the floating notices (degraded, stuck queue,
 * recovery, damaged file, tool version). Messages from the agents are in the
 * chat, not here (chat channel, spec section 5).
 *
 *   header   the title and the urgent count, Quiet 1h, the kind chips (a kind
 *            with nothing in it is not shown), Priority/Newest
 *   list     InboxItem rows, opened in place; pins first
 *   bulk     ticked questions -> "answer all with the recommended choice"
 *   footer   "Done today: N · Snoozed: M", the 30-day history, the key hints
 *
 * Keys (inboxKeys.ts) work only while focus is inside the panel and not in a
 * text field or a terminal. InboxCollapsed is the 56px column the region
 * folds to; it opens the panel as an overlay over the stage when a new P0
 * arrives while the region folded by itself ('auto'). Every number shown is
 * the urgent count (inboxCounts: P0 and P1), the same as the rail's.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useFmtNum } from '@/design/digits';
import { refreshTaskLedger, type HiveTask, type HumanQA } from '@/store/taskLedger';
import { openQuestion } from '@shared/humanAsk';
import { Icon, type IconName } from '@/components/Icon';
import { PixelButton } from '@/components/PixelButton';
import { askRef, sendAnswerNotice } from '@/components/askMeActions';
import { dismissAllAtOnce, type DismissAllResult } from '@/components/askMeBulk';
import { composeAnswer, normalizeHumanQA, rawChosen } from '@/components/humanQuestion';
import { typingTarget } from '@/shell/OverlayHost';
import { HISTORY_DAYS, type InboxEntry } from './inboxModel';
import { inboxKeyAction, type InboxKeyAction } from './inboxKeys';
import { INBOX_FILTERS, inboxCounts, matchesFilter, useArrivals, useInbox, type InboxApi, type InboxFilter } from './useInbox';
import { ageText, entryTitle, InboxItem, type InboxItemHandle } from './InboxItem';
import { MorningBrief } from '@/shell/MorningBrief';
import { INBOX_FOCUS_EVENT, takeInboxFocus } from './inboxFocus';
import './inbox.css';

export interface InboxPanelProps {
  /** Shown as the fold button in the region's header. */
  onFold?: () => void;
  /** Shown as a close button (the overlay). Esc closes too. */
  onClose?: () => void;
  variant?: 'region' | 'float';
  /** Take focus on mount (the P0 overlay): the list, so the keys work at once. */
  autoFocus?: boolean;
}

type Pending = { id: string; action: InboxKeyAction['type'] };

export function InboxPanel({ onFold, onClose, variant = 'region', autoFocus }: InboxPanelProps) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const inbox = useInbox();
  const counts = useMemo(() => inboxCounts(inbox.items), [inbox.items]);
  const shown = useMemo(() => inbox.items.filter((e) => matchesFilter(e.kind, inbox.filter)), [inbox.items, inbox.filter]);
  const { fresh } = useArrivals(inbox.items, inbox.notifies, inbox.ready);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [snoozeFor, setSnoozeFor] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [showHistory, setShowHistory] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<DismissAllResult | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!autoFocus) return;
    const id = window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(id);
  }, [autoFocus]);

  // "Go to the inbox" (the rail's row, G I, the palette...) focuses the region's
  // list: asked before it mounted (it was folded), or while it is open.
  useEffect(() => {
    if (variant !== 'region') return;
    let frame = 0;
    const take = (): void => {
      if (!takeInboxFocus()) return;
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    };
    take();
    window.addEventListener(INBOX_FOCUS_EVENT, take);
    return () => { window.removeEventListener(INBOX_FOCUS_EVENT, take); window.cancelAnimationFrame(frame); };
  }, [variant]);

  const active = shown.find((e) => e.id === activeId)?.id ?? shown[0]?.id ?? null;
  const activeEntry = active ? shown.find((e) => e.id === active) : undefined;

  // Ticks on items that left the list go with them.
  useEffect(() => {
    setChecked((cur) => {
      if (!cur.size) return cur;
      const next = new Set([...cur].filter((id) => shown.some((e) => e.id === id)));
      return next.size === cur.size ? cur : next;
    });
  }, [shown]);

  /* ---- the open rows' handles, for the keys --------------------------- */
  const handles = useRef(new Map<string, InboxItemHandle>());
  const registers = useRef(new Map<string, (h: InboxItemHandle | null) => void>());
  const pending = useRef<Pending | null>(null);
  const runOn = useCallback((h: InboxItemHandle, action: InboxKeyAction['type']): void => {
    if (action === 'approve') h.approve?.();
    else if (action === 'reject') h.reject?.();
    else if (action === 'reply') h.reply?.();
    else if (action === 'send') h.send?.();
  }, []);
  const registerFor = useCallback((id: string) => {
    let fn = registers.current.get(id);
    if (!fn) {
      fn = (h: InboxItemHandle | null) => {
        if (!h) { handles.current.delete(id); return; }
        handles.current.set(id, h);
        const p = pending.current;
        if (p && p.id === id) {
          pending.current = null;
          window.setTimeout(() => runOn(h, p.action), 0);
        }
      };
      registers.current.set(id, fn);
    }
    return fn;
  }, [runOn]);

  const focusRow = useCallback((id: string) => {
    window.requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      const el = [...root.querySelectorAll<HTMLElement>('[data-inbox-row]')].find((b) => b.dataset.inboxRow === id);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: 'nearest' });
    });
  }, []);

  const moveFrom = (id: string, delta: 1 | -1): string | null => {
    const i = shown.findIndex((e) => e.id === id);
    if (i < 0) return shown[0]?.id ?? null;
    const j = Math.max(0, Math.min(shown.length - 1, i + delta));
    return shown[j]?.id ?? null;
  };

  /** The row after `id` (or before it, at the end): where the cursor goes when it leaves. */
  const neighbour = (id: string): string | null => {
    const i = shown.findIndex((e) => e.id === id);
    if (i < 0) return null;
    return shown[i + 1]?.id ?? shown[i - 1]?.id ?? null;
  };

  const archiveEntry = (entry: InboxEntry): void => {
    if (!inbox.canArchive(entry)) return;
    const next = neighbour(entry.id);
    inbox.archive(entry);
    if (expandedId === entry.id) setExpandedId(null);
    if (next) { setActiveId(next); focusRow(next); }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented) return;
    const typing = typingTarget(e.target);
    // Enter and Space open a row only on the row itself or the list; on any
    // other control (Send, a choice, Pin, a chip...) they press that control.
    const el = e.target instanceof Element ? e.target : null;
    const onRow = !!el && (!!el.closest('[data-inbox-row]') || el === listRef.current);
    const onControl = !onRow && !!el?.closest('button, a[href], [role="button"], [role="menuitem"], [role="radio"], [role="checkbox"], [role="option"], [role="tab"]');
    const action = inboxKeyAction(
      { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing },
      { typing, onControl, snoozeMenuOpen: !!active && snoozeFor === active, expanded: !!active && expandedId === active }
    );
    if (!action) return;
    // The history lists no live rows: only Esc means anything there.
    if (showHistory && action.type !== 'close') return;
    const consume = (): void => { e.preventDefault(); e.stopPropagation(); };

    if (action.type === 'close') {
      if (typing === 'field') {
        (e.target as HTMLElement).blur?.();
        if (active) focusRow(active);
        consume();
      } else if (snoozeFor) { setSnoozeFor(null); consume(); }
      else if (showHistory) { setShowHistory(false); consume(); }
      else if (expandedId) { const id = expandedId; setExpandedId(null); focusRow(id); consume(); }
      else if (onClose) { onClose(); consume(); }
      return;
    }
    if (!active || !activeEntry) return;
    consume();
    switch (action.type) {
      case 'move': {
        const next = moveFrom(active, action.delta);
        if (next) { setActiveId(next); setSnoozeFor(null); focusRow(next); }
        return;
      }
      case 'toggle':
        setExpandedId((cur) => (cur === active ? null : active));
        setSnoozeFor(null);
        return;
      case 'pick':
        handles.current.get(active)?.pick?.(action.index);
        return;
      case 'send':
      case 'approve':
      case 'reject':
      case 'reply': {
        const h = handles.current.get(active);
        if (h && expandedId === active) { runOn(h, action.type); return; }
        if (action.type === 'send') return;
        pending.current = { id: active, action: action.type };
        setExpandedId(active);
        return;
      }
      case 'archive':
        archiveEntry(activeEntry);
        return;
      case 'snoozeMenu':
        setExpandedId(active);
        setSnoozeFor((cur) => (cur === active ? null : active));
        return;
      case 'snooze': {
        // A choice that cannot apply (no busy agent to wait out) keeps the menu open.
        if (!inbox.snoozeUsable(activeEntry, action.choice)) return;
        const next = neighbour(active);
        inbox.snooze(activeEntry, action.choice);
        setSnoozeFor(null);
        if (next) { setActiveId(next); focusRow(next); }
        return;
      }
      case 'pin':
        inbox.togglePin(active);
        return;
      default:
        return;
    }
  };

  /* ---- bulk: answer every ticked question with its recommended choice --- */
  const answerAllRecommended = async (): Promise<void> => {
    const picked = shown.filter((e) => checked.has(e.id) && e.taskId);
    const tasks = picked
      .map((e) => inbox.tasks.find((x) => x.id === e.taskId))
      .filter((x): x is HiveTask => !!x);
    if (!tasks.length || bulkBusy) return;
    setBulkBusy(true);
    const now = new Date().toISOString();
    const plans = new Map<string, { task: HiveTask; open: HumanQA; rec: number; text: string }>();
    let applied: string[] = [];
    const result = await dismissAllAtOnce(tasks, (task) => {
      const open = openQuestion<HumanQA>(task);
      if (!open) return null;
      const q = normalizeHumanQA(open);
      const rec = q?.recommended;
      const options = q?.options;
      if (typeof rec !== 'number' || !options || !options[rec]) return null;
      const text = composeAnswer(options, [rec], '') ?? options[rec].label;
      plans.set(task.id, { task, open, rec, text });
      const raw = rawChosen(open, [rec]);
      return { ref: askRef(task, open), change: { a: text, answeredAt: now, ...(raw.length ? { chosen: raw } : {}) } };
    }, async (patches) => {
      const reply = await window.cth.hiveAnswerQuestions(patches.map((p) => ({ taskId: p.id, ...p.patch })));
      applied = reply?.ok ? [...(reply.applied ?? [])] : [];
      return reply;
    });
    // Each asker hears of its answer, as with a single send.
    for (const id of applied) {
      const plan = plans.get(id);
      if (plan) await sendAnswerNotice(plan.task, plan.open, plan.text, [plan.rec]);
    }
    for (const e of picked) if (e.taskId && applied.includes(e.taskId)) inbox.archive(e);
    setChecked(new Set());
    setBulkResult(result);
    setBulkBusy(false);
    void refreshTaskLedger();
  };

  useEffect(() => {
    if (!bulkResult) return;
    const timer = window.setTimeout(() => setBulkResult(null), 6000);
    return () => window.clearTimeout(timer);
  }, [bulkResult]);

  const quietTitle = inbox.quiet && inbox.quietUntil
    ? t('inbox.quietUntil', { time: new Date(inbox.quietUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })
    : t('inbox.quietHint');

  return (
    <div ref={rootRef} className="mc-inbox" data-variant={variant} onKeyDown={onKeyDown}>
      <header className="mc-inbox-header">
        <div className="mc-inbox-header-row">
          <h2 className="mc-inbox-heading">
            <InboxGlyph />
            <span>{t('shell.inbox.title')}</span>
            {counts.urgent > 0 && <span className="mc-count-pill"><bdi>{fmt(counts.urgent)}</bdi></span>}
          </h2>
          <button
            type="button"
            className="mc-inbox-quiet cth-tip"
            aria-pressed={inbox.quiet}
            data-tip={quietTitle}
            onClick={() => inbox.setQuiet(!inbox.quiet)}
          >
            <QuietGlyph />
            <span>{t('inbox.quiet')}</span>
          </button>
          {onFold && (
            <button type="button" className="mc-icon-btn cth-tip" data-tip={t('shell.inbox.fold')} aria-label={t('shell.inbox.fold')} onClick={onFold}>
              <FoldGlyph />
            </button>
          )}
          {onClose && (
            <button type="button" className="mc-icon-btn cth-tip" data-tip={t('common.close')} aria-label={t('common.close')} onClick={onClose}>
              <Icon name="x" />
            </button>
          )}
        </div>
        <div className="mc-inbox-chips" role="radiogroup" aria-label={t('inbox.filterLabel')}>
          {/* A kind with nothing in it is not shown; the one picked stays, so it can be left. */}
          {INBOX_FILTERS.filter((f) => f === 'all' || inbox.filter === f || counts.byFilter[f] > 0).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={inbox.filter === f}
              className="mc-inbox-chip"
              onClick={() => inbox.setFilter(f)}
            >
              {t(`inbox.filter.${f}`)}
              {f !== 'all' && counts.urgentBy[f] > 0 && <bdi className="mc-inbox-chip-n">{fmt(counts.urgentBy[f])}</bdi>}
            </button>
          ))}
        </div>
        <div className="mc-inbox-sort" role="radiogroup" aria-label={t('inbox.sortLabel')}>
          {(['priority', 'newest'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={inbox.mode === m} onClick={() => inbox.setMode(m)}>
              {t(`inbox.sort.${m}`)}
            </button>
          ))}
        </div>
      </header>

      {/* "While you were away" (blueprint 3.1): not in the P0 float, which is for one urgent item. */}
      {variant !== 'float' && !showHistory && (
        <MorningBrief
          inbox={inbox}
          onStart={(id) => {
            inbox.setFilter('all');
            setActiveId(id);
            setExpandedId(id);
            setSnoozeFor(null);
            focusRow(id);
          }}
        />
      )}

      {checked.size > 0 && (
        <div className="mc-inbox-bulk" role="region" aria-label={t('inbox.bulk.label')}>
          <span><bdi>{fmt(checked.size)}</bdi> {t('inbox.bulk.selected')}</span>
          <PixelButton variant="primary" size="sm" disabled={bulkBusy} onClick={() => void answerAllRecommended()}>
            {bulkBusy ? t('askMe.sending') : t('inbox.bulk.answerAll')}
          </PixelButton>
          <button type="button" className="mc-inbox-link" onClick={() => setChecked(new Set())}>{t('inbox.bulk.clear')}</button>
        </div>
      )}
      {bulkResult && (
        <div className="mc-inbox-bulk" role="status">
          {t('inbox.bulk.done', { count: bulkResult.dismissed })}
          {bulkResult.failed > 0 && <span className="mc-inbox-error"> {t('inbox.bulk.failed', { count: bulkResult.failed })}</span>}
        </div>
      )}

      {showHistory ? (
        <HistoryList inbox={inbox} />
      ) : (
        <div ref={listRef} className="mc-inbox-list" role="list" tabIndex={0} aria-label={t('shell.inbox.title')}>
          {shown.length === 0 && (
            <div className="mc-inbox-empty">
              <p>{t(inbox.loaded ? 'inbox.emptyChat' : 'inbox.loading')}</p>
            </div>
          )}
          {shown.map((entry) => (
            <InboxItem
              key={entry.id}
              entry={entry}
              inbox={inbox}
              expanded={expandedId === entry.id}
              onToggle={() => {
                setActiveId(entry.id);
                setExpandedId((cur) => (cur === entry.id ? null : entry.id));
                setSnoozeFor(null);
              }}
              active={active === entry.id}
              onFocusRow={() => { if (activeId !== entry.id) setActiveId(entry.id); }}
              checked={checked.has(entry.id)}
              onCheck={(on) => setChecked((cur) => {
                const next = new Set(cur);
                if (on) next.add(entry.id); else next.delete(entry.id);
                return next;
              })}
              fresh={fresh.has(entry.id)}
              snoozeOpen={snoozeFor === entry.id}
              onSnoozeOpen={(open) => { setActiveId(entry.id); setSnoozeFor(open ? entry.id : null); }}
              register={registerFor(entry.id)}
            />
          ))}
        </div>
      )}

      <footer className="mc-inbox-foot">
        <span>{t('inbox.footer', { done: inbox.doneToday, snoozed: inbox.snoozedCount })}</span>
        <button type="button" className="mc-inbox-link" aria-pressed={showHistory} onClick={() => setShowHistory((v) => !v)}>
          {showHistory ? t('inbox.historyBack') : t('inbox.history', { days: fmt(HISTORY_DAYS) })}
        </button>
        <span className="mc-inbox-keys">{t('inbox.keysHint')}</span>
      </footer>
    </div>
  );
}

/** The last 30 days of what was archived (answered items included, from the
 *  archive's own snapshots). Restore shows only where the source still holds
 *  the item; the rest are listed read-only. */
function HistoryList({ inbox }: { inbox: InboxApi }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const days = fmt(HISTORY_DAYS);
  if (!inbox.history.length) {
    return <div className="mc-inbox-list"><div className="mc-inbox-empty"><p>{t('inbox.historyEmpty', { days })}</p></div></div>;
  }
  return (
    <div className="mc-inbox-list" role="list" aria-label={t('inbox.history', { days })}>
      {inbox.history.map((e) => (
        <div key={e.id} role="listitem" className="mc-inbox-history-row" data-priority={e.priority}>
          <span className="mc-inbox-stripe" aria-hidden="true" />
          <span className="mc-inbox-text">
            {(() => { const full = e.titleKey ? t(e.titleKey, { defaultValue: e.title }) : e.title; return <span className="mc-inbox-title" dir="auto" title={full}>{full}</span>; })()}
            <span className="mc-inbox-meta">
              <span className={`mc-inbox-kind mc-inbox-kind-${e.kind}`}>{t(`inbox.kind.${e.kind}`)}</span>
              <span className="mc-inbox-age"><bdi>{ageText(t, Date.now() - e.createdAt)}</bdi></span>
            </span>
          </span>
          {e.live
            ? <button type="button" className="mc-inbox-link" onClick={() => inbox.unarchive(e.id)}>{t('inbox.restore')}</button>
            : <span className="mc-inbox-muted">{t('inbox.historyClosed')}</span>}
        </div>
      ))}
    </div>
  );
}

/* ---- the folded region ---------------------------------------------------- */

/** Each kind's mark in the folded column: an icon, or a glyph where no icon says it (a question is "?", never the
 *  info "i"). */
const FOLDED_KINDS: ReadonlyArray<{ filter: Exclude<InboxFilter, 'all'>; icon?: IconName; glyph?: string }> = [
  { filter: 'question', glyph: '?' },
  { filter: 'approval', icon: 'check' },
  { filter: 'review', icon: 'code' },
  { filter: 'alert', icon: 'bell' }
];

/**
 * The 56px column the region folds to: the inbox mark with a P0 dot and the
 * urgent count, then a button per kind that has urgent items, with their count
 * (a click opens the region on that kind).
 * When the region folded by itself (`auto`) and a P0 arrives, the panel opens
 * as an overlay over the stage until closed; a quiet hour lets only P0 do that.
 */
export function InboxCollapsed({ onOpen, auto }: { onOpen: () => void; auto: boolean }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const inbox = useInbox();
  const counts = useMemo(() => inboxCounts(inbox.items), [inbox.items]);
  const { newP0, fresh } = useArrivals(inbox.items, inbox.notifies, inbox.ready);
  const [floating, setFloating] = useState(false);
  // The P0 that opened the overlay, named for screen readers.
  const [announce, setAnnounce] = useState('');
  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!(newP0 > 0 && auto)) return;
    const p0 = inbox.items.find((e) => e.priority === 0 && fresh.has(e.id)) ?? inbox.items.find((e) => e.priority === 0);
    setAnnounce(p0 ? t('inbox.newUrgent', { title: entryTitle(t, p0) }) : '');
    if (!floating) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFloating(true);
    // Only a new arrival opens it; the list changing under it does not.
  }, [newP0, auto]);
  const closeFloat = useCallback((): void => {
    setFloating(false);
    setAnnounce('');
    const back = returnFocus.current;
    returnFocus.current = null;
    if (back && back.isConnected) window.requestAnimationFrame(() => back.focus({ preventScroll: true }));
  }, []);

  return (
    <>
      <div className="mc-inbox-folded">
        <button
          type="button"
          className="mc-inbox-fold-btn cth-tip"
          data-inbox-open
          data-tip={t('shell.inbox.open')}
          aria-label={t('inbox.openUrgent', { count: counts.urgent })}
          onClick={() => { inbox.setFilter('all'); onOpen(); }}
        >
          <span className="mc-inbox-folded-mark">
            <InboxGlyph />
            {counts.p0 > 0 && <span className="mc-inbox-p0-dot" aria-hidden="true" />}
          </span>
          {counts.urgent > 0 && <span className="mc-count-pill"><bdi>{fmt(counts.urgent)}</bdi></span>}
        </button>
        {FOLDED_KINDS.filter((k) => counts.urgentBy[k.filter] > 0).map((k) => (
          <button
            key={k.filter}
            type="button"
            className="mc-inbox-folded-kind cth-tip"
            data-tip={t(`inbox.filter.${k.filter}`)}
            aria-label={t('inbox.kindCount', { kind: t(`inbox.filter.${k.filter}`), count: counts.urgentBy[k.filter] })}
            onClick={() => { inbox.setFilter(k.filter); onOpen(); }}
          >
            {k.icon ? <Icon name={k.icon} /> : <span className="mc-inbox-folded-glyph" aria-hidden="true">{k.glyph}</span>}
            <em><bdi>{fmt(counts.urgentBy[k.filter])}</bdi></em>
          </button>
        ))}
      </div>
      <span className="mc-sr-only" role="status" aria-live="polite">{announce}</span>
      {floating && (
        <div className="mc-inbox-float" role="dialog" aria-modal="false" aria-label={t('shell.inbox.title')}>
          <InboxPanel variant="float" autoFocus onClose={closeFloat} onFold={() => { setFloating(false); setAnnounce(''); returnFocus.current = null; onOpen(); }} />
        </div>
      )}
    </>
  );
}

/* ---- glyphs ---------------------------------------------------------------- */

/** An in-tray: the inbox's own mark (the bell is for notifications only, blueprint 4.6). */
export function InboxGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3 13l3-8h12l3 8v6H3z" />
      <path d="M3 13h5l1.5 2.5h5L16 13h5" />
    </svg>
  );
}

function FoldGlyph() {
  return (
    <svg className="mc-flip-rtl" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M6 3l5 5-5 5" />
    </svg>
  );
}

/** A quarter moon: the quiet hour. */
function QuietGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5z" />
    </svg>
  );
}
