/**
 * THE MORNING BRIEF (Mission Control, phase 6; blueprint 3.1): "while you
 * were away", a card at the top of the inbox in place of the CLOCKING IN blur.
 *
 *   when  on launch (from the last look, unless that was a moment ago) and on
 *         coming back after more than two hours away (asleep, or the window
 *         not in front). The last look is `mc.lastSeen` in localStorage,
 *         written every minute while the window is in front and on leaving it.
 *   what  tasks done since, questions waiting now, failures since (the
 *         journal's alert rows), the spend of the sessions that reported since
 *         (when there is cost data), meeting minutes since. Each line is a link.
 *   how   [Start with the most important] opens the top inbox item; Dismiss.
 *
 * The decisions and the counts are shell/briefModel.ts (pure, tested). The
 * shown/dismissed state is module-wide, so the region and the stage's inbox
 * view show the same card and one dismiss hides both.
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { PixelButton } from '@/components/PixelButton';
import { toActivityEvent } from '@/views/parts/ActivitySource';
import { fmtUsd } from '@/views/fleet/fleetModel';
import { useFmtNum } from '@/design/digits';
import type { InboxApi } from '@/inbox/useInbox';
import {
  awayFor, briefSinceOnLaunch, briefSinceOnReturn, buildBrief, LAST_SEEN_KEY, LAST_SEEN_TICK_MS, mergeSince, parseLastSeen,
  type BriefCostSample, type BriefEvent
} from './briefModel';

/* ---- the shown state, module-wide ---------------------------------------- */

let briefSince: number | null = null;
let launchChecked = false;
const subs = new Set<() => void>();

function setBriefSince(v: number | null): void {
  if (v === briefSince) return;
  briefSince = v;
  for (const fn of [...subs]) fn();
}
function subscribe(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}
function readBriefSince(): number | null { return briefSince; }

/** Hide the card (until the next launch or the next long absence). */
export function dismissBrief(): void { setBriefSince(null); }

export function useBriefSince(): number | null {
  return useSyncExternalStore(subscribe, readBriefSince, readBriefSince);
}

function readStamp(): number | null {
  try { return parseLastSeen(window.localStorage.getItem(LAST_SEEN_KEY)); } catch { return null; }
}
function writeStamp(at: number): void {
  try { window.localStorage.setItem(LAST_SEEN_KEY, String(at)); } catch { /* storage blocked: no brief next time */ }
}

/**
 * Keeps `mc.lastSeen` and raises the brief. Mounted once, by MissionShell,
 * so it runs whether the inbox is open or folded. The launch check runs once
 * per window (a second mount, e.g. StrictMode, does not repeat it).
 */
