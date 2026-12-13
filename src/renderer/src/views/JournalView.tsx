import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useTaskLedger } from '@/store/taskLedger';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import { notePersonSent } from '@/components/season/seasonEvents';
import { sendToAgent } from '@/views/chat/sendToAgent';
import { PixelButton } from '@/components/PixelButton';
import { prefillOrder } from '@/inbox/useInbox';
import { useAllRailProjects, useRailProjects } from '@/shell/ProjectRail';
import { parseOrder, ticketsForOrders, type TaskLite } from '@/shell/orderGrammar';
import { useActivityEvents } from './parts/ActivitySource';
import { JOURNAL_FILTER_EVENT, takeJournalFilterRequest } from '@/shell/MorningBrief';
import {
  JOURNAL_FILTERS,
  activityEntries,
  ageOf,
  groupByDay,
  inboxEntries,
  matchesJournalFilter,
  mergeEntries,
  minutesEntries,
  orderEntries,
  rawJson,
  taskEntries,
  type DayLabel,
  type InboxArchivedLike,
  type JournalEntry,
  type JournalFilter,
  type JournalSentence,
  type MinutesLike
} from './journalModel';

type OrderLogEntry = Awaited<ReturnType<Window['cth']['ordersList']>>[number];

/** Rows drawn at first; "show more" adds this many again. */
const PAGE = 150;
/** The order log and the inbox history are re-read this often. */
const SIDE_POLL_MS = 10_000;
/** First-strong isolate around a value inside a sentence: the text form of <bdi>. */
const FSI = '⁨';
const PDI = '⁩';

/**
 * The journal (blueprint 3.9): one timeline of what happened, a readable
 * sentence per row, grouped by day, with the raw record one click away. It
 * reads the hive's activity log (views/parts/ActivitySource), the finished
 * cards, the order line's log (with the tickets each order became, Resend and
 * Edit), the inbox history and meeting minutes.
 */
function asJournalFilter(v: string | null): JournalFilter | null {
  return v !== null && (JOURNAL_FILTERS as readonly string[]).includes(v) ? (v as JournalFilter) : null;
}

