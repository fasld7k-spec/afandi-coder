import { memo, useState } from 'react';
import type { MeetingMember } from '@shared/meeting';
import { ENGINE_NAME } from '@shared/engine';
import { useFmtNum } from '@/design/digits';
import { messageDir } from '@/markdown/contentDir';
import { Text, Time } from './ChatBubbles';
import { Face } from './GroupAvatar';
import { useChatTr } from './chatText';
import type { PollRow } from './meetingViewModel';

/** Name colours for the members, in member order: inks of the theme that read as text on a bubble in light and dark. */
const MEMBER_INKS: readonly string[] = [
  'var(--mc-success-ink)', 'var(--cth-sky-700)', 'var(--mc-warn-ink)',
  'var(--cth-paprika-700)', 'var(--mc-focus)', 'var(--mc-danger-ink)'
];

/** The name colour of the member at `index` in the meeting's member list. */
export function memberInk(index: number): string {
  const n = MEMBER_INKS.length;
  return MEMBER_INKS[((index % n) + n) % n];
}

/** The engine a member ran on, as the app names engines elsewhere («Claude Code», «Codex», …). */
export function engineLabel(engine: string): string {
  return (ENGINE_NAME as Record<string, string>)[engine] ?? engine;
}

/** An opinion this long (characters or lines) is folded under «اقرا أكتر». */
const FOLD_CHARS = 700;
const FOLD_LINES = 12;

export interface OpinionBubbleProps {
  row: PollRow;
  /** The author as the meeting recorded it (name, engine); absent only for a malformed record. */
  member: MeetingMember | undefined;
  ink: string;
  /** The votes round was reached: the poll bar shows. */
  showPoll: boolean;
  /** How many members may vote: the bar's full length. */
  voterCount: number;
  /** Each voter for this opinion who gave a reason. */
  reasons: ReadonlyArray<{ member: string; name: string; note: string }>;
  /** The owner may vote now (from the opinions round until he decides); before the votes round only his toggle shows. */
  canVote: boolean;
  /** «اختار رأي» was pressed: offer «نفّذ ده». */
  picking: boolean;
  busy: boolean;
  onVote: (n: number) => void;
  onPick: (n: number) => void;
}

/**
 * One member's opinion on the leading side: the face beside the bubble, the
 * name in the member's colour, the engine tag and «رأي n», the text (folded
 * when long), and from the votes round on a WhatsApp-style poll bar: the count,
 * the voters' faces, the owner's «صوتك» and toggle, and the reasons on demand.
 * Before the votes round the owner already has his «صوتك» and toggle, without the bar.
 */
export const OpinionBubble = memo(function OpinionBubble(p: OpinionBubbleProps) {
  const t = useChatTr();
  const fmt = useFmtNum();
  const { row } = p;
  const long = row.text.length > FOLD_CHARS || row.text.split('\n').length > FOLD_LINES;
  const [unfolded, setUnfolded] = useState(false);
  const [why, setWhy] = useState(false);
  const share = p.voterCount > 0 ? Math.min(100, Math.round((row.count / p.voterCount) * 100)) : 0;
  const voteButton = p.canVote && (
    <button type="button" className="mc-wa-chip-btn" aria-pressed={row.owner} disabled={p.busy} onClick={() => p.onVote(row.n)}>
      {t(row.owner ? 'chat.group.unvote' : 'chat.group.vote')}
    </button>
  );
  const mineMark = row.owner && <span className="mc-wa-poll-mine">✓ {t('chat.group.yourVote')}</span>;
  return (
    <div className="mc-wa-msg" data-side="start">
      <div className="mc-wa-gmsg">
        <Face id={row.member} size={28} />
        <div className="mc-wa-bubble" data-opinion="true">
          <div className="mc-wa-ghead">
            <span className="mc-wa-gname" style={{ color: p.ink }}><bdi>{p.member?.name ?? row.member}</bdi></span>
            {p.member?.engine && <span className="mc-wa-engine">{engineLabel(p.member.engine)}</span>}
            <span className="mc-wa-gnum">{fmt(t('chat.group.opinionN', { n: row.n }))}</span>
          </div>
          <div className="mc-wa-fold" data-folded={long && !unfolded ? 'true' : undefined}>
            <Text source={row.text} />
          </div>
          {long && (
            <button type="button" className="mc-wa-link" aria-expanded={unfolded} onClick={() => setUnfolded((v) => !v)}>
              {t(unfolded ? 'chat.group.readLess' : 'chat.group.readMore')}
            </button>
          )}
          {p.showPoll && (
            <div className="mc-wa-poll">
              <div className="mc-wa-poll-row">
                <span className="mc-wa-poll-track" aria-hidden><span className="mc-wa-poll-fill" style={{ inlineSize: `${share}%` }} /></span>
                <span className="mc-wa-poll-count" title={fmt(t('chat.group.votesTitle', { count: row.count }))}>{fmt(row.count)}</span>
              </div>
              <div className="mc-wa-poll-meta">
                {row.voters.length > 0 && (
                  <span className="mc-wa-poll-faces">{row.voters.map((id) => <Face key={id} id={id} size={18} />)}</span>
                )}
                {mineMark}
                {p.reasons.length > 0 && (
                  <button type="button" className="mc-wa-link" aria-expanded={why} onClick={() => setWhy((v) => !v)}>
                    <span className="mc-chat-chev" aria-hidden>▸</span> {t('chat.group.reasons')}
                  </button>
                )}
                {voteButton}
              </div>
              {why && (
                <ul className="mc-wa-poll-reasons" role="list">
                  {p.reasons.map((r) => (
                    <li key={r.member}>
                      <bdi className="mc-wa-poll-who">{r.name}</bdi>
                      <span dir={messageDir(r.note) ?? 'auto'}>{r.note}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {!p.showPoll && p.canVote && (
            <div className="mc-wa-poll" data-bar="false">
              <div className="mc-wa-poll-meta">
                {mineMark}
                {voteButton}
              </div>
            </div>
          )}
          <div className="mc-wa-foot">
            {p.picking && (
              <button type="button" className="mc-wa-chip-btn" data-primary="true" disabled={p.busy} onClick={() => p.onPick(row.n)}>
                {t('chat.group.doThis')}
              </button>
            )}
            <Time at={row.at} />
          </div>
        </div>
      </div>
    </div>
  );
});
