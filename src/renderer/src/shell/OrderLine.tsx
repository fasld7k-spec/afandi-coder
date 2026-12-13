import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import type { NavView } from '@/store/nav';
import { useTaskLedger } from '@/store/taskLedger';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import { notePersonSent } from '@/components/season/seasonEvents';
import { sendToAgent } from '@/views/chat/sendToAgent';
import { showToast } from '@/components/toast';
import { isComposingKey } from '@shared/imeGuard';
import { isOfficeStaff } from '@shared/officeStaff';
import { useRailProjects } from './ProjectRail';
import {
  parseOrder,
  ticketsForOrders,
  VIEW_COMMANDS,
  type OrderCommand,
  type OrderIntent,
  type OrderWarning,
  type ParsedOrder
} from './orderGrammar';

/** One stored order (main/ordersLog.ts), as the bridge hands it over. */
type OrderLogEntry = Awaited<ReturnType<Window['cth']['ordersList']>>[number];

const INTENTS: readonly OrderIntent[] = ['request', 'query', 'inform'];
/** The receipts list shows this many, newest first. */
const RECEIPTS_SHOWN = 20;
/** The textarea grows to this many lines, then scrolls. */
const MAX_LINES = 4;
const FLASH_MS = 4000;
/** The last dispatch seed (store dispatchSeedRequest) the line took: each is put in once, not again on a remount. */
let seedTaken = 0;

/**
 * The order line (blueprint 3.11): under the stage, 52px when empty; not under
 * the chat, whose own composer is the one door there (office cleanup
 * 2026-12-10, audit F1). It stays mounted in the chat, drawing nothing, so a
 * prefill still lands: the palette's send goes out from here, and a prefill
 * to read first takes the person to the office, where the line shows.
 * Plain text goes to Eng. Sayed through the same door as the Command Center's
 * dispatch box (typed into his session, sendToAgent); @name puts it in that
 * agent's own queue (the MessageQueueComposer path); #project attaches the project;
 * /command runs a command. A badge says where Enter will send it before Enter.
 * In an agent's workspace the default target is that agent.
 */
