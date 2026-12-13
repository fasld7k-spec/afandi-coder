/**
 * The chat view's words: a start message phrased from its origin, the one-line
 * preview of an entry in the contact list, and a day's name. Entries are data;
 * they are phrased here at render time, so a language change re-phrases them.
 */
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatEntry, TurnOrigin } from '@shared/chatLog';
import { clockHM } from '@/components/chatModel';
import type { MeetingSummary } from '@shared/meeting';
import { daySeparator, startKey, toolFactsText } from './chatViewModel';
import { groupStatus } from './meetingViewModel';

/** react-i18next's `t` as a plain function (chatViewModel's shape). */
export type ChatTr = (key: string, opts?: object) => string;

export function useChatTr(): ChatTr {
  const { t } = useTranslation();
  return useCallback<ChatTr>((key, opts) => String(t(key, (opts ?? {}) as Record<string, unknown>)), [t]);
}

/** An agent's name from an id or a name as a message carries it; else the text itself. */
export type NameOf = (from: string) => string;

/** A value set into a sentence, isolated (FSI…PDI): a Latin name or subject in an
 *  Arabic sentence (or the other way) keeps its own order and does not turn
 *  the sentence's direction or move its punctuation. */
const FSI = String.fromCharCode(0x2068);
const PDI = String.fromCharCode(0x2069);
export const iso = (s: string): string => FSI + s + PDI;

/** A start message in the employee's voice: «منى بعتتلي: …», «بدأت على HMO-3: …». */
export function startText(origin: Exclude<TurnOrigin, { kind: 'owner' | 'quiet' }>, t: ChatTr, nameOf: NameOf): string {
  if (origin.kind === 'card') return t(startKey(origin), { ticket: iso(origin.ticket), title: iso(origin.title) });
  return t(startKey(origin), { from: iso(nameOf(origin.from)), subject: iso(origin.subject) });
}

/** A system line's words. */
export function systemText(what: Extract<ChatEntry, { kind: 'system' }>['what'], t: ChatTr): string {
  switch (what) {
    case 'compacted': return t('chat.view.compacted');
    case 'new-session': return t('chat.view.newSession');
    case 'background-done': return t('chat.view.backgroundDone');
  }
}

/** A text's first non-empty line, trimmed; '' when it has none. */
const firstLine = (text: string): string => text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';

/** An entry as one line of the contact list. */
export function entryPreview(e: ChatEntry, t: ChatTr, nameOf: NameOf): string {
  switch (e.kind) {
    case 'owner': return firstLine(e.text);
    case 'start': return startText(e.origin, t, nameOf);
    case 'finish': return e.words || toolFactsText(e.tools, t);
    case 'reply': return firstLine(e.text);
    case 'mail': return e.subject.trim() || firstLine(e.text);
    case 'system': return systemText(e.what, t);
  }
}

/** A calendar date in the UI's language, with Latin digits (the caller's `fmt` picks the user's digits). */
export function dateText(at: number, lang: string): string {
  try {
    return new Date(at).toLocaleDateString(`${lang}-u-nu-latn`, { day: 'numeric', month: 'long', year: 'numeric' });
  } catch {
    return new Date(at).toLocaleDateString();
  }
}

/** A day line's words: today, yesterday, or the date. */
export function dayText(sep: 'today' | 'yesterday' | { date: number }, t: ChatTr, lang: string): string {
  if (sep === 'today') return t('chat.view.today');
  if (sep === 'yesterday') return t('chat.view.yesterday');
  return dateText(sep.date, lang);
}

/** A meeting group's status word: the round and its count, «{{godName}} بيكتب التوصية», «مستني موافقتك», … */
export function groupStatusText(s: Pick<MeetingSummary, 'step' | 'godSilent' | 'answered' | 'expected'>, t: ChatTr): string {
  const st = groupStatus(s);
  if (st.key === 'opinions') return t('mission.meeting.stepOpinions', { answered: st.answered, expected: st.expected });
  if (st.key === 'votes') return t('mission.meeting.stepVotes', { answered: st.answered, expected: st.expected });
  return t(`chat.group.status.${st.key}`);
}

/** The contact list's time: the clock today, else yesterday or the date. */
export function whenText(at: number, now: number, t: ChatTr, lang: string): string {
  const sep = daySeparator(null, at, now);
  return sep === 'today' ? clockHM(at) : dayText(sep ?? 'today', t, lang);
}
