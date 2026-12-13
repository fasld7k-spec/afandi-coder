/**
 * ONE PLAYER FOR AN AGENT'S VOICE (plan 2026-12-09, phase 6: voice by state).
 *
 * The floor's click (scene/office/OfficeFloor.tsx) and the "speak" action
 * (shell/agentActions.ts) used to carry a copy each of the same player. Both
 * call `speakAgent` now: it works out the agent's mood (shared/voiceMood.ts:
 * its status, its open question, its card's age and its to-do list progress),
 * asks main for a clip of that mood (hive:voiceClip, which falls back to the
 * older unprefixed clips) and plays it. A second line never starts over one
 * that is still playing.
 */
import { useStore } from '@/store/store';
import { readTaskLedger, ticketOf, type HiveTask } from '@/store/taskLedger';
import { waitsOnHuman } from '@shared/humanAsk';
import { voiceMood, type VoiceMood } from '@shared/voiceMood';

/** The agent's mood now. `tasks`: a ledger the caller already holds (the
 *  floor's own poll); else the shared ledger's last read. */
export function agentMood(agentId: string, tasks?: HiveTask[] | null, now = Date.now()): VoiceMood {
  const st = useStore.getState();
  const agent = st.agents.find((a) => a.id === agentId);
  const card = ticketOf(tasks && tasks.length ? tasks : readTaskLedger(), agentId);
  return voiceMood({
    status: agent?.status,
    hasQuestion: waitsOnHuman(card),
    card,
    todo: st.todoProgress?.[agentId] ?? null,
    now
  });
}

/** The voice line playing now: a click while one plays does not start a second over it. */
let speaking: HTMLAudioElement | null = null;

/** Play one of the agent's recorded lines (tools/voices) for its mood, if it has any. */
export function speakAgent(agentId: string, tasks?: HiveTask[] | null): void {
  if (speaking && !speaking.paused && !speaking.ended) return;
  const get = (window as { cth?: { hiveVoiceClip?: (id: string, mood?: string) => Promise<string | null> } }).cth?.hiveVoiceClip;
  if (typeof get !== 'function') return;
  let mood: VoiceMood | undefined;
  try { mood = agentMood(agentId, tasks); } catch { mood = undefined; }
  void get(agentId, mood).then((url) => {
    if (!url) return;
    // The page's CSP lets media come from blob: only, so the data URL becomes a blob.
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (ch) => ch.charCodeAt(0));
    const src = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
    const audio = new Audio(src);
    audio.volume = 0.9;
    speaking = audio;
    const done = (): void => { URL.revokeObjectURL(src); if (speaking === audio) speaking = null; };
    audio.onended = done;
    void audio.play().catch(done);
  }).catch(() => { /* no clip: silence */ });
}