export function JournalView() {
  const { t, i18n } = useTranslation();
  const agents = useStore((s) => s.agents);
  const openTaskDetail = useStore((s) => s.openTaskDetail);
  const resolvedGodName = useResolvedGodName();
  const god = agents.find((a) => a.isGod);
  const godName = god?.name ?? resolvedGodName;
  /** Active projects for parsing a resent order; every project for names. */
  const projects = useRailProjects();
  const allProjects = useAllRailProjects();
  const { events, loading } = useActivityEvents();
  const { tasks } = useTaskLedger(5000);

  const [orders, setOrders] = useState<OrderLogEntry[]>([]);
  const [archived, setArchived] = useState<InboxArchivedLike[]>([]);
  const [minutes, setMinutes] = useState<MinutesLike[]>([]);
  const [filter, setFilter] = useState<JournalFilter>('all');
  const [showSystem, setShowSystem] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [shown, setShown] = useState(PAGE);
  const [now, setNow] = useState(() => Date.now());
  const [flash, setFlash] = useState<string | null>(null);
  const [busyOrder, setBusyOrder] = useState<string | null>(null);

  // The morning brief's failures line opens the journal on its alerts: a
  // request made before this view mounted is taken here, a later one by the event.
  useEffect(() => {
    const onAsk = (): void => {
      const f = asJournalFilter(takeJournalFilterRequest());
      if (f) setFilter(f);
    };
    onAsk();
    window.addEventListener(JOURNAL_FILTER_EVENT, onAsk);
    return () => window.removeEventListener(JOURNAL_FILTER_EVENT, onAsk);
  }, []);

  // The ages ("3 min ago") move on by themselves.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const readSide = useCallback(() => {
    const cth = window.cth as Partial<Window['cth']>;
    void Promise.resolve(cth.ordersList?.())
      .catch(() => undefined)
      .then((list) => { if (Array.isArray(list)) setOrders(list); });
    void Promise.resolve(cth.inboxStateGet?.())
      .catch(() => undefined)
      .then((s) => { if (s && Array.isArray(s.archived)) setArchived(s.archived); });
    void Promise.resolve(cth.inboxMinutes?.())
      .catch(() => undefined)
      .then((list) => { if (Array.isArray(list)) setMinutes(list); });
  }, []);
  useEffect(() => {
    readSide();
    const timer = setInterval(readSide, SIDE_POLL_MS);
    return () => clearInterval(timer);
  }, [readSide]);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 6000);
    return () => clearTimeout(timer);
  }, [flash]);

  const nameOf = useCallback((id: string): string => {
    if (id === 'god') return godName;
    return agents.find((a) => a.id === id)?.name ?? id;
  }, [agents, godName]);
  const projectName = useCallback((id: string): string => allProjects.find((p) => p.id === id)?.name ?? id, [allProjects]);

  const entries = useMemo(() => mergeEntries(
    orderEntries(orders, nameOf, godName),
    activityEntries(events, nameOf),
    taskEntries(tasks ?? [], nameOf),
    inboxEntries(archived),
    minutesEntries(minutes, projectName)
  ), [orders, events, tasks, archived, minutes, nameOf, godName, projectName]);

  const visible = useMemo(
    () => entries.filter((e) => matchesJournalFilter(e, filter, showSystem)),
    [entries, filter, showSystem]
  );
  const days = useMemo(() => groupByDay(visible.slice(0, shown), now), [visible, shown, now]);

  const ordersById = useMemo(() => new Map(orders.map((o) => [o.id, o] as const)), [orders]);
  const tickets = useMemo(() => {
    const lite: TaskLite[] = (tasks ?? []).map((task) => ({
      id: task.id, createdAt: task.createdAt, status: task.status,
      ...(task.assignee ? { assignee: task.assignee } : {})
    }));
    return ticketsForOrders(orders, lite);
  }, [orders, tasks]);

  const dayFmt = useMemo(() => {
    try { return new Intl.DateTimeFormat(i18n.language, { weekday: 'long', day: 'numeric', month: 'long' }); }
    catch { return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }); }
  }, [i18n.language]);
  const timeFmt = useMemo(() => {
    try { return new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' }); }
    catch { return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }); }
  }, [i18n.language]);

  const dayLabel = (label: DayLabel): string =>
    label.kind === 'today' ? t('journal.day.today')
      : label.kind === 'yesterday' ? t('journal.day.yesterday')
        : dayFmt.format(label.at);

  const sentence = (s: JournalSentence): string => {
    const params: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(s.params)) params[k] = typeof v === 'string' ? `${FSI}${v}${PDI}` : v;
    for (const [k, key] of Object.entries(s.keyParams ?? {})) params[k] = `${FSI}${t(key)}${PDI}`;
    return t(s.key, params);
  };

  const toggle = (id: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const appendOrder = async (entry: Parameters<Window['cth']['ordersAppend']>[0]) => {
    try {
      const res = await Promise.resolve(window.cth.ordersAppend?.(entry));
      if (res && res.ok) setOrders((list) => [...list, res.entry]);
    } catch { /* the order went out; only its receipt is missing */ }
  };

  /** The order again, by the path it took the first time (OrderLine.send). */
  const resend = async (o: OrderLogEntry) => {
    if (busyOrder) return;
    const godId = god?.id ?? 'god';
    const parsed = parseOrder(o.text, {
      agents: agents.map((a) => ({ id: a.id, name: a.name })),
      projects: projects.map((p) => ({ id: p.id, name: p.name })),
      godId,
      intent: o.intent,
      ...(o.target.kind === 'agent' ? { selectedAgentId: o.target.id } : {})
    });
    if (parsed.command || !parsed.body) {
      // Nothing plain to send again: let the person look at it on the line.
      prefillOrder(o.text);
      return;
    }
    const projectId = o.projectId ?? parsed.projectId;
    const pName = projectId ? projects.find((p) => p.id === projectId)?.name : undefined;
    const note = pName ? `\n\n${t('shell.orderLine.projectNote', { name: pName, id: projectId })}` : '';
    setBusyOrder(o.id);
    try {
      if (o.target.kind === 'agent') {
        const agentId = o.target.id;
        if (!agents.some((a) => a.id === agentId)) {
          setFlash(t('journal.orders.agentGone', { name: nameOf(agentId) }));
          return;
        }
        useStore.getState().enqueueMessage(agentId, `${parsed.body}${note}`, { person: true });
        notePersonSent(agentId);
        setFlash(t('shell.orderLine.queuedFor', { name: nameOf(agentId) }));
        await appendOrder({ text: o.text, target: { kind: 'agent', id: agentId }, intent: o.intent, ...(projectId ? { projectId } : {}) });
      } else {
        const subject = o.intent === 'request'
          ? t('commandCenter.taskFromHuman')
          : t(`shell.orderLine.subject.${o.intent}`);
        // Typed into the manager's session (sendToAgent), the intent chip leading.
        const sentTo = sendToAgent('god', `${subject}\n${parsed.body}${note}`);
        if (!sentTo) {
          setFlash(t('commandCenter.dispatchFailed', { error: '?' }));
          return;
        }
        setFlash(t('commandCenter.sentToMichael', { godName }));
        await appendOrder({
          text: o.text,
          target: { kind: 'god' },
          intent: o.intent,
          ...(projectId ? { projectId } : {})
        });
      }
    } catch (e) {
      setFlash(t('commandCenter.dispatchFailed', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusyOrder(null);
    }
  };

  const filterLabel = (f: JournalFilter): string => t(`journal.filter.${f}`);

  return (
    <div style={S.root}>
      <div style={S.head}>
        <h2 style={S.title}>{t('shell.views.journal')}</h2>
        <div role="group" aria-label={t('journal.filterLabel')} style={S.chips}>
          {JOURNAL_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              style={filter === f ? S.chipOn : S.chip}
              onClick={() => { setFilter(f); setShown(PAGE); }}
            >
              {filterLabel(f)}
            </button>
          ))}
        </div>
        <label style={S.toggle}>
          <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} disabled={filter !== 'all'} />
          {t('journal.showSystem')}
        </label>
      </div>
      {flash && <div role="status" style={S.flash}>{flash}</div>}

      <div style={S.scroll}>
        {loading && entries.length === 0 && <p style={S.note}>{t('journal.loading')}</p>}
        {!loading && visible.length === 0 && (
          <p style={S.note}>{filter === 'all' ? t('journal.empty') : t('journal.emptyFilter', { filter: filterLabel(filter) })}</p>
        )}
        {days.map((day) => (
          <section key={day.start} aria-label={dayLabel(day.label)}>
            <h3 style={S.day}>{dayLabel(day.label)}</h3>
            <ul style={S.list}>
              {day.entries.map((e) => (
                <JournalRow
                  key={e.id}
                  entry={e}
                  text={sentence(e.sentence)}
                  time={timeFmt.format(e.at)}
                  age={(() => { const a = ageOf(e.at, now); return t(a.key, a.count === undefined ? {} : { count: a.count }); })()}
                  open={open.has(e.id)}
                  onToggle={() => toggle(e.id)}
                  order={e.orderId ? ordersById.get(e.orderId) : undefined}
                  tickets={e.orderId ? tickets.get(e.orderId) ?? [] : []}
                  busy={busyOrder !== null && busyOrder === e.orderId}
                  onResend={(o) => { void resend(o); }}
                  onEdit={(o) => prefillOrder(o.text)}
                  onTicket={openTaskDetail}
                />
              ))}
            </ul>
          </section>
        ))}
        {visible.length > shown && (
          <div style={S.more}>
            <PixelButton variant="secondary" size="sm" onClick={() => setShown((n) => n + PAGE)}>
              {t('journal.showMore', { count: Math.min(PAGE, visible.length - shown) })}
            </PixelButton>
          </div>
        )}
      </div>
    </div>
  );
}

