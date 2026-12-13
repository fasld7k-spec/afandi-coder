/**
 * THE COMMAND PALETTE (Mission Control, blueprint 3.10): Ctrl+K, or
 * Ctrl+Shift+K from inside a terminal, where Ctrl+K is the shell's kill-line.
 *
 * A 640px sheet 96px from the top with a 48px field. What is typed is matched
 * Arabic-aware (match.ts) against every row, and the rows come grouped: Go to,
 * Agents, Tasks, Projects, Commands, Settings, Files. A prefix narrows the
 * search to one kind: '>' commands, '@' agents, '#' projects, 't:' tasks, ','
 * settings. Text that matches nothing can go to Eng. Sayed as an order (the
 * order line's own send, through 'mc:prefill-order' with send: true).
 *
 * Keys: arrows move, Enter runs, Tab and Shift+Tab jump between groups, Esc
 * closes (and gives focus back to where it was). Drawn by OverlayHost as the
 * 'palette' overlay; it opens with a 90ms scale from .98, which reduced motion
 * turns off.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useTaskLedger } from '@/store/taskLedger';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import { isComposingKey } from '@shared/imeGuard';
import type { IndexEntry } from '@shared/ideFileIndex';
import { useRailProjects, useTr } from '../ProjectRail';
import type { Tr } from '../railModel';
import { parseQuery, rankItems, type PaletteScope } from './match';
import { PALETTE_GROUPS, commandItems, gotoItems, type PaletteGroup, type PaletteItem } from './commands';
import { agentItems, fileItems, fileRoot, loadFileIndex, projectItems, settingsItems, taskItems } from './sources';

export interface PaletteProps {
  /** The overlay entry this palette is drawn for (closed through the stack). */
  overlayId: string;
}

interface Row {
  item: PaletteItem;
  ranges: Array<[number, number]>;
  score: number;
}

/** How many of each group show when the search spans every kind. */
const GROUP_CAP: Record<PaletteGroup, number> = {
  goto: 7, agents: 6, tasks: 6, projects: 5, commands: 8, settings: 6, files: 6
};
/** With a prefix, one kind gets the whole sheet. */
const SCOPED_CAP = 50;
/** Files are searched from this many typed characters (the index can be large). */
const FILES_FROM = 2;

/** Which groups a scope searches. Commands take the Go to rows with them. */
const SCOPE_GROUPS: Record<PaletteScope, readonly PaletteGroup[]> = {
  all: PALETTE_GROUPS,
  commands: ['goto', 'commands'],
  agents: ['agents'],
  projects: ['projects'],
  tasks: ['tasks'],
  settings: ['settings']
};
/** What shows before anything is typed. */
const EMPTY_GROUPS: readonly PaletteGroup[] = ['goto', 'agents', 'commands'];

const SEND_ID = 'palette:send';

function reducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

