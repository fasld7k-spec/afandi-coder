import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore, FLOOR_LENSES, type FloorLens } from '@/store/store';
import { isComposingKey } from '@shared/imeGuard';
import { Icon } from '@/components/Icon';
import './floorChips.css';

/** The next colouring for the `L` key: none, Status, Cost, Labels, none. */
export function nextLens(cur: FloorLens | null): FloorLens | null {
  if (cur === null) return FLOOR_LENSES[0];
  const i = FLOOR_LENSES.indexOf(cur);
  return i < 0 || i === FLOOR_LENSES.length - 1 ? null : FLOOR_LENSES[i + 1];
}

/** A key typed into a field, or with a modifier, is not a floor shortcut. */
function typingInto(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  // xterm's helper textarea is a TEXTAREA; anything inside a terminal counts too.
  return target.closest('.xterm') !== null;
}

/**
 * The office's colouring («تلوين المكتب», blueprint 3.1), a small bar at the
 * stage's top end corner: Status · Cost · Labels. `L` steps through them, Esc
 * clears. The project's team is not a colouring: the project focus («تركيز
 * على مشروع», the breadcrumb, the rail, a project card) dims the rest of the
 * floor by itself (office cleanup 2026-12-10, audit F12).
 */
export function LensBar() {
  const { t } = useTranslation();
  const lens = useStore((s) => s.floorLens);
  const setFloorLens = useStore((s) => s.setFloorLens);
  const choose = (next: FloorLens | null) => setFloorLens(next);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isComposingKey(e)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const st = useStore.getState();
      if (st.nav.view !== 'floor' || st.nav.overlays.length > 0) return;
      if (typingInto(e.target)) return;
      if (e.key === 'Escape') {
        if (st.floorLens === null) return;
        e.preventDefault();
        st.setFloorLens(null);
        return;
      }
      if (e.key === 'l' || e.key === 'L' || e.code === 'KeyL') {
        if (e.repeat) return;
        e.preventDefault();
        st.setFloorLens(nextLens(st.floorLens));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const labelOf = (l: FloorLens): string => t(`mission.lens.${l}`);

  return (
    <div className="mc-lens-bar" role="toolbar" aria-label={t('mission.lens.toolbar')} title={t('mission.lens.toolbar')}>
      <div className="mc-lens-seg">
        {FLOOR_LENSES.map((l) => (
          <button
            key={l}
            type="button"
            aria-pressed={lens === l}
            className="mc-lens-btn"
            data-on={lens === l ? 'true' : undefined}
            onClick={() => choose(lens === l ? null : l)}
          >
            {labelOf(l)}
          </button>
        ))}
      </div>
      <kbd className="mc-lens-kbd" title={t('mission.lens.keyHint')} aria-hidden="true">L</kbd>
      {lens !== null && (
        <button
          type="button"
          className="mc-lens-clear"
          aria-label={t('mission.lens.clear')}
          title={t('mission.lens.clear')}
          onClick={() => choose(null)}
        >
          <Icon name="x" />
        </button>
      )}
    </div>
  );
}
