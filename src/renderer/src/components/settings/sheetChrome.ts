/**
 * The Settings SHEET's chrome (Mission Control layout, blueprint 3.12): the
 * fixed-size sheet, the section rail with its search box, the search results,
 * the sticky save footer and the "instant" tag. The form inside the pane keeps
 * classicChrome.ts, so a section looks the same in either window.
 *
 * Logical properties only (RTL), colours from the --mc-* layer.
 */
import type { CSSProperties } from 'react';

/** Typed one style at a time (no `satisfies`, which the build's TS may predate). */
const css = (s: CSSProperties): CSSProperties => s;

export const sheetKit = {
  scrim: css({
    position: 'fixed', inset: 0,
    background: 'var(--mc-scrim)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 'var(--mc-z-dialog)'
  }),
  /** Fixed 1040x720, so switching sections never resizes it. */
  sheet: css({
    width: 1040, height: 720, maxWidth: '94vw', maxHeight: '90vh',
    display: 'flex', flexDirection: 'column'
  }),
  rail: css({
    width: 220, flexShrink: 0,
    display: 'flex', flexDirection: 'column', minHeight: 0,
    background: 'var(--mc-bg-rail)',
    borderInlineEnd: '1px solid var(--mc-divider)'
  }),
  search: css({
    margin: 10,
    paddingBlock: 6, paddingInline: 8,
    background: 'var(--mc-bg-sheet)',
    border: 'none',
    borderRadius: 'var(--mc-radius-1)',
    boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
    fontFamily: 'var(--mc-font-ui)',
    fontSize: 'var(--mc-fs-small)',
    color: 'var(--mc-text-1)',
    outline: 'none'
  }),
  railList: css({
    flex: 1, minHeight: 0, overflowY: 'auto',
    display: 'flex', flexDirection: 'column',
    paddingBlockEnd: 8
  }),
  railRow: (active: boolean): CSSProperties => ({
    display: 'flex', alignItems: 'center', gap: 8, width: '100%',
    textAlign: 'start',
    paddingBlock: 8, paddingInlineStart: 13, paddingInlineEnd: 12,
    borderBlock: 'none', borderInlineEnd: 'none',
    borderInlineStart: `3px solid ${active ? 'var(--cth-lemon)' : 'transparent'}`,
    background: active ? 'var(--mc-bg-sheet)' : 'transparent',
    color: active ? 'var(--mc-text-1)' : 'var(--mc-text-2)',
    fontFamily: 'var(--mc-font-ui)',
    fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)',
    fontWeight: active ? 600 : 400,
    cursor: 'pointer'
  }),
  railCount: css({
    marginInlineStart: 'auto',
    minWidth: 18, paddingInline: 5,
    borderRadius: 'var(--mc-radius-pill)',
    background: 'var(--mc-p2-soft)',
    color: 'var(--mc-text-1)',
    fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)',
    textAlign: 'center'
  }),
  resultGroup: css({
    paddingBlock: '8px 2px', paddingInline: 16,
    fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)',
    color: 'var(--mc-text-3)'
  }),
  resultRow: css({
    display: 'block', width: '100%', textAlign: 'start',
    paddingBlock: 6, paddingInline: 16,
    border: 'none', background: 'transparent', cursor: 'pointer',
    fontFamily: 'var(--mc-font-ui)',
    fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)',
    color: 'var(--mc-text-1)'
  }),
  noResults: css({
    paddingBlock: 8, paddingInline: 16,
    fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)'
  }),
  /** The one save footer, stuck to the bottom of the sheet. */
  footer: css({
    position: 'sticky', insetBlockEnd: 0,
    display: 'flex', alignItems: 'center', gap: 8,
    paddingBlock: 10, paddingInline: 16,
    borderBlockStart: '1px solid var(--mc-divider)',
    background: 'var(--mc-bg-sheet)'
  }),
  unsaved: css({
    fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-2)'
  }),
  /** «فوري»: this field applies the moment it changes, not on Save. */
  instantTag: css({
    display: 'inline-block', marginInlineStart: 6,
    paddingInline: 6,
    borderRadius: 'var(--mc-radius-pill)',
    background: 'var(--mc-p1-soft)',
    color: 'var(--mc-text-1)',
    fontSize: 'var(--mc-fs-meta)', lineHeight: 'var(--mc-lh-meta)',
    verticalAlign: 'middle'
  })
};

/** How long a deep-linked field stays highlighted. */
export const FIELD_FLASH_MS = 1600;

/** Scroll a field row into view, focus its first control and outline it
 *  briefly. False when the row is not on screen (yet). */
export function flashSettingsField(container: HTMLElement | null, field: string): boolean {
  if (!container) return false;
  const row = Array.from(container.querySelectorAll<HTMLElement>('[data-setting-field]'))
    .find((el) => el.dataset.settingField === field);
  if (!row) return false;
  try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { row.scrollIntoView(); }
  const control = row.querySelector<HTMLElement>('input, select, textarea, button, [tabindex]:not([tabindex="-1"])');
  try { control?.focus({ preventScroll: true }); } catch { /* not focusable */ }
  const prev = { outline: row.style.outline, offset: row.style.outlineOffset, transition: row.style.transition };
  row.style.transition = 'outline-color 300ms ease';
  row.style.outline = '2px solid var(--mc-focus)';
  row.style.outlineOffset = '4px';
  window.setTimeout(() => {
    row.style.outline = prev.outline;
    row.style.outlineOffset = prev.offset;
    row.style.transition = prev.transition;
  }, FIELD_FLASH_MS);
  return true;
}
