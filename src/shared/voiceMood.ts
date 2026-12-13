// Voice by state (plan 2026-12-09, phase 6): which kind of line an agent says
// when it is clicked, and which recorded clip that picks. Pure: the renderer
// works out the mood (renderer/src/voice/agentVoice.ts), main picks the file
// (main/ipc/hiveIpc.ts hive:voiceClip). Pinned by test/voice-mood.test.cjs.
//
// Clips live in <harnessHome>/voices/<agent id>/. A mood's clips are named
// `<mood>-<anything>.mp3` (tools/voices/record-voices.cjs writes them); the
// older unprefixed clips stay the fallback, so a folder recorded before moods
// keeps working.

export const VOICE_MOODS = ['idle', 'start', 'working', 'almost', 'blocked', 'waiting', 'done'] as const;
export type VoiceMood = (typeof VOICE_MOODS)[number];

export function isVoiceMood(v: unknown): v is VoiceMood {
  return typeof v === 'string' && (VOICE_MOODS as readonly string[]).includes(v);
}

/** A card younger than this (since it went to doing) still reads as "just started". */
export const START_WINDOW_MS = 5 * 60_000;

export interface VoiceMoodInput {
  /** The agent's store status (StatusKind as text). */
  status?: string;
  /** An open question to the person. */
  hasQuestion?: boolean;
  /** The agent's current card (ticketOf): its status and when work on it began. */
  card?: { status?: string; startedAt?: string; updatedAt?: string; createdAt?: string } | null;
  /** The latest to-do list counts (TodoWrite / update_plan). */
  todo?: { done: number; total: number } | null;
  now: number;
}

/** The mood an agent speaks in:
 *  blocked (status or card) -> 'blocked'; a question or a waiting status ->
 *  'waiting'; a finished turn ('success') -> 'done'; idle, asleep or no card ->
 *  'idle'; with a to-do list, 75% or more done -> 'almost', under 25% -> 'start';
 *  a doing card under 5 minutes old -> 'start'; else 'working'. The list is
 *  read before the card's age: it says more about how far along the work is. */
export function voiceMood(i: VoiceMoodInput): VoiceMood {
  const s = i.status ?? 'idle';
  if (s === 'blocked' || i.card?.status === 'blocked') return 'blocked';
  if (i.hasQuestion || s === 'waiting') return 'waiting';
  if (s === 'success') return 'done';
  if (s === 'idle' || s === 'sleeping' || s === 'ghost' || !i.card) return 'idle';
  const pct = i.todo && i.todo.total > 0 ? i.todo.done / i.todo.total : null;
  if (pct !== null && pct >= 0.75) return 'almost';
  if (pct !== null && pct < 0.25) return 'start';
  if (i.card.status === 'doing') {
    const began = Date.parse(i.card.startedAt ?? i.card.updatedAt ?? '');
    if (Number.isFinite(began) && i.now - began >= 0 && i.now - began < START_WINDOW_MS) return 'start';
  }
  return 'working';
}

/** The mood a clip's file name is recorded for, or null for an older unprefixed clip. */
export function clipMood(name: string): VoiceMood | null {
  const dash = name.indexOf('-');
  if (dash <= 0) return null;
  const head = name.slice(0, dash);
  return isVoiceMood(head) ? head : null;
}

/** The clip to play from a voices folder's file names: one of the mood's own
 *  (`<mood>-*.mp3`), else one of the older unprefixed clips, else any clip.
 *  null when there is no .mp3 at all. `rand` in [0, 1). */
export function pickVoiceClip(names: readonly string[], mood: unknown, rand: number = Math.random()): string | null {
  const clips = names.filter((n) => typeof n === 'string' && n.toLowerCase().endsWith('.mp3'));
  if (clips.length === 0) return null;
  const own = isVoiceMood(mood) ? clips.filter((n) => clipMood(n) === mood) : [];
  const legacy = clips.filter((n) => clipMood(n) === null);
  const pool = own.length ? own : legacy.length ? legacy : clips;
  const r = Number.isFinite(rand) ? Math.min(Math.max(rand, 0), 0.999999) : 0;
  return pool[Math.floor(r * pool.length)];
}
