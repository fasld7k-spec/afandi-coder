import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import './tabs.css';

/**
 * ONE TAB STRIP FOR THE WHOLE APP (redesign 2026-12, blueprint 3.4).
 *
 * WAI-ARIA tabs with automatic activation: the selected tab is the only one
 * in the Tab order (roving tabindex); the arrow keys move along the strip and
 * select as they go, Home and End jump to the ends. The arrows follow the
 * reading direction: in Arabic the strip runs right to left, so ArrowLeft is
 * "next". The direction is read from the strip itself at key time, so a strip
 * inside a forced-LTR box (a terminal frame) still does the right thing.
 *
 * The panel is the caller's: `tabPanelProps(idBase, key)` gives it the id and
 * aria wiring that matches the tab.
 */
export interface TabItem<K extends string> {
  key: K;
  /** Already translated. */
  label: string;
  icon?: ReactNode;
  /** A small count or mark after the label (numbers inside <bdi>). */
  badge?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps<K extends string> {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Names the strip for screen readers (already translated). */
  label: string;
  /** Prefix for the tab and panel ids; unique on the page. */
  idBase: string;
  className?: string;
}

export function tabId(idBase: string, key: string): string {
  return `${idBase}-tab-${key}`;
}
export function tabPanelId(idBase: string, key: string): string {
  return `${idBase}-panel-${key}`;
}

/** Spread on the panel that shows `key`. */
export function tabPanelProps(idBase: string, key: string): {
  id: string; role: 'tabpanel'; 'aria-labelledby': string; tabIndex: number;
} {
  return { id: tabPanelId(idBase, key), role: 'tabpanel', 'aria-labelledby': tabId(idBase, key), tabIndex: 0 };
}

export function Tabs<K extends string>({ items, value, onChange, label, idBase, className }: TabsProps<K>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const enabled = items.filter((i) => !i.disabled);
  // A value that is not in the strip still leaves one tab reachable by Tab.
  const focusKey = enabled.some((i) => i.key === value) ? value : enabled[0]?.key;

  const go = (key: K) => {
    onChange(key);
    const btn = listRef.current?.querySelector<HTMLButtonElement>(`#${CSS.escape(tabId(idBase, key))}`);
    btn?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (enabled.length === 0) return;
    const at = Math.max(0, enabled.findIndex((i) => i.key === focusKey));
    const rtl = listRef.current ? getComputedStyle(listRef.current).direction === 'rtl' : false;
    let next: number | null = null;
    switch (e.key) {
      case 'ArrowRight': next = rtl ? at - 1 : at + 1; break;
      case 'ArrowLeft': next = rtl ? at + 1 : at - 1; break;
      case 'Home': next = 0; break;
      case 'End': next = enabled.length - 1; break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    const n = enabled.length;
    go(enabled[((next % n) + n) % n].key);
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      className={className ? `mc-ui-tabs ${className}` : 'mc-ui-tabs'}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => {
        const selected = item.key === value;
        return (
          <button
            key={item.key}
            id={tabId(idBase, item.key)}
            type="button"
            role="tab"
            className="mc-ui-tab"
            aria-selected={selected}
            aria-controls={tabPanelId(idBase, item.key)}
            tabIndex={item.key === focusKey ? 0 : -1}
            disabled={item.disabled}
            onClick={() => { if (!selected) onChange(item.key); }}
          >
            {item.icon && <span className="mc-ui-tab-icon" aria-hidden="true">{item.icon}</span>}
            <span className="mc-ui-tab-label">{item.label}</span>
            {item.badge !== undefined && item.badge !== null && item.badge !== false && (
              <span className="mc-ui-tab-badge">{item.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