export function useLastSeenTracker(): void {
  useEffect(() => {
    if (!launchChecked) {
      launchChecked = true;
      const since = briefSinceOnLaunch(readStamp(), Date.now());
      if (since !== null) setBriefSince(mergeSince(briefSince, since));
    }
    writeStamp(Date.now());
    const inFront = (): boolean => document.visibilityState === 'visible' && document.hasFocus();
    const leave = (): void => writeStamp(Date.now());
    // Also the minute tick: after a sleep the tick lands late, and that gap counts as away.
    const back = (): void => {
      if (!inFront()) return;
      const now = Date.now();
      const since = briefSinceOnReturn(readStamp(), now);
      if (since !== null) setBriefSince(mergeSince(briefSince, since));
      writeStamp(now);
    };
    const onVisibility = (): void => { if (document.visibilityState === 'visible') back(); else leave(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', leave);
    window.addEventListener('focus', back);
    window.addEventListener('beforeunload', leave);
    const timer = window.setInterval(back, LAST_SEEN_TICK_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', leave);
      window.removeEventListener('focus', back);
      window.removeEventListener('beforeunload', leave);
      window.clearInterval(timer);
    };
  }, []);
}

/* ---- the journal's alerts link -------------------------------------------- */

/** JournalView listens for this (detail: the filter) and also takes a pending
 *  request on mount, since the link navigates there first. */
export const JOURNAL_FILTER_EVENT = 'mc:journal-filter';
let pendingJournalFilter: string | null = null;

/** The filter a link asked the journal to open on, once. */
export function takeJournalFilterRequest(): string | null {
  const f = pendingJournalFilter;
  pendingJournalFilter = null;
  return f;
}

function openJournalAlerts(): void {
  pendingJournalFilter = 'alerts';
  useStore.getState().navigate({ view: 'journal' });
  window.dispatchEvent(new CustomEvent(JOURNAL_FILTER_EVENT, { detail: 'alerts' }));
}

/* ---- the card -------------------------------------------------------------- */

/** How many log lines the failure count reads back. */
const LOG_LINES = 500;
const REFRESH_MS = 30_000;

export interface MorningBriefProps {
  inbox: InboxApi;
  /** Open one inbox item in place (InboxPanel expands and focuses it). */
  onStart: (entryId: string) => void;
}

export function MorningBrief({ inbox, onStart }: MorningBriefProps) {
  const since = useBriefSince();
  if (since === null) return null;
  return <BriefCard since={since} inbox={inbox} onStart={onStart} />;
}

function BriefCard({ since, inbox, onStart }: MorningBriefProps & { since: number }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const [now, setNow] = useState(() => Date.now());
  const [events, setEvents] = useState<BriefEvent[]>([]);
  const [cost, setCost] = useState<BriefCostSample[] | undefined>(undefined);

  // The hive log and the telemetry are read while the card is up, not polled forever.
  useEffect(() => {
    let alive = true;
    const read = (): void => {
      setNow(Date.now());
      const cth = window.cth as Partial<Window['cth']>;
      void Promise.resolve(cth.hiveLog?.(LOG_LINES))
        .catch(() => undefined)
        .then((raw) => {
          if (!alive || !Array.isArray(raw)) return;
          const list: BriefEvent[] = [];
          for (const line of raw) {
            const e = toActivityEvent(line);
            if (e) list.push(e);
          }
          setEvents(list);
        });
      void Promise.resolve(cth.telemetrySnapshot?.())
        .catch(() => undefined)
        .then((snap) => {
          if (!alive) return;
          setCost(snap && Array.isArray(snap.usage) ? snap.usage.map((s) => ({ usd: s.usd, ts: s.ts })) : undefined);
        });
    };
    read();
    const timer = window.setInterval(read, REFRESH_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [since]);

  const summary = useMemo(() => buildBrief({
    since, now, tasks: inbox.tasks, events, entries: inbox.items, ...(cost ? { cost } : {})
  }), [since, now, inbox.tasks, events, inbox.items, cost]);

  if (summary.empty) return null;
  const away = awayFor(since, now);
  const navigate = useStore.getState().navigate;

  const lines: { key: string; n: number | string; label: string; tone?: 'bad'; run: () => void }[] = [];
  if (summary.done > 0) {
    lines.push({ key: 'done', n: summary.done, label: t('shell.brief.done', { count: summary.done }), run: () => navigate({ view: 'board' }) });
  }
  if (summary.questions > 0) {
    lines.push({ key: 'questions', n: summary.questions, label: t('shell.brief.questions', { count: summary.questions }), tone: 'bad', run: () => inbox.setFilter('question') });
  }
  if (summary.failures > 0) {
    lines.push({ key: 'failures', n: summary.failures, label: t('shell.brief.failures', { count: summary.failures }), tone: 'bad', run: openJournalAlerts });
  }
  if (summary.usd !== null) {
    lines.push({ key: 'usd', n: fmtUsd(summary.usd), label: t('shell.brief.spent'), run: () => navigate({ view: 'fleet' }) });
  }
  if (summary.minutes > 0) {
    lines.push({ key: 'minutes', n: summary.minutes, label: t('shell.brief.minutes', { count: summary.minutes }), run: () => inbox.setFilter('all') });
  }

  const topId = summary.topId;
  return (
    <section className="mc-brief" role="region" aria-label={t('shell.brief.title')} style={S.card}>
      <h3 style={S.heading}>
        <span>{t('shell.brief.title')}</span>
        <span style={S.away}>{fmt(t(`shell.brief.away.${away.unit}`, { count: away.count }))}</span>
      </h3>
      <ul style={S.list}>
        {lines.map((l) => (
          <li key={l.key}>
            <button type="button" className="mc-brief-line" style={S.line} onClick={l.run}>
              <b style={l.tone === 'bad' ? S.numBad : S.num}><bdi>{fmt(l.n)}</bdi></b>
              <span>{l.label}</span>
            </button>
          </li>
        ))}
      </ul>
      <div style={S.actions}>
        {topId && (
          <PixelButton variant="primary" size="sm" onClick={() => { dismissBrief(); onStart(topId); }}>
            {t('shell.brief.start')}
          </PixelButton>
        )}
        <PixelButton variant="secondary" size="sm" onClick={dismissBrief}>{t('shell.brief.dismiss')}</PixelButton>
      </div>
    </section>
  );
}

const S: Record<string, CSSProperties> = {
  card: {
    background: 'var(--mc-bg-sheet)',
    boxShadow: 'var(--mc-elev-1)',
    borderTop: '3px solid var(--mc-p1)',
    padding: 12,
    marginBlock: 8,
    marginInline: 8,
    textAlign: 'start'
  },
  heading: {
    margin: '0 0 6px', fontSize: 14, lineHeight: '20px', color: 'var(--mc-text-1)',
    display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'baseline'
  },
  away: { fontSize: 12, fontWeight: 400, color: 'var(--mc-text-3)' },
  list: { margin: 0, padding: 0, listStyle: 'none', fontSize: 12.5, color: 'var(--mc-text-2)' },
  line: {
    display: 'flex', gap: 8, alignItems: 'center', width: '100%',
    paddingBlock: 2, paddingInline: 0, border: 0, background: 'transparent',
    color: 'inherit', font: 'inherit', textAlign: 'start', cursor: 'pointer'
  },
  num: { fontFamily: 'var(--cth-font-mono, monospace)', color: 'var(--mc-text-1)', minWidth: 28 },
  numBad: { fontFamily: 'var(--cth-font-mono, monospace)', color: 'var(--mc-danger-ink)', minWidth: 28 },
  actions: { display: 'flex', gap: 6, marginTop: 8, alignItems: 'center' }
};