function JournalRow({ entry, text, time, age, open, onToggle, order, tickets, busy, onResend, onEdit, onTicket }: {
  entry: JournalEntry;
  text: string;
  time: string;
  age: string;
  open: boolean;
  onToggle: () => void;
  order?: OrderLogEntry;
  tickets: TaskLite[];
  busy: boolean;
  onResend: (o: OrderLogEntry) => void;
  onEdit: (o: OrderLogEntry) => void;
  onTicket: (id: string) => void;
}) {
  const { t } = useTranslation();
  const rawId = `journal-raw-${entry.id}`;
  return (
    <li style={S.row} data-category={entry.category}>
      <div style={S.rowLine}>
        <span style={{ ...S.dot, background: DOT[entry.category] }} aria-hidden="true" />
        <span style={S.time}><bdi>{time}</bdi></span>
        <span style={S.text}>
          {text}
          <span style={S.age}> · {age}</span>
        </span>
        <button
          type="button"
          style={S.expander}
          aria-expanded={open}
          aria-controls={rawId}
          aria-label={open ? t('journal.hideRaw') : t('journal.showRaw')}
          title={open ? t('journal.hideRaw') : t('journal.showRaw')}
          onClick={onToggle}
        >
          {open ? '−' : '+'}
        </button>
      </div>
      {order && (
        <div style={S.orderBox}>
          <div style={S.tickets}>
            {tickets.length === 0
              ? <span style={S.meta}>{t('shell.orderLine.noTicketYet')}</span>
              : (
                <>
                  <span style={S.meta}>{t('journal.orders.tickets', { count: tickets.length })}</span>
                  {tickets.map((task) => (
                    <button key={task.id} type="button" style={S.ticket} onClick={() => onTicket(task.id)}>
                      <bdi>{task.id}</bdi> {t(`shell.orderLine.status.${task.status}`, { defaultValue: task.status })}
                    </button>
                  ))}
                </>
              )}
          </div>
          <div style={S.orderActions}>
            <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => onResend(order)}>
              {t('journal.orders.resend')}
            </PixelButton>
            <PixelButton variant="secondary" size="sm" onClick={() => onEdit(order)}>
              {t('journal.orders.edit')}
            </PixelButton>
          </div>
        </div>
      )}
      {open && (
        <pre id={rawId} style={S.raw} dir="ltr">{rawJson(entry.raw)}</pre>
      )}
    </li>
  );
}

