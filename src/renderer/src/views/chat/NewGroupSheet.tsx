import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GROUP_NAME_MAX, validGroup } from '@shared/chatGroups';
import { isComposingKey } from '@shared/imeGuard';
import { useStore } from '@/store/store';
import { useRtl } from '@/i18n/useDirection';
import { useFmtNum } from '@/design/digits';
import { SpritePortrait } from '@/components/SpritePortrait';
import { useChatTr } from './chatText';
import { refreshChatGroups } from './chatGroups';
import { groupCandidates } from './groupViewModel';

/**
 * «جروب جديد» (spec section 4, «Managing»): a small sheet over the contacts column with the group's name (required,
 * up to GROUP_NAME_MAX characters) and the members to pick from every live agent, the manager included, the prep
 * assistant not (groupCandidates); at least two. Main checks it again (window.cth.groupCreate) and answers an i18n key when it refuses. Made: `onMade` opens it.
 * Esc or «إلغاء» closes it.
 */
export function NewGroupSheet({ onClose, onMade }: { onClose: () => void; onMade: (groupId: string) => void }) {
  const t = useChatTr();
  const fmt = useFmtNum();
  const rtl = useRtl();
  const agents = useStore((s) => s.agents);
  const live = groupCandidates(agents);
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { nameRef.current?.focus(); }, []);

  const members = live.filter((a) => picked.has(a.id)).map((a) => a.id);
  const why = validGroup(name, members);
  const toggle = (id: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const create = async () => {
    if (why || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await window.cth.groupCreate(name.trim(), members);
      if ('error' in r) { setError(r.error); return; }
      refreshChatGroups();
      onMade(r.id);
    } catch {
      setError('chat.group.err.save');
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isComposingKey(e)) return;
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
  };

  return (
    <div className="mc-wa-sheet" role="dialog" aria-modal="false" aria-label={t('chat.group.new')} onKeyDown={onKey}>
      <div className="mc-wa-sheet-title">{t('chat.group.new')}</div>
      <label className="mc-wa-sheet-field">
        <span>{t('chat.group.nameLabel')}</span>
        <input
          ref={nameRef}
          className="mc-wa-note-box"
          value={name}
          maxLength={GROUP_NAME_MAX}
          dir={rtl ? 'auto' : undefined}
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingKey(e)) { e.preventDefault(); void create(); } }}
        />
      </label>
      <div className="mc-wa-sheet-field" role="group" aria-label={t('chat.group.membersLabel')}>
        <span>{t('chat.group.membersLabel')}</span>
        <ul className="mc-wa-pick-list" role="list">
          {live.map((a) => (
            <li key={a.id}>
              <label className="mc-wa-pick-row">
                <input type="checkbox" checked={picked.has(a.id)} onChange={() => toggle(a.id)} />
                <span className="mc-wa-face" style={{ inlineSize: 24, blockSize: 24 }} aria-hidden>
                  <SpritePortrait character={a.character} size={24} />
                </span>
                <bdi>{a.name}</bdi>
                {a.isGod && <span className="mc-wa-tag">{t('chat.view.manager')}</span>}
              </label>
            </li>
          ))}
        </ul>
        <span className="mc-wa-sheet-hint">{t('chat.group.membersHint')}</span>
      </div>
      {error && <div className="mc-wa-sheet-error" role="alert">{fmt(t(error))}</div>}
      <div className="mc-wa-sheet-actions">
        <button type="button" className="mc-wa-chip-btn" onClick={onClose}>{t('common.cancel')}</button>
        <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={!!why || busy} onClick={() => { void create(); }}>
          {t('chat.group.create')}
        </button>
      </div>
    </div>
  );
}
