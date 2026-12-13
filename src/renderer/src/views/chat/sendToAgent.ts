/**
 * The one door the person's words take into an agent's session (chat channel,
 * spec section 2): the agent's own queue, enqueueMessage with `person: true`,
 * which writes his bubble in the chat (chatNoteSend) and the sent log, and,
 * for a busy steerable agent, offers it mid-turn. Every owner door that used
 * to send mail from 'human' (the order line and the Command Center's dispatch
 * to the manager, the Journal's resend, the ASK ME notices) comes through here.
 *
 * A plain function, usable outside React (askMeActions is not a component).
 * `to` is an agent id or 'god' (the manager, whatever his id on this floor).
 * An id the floor does not hold goes to the manager, so nothing waits in a
 * queue nobody reads; except in a group (`groupId`): a member that is gone is
 * not the manager's to answer, so nothing is queued. `instruction`, when set,
 * is what is typed into the session while `text` stays his bubble (the ASK ME
 * notices: his short line shown, the protocol notice typed). Returns the id
 * the text was queued for; '' when nothing was queued, so the caller shows its
 * failure. sendToAgentWithId also gives the queued send's id.
 */
import { useStore } from '@/store/store';
import { notePersonSent } from '@/components/season/seasonEvents';

export function sendToAgent(to: string, text: string, opts?: { groupId?: string; instruction?: string }): string {
  return sendToAgentWithId(to, text, opts)?.agentId ?? '';
}

/**
 * sendToAgent, also saying which queued send carried it (a group message records it per member): the sent log's
 * newest entry for him, when it is this text and was not there before (enqueueMessage is synchronous and logs a
 * person's send under its queue id). null when nothing was queued; `sendId` '' if the queue logged no entry.
 */
export function sendToAgentWithId(
  to: string, text: string, opts?: { groupId?: string; instruction?: string }
): { agentId: string; sendId: string } | null {
  const st = useStore.getState();
  const held = to !== 'god' && st.agents.some((a) => a.id === to && !a.archived);
  if (!held && opts?.groupId) return null;
  const id = held ? to : st.agents.find((a) => a.isGod)?.id ?? '';
  if (!id || !text.trim()) return null;
  const before = st.sentLog[id]?.[st.sentLog[id].length - 1]?.id;
  st.enqueueMessage(id, text, {
    person: true,
    ...(opts?.groupId ? { groupId: opts.groupId } : {}),
    ...(opts?.instruction ? { instruction: opts.instruction } : {})
  });
  notePersonSent(id);
  const log = useStore.getState().sentLog[id];
  const last = log?.[log.length - 1];
  return { agentId: id, sendId: last && last.id !== before && last.text === text.trim() ? last.id : '' };
}