/* ---- styles: tokens only, logical properties ----------------------------- */

const DOT: Record<JournalEntry['category'], string> = {
  orders: 'var(--mc-p2)',
  alerts: 'var(--mc-p0)',
  meetings: 'var(--mc-status-thinking)',
  cost: 'var(--mc-p1)',
  work: 'var(--mc-status-done)',
  system: 'var(--mc-text-3)'
};

const chipBase: CSSProperties = {
  font: 'inherit',
  fontSize: 'var(--mc-fs-caption)',
  lineHeight: 'var(--mc-lh-caption)',
  paddingBlock: 3,
  paddingInline: 10,
  border: 0,
  borderRadius: 'var(--mc-radius-pill)',
  cursor: 'pointer',
  background: 'var(--mc-bg-stage)',
  boxShadow: 'inset 0 0 0 1px var(--mc-divider)',
  color: 'var(--mc-text-2)'
};

const S: Record<string, CSSProperties> = {
  root: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--mc-bg-stage)', color: 'var(--mc-text-1)' },
  head: {
    display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
    paddingBlock: 12, paddingInline: 16, borderBlockEnd: '1px solid var(--mc-divider)'
  },
  title: {
    margin: 0, fontFamily: 'var(--mc-font-head)', fontSize: 'var(--mc-fs-view)',
    lineHeight: 'var(--mc-lh-view)', fontWeight: 600, marginInlineEnd: 'auto'
  },
  chips: { display: 'inline-flex', gap: 4, flexWrap: 'wrap' },
  chip: chipBase,
  chipOn: { ...chipBase, background: 'var(--mc-text-1)', color: 'var(--mc-bg-sheet)', boxShadow: 'none' },
  toggle: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-2)' },
  flash: {
    paddingBlock: 6, paddingInline: 16, fontSize: 'var(--mc-fs-small)',
    background: 'var(--mc-bg-sheet)', borderBlockEnd: '1px solid var(--mc-divider)', color: 'var(--mc-text-1)'
  },
  scroll: { flex: 1, minHeight: 0, overflowY: 'auto', paddingBlock: 8, paddingInline: 16 },
  note: { margin: 0, paddingBlock: 16, color: 'var(--mc-text-3)', fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)' },
  day: {
    margin: 0, paddingBlock: 12, paddingInline: 0, position: 'sticky', top: 0, zIndex: 1,
    background: 'var(--mc-bg-stage)', fontFamily: 'var(--mc-font-head)',
    fontSize: 'var(--mc-fs-section)', lineHeight: 'var(--mc-lh-section)', color: 'var(--mc-text-1)'
  },
  list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' },
  row: { paddingBlock: 6, borderBlockEnd: '1px solid var(--mc-divider)' },
  rowLine: { display: 'flex', alignItems: 'baseline', gap: 8, minHeight: 'var(--mc-row-dense)' },
  dot: { flex: 'none', width: 8, height: 8, borderRadius: 'var(--mc-radius-pill)', alignSelf: 'center' },
  time: { flex: 'none', fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' },
  text: {
    flex: 1, minWidth: 0, textAlign: 'start', fontSize: 'var(--mc-fs-body)', lineHeight: 'var(--mc-lh-body)',
    overflowWrap: 'anywhere'
  },
  age: { color: 'var(--mc-text-3)', fontSize: 'var(--mc-fs-caption)' },
  expander: {
    flex: 'none', font: 'inherit', width: 24, height: 24, border: 0, cursor: 'pointer',
    borderRadius: 'var(--mc-radius-1)', background: 'transparent', color: 'var(--mc-text-2)',
    boxShadow: 'inset 0 0 0 1px var(--mc-divider)'
  },
  orderBox: {
    display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
    marginBlockStart: 4, paddingInlineStart: 16
  },
  tickets: { display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', marginInlineEnd: 'auto' },
  ticket: { ...chipBase, borderRadius: 'var(--mc-radius-1)' },
  orderActions: { display: 'inline-flex', gap: 6 },
  meta: { fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' },
  raw: {
    margin: 0, marginBlockStart: 6, padding: 8, maxHeight: 240, overflow: 'auto',
    background: 'var(--mc-bg-sheet)', boxShadow: 'inset 0 0 0 1px var(--mc-divider)',
    borderRadius: 'var(--mc-radius-1)', fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-caption)',
    lineHeight: 'var(--mc-lh-caption)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', textAlign: 'start'
  },
  more: { display: 'flex', justifyContent: 'center', paddingBlock: 12 }
};
