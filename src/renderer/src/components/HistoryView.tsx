// Ported from Prozzta/guppyos 02d0d50b (MIT).
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { HistoryItem, HistoryProvider } from '@shared/history';
import { hasArabic } from '@shared/arabicText';
import { useRtl } from '@/i18n/useDirection';
import { MarkdownPreview } from '@/markdown/MarkdownPreview';
import { messageDir } from '@/markdown/contentDir';
import { useFmtNum } from '@/design/digits';
import { useStore } from '@/store/store';
import { PixelButton } from './PixelButton';
import {
  EMPTY_WINDOW,
  UNAVAILABLE_KEY,
  applyNewer,
  applyOlder,
  applyTail,
  clockOf,
  visibleRange,
  type HistoryWindow
} from './historyModel';
import {
  clockHM,
  firstLine,
  groupChatRows,
  isAppPrompt,
  isLongPrompt,
  rowIndexOfItem,
  singleRows,
  toolNames,
  type ChatRow
} from './chatModel';
import { parseStatusLine } from './chatStatus';

/**
 * An agent's conversation, read from its engine's OWN record of the session:
 * what was sent in (PROMPT),
 * what the agent wrote (REPLY), one line per tool use, and a rule where the
 * conversation was compacted. The terminal's scrollback is not that record:
 * resize repaints and replays pile stale frames into it. Read only, never
 * sent anywhere; it survives restarts and reloads because it reads the file
 * again (window.cth.historyPage, by agent id only).
 *
 * Virtualised: only rows in view (plus an overscan) are mounted, and the
 * model (historyModel.ts) keeps at most HISTORY_RETAIN_MAX items. It follows
 * new turns only while scrolled to the bottom. Every box has an even border
 * and the kind sits in a chip (no coloured edge).
 *
 * The `chat` variant is the reading pane beside the terminal: a chat, not a log.
 * The person's prompts are bubbles, the agent's replies cards, both markdown
 * with each block's direction from its own script (contentDir.ts); runs of tool
 * calls fold into one row (chatModel.ts), grouped BEFORE the virtual window so
 * the list measures rows. No footer or Load older bar (scrolling to the top
 * pages older), and hook events wake it so a finished reply shows at once.
 */

const POLL_MS = 2000;
/** Hook events that mean the transcript just grew. */
const WAKE: ReadonlySet<string> = new Set(['Stop', 'SubagentStop', 'PostToolUse', 'UserPromptSubmit', 'PostCompact']);
/** At most one immediate read per this long. */
const WAKE_THROTTLE_MS = 250;
/** A second read this much later: the line can land just after the hook. */
const WAKE_LATE_MS = 400;
/** Chat mode: this close to the top pages older. */
const OLDER_AT_PX = 40;
const EST_ROW = 44;
const STICK_PX = 24;

const ENGINE: Record<HistoryProvider, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
/** The compaction markers main writes (main/historyNormalize.ts), shown in the reader's words. */
const COMPACTED: ReadonlySet<string> = new Set(['Conversation compacted', 'Context compacted']);