export function Palette({ overlayId }: PaletteProps) {
  const { t, i18n } = useTranslation();
  const tr = useTr();
  const en = useMemo<Tr>(() => {
    const fixed = i18n.getFixedT('en');
    return (key, opts) => String(fixed(key, opts ?? {}));
  }, [i18n]);
  const isMac = typeof window !== 'undefined' && window.cth?.platform === 'darwin';
  // Only what the rows show: the roster changes on every status tick.
  const agentsKey = useStore((s) => s.agents
    .map((a) => `${a.id}\u0001${a.name}\u0001${a.description}\u0001${a.character}\u0001${a.archived ? 1 : 0}`)
    .join('\u0002'));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const agents = useMemo(() => useStore.getState().agents, [agentsKey]);
  const projects = useRailProjects();
  const { tasks } = useTaskLedger(5000);
  const godName = useResolvedGodName();

  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [files, setFiles] = useState<{ root: string; entries: readonly IndexEntry[] } | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  /** Where focus was before the palette took it: Esc gives it back. */
  const returnFocus = useRef<HTMLElement | null>(null);
  const listId = `${overlayId}-list`;

  // Take the keyboard, remember where it was, and open with the 90ms scale.
  useLayoutEffect(() => {
    const prev = document.activeElement;
    returnFocus.current = prev instanceof HTMLElement && prev !== document.body ? prev : null;
    inputRef.current?.focus();
    const sheet = sheetRef.current;
    if (sheet && !reducedMotion() && typeof sheet.animate === 'function') {
      sheet.animate(
        [{ transform: 'scale(0.98)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }],
        { duration: 90, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      );
    }
  }, []);

  // The Files group reads the IDE's index of the folder in view, once.
  useEffect(() => {
    const root = fileRoot(projects);
    if (!root) return;
    let alive = true;
    void loadFileIndex(root).then((ix) => { if (alive) setFiles({ root, entries: ix.entries }); });
    return () => { alive = false; };
    // The folder is the one in view when the palette opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ctx = useMemo(() => ({ t: tr, en, isMac }), [tr, en, isMac]);
  const sources = useMemo<Record<Exclude<PaletteGroup, 'files'>, () => PaletteItem[]>>(() => ({
    goto: () => gotoItems(ctx),
    agents: () => agentItems(agents, projects),
    tasks: () => taskItems(tasks ?? [], agents, tr),
    projects: () => projectItems(projects),
    commands: () => commandItems(ctx),
    settings: () => settingsItems(tr, en)
  }), [ctx, agents, projects, tasks, tr, en]);
  const fileSource = useMemo(() => (files ? fileItems(files.entries, files.root) : []), [files]);

  const parsed = useMemo(() => parseQuery(query), [query]);

  const groupsShown = parsed.scope === 'all' && !parsed.text ? EMPTY_GROUPS : SCOPE_GROUPS[parsed.scope];
  const capOf = (g: PaletteGroup): number => (parsed.scope === 'all' ? GROUP_CAP[g] : SCOPED_CAP);
  // Files last, and in a memo of their own: the index can hold thousands.
  const mainRows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const g of PALETTE_GROUPS) {
      if (g === 'files' || !groupsShown.includes(g)) continue;
      out.push(...rankRows(sources[g](), parsed.text, capOf(g)));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed, sources]);
  const fileRows = useMemo<Row[]>(() => (
    groupsShown.includes('files') && parsed.text.length >= FILES_FROM
      ? rankRows(fileSource, parsed.text, capOf('files'))
      : []
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [parsed, fileSource]);
  const rows = useMemo(() => [...mainRows, ...fileRows], [mainRows, fileRows]);

  // Text that matches nothing: offer it to Eng. Sayed as an order.
  const orderText = query.trim();
  const offerSend = rows.length === 0 && parsed.scope === 'all' && orderText.length > 0;
  const sendRow = useMemo<Row | null>(() => (offerSend
    ? {
        item: {
          id: SEND_ID,
          group: 'commands',
          label: t('palette.sendToGod', { godName }),
          detail: orderText,
          run: () => window.dispatchEvent(new CustomEvent('mc:prefill-order', { detail: { text: orderText, send: true } }))
        },
        ranges: [],
        score: 0
      }
    : null), [offerSend, orderText, godName, t]);
  const flat = useMemo(() => (sendRow ? [sendRow] : rows), [rows, sendRow]);

  // A new query starts on its best row (the groups keep their order, so the
  // best is not always the first).
  useEffect(() => {
    let best = 0;
    for (let i = 1; i < rows.length; i++) if (rows[i].score > rows[best].score) best = i;
    setActive(best);
    // Only on what was typed: the ledger's poll must not move the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  const current = Math.min(active, Math.max(0, flat.length - 1));

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${current}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const close = useCallback((restore: boolean) => {
    useStore.getState().closeOverlay(overlayId);
    const back = returnFocus.current;
    if (restore && back && back.isConnected) window.requestAnimationFrame(() => back.focus());
  }, [overlayId]);

  const runRow = (row: Row | undefined) => {
    if (!row) return;
    close(false);
    row.item.run();
  };

  /** The first row of the next (or previous) group, wrapping. */
  const jumpGroup = (dir: 1 | -1) => {
    if (flat.length === 0) return;
    const starts: number[] = [];
    flat.forEach((r, i) => { if (i === 0 || flat[i - 1].item.group !== r.item.group) starts.push(i); });
    let at = 0;
    for (let k = 0; k < starts.length; k++) if (starts[k] <= current) at = k;
    const next = (at + dir + starts.length) % starts.length;
    setActive(starts[next]);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isComposingKey(e)) return;
    const n = flat.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (n) setActive((current + 1) % n);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (n) setActive((current - 1 + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runRow(flat[current]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      jumpGroup(e.shiftKey ? -1 : 1);
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyK' || e.key === 'k' || e.key === 'K')) {
      // The chord that opened it closes it.
      e.preventDefault();
      close(true);
    }
  };

  const scopeLabel = parsed.scope === 'all' ? null : t(`palette.scope.${parsed.scope}`);
  const activeId = flat[current] ? `${overlayId}-row-${current}` : undefined;

  return (
    <div
      style={SCRIM}
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(true); }}
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.title')}
        style={SHEET}
      >
        <div style={FIELD_ROW}>
          <SearchGlyph />
          {scopeLabel && <span style={SCOPE_CHIP}>{scopeLabel}</span>}
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={isolatePrefixes(t('palette.placeholder'))}
            aria-label={t('palette.title')}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            spellCheck={false}
            autoComplete="off"
            style={INPUT}
          />
        </div>

        <div ref={listRef} id={listId} role="listbox" aria-label={t('palette.results')} style={LIST}>
          {flat.length === 0 && (
            <div style={EMPTY}>{t('palette.empty')}</div>
          )}
          {flat.map((row, i) => {
            const head = row.item.id !== SEND_ID && (i === 0 || flat[i - 1].item.group !== row.item.group);
            const on = i === current;
            return (
              <div key={row.item.id} role="presentation">
                {head && <div role="presentation" style={GROUP_HEAD}>{t(`palette.group.${row.item.group}`)}</div>}
                <div
                  id={`${overlayId}-row-${i}`}
                  data-row={i}
                  role="option"
                  aria-selected={on}
                  onMouseMove={() => { if (!on) setActive(i); }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => runRow(row)}
                  style={on ? ROW_ON : ROW}
                >
                  <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                    <span style={LABEL}>
                      <bdi>{marked(row.item.label, row.ranges)}</bdi>
                    </span>
                    {row.item.detail && <span style={DETAIL}><bdi>{row.item.detail}</bdi></span>}
                  </span>
                  {row.item.badge && <span style={BADGE}>{row.item.badge}</span>}
                  {row.item.shortcut && <kbd style={KBD}><bdi>{row.item.shortcut}</bdi></kbd>}
                </div>
              </div>
            );
          })}
        </div>

        <div style={FOOTER}>
          <span>{t('palette.hint.keys')}</span>
          <span style={{ marginInlineStart: 'auto' }}><bdi>{isolatePrefixes(t('palette.hint.prefixes'))}</bdi></span>
        </div>
      </div>
    </div>
  );
}

function rankRows(items: readonly PaletteItem[], text: string, cap: number): Row[] {
  return rankItems(items, text, (it) => ({
    label: it.label,
    extra: [...(it.keywords ?? []), ...(it.detail ? [it.detail] : [])]
  }), cap).map((r) => ({ item: r.item, ranges: r.ranges, score: r.score }));
}

/** The label with the matched letters drawn bold. */
function marked(text: string, ranges: Array<[number, number]>): ReactNode {
  if (!ranges.length) return text;
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([s, e], k) => {
    if (s > at) out.push(text.slice(at, s));
    out.push(<mark key={k} style={MARK}>{text.slice(s, e)}</mark>);
    at = e;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden focusable="false" style={{ flexShrink: 0, color: 'var(--mc-text-3)' }}>
      <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth={1.6} />
      <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth={1.6} />
    </svg>
  );
}

/* ---- styles ------------------------------------------------------------------ */

const SCRIM: CSSProperties = {
  position: 'fixed', inset: 0,
  display: 'flex', justifyContent: 'center', alignItems: 'flex-start',
  paddingBlockStart: 96, paddingInline: 16,
  background: 'var(--mc-scrim)'
};
const SHEET: CSSProperties = {
  width: '100%', maxWidth: 640, maxHeight: 'calc(100vh - 96px - 48px)',
  display: 'flex', flexDirection: 'column', overflow: 'hidden',
  background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-2)',
  borderRadius: 'var(--mc-radius-0)',
  fontFamily: 'var(--mc-font-ui)', color: 'var(--mc-text-1)',
  transformOrigin: 'top center'
};
const FIELD_ROW: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0,
  height: 48, paddingInline: 16,
  borderBlockEnd: '1px solid var(--mc-divider)'
};
const INPUT: CSSProperties = {
  flex: 1, minWidth: 0, height: '100%', border: 'none', outline: 'none', background: 'transparent',
  font: 'inherit', fontSize: 'var(--mc-fs-section)', lineHeight: 'var(--mc-lh-section)',
  color: 'var(--mc-text-1)', textAlign: 'start'
};
const SCOPE_CHIP: CSSProperties = {
  flexShrink: 0, paddingInline: 6, borderRadius: 'var(--mc-radius-1)',
  boxShadow: 'var(--mc-elev-0)', color: 'var(--mc-text-2)',
  fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', whiteSpace: 'nowrap'
};
const LIST: CSSProperties = { flex: 1, minHeight: 0, overflowY: 'auto', paddingBlock: 6 };
const EMPTY: CSSProperties = {
  paddingInline: 16, paddingBlock: 12, color: 'var(--mc-text-3)',
  fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)'
};
const GROUP_HEAD: CSSProperties = {
  paddingInline: 16, paddingBlockStart: 8, paddingBlockEnd: 2,
  color: 'var(--mc-text-3)', fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)',
  fontWeight: 600, textAlign: 'start'
};
/** Wraps each scope prefix (> @ # t: ,) standing alone in a translated string
 *  in a left-to-right isolate (U+2066 .. U+2069). '>' is a mirrored character:
 *  inside Arabic text it would be drawn as '<' and the person told to type the
 *  wrong key. A no-op on left-to-right text. */
function isolatePrefixes(s: string): string {
  return s.replace(/(^|\s)(>|@|#|t:|,)(?=\s|$)/g, '$1\u2066$2\u2069');
}

const ROW: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, minHeight: 'var(--mc-row-agent)',
  paddingInline: 16, paddingBlock: 4, cursor: 'pointer', textAlign: 'start',
  borderInlineStart: '2px solid transparent'
};
const ROW_ON: CSSProperties = {
  ...ROW,
  background: 'var(--mc-row-active)',
  borderInlineStart: '2px solid var(--mc-focus)'
};
const LABEL: CSSProperties = {
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  fontSize: 'var(--mc-fs-body)', lineHeight: 'var(--mc-lh-body)', color: 'var(--mc-text-1)'
};
const DETAIL: CSSProperties = {
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)', color: 'var(--mc-text-3)'
};
const MARK: CSSProperties = { background: 'transparent', color: 'inherit', fontWeight: 700 };
const BADGE: CSSProperties = {
  flexShrink: 0, paddingInline: 6, borderRadius: 'var(--mc-radius-pill)',
  background: 'var(--mc-p2-soft)', color: 'var(--mc-text-2)',
  fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)', whiteSpace: 'nowrap'
};
const KBD: CSSProperties = {
  flexShrink: 0, fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', lineHeight: '16px',
  paddingInline: 5, borderRadius: 'var(--mc-radius-1)',
  boxShadow: 'var(--mc-elev-0)', color: 'var(--mc-text-3)', whiteSpace: 'nowrap'
};
const FOOTER: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0, flexWrap: 'wrap',
  paddingInline: 16, paddingBlock: 6,
  borderBlockStart: '1px solid var(--mc-divider)',
  color: 'var(--mc-text-3)', fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)'
};
