/**
 * ONE STATUS WORD PER AGENT (office cleanup 2026-12-10, spec goal 11, audit F13).
 *
 * The rail, the workspace header, the Fleet table, the chat contact line and the
 * command bar's lights used to read an agent's state three different ways, so a
 * demo agent with no session was "Asleep" in the rail and "Working" in the
 * header at the same time. Every one of them now asks `agentStatusWord`; the
 * rail bucket (and so the lights' counts) is the word's bucket.
 *
 * Pure: no React, no store, type imports only, so test/agent-status-word.test.cjs
 * loads it through load-ts and railModel.ts / chatStatus.ts can build on it.
 */
import type { StatusKind } from '@/components/PixelBadge';
import type { AgentExit } from '@shared/agentExit';

/** Where an agent's state puts it in the rail and the fleet lights. */
export type RailBucket = 'needsYou' | 'broken' | 'working' | 'available' | 'sleeping';

/** The word, as the last part of its i18n key (mission.rail.status.<word>). */
export type StatusWord =
  | 'crashed' | 'stopped' | 'finished' | 'looping' | 'needsYou' | 'sleeping'
  | 'thinking' | 'compacting' | 'waitingTeammate' | 'typing' | 'working' | 'available';

export const STATUS_WORDS: readonly StatusWord[] = [
  'crashed', 'stopped', 'finished', 'looping', 'needsYou', 'sleeping',
  'thinking', 'compacting', 'waitingTeammate', 'typing', 'working', 'available'
];

/** The facts the word is read from. The store's `Agent` satisfies it. */
export interface StatusFacts {
  status?: StatusKind | string;
  sleeping?: boolean;
  archived?: boolean;
  /** Restored from the roster but never given a session (store.ts NEVER_STARTED_ACTION). */
  neverStarted?: boolean;
  exit?: Pick<AgentExit, 'verdict'>;
}

/**
 * The word. Order matters: a process that ended says how (a crash, a stop, a
 * finished run) whatever its last status was; a loop is broken; "blocked" is
 * the store's word for "waiting on YOU"; an agent that sleeps, is archived or
 * never got a session is asleep, whatever its stored status says (the audit's
 * case); then the live states; anything else is available.
 */
export function agentStatusWord(a: Partial<StatusFacts>): StatusWord {
  if (a.exit) return a.exit.verdict === 'crashed' ? 'crashed' : a.exit.verdict === 'finished' ? 'finished' : 'stopped';
  if (a.status === 'looping') return 'looping';
  if (a.status === 'blocked') return 'needsYou';
  if (a.sleeping || a.status === 'sleeping' || a.archived || a.neverStarted) return 'sleeping';
  switch (a.status) {
    case 'thinking': return 'thinking';
    case 'compacting': return 'compacting';
    case 'waiting': return 'waitingTeammate';
    case 'typing': return 'typing';
    case 'working': return 'working';
    default: return 'available';
  }
}

/** The bucket each word sorts into: the rail's order and the lights' counts. */
export const WORD_BUCKET: Readonly<Record<StatusWord, RailBucket>> = {
  crashed: 'broken',
  looping: 'broken',
  needsYou: 'needsYou',
  stopped: 'sleeping',
  finished: 'sleeping',
  sleeping: 'sleeping',
  thinking: 'working',
  compacting: 'working',
  waitingTeammate: 'working',
  typing: 'working',
  working: 'working',
  available: 'available'
};

export function statusWordKey(w: StatusWord): string {
  return `mission.rail.status.${w}`;
}

/** The PixelBadge colour for a word (PixelBadge reads 'blocked' as needs you). */
export function statusWordTone(w: StatusWord): StatusKind {
  switch (w) {
    case 'crashed':
    case 'looping': return 'looping';
    case 'needsYou': return 'blocked';
    case 'stopped':
    case 'finished':
    case 'sleeping': return 'sleeping';
    case 'thinking': return 'thinking';
    case 'compacting': return 'compacting';
    case 'waitingTeammate': return 'waiting';
    case 'typing': return 'typing';
    case 'working': return 'working';
    default: return 'idle';
  }
}

/** The bucket of one agent: the word's. */
export function bucketOf(a: Partial<StatusFacts>): RailBucket {
  return WORD_BUCKET[agentStatusWord(a)];
}