/** One History-tab row (and the chat pane's compaction rule). Exported for render tests. */
export const HistoryRow = memo(function HistoryRow({ item }: { item: HistoryItem }) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const fmt = useFmtNum();
  // Direction from the script that dominates the text (contentDir.ts), not its
  // first letter: "Claude Code يعمل…" reads right to left, an English line under
  // an Arabic UI left to right. English under an English UI keeps no dir, as before.
  const dir = hasArabic(item.text) || rtl ? (messageDir(item.text) ?? 'auto') : undefined;
  const clock = fmt(clockOf(item.at));
  const when = item.at !== null ? new Date(item.at).toLocaleString() : undefined;
  if (item.kind === 'system') {
    // A rule with the words in the middle, not dashes typed into the text.
    const rule: CSSProperties = { flex: 1, height: 1, background: 'var(--cth-ink-300)' };
    return (
      <div data-kind="system" title={when} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', fontSize: 11, color: 'var(--cth-ink-500)', fontFamily: 'var(--cth-font-ui)' }}>
        <span style={rule} />
        <span dir={dir}>{COMPACTED.has(item.text) ? t('history.compacted') : item.text}</span>
        {clock && <span dir="ltr" style={{ fontFamily: 'var(--cth-font-mono)' }}>{clock}</span>}
        <span style={rule} />
      </div>
    );
  }
  if (item.kind === 'tool') {
    return (
      <div data-kind="tool" title={when} style={{
        display: 'flex', gap: 6, alignItems: 'baseline', paddingBlock: 2, paddingInline: '18px 10px',
        fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)', minWidth: 0
      }}>
        <span aria-hidden style={{ flexShrink: 0 }}>›</span>
        <span dir="ltr" style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.text}</span>
        {clock && <span dir="ltr" style={{ flexShrink: 0 }}>{clock}</span>}
      </div>
    );
  }
  const prompt = item.kind === 'user';
  const tag: CSSProperties = { fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '14px', padding: '1px 5px 0', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)' };
  return (
    <div data-kind={item.kind} style={{
      margin: '6px 8px', padding: '6px 10px 8px',
      boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)', background: 'var(--cth-paper-100)'
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <span style={{ ...tag, color: 'var(--cth-ink-900)', background: prompt ? 'var(--cth-sky-light)' : 'var(--cth-mint-light)' }}>
          {t(prompt ? 'history.prompt' : 'history.reply')}
        </span>
        {clock && <span dir="ltr" title={when} style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)' }}>{clock}</span>}
      </div>
      {/* The conversation stays as written. */}
      <div dir={dir} style={{ fontSize: 13, lineHeight: '18px', color: 'var(--cth-ink-900)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>
        {item.text}
        {item.truncated && <small style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}> {t('history.cut')}</small>}
      </div>
    </div>
  );
});

// ─── The chat pane's rows ─────────────────────────────────────────────────────
//
// The person's prompts are tinted bubbles on the inline-end side, the agent's
// replies cards on the inline-start side, each under a small label (you / the
// agent's name) and a muted clock in the user's digits. The side follows the UI;
// the text inside follows its own script (MarkdownPreview dir="content"). Styles
// live in shell/workspace.css under .mc-chat-pane.

/** Fold/open state lives in HistoryView, keyed by row, so a row scrolled out of the
 *  virtual window and back keeps it. A prompt uses `more:<item id>`, a tool group its row id. */
interface ChatRowProps {
  row: ChatRow;
  agentName: string;
  open: boolean;
  onToggle: (key: string) => void;
}

/** The key a row's fold state is kept under. */
export const foldKey = (row: ChatRow): string => (row.kind === 'tools' || row.item.kind === 'tool' ? row.id : `more:${row.id}`);

/** The clock: muted, in the user's digits, always laid out as written (isolated LTR). */
function ChatClock({ at }: { at: number | null }) {
  const fmt = useFmtNum();
  const clock = clockHM(at);
  if (!clock) return null;
  return <span className="mc-chat-clock" dir="ltr" title={at !== null ? new Date(at).toLocaleString() : undefined}>{fmt(clock)}</span>;
}

/** One chat row. Exported for render tests and the chat view's «التفاصيل» (views/chat/ChatBubbles.tsx). */
export const ChatRowView = memo(function ChatRowView({ row, agentName, open, onToggle }: ChatRowProps) {
  const key = foldKey(row);
  const toggle = () => onToggle(key);
  if (row.kind === 'tools') return <ToolGroup items={row.items} open={open} onToggle={toggle} />;
  const item = row.item;
  if (item.kind === 'system') return <HistoryRow item={item} />;
  if (item.kind === 'tool') return <ToolGroup items={[item]} open={open} onToggle={toggle} />;
  if (item.kind === 'user' && isAppPrompt(item.text)) return <AppPrompt item={item} open={open} onToggle={toggle} />;
  return <ChatMessage item={item} agentName={agentName} open={open} onToggle={toggle} />;
});

