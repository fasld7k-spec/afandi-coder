import { memo, useState, type KeyboardEvent } from 'react';
import type { MeetingRecommendation } from '@shared/meeting';
import type { PlanSummary } from '@shared/modelEstimate';
import { EstimateLine } from '@/components/EstimateLine';
import { isComposingKey } from '@shared/imeGuard';
import { useRtl } from '@/i18n/useDirection';
import { Text, Time } from './ChatBubbles';
import { Face } from './GroupAvatar';
import { useChatTr } from './chatText';

/** Main keeps this much of a note (meetingIpc); the box stops there too. */
export const NOTE_MAX = 2000;

export interface RecommendationBubbleProps {
  rec: MeetingRecommendation;
  godId: string;
  godName: string;
  /** This is the latest recommendation and the owner decides now: «موافق» shows. */
  deciding: boolean;
  /** «عدّل» shows too: fewer than MEETING_CHANGE_CAP change requests so far. */
  canChange: boolean;
  busy: boolean;
  /** The app's estimate of the staff line this recommendation carries (G4), while the owner decides on it. */
  estimate?: PlanSummary;
  onApprove: () => void;
  /** Send the recommendation back with the note; resolves true once main took it. */
  onChanges: (note: string) => Promise<boolean>;
}

/**
 * The manager's recommendation, as his own bubble on the leading side, set apart
 * from the opinions. A replaced one is struck through and marked «اتغيّرت». The
 * latest, while the owner decides, carries «موافق» and «عدّل»; «عدّل» opens a
 * one-line note box (Enter sends, Esc closes, never while an IME is choosing).
 * When it carries a staff line, the app's own estimate of it sits under the text
 * while the owner decides, as beside Full Build's Build it (EstimateLine).
 */
export const RecommendationBubble = memo(function RecommendationBubble(p: RecommendationBubbleProps) {
  const t = useChatTr();
  const rtl = useRtl();
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const canSend = !p.busy && !!note.trim();
  const send = async () => {
    if (!canSend) return;
    if (await p.onChanges(note)) {
      setNote('');
      setEditing(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isComposingKey(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); void send(); }
    else if (e.key === 'Escape') { e.preventDefault(); setEditing(false); }
  };
  const replaced = !!p.rec.replaced;
  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-gmsg">
        <Face id={p.godId} size={28} />
        <div className="mc-wa-bubble" data-rec="true" data-replaced={replaced ? 'true' : undefined}>
          <div className="mc-wa-ghead">
            <span className="mc-wa-gname"><bdi>{p.godName}</bdi></span>
            <span className="mc-wa-tag">{t('chat.group.recommendation')}</span>
            {replaced && <span className="mc-wa-gnum">{t('chat.group.replaced')}</span>}
          </div>
          <div className="mc-wa-rec-text"><Text source={p.rec.text} /></div>
          {p.deciding && !replaced && p.estimate && (
            <div className="mc-wa-rec-estimate"><EstimateLine e={p.estimate} /></div>
          )}
          {p.deciding && !replaced && (
            <div className="mc-wa-rec-actions">
              <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={p.busy} onClick={p.onApprove}>
                {t('chat.group.approve')}
              </button>
              {p.canChange && (
                <button type="button" className="mc-wa-chip-btn" aria-expanded={editing} disabled={p.busy} onClick={() => setEditing((v) => !v)}>
                  {t('chat.group.changes')}
                </button>
              )}
            </div>
          )}
          {p.deciding && !replaced && p.canChange && editing && (
            <div className="mc-wa-rec-note">
              <input
                type="text"
                className="mc-wa-note-box"
                value={note}
                maxLength={NOTE_MAX}
                dir={rtl ? 'auto' : undefined}
                placeholder={t('chat.group.changesHint')}
                aria-label={t('chat.group.changesHint')}
                autoFocus
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={onKey}
              />
              <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={!canSend} onClick={() => { void send(); }}>
                {t('chat.view.send')}
              </button>
              <button type="button" className="mc-wa-chip-btn" onClick={() => setEditing(false)}>{t('common.cancel')}</button>
            </div>
          )}
          <div className="mc-wa-foot"><Time at={p.rec.at} /></div>
        </div>
      </div>
    </div>
  );
});