export function OrderLine() {
  const { t } = useTranslation();
  const agentsAll = useStore((s) => s.agents);
  const view = useStore((s) => s.nav.view);
  const navAgentId = useStore((s) => s.nav.agentId);
  const lensProjectId = useStore((s) => s.nav.lensProjectId);
  const projects = useRailProjects();
  const resolvedGodName = useResolvedGodName();

  const agents = useMemo(() => agentsAll.filter((a) => !a.archived), [agentsAll]);
  const god = agents.find((a) => a.isGod);
  const godId = god?.id ?? 'god';
  const godName = god?.name ?? resolvedGodName;

  const [text, setText] = useState('');
  const [intent, setIntent] = useState<OrderIntent>('request');
  /** In a workspace: the person chose to send this one to Sayed instead. */
  const [toGod, setToGod] = useState(false);
  const [sending, setSending] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [receiptsOpen, setReceiptsOpen] = useState(false);
  const [orders, setOrders] = useState<OrderLogEntry[]>([]);
  /** Bumped by a prefill that asks to be sent: the send runs on the render that has its text. */
  const [autoSend, setAutoSend] = useState(0);

  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Put `value` in the line as a request to Sayed; `sendNow` sends it as Enter would. */
  const prefill = (value: string, sendNow: boolean) => {
    setText(value);
    setIntent('request');
    setToGod(true);
    if (sendNow) setAutoSend((n) => n + 1);
    window.requestAnimationFrame(() => boxRef.current?.focus());
  };

  // A new workspace starts on its own agent again.
  useEffect(() => { setToGod(false); }, [navAgentId, view]);

  // The log, once; each send adds its own entry after.
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(window.cth.ordersList?.())
      .catch(() => [])
      .then((list) => { if (!cancelled && Array.isArray(list)) setOrders(list); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  // The inbox's "turn into task" (meeting minutes) fills the line with a
  // request to Sayed; the person reads it and sends it (inbox/useInbox.ts).
  // The palette's "send to Eng. Sayed" adds send: true, and the line sends it
  // through its own send once the text is in (autoSend below).
  useEffect(() => {
    const onPrefill = (e: Event) => {
      const detail = (e as CustomEvent<{ text?: unknown; send?: unknown }>).detail;
      const text = detail?.text;
      if (typeof text !== 'string' || !text.trim()) return;
      const sendNow = detail?.send === true;
      const st = useStore.getState();
      if (!sendNow && st.nav.view === 'chat') st.navigate({ view: 'floor' });
      prefill(text, sendNow);
    };
    window.addEventListener('mc:prefill-order', onPrefill);
    return () => window.removeEventListener('mc:prefill-order', onPrefill);
    // `prefill` only sets state: the first render's is as good as any.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The dispatch box's seed (a card's "assign", the setup panel's "ask Sayed"):
  // the Command Center's box held it before the office cleanup; the line holds
  // it now, for the person to read and send. ccTabToNav brings them here.
  const dispatchSeed = useStore((s) => s.dispatchSeedRequest);
  useEffect(() => {
    if (!dispatchSeed || dispatchSeed.seq <= seedTaken || !dispatchSeed.text.trim()) return;
    seedTaken = dispatchSeed.seq;
    prefill(dispatchSeed.text, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatchSeed]);

  const selectedAgentId = view === 'workspace' && !toGod ? navAgentId : undefined;
  const ctx = useMemo(() => ({
    // The manager plans workers' work, not the office staff's (the secretary takes the owner's requests directly).
    agents: agents.map((a) => ({ id: a.id, name: a.name, managed: !isOfficeStaff(a) && !a.onHold })),
    projects: projects.map((p) => ({ id: p.id, name: p.name })),
    selectedAgentId,
    godId,
    intent,
    lensProjectId
  }), [agents, projects, selectedAgentId, godId, intent, lensProjectId]);
  const parsed = useMemo(() => parseOrder(text, ctx), [text, ctx]);

  const nameOf = (id: string): string => agents.find((a) => a.id === id)?.name ?? id;
  const projectName = (id: string | undefined): string | undefined =>
    id ? projects.find((p) => p.id === id)?.name : undefined;

  // The textarea grows with what is typed, up to MAX_LINES.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const cs = window.getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 20;
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const max = line * MAX_LINES + pad;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [text]);

  /** The line's own note under the text; in the chat, where the line draws
   *  nothing (a palette send goes out from here), a toast says it instead. */
  const showFlash = (msg: string, failed = false) => {
    if (useStore.getState().nav.view === 'chat') showToast(msg, { tone: failed ? 'bad' : 'ok' });
    setFlash(msg);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), FLASH_MS);
  };

  const runCommand = (cmd: OrderCommand, projectId: string | undefined) => {
    const st = useStore.getState();
    switch (cmd.name) {
      case 'meeting': st.openOverlay('meeting', projectId ? { projectId } : undefined); break;
      case 'hire': st.openOverlay('hire'); break;
      case 'settings': st.openOverlay('settings'); break;
      default:
        if (VIEW_COMMANDS.has(cmd.name)) st.navigate({ view: cmd.name as NavView });
    }
  };

  const logOrder = (entry: Parameters<Window['cth']['ordersAppend']>[0]) => {
    void Promise.resolve(window.cth.ordersAppend?.(entry))
      .then((res) => { if (res && res.ok) setOrders((list) => [...list, res.entry]); })
      .catch(() => { /* the order went out; only its receipt is missing */ });
  };

  const send = async () => {
    if (sending) return;
    const p: ParsedOrder = parsed;
    const typed = text.trim();
    if (p.command) {
      runCommand(p.command, p.projectId);
      setText('');
      return;
    }
    if (!p.body) return;
    const pName = projectName(p.projectId);
    setSending(true);
    try {
      if (p.target.kind === 'agent') {
        // The MessageQueueComposer path: the agent's own queue, typed when it is free.
        const agentId = p.target.id;
        const body = pName
          ? `${p.body}\n\n${t('shell.orderLine.projectNote', { name: pName, id: p.projectId })}`
          : p.body;
        useStore.getState().enqueueMessage(agentId, body, { person: true });
        notePersonSent(agentId);
        showFlash(t('shell.orderLine.queuedFor', { name: nameOf(agentId) }));
        logOrder({ text: typed, target: { kind: 'agent', id: agentId }, intent: p.intent, ...(p.projectId ? { projectId: p.projectId } : {}) });
      } else {
        // The manager's dispatch path (the order line took over the Command
        // Center's box): typed into his session; the intent chip leads as the first line.
        let full = p.body;
        if (pName) full += `\n\n${t('shell.orderLine.projectNote', { name: pName, id: p.projectId })}`;
        if (p.target.kind === 'unknownAgent') full += `\n\n${t('shell.orderLine.unknownAgentNote', { name: p.target.name })}`;
        const subject = p.intent === 'request'
          ? t('commandCenter.taskFromHuman')
          : t(`shell.orderLine.subject.${p.intent}`);
        const sentTo = sendToAgent('god', `${subject}\n${full}`);
        if (!sentTo) {
          // Keep the text: nothing was sent (no manager on the floor).
          showFlash(t('commandCenter.dispatchFailed', { error: '?' }), true);
          return;
        }
        showFlash(t('commandCenter.sentToMichael', { godName }));
        logOrder({
          text: typed,
          target: { kind: 'god' },
          intent: p.intent,
          ...(p.projectId ? { projectId: p.projectId } : {})
        });
      }
      setText('');
      setIntent('request');
      setToGod(false);
    } catch (e) {
      showFlash(t('commandCenter.dispatchFailed', { error: e instanceof Error ? e.message : String(e) }), true);
    } finally {
      setSending(false);
    }
  };

  // A prefill with send: true goes out as if Enter were pressed, from the
  // render that already holds its text (and the Sayed target it set).
  useEffect(() => {
    if (autoSend === 0) return;
    void send();
    // Only the bump: `send` is this render's own, with the prefilled text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSend]);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    } else if (e.key === 'Escape' && receiptsOpen) {
      e.preventDefault();
      setReceiptsOpen(false);
    }
  };

  // Close the receipts on a click elsewhere.
  useEffect(() => {
    if (!receiptsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) setReceiptsOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [receiptsOpen]);

  const workspaceAgent = view === 'workspace' && navAgentId && navAgentId !== godId ? agents.find((a) => a.id === navAgentId) : undefined;
  const placeholder = parsed.target.kind === 'agent' && !parsed.explicitTarget
    ? t('shell.orderLine.placeholderAgent', { name: nameOf(parsed.target.id) })
    : t('shell.orderLine.placeholder', { godName });
  const canSend = !sending && (!!parsed.command || !!parsed.body);
  const recent = orders.slice(-RECEIPTS_SHOWN).reverse();

  // The chat's own composer is the one there (audit F1); the hooks above keep running.
  if (view === 'chat') return null;

  return (
    <div
      ref={rootRef}
      className="mc-order-line"
      data-slot="order-line"
      style={S.root}
    >
      <DestinationBadge parsed={parsed} godName={godName} nameOf={nameOf} />
      {workspaceAgent && !parsed.explicitTarget && !parsed.command && (
        <button
          type="button"
          style={S.chip}
          onClick={() => setToGod((v) => !v)}
          title={toGod ? t('shell.orderLine.backToAgent', { name: workspaceAgent.name }) : t('shell.orderLine.backToGod', { godName })}
        >
          {toGod ? t('shell.orderLine.backToAgent', { name: workspaceAgent.name }) : t('shell.orderLine.backToGod', { godName })}
        </button>
      )}
      <div role="radiogroup" aria-label={t('shell.orderLine.intentLabel')} style={S.chips}>
        {INTENTS.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={intent === k}
            style={intent === k ? S.chipOn : S.chip}
            onClick={() => { setIntent(k); boxRef.current?.focus(); }}
          >
            {t(`shell.orderLine.chip.${k}`)}
          </button>
        ))}
      </div>
      <div style={S.field}>
        <textarea
          ref={boxRef}
          className="mc-order-line-box"
          rows={1}
          value={text}
          dir="auto"
          aria-label={t('shell.orderLine.label')}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          style={S.box}
        />
        {(parsed.warnings.length > 0 || flash) && (
          <div role="status" aria-live="polite" style={S.notes}>
            {flash ?? parsed.warnings.map((w) => warningText(t, w, godName, nameOf)).join(' · ')}
          </div>
        )}
      </div>
      <button
        type="button"
        style={S.chip}
        aria-expanded={receiptsOpen}
        onClick={() => setReceiptsOpen((v) => !v)}
      >
        {t('shell.orderLine.receipts')} <bdi>{recent.length}</bdi>
      </button>
      <button
        type="button"
        style={canSend ? S.send : { ...S.send, opacity: 0.5, cursor: 'default' }}
        disabled={!canSend}
        onClick={() => { void send(); }}
      >
        {t('shell.orderLine.send')}
      </button>
      {receiptsOpen && (
        <ReceiptsPanel
          orders={recent}
          allOrders={orders}
          godName={godName}
          nameOf={nameOf}
          projectName={projectName}
          onClose={() => setReceiptsOpen(false)}
        />
      )}
    </div>
  );
}

/* ---- where Enter will send it -------------------------------------------- */

function DestinationBadge({ parsed, godName, nameOf }: { parsed: ParsedOrder; godName: string; nameOf: (id: string) => string }) {
  const { t } = useTranslation();
  if (parsed.command) {
    return (
      <span style={S.badgeCmd} data-dest="command">
        {t(`shell.orderLine.command.${parsed.command.name}`)}
      </span>
    );
  }
  if (parsed.target.kind === 'agent') {
    return (
      <span style={S.badgeAgent} data-dest="agent">
        <Trans
          i18nKey="shell.orderLine.toAgent"
          values={{ name: nameOf(parsed.target.id) }}
          components={{ n: <bdi /> }}
        />
      </span>
    );
  }
  return (
    <span style={S.badgeGod} data-dest="god">
      <Trans
        i18nKey="shell.orderLine.toGod"
        values={{ godName, intent: t(`shell.orderLine.badgeIntent.${parsed.intent}`) }}
        components={{ n: <bdi /> }}
      />
    </span>
  );
}

type TFn = ReturnType<typeof useTranslation>['t'];

function warningText(t: TFn, w: OrderWarning, godName: string, nameOf: (id: string) => string): string {
  switch (w.code) {
    case 'unknownAgent': return t('shell.orderLine.warn.unknownAgent', { name: w.name, godName });
    case 'unknownProject': return t('shell.orderLine.warn.unknownProject', { name: w.name });
    case 'unknownCommand': return t('shell.orderLine.warn.unknownCommand', { name: w.name, godName });
    case 'managed': return t('shell.orderLine.warn.managed', { name: nameOf(w.id), godName });
    case 'extraMention': return t('shell.orderLine.warn.extraMention', { name: w.name });
  }
}

/* ---- receipts: the last orders and what they became ---------------------- */

function ReceiptsPanel({ orders, allOrders, godName, nameOf, projectName, onClose }: {
  orders: OrderLogEntry[];
  allOrders: OrderLogEntry[];
  godName: string;
  nameOf: (id: string) => string;
  projectName: (id: string | undefined) => string | undefined;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { tasks } = useTaskLedger(5000);
  const openTaskDetail = useStore((s) => s.openTaskDetail);
  const tickets = useMemo(() => ticketsForOrders(allOrders, tasks ?? []), [allOrders, tasks]);
  const timeFmt = useMemo(() => {
    try { return new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    catch { return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }); }
  }, [i18n.language]);

  return (
    <div role="dialog" aria-label={t('shell.orderLine.receiptsTitle')} style={S.panel}>
      <div style={S.panelHead}>
        <span style={S.panelTitle}>{t('shell.orderLine.receiptsTitle')}</span>
        <button type="button" style={S.chip} onClick={onClose}>{t('common.close')}</button>
      </div>
      {orders.length === 0 && <p style={S.empty}>{t('shell.orderLine.receiptsEmpty')}</p>}
      <ul style={S.list}>
        {orders.map((o) => {
          const found = tickets.get(o.id) ?? [];
          const at = Date.parse(o.at);
          const pName = projectName(o.projectId);
          return (
            <li key={o.id} style={S.row}>
              <div style={S.rowHead}>
                <span style={S.meta}><bdi>{Number.isFinite(at) ? timeFmt.format(at) : o.at}</bdi></span>
                <span style={S.metaStrong}>
                  {o.target.kind === 'god'
                    ? t('shell.orderLine.receiptToGod', { godName })
                    : t('shell.orderLine.receiptToAgent', { name: nameOf(o.target.id) })}
                </span>
                <span style={S.meta}>{t(`shell.orderLine.badgeIntent.${o.intent}`)}</span>
                {pName && <span style={S.meta}><bdi>{pName}</bdi></span>}
              </div>
              <div style={S.rowText} dir="auto">{o.text}</div>
              <div style={S.tickets}>
                {found.length === 0
                  ? <span style={S.meta}>{t('shell.orderLine.noTicketYet')}</span>
                  : found.map((task) => (
                    <button key={task.id} type="button" style={S.ticket} onClick={() => openTaskDetail(task.id)}>
                      <bdi>{task.id}</bdi> {t(`shell.orderLine.status.${task.status}`, { defaultValue: task.status })}
                    </button>
                  ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---- styles: tokens only, logical properties ----------------------------- */

const chipBase: CSSProperties = {
  font: 'inherit',
  fontSize: 'var(--mc-fs-caption)',
  paddingBlock: 3,
  paddingInline: 9,
  border: 0,
  borderRadius: 'var(--mc-radius-1)',
  whiteSpace: 'nowrap',
  display: 'inline-flex',
  gap: 5,
  alignItems: 'center',
  cursor: 'pointer',
  background: 'var(--mc-bg-stage)',
  boxShadow: 'inset 0 0 0 1px var(--mc-divider)',
  color: 'var(--mc-text-2)'
};

const S: Record<string, CSSProperties> = {
  root: {
    position: 'relative',
    height: 'auto',
    minHeight: 52,
    gap: 8,
    paddingBlock: 8,
    alignItems: 'center'
  },
  chips: { display: 'inline-flex', gap: 4, flex: 'none' },
  chip: chipBase,
  chipOn: { ...chipBase, background: 'var(--mc-text-1)', color: 'var(--mc-bg-sheet)', boxShadow: 'none' },
  badgeGod: {
    ...chipBase,
    cursor: 'default',
    fontWeight: 600,
    color: 'var(--mc-text-1)',
    background: 'var(--cth-lemon-light)',
    boxShadow: 'inset 0 0 0 1px var(--cth-lemon)'
  },
  badgeAgent: {
    ...chipBase,
    cursor: 'default',
    fontWeight: 600,
    color: 'var(--mc-text-1)',
    background: 'var(--cth-mint-light)',
    boxShadow: 'inset 0 0 0 1px var(--cth-mint)'
  },
  badgeCmd: {
    ...chipBase,
    cursor: 'default',
    fontWeight: 600,
    color: 'var(--mc-text-1)',
    background: 'var(--cth-sky-light)',
    boxShadow: 'inset 0 0 0 1px var(--cth-sky)'
  },
  field: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 },
  box: {
    width: '100%',
    resize: 'none',
    border: 0,
    background: 'transparent',
    font: 'inherit',
    fontSize: 'var(--mc-fs-body)',
    lineHeight: 1.45,
    paddingBlock: 6,
    paddingInline: 4,
    color: 'var(--mc-text-1)',
    textAlign: 'start'
  },
  notes: {
    fontSize: 'var(--mc-fs-meta)',
    color: 'var(--mc-warn-ink)',
    paddingInline: 4,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis'
  },
  send: {
    ...chipBase,
    fontWeight: 600,
    background: 'var(--cth-lemon)',
    color: 'var(--mc-text-1)',
    boxShadow: 'inset 0 0 0 1px var(--mc-sheet-ring)'
  },
  panel: {
    position: 'absolute',
    insetBlockEnd: 'calc(100% + 6px)',
    insetInlineEnd: 0,
    width: 'min(520px, 100%)',
    maxHeight: 420,
    overflowY: 'auto',
    background: 'var(--mc-bg-sheet)',
    boxShadow: 'var(--mc-elev-2)',
    zIndex: 'var(--mc-z-floor-chrome)',
    paddingBlock: 8,
    paddingInline: 10,
    textAlign: 'start'
  },
  panelHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBlockEnd: 6 },
  panelTitle: { fontWeight: 700, fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-1)' },
  empty: { margin: 0, fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-3)' },
  list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 },
  row: { paddingBlock: 6, borderBlockEnd: '1px solid var(--mc-divider)' },
  rowHead: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' },
  meta: { fontSize: 'var(--mc-fs-meta)', color: 'var(--mc-text-3)' },
  metaStrong: { fontSize: 'var(--mc-fs-meta)', color: 'var(--mc-text-1)', fontWeight: 600 },
  rowText: {
    fontSize: 'var(--mc-fs-small)',
    color: 'var(--mc-text-2)',
    marginBlock: 2,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap'
  },
  tickets: { display: 'flex', flexWrap: 'wrap', gap: 4 },
  ticket: { ...chipBase, fontSize: 'var(--mc-fs-meta)', paddingBlock: 1, paddingInline: 6 }
};