/** A prompt or reply as a bubble or card. */
export function ChatMessage({ item, agentName, open, onToggle }: { item: HistoryItem; agentName: string; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const mine = item.kind === 'user';
  // The whole message's direction: where its text lines up inside the bubble.
  const dir = messageDir(item.text) ?? undefined;
  const long = mine && isLongPrompt(item.text);
  // An agent's update opening with "**<stage>** · <card> · <progress>" shows that line as chips.
  const head = mine ? null : parseStatusLine(item.text);
  return (
    <div className="mc-chat-msg" data-kind={item.kind} data-side={mine ? 'end' : 'start'}>
      <div className="mc-chat-meta">
        <span className="mc-chat-who">{mine ? t('chat.you', { defaultValue: 'You' }) : agentName || t('chat.agent', { defaultValue: 'Agent' })}</span>
        <ChatClock at={item.at} />
      </div>
      <div className={mine ? 'mc-chat-bubble' : 'mc-chat-card'} dir={dir}>
        <div className="mc-chat-body" data-clamped={long && !open ? 'true' : undefined}>
          {head && (
            <div className="mc-chat-statusline">
              <span className="mc-chat-statusline-stage" dir="auto">{head.stage}</span>
              {head.parts.map((p, i) => <span key={i} className="mc-chat-statusline-part" dir="auto">{p}</span>)}
            </div>
          )}
          <MarkdownPreview source={head ? head.body : item.text} variant="card" dir="content" />
        </div>
        {item.truncated && <small className="mc-chat-cut">{t('history.cut')}</small>}
        {long && (
          <button type="button" className="mc-chat-more" aria-expanded={open} onClick={onToggle}>
            {open ? t('chat.showLess', { defaultValue: 'Show less' }) : t('chat.showMore', { defaultValue: 'Show more' })}
          </button>
        )}
      </div>
    </div>
  );
}

/** Text the app typed in for the agent (an inbox wake, the roster): one folded line until opened. */
function AppPrompt({ item, open, onToggle }: { item: HistoryItem; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="mc-chat-app" data-open={open ? 'true' : undefined}>
      <button type="button" className="mc-chat-fold" aria-expanded={open} onClick={onToggle}>
        <span className="mc-chat-chev" aria-hidden>▸</span>
        <span className="mc-chat-fold-label">{t('chat.appMessage', { defaultValue: 'From the app' })}</span>
        {!open && <span className="mc-chat-fold-names" dir="auto">{firstLine(item.text)}</span>}
        <ChatClock at={item.at} />
      </button>
      {open && (
        <div className="mc-chat-app-body" dir={messageDir(item.text) ?? undefined}>
          <MarkdownPreview source={item.text} variant="card" dir="content" />
        </div>
      )}
    </div>
  );
}

/** A run of tool calls as one row ("⚙ 7 tools · Bash, Edit…"), opened to one line per call. */
export function ToolGroup({ items, open, onToggle }: { items: HistoryItem[]; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const fmt = useFmtNum();
  const n = items.length;
  const { names, more } = toolNames(items);
  return (
    <div className="mc-chat-tools" data-kind="tools" data-open={open ? 'true' : undefined}>
      <button type="button" className="mc-chat-fold" aria-expanded={open} onClick={onToggle}>
        <span className="mc-chat-chev" aria-hidden>▸</span>
        <span className="mc-chat-fold-label"><span aria-hidden>⚙ </span>{t('chat.tools', { count: n, n: fmt(n), defaultValue: '{{n}} tools' })}</span>
        <span className="mc-chat-fold-names" dir="ltr">{names.join(', ')}{more ? '…' : ''}</span>
        <ChatClock at={items[n - 1].at} />
      </button>
      {open && (
        <ol className="mc-chat-tools-list">
          {items.map((i) => (
            <li key={i.id} title={i.text}>
              <span className="mc-chat-tool-text" dir="ltr">{i.text}</span>
              <ChatClock at={i.at} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export interface HistoryListProps {
  win: HistoryWindow;
  /** The rows (one per item in the tab; tool runs grouped in the chat), from singleRows / groupChatRows. */
  rows: readonly ChatRow[];
  /** The rows to mount, from visibleRange. */
  first: number;
  last: number;
  padTop: number;
  padBottom: number;
  loading: boolean;
  following: boolean;
  onLoadOlder?: () => void;
  onJumpLatest?: () => void;
  /** The chat pane: bubbles and cards, no Load older bar. */
  chat?: boolean;
  /** Chat: the label over the agent's replies. */
  agentName?: string;
  /** Chat: the rows (by fold key) the person opened. */
  open?: ReadonlySet<string>;
  onToggle?: (key: string) => void;
}

const NO_OPEN: ReadonlySet<string> = new Set();
const NOOP = (): void => {};

/** The presentational list: header controls, spacers and the mounted rows. Exported for render tests. */
export function HistoryList({
  win, rows, first, last, padTop, padBottom, loading, following, onLoadOlder, onJumpLatest,
  chat = false, agentName = '', open = NO_OPEN, onToggle = NOOP
}: HistoryListProps) {
  const { t } = useTranslation();
  const state: CSSProperties = { padding: '40px 24px', textAlign: 'center', fontSize: 13, lineHeight: '19px', color: 'var(--cth-ink-700)' };
  const button = (label: string, onClick?: () => void, disabled?: boolean) =>
    <PixelButton size="sm" variant="ghost" onClick={onClick} disabled={disabled}>{label}</PixelButton>;
  if (win.unavailable) return <div style={state}>{t(UNAVAILABLE_KEY[win.unavailable])}</div>;
  // The chat pane says when replies show up: once each message is written, not live.
  const empty = t(chat ? 'chat.empty' : 'history.empty');
  if (!win.fileId) return <div style={state}>{loading ? '' : empty}</div>;
  return (
    <>
      {!chat && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 6 }}>
          {win.atStart
            ? <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{t('history.start')}</span>
            : button(t('history.loadOlder'), onLoadOlder, loading)}
        </div>
      )}
      {win.items.length === 0 && <div style={state}>{empty}</div>}
      <div data-pad-top style={{ height: padTop }} />
      {/* The measured wrapper CONTAINS its row's margins (flow-root), so its offsetHeight is the
          row's true stride; collapsed margins would make every message row measure short. */}
      {rows.slice(first, last).map((row) => (
        <div key={row.id} data-hid={row.id} style={{ display: 'flow-root' }}>
          {chat
            ? <ChatRowView row={row} agentName={agentName} open={open.has(foldKey(row))} onToggle={onToggle} />
            : row.kind === 'item' && <HistoryRow item={row.item} />}
        </div>
      ))}
      <div style={{ height: padBottom }} />
      {!following && (
        <div style={{ position: 'sticky', bottom: 8, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
          <span style={{ pointerEvents: 'auto' }}>
            <PixelButton variant="secondary" size="sm" onClick={onJumpLatest}>{t('history.jump')}</PixelButton>
          </span>
        </div>
      )}
    </>
  );
}

export interface HistoryViewProps {
  agentId: string;
  /** `tab` (default): the History tab. `chat`: the reading pane beside the terminal. */
  variant?: 'tab' | 'chat';
}

export function HistoryView({ agentId, variant = 'tab' }: HistoryViewProps) {
  const { t } = useTranslation();
  const chat = variant === 'chat';
  const agentName = useStore((s) => (chat ? s.agents.find((a) => a.id === agentId)?.name ?? '' : ''));
  const [win, setWin] = useState<HistoryWindow>(EMPTY_WINDOW);
  const [loading, setLoading] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const [, setMeasureTick] = useState(0);
  // Chat: which folded rows (tool groups, long or app prompts) the person opened.
  const [open, setOpen] = useState<ReadonlySet<string>>(NO_OPEN);
  const onToggle = useCallback((key: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);

  // Rows, not items, are what the virtual window measures and mounts. Grouped
  // before visibleRange; each row keyed by its first item's id.
  const rows = useMemo(() => (chat ? groupChatRows(win.items) : singleRows(win.items)), [chat, win.items]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const scroller = useRef<HTMLDivElement | null>(null);
  const winRef = useRef(win);
  winRef.current = win;
  const busy = useRef(false);
  const stick = useRef(true);
  const heights = useRef(new Map<string, number>());
  const widthRef = useRef(0);
  // Set before an older page is prepended: the item that was first on screen, and how far
  // below the viewport's top it sat. Held until its row is mounted and measured in place.
  // An ITEM id, so it still finds its row when an older tool run merges into the group it sat in.
  const anchor = useRef<{ id: string; delta: number; until: number } | null>(null);
  const historyPage = useCallback(
    (req: Parameters<typeof window.cth.historyPage>[0]) => window.cth.historyPage(req),
    []
  );

  const loadTail = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const page = await historyPage({ agentId });
      heights.current.clear();
      stick.current = true;
      setAtBottom(true);
      setWin(applyTail(page));
    } catch {
      if (!winRef.current.fileId) setWin({ ...EMPTY_WINDOW, unavailable: 'unreadable' });
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [agentId, historyPage]);

  const loadOlder = useCallback(async () => {
    const w = winRef.current;
    if (busy.current || w.atStart || !w.fileId) return;
    busy.current = true;
    setLoading(true);
    let reload = false;
    try {
      const page = await historyPage({ agentId, before: w.start });
      const next = applyOlder(winRef.current, page);
      if (next === 'reload') reload = true;
      else {
        const el = scroller.current;
        if (el) {
          const row = [...el.querySelectorAll<HTMLElement>('[data-hid]')].find((r) => r.offsetTop + r.offsetHeight > el.scrollTop);
          anchor.current = row ? { id: row.dataset.hid!, delta: row.offsetTop - el.scrollTop, until: Date.now() + 1500 } : null;
        }
        stick.current = false;
        setWin(next);
      }
    } catch { /* keep what is shown */ } finally {
      busy.current = false;
      setLoading(false);
    }
    if (reload) void loadTail();
  }, [agentId, loadTail, historyPage]);

  // At the live end already: just scroll down. Otherwise the tail is reloaded.
  const jumpLatest = useCallback(() => {
    const el = scroller.current;
    if (winRef.current.live && el) {
      stick.current = true;
      setAtBottom(true);
      el.scrollTop = el.scrollHeight;
      setScrollTop(el.scrollTop);
      return;
    }
    void loadTail();
  }, [loadTail]);

  // First load, and a fresh start whenever the agent changes. Dropped on unmount.
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    if (shownFor.current !== agentId) {
      shownFor.current = agentId;
      setWin(EMPTY_WINDOW);
      setOpen(NO_OPEN);
      heights.current.clear();
    }
    void loadTail();
  }, [agentId, loadTail]);

  // Follow: read what is new. No source yet → retry the tail. Held in a ref so
  // the poll and the hook listener always run the current one.
  const tick = useRef<() => void>(() => {});
  tick.current = () => {
    const w = winRef.current;
    if (busy.current) return;
    if (!w.fileId) { void loadTail(); return; }
    if (!w.live) return;
    busy.current = true;
    historyPage({ agentId, after: w.end }).then((page) => {
      busy.current = false;
      const next = applyNewer(winRef.current, page);
      if (next === 'reload') { void loadTail(); return; }
      if (next !== winRef.current) setWin(next);
    }, () => { busy.current = false; });
  };

  // A size-checked poll while mounted: the fallback.
  useEffect(() => {
    const t = setInterval(() => tick.current(), POLL_MS);
    return () => clearInterval(t);
  }, [agentId]);

  // This agent's hook events mean the transcript just grew: read now (at most
  // once per WAKE_THROTTLE_MS) and once more a moment later.
  useEffect(() => {
    let lastWake = 0;
    let late: ReturnType<typeof setTimeout> | null = null;
    const off = window.cth.onHiveHookEvent?.((e) => {
      if (e.agentId !== agentId || !WAKE.has(e.event)) return;
      const now = Date.now();
      if (now - lastWake >= WAKE_THROTTLE_MS) { lastWake = now; tick.current(); }
      if (late) clearTimeout(late);
      late = setTimeout(() => { late = null; tick.current(); }, WAKE_LATE_MS);
    });
    return () => {
      off?.();
      if (late) clearTimeout(late);
    };
  }, [agentId]);

  // Viewport size; a width change invalidates measured heights.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== widthRef.current) { widthRef.current = el.clientWidth; heights.current.clear(); setMeasureTick((n) => n + 1); }
      setViewport(el.clientHeight);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // After each render: measure mounted rows, then keep the scroll position right.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let changed = false;
    el.querySelectorAll<HTMLElement>('[data-hid]').forEach((row) => {
      const id = row.dataset.hid!;
      const h = row.offsetHeight;
      if (h > 0 && Math.abs((heights.current.get(id) ?? -1) - h) > 0.5) { heights.current.set(id, h); changed = true; }
    });
    const a = anchor.current;
    if (a) {
      const list = rowsRef.current;
      const idx = rowIndexOfItem(list, a.id);
      if (idx < 0 || Date.now() > a.until) anchor.current = null;
      else {
        // In the DOM when mounted; otherwise from the (partly estimated) heights above it.
        const row = el.querySelector<HTMLElement>(`[data-hid="${CSS.escape(list[idx].id)}"]`);
        const pad = el.querySelector<HTMLElement>('[data-pad-top]');
        let top = pad ? pad.offsetTop : 0;
        if (row) top = row.offsetTop;
        else for (let i = 0; i < idx; i += 1) top += heights.current.get(list[i].id) ?? EST_ROW;
        const want = Math.max(0, top - a.delta);
        if (Math.abs(el.scrollTop - want) >= 1) el.scrollTop = want;
        if (row && !changed) anchor.current = null;
      }
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
    // Programmatic scrolls update the virtual window now, not on a later scroll event.
    if (Math.abs(el.scrollTop - scrollTop) >= 1) setScrollTop(el.scrollTop);
    if (changed) setMeasureTick((n) => n + 1);
  });

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    stick.current = bottom;
    if (bottom !== atBottom) setAtBottom(bottom);
    setScrollTop(el.scrollTop);
    // The chat pane has no Load older button: reaching the top pages older.
    if (chat && el.scrollTop < OLDER_AT_PX && !winRef.current.atStart) void loadOlder();
  };

  const hs = rows.map((r) => heights.current.get(r.id) ?? EST_ROW);
  const range = visibleRange(hs, scrollTop, viewport || 600);
  // Following means: the window reaches the live end AND the view is at the bottom.
  const following = win.live && atBottom;

  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
    <div
      ref={scroller}
      onScroll={onScroll}
      data-history-view
      data-variant={variant}
      style={{
        flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto', overflowX: 'hidden',
        // This list keeps its own place (the Load older anchor, the
        // stick-to-bottom). The browser's scroll anchoring would move scrollTop whenever rows
        // above the view mount or unmount, and the layout effect below feeds scrollTop back into
        // the virtual window: the two fought in a render loop React aborts, unmounting the app.
        overflowAnchor: 'none',
        background: 'var(--cth-paper-200)', position: 'relative'
      }}
    >
      <HistoryList
        win={win}
        rows={rows}
        first={range.first}
        last={range.last}
        padTop={range.padTop}
        padBottom={range.padBottom}
        loading={loading}
        following={following || !win.fileId}
        onLoadOlder={() => void loadOlder()}
        onJumpLatest={jumpLatest}
        chat={chat}
        agentName={agentName}
        open={open}
        onToggle={onToggle}
      />
    </div>
      {/* Where it is read from, which the fork leaves out (P5). Not in the chat pane. */}
      {!chat && win.fileId && win.provider && (
        <div style={{ padding: '6px 10px', fontSize: 11, color: 'var(--cth-ink-500)', background: 'var(--cth-cream-100)', boxShadow: 'inset 0 1px 0 var(--cth-ink-300)', flexShrink: 0 }}>
          {t('history.footer', { engine: ENGINE[win.provider] })}
        </div>
      )}
    </div>
  );
}
