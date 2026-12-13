import { memo, useState } from 'react';
import type { MeetingMember, MeetingResearch } from '@shared/meeting';
import { SECRETARY_ID } from '@shared/officeStaff';
import { useStore } from '@/store/store';
import { SpritePortrait } from '@/components/SpritePortrait';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import { useFmtNum } from '@/design/digits';
import { Text, Time } from './ChatBubbles';
import { Face } from './GroupAvatar';
import { useChatTr } from './chatText';
import type { FollowUpItem } from './meetingViewModel';

/** A paper longer than this (characters or lines) shows its first lines under «اقرأ الكل». */
const FOLD_CHARS = 400;
const FOLD_LINES = 6;

/** The secretary as the group shows it: its own name and portrait, else «السكرتير» with Pam's face (it was hired as Pam). */
function useSecretary(): { name: string; character: OfficeCharacterName } {
  const t = useChatTr();
  const agent = useStore((s) => s.agents.find((a) => a.isSecretary) ?? s.agents.find((a) => a.id === SECRETARY_ID));
  return { name: agent?.name || t('chat.group.research.name'), character: agent?.character ?? 'pam' };
}

/**
 * The secretary's research paper in the meeting group (secretary plan, «The meeting: a research step»): its
 * portrait and name, the «ورقة البحث» tag, «وصل متأخر» when it came after the research step closed, «من غير
 * مصادر» when it has no Sources part, the text folded to its first lines under «اقرأ الكل». The paper is markdown
 * as the chat draws it (Text → MarkdownPreview): its source links open in the system browser through
 * window.cth.openExternal, never in the app's window.
 */
export const ResearchBubble = memo(function ResearchBubble({ research }: { research: MeetingResearch }) {
  const t = useChatTr();
  const who = useSecretary();
  const long = research.text.length > FOLD_CHARS || research.text.split('\n').length > FOLD_LINES;
  const [unfolded, setUnfolded] = useState(false);
  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-gmsg">
        <span className="mc-wa-face" style={{ inlineSize: 28, blockSize: 28 }} aria-hidden>
          <SpritePortrait character={who.character} size={28} />
        </span>
        <div className="mc-wa-bubble" data-research="true">
          <div className="mc-wa-ghead">
            <span className="mc-wa-gname"><bdi>{who.name}</bdi></span>
            <span className="mc-wa-tag">{t('chat.group.research.tag')}</span>
            {research.late && <span className="mc-wa-gnum" data-mark="late">{t('chat.group.research.late')}</span>}
            {research.noSources && <span className="mc-wa-gnum" data-mark="no-sources">{t('chat.group.research.noSources')}</span>}
          </div>
          <div className="mc-wa-fold" data-lines="research" data-folded={long && !unfolded ? 'true' : undefined}>
            <Text source={research.text} />
          </div>
          {long && (
            <button type="button" className="mc-wa-link" aria-expanded={unfolded} onClick={() => setUnfolded((v) => !v)}>
              {t(unfolded ? 'chat.group.readLess' : 'chat.group.research.readAll')}
            </button>
          )}
          <div className="mc-wa-foot"><Time at={research.at} /></div>
        </div>
      </div>
    </div>
  );
});

/**
 * «أسئلة للسكرتير (N)»: the members' questions to the secretary and its answers, one collapsed block, drawn only
 * once the opinions round has closed (meetingViewModel.followUpView). Each question with who asked it; an answer
 * as markdown (its links open outside the app, as the paper's), or «السكرتير ماقدرش يجاوب».
 */
export function FollowUpBlock({ items, members }: { items: readonly FollowUpItem[]; members: readonly MeetingMember[] }) {
  const t = useChatTr();
  const fmt = useFmtNum();
  const [open, setOpen] = useState(false);
  const nameOf = (id: string) => members.find((m) => m.id === id)?.name ?? id;
  return (
    <div className="mc-wa-followups" data-open={open ? 'true' : undefined}>
      <button type="button" className="mc-wa-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="mc-chat-chev" aria-hidden>▸</span> {fmt(t('chat.group.followUps.title', { n: items.length }))}
      </button>
      {open && (
        <ul className="mc-wa-followup-list" role="list">
          {items.map((f) => (
            <li key={f.q} className="mc-wa-followup">
              <div className="mc-wa-followup-q">
                <span className="mc-wa-chip">
                  <Face id={f.member} size={16} />
                  <bdi>{nameOf(f.member)}</bdi>
                </span>
                <Text source={f.text} />
              </div>
              {f.answer !== undefined
                ? <div className="mc-wa-followup-a"><Text source={f.answer} /></div>
                : f.failed && <div className="mc-wa-followup-a" data-failed="true">{t('chat.group.followUps.failed')}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
