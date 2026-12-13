// The morning brief's model (redesign 2026-12, blueprint 3.1): "while you were
// away", the card at the top of the inbox that replaces the CLOCKING IN blur.
// When to show it (from the persisted last-seen stamp) and what it says (from
// the ledger, the hive log, the inbox and the telemetry), as pure functions:
// no React, no store, no window, so test/brief-model.test.cjs drives it
// through load-ts.

import { categoryOfKind } from '../views/journalModel';

/** Where the last moment the person had the app in front of them is kept. */
export const LAST_SEEN_KEY = 'mc.lastSeen';
/** Back after this long away (asleep, or the window not in front) brings the brief. */
export const AWAY_GAP_MS = 2 * 60 * 60 * 1000;
/** A launch this soon after the last look (a reload, a quick restart) brings none. */
export const LAUNCH_MIN_GAP_MS = 5 * 60 * 1000;
/** How often the stamp is written while the window is in front. */
export const LAST_SEEN_TICK_MS = 60_000;

/** The stored stamp as epoch ms, or null when missing or not a sane time. */
export function parseLastSeen(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/** On launch: the brief covers from the last look, if there was one and it was not a moment ago. */
export function briefSinceOnLaunch(lastSeen: number | null, now: number): number | null {
  if (lastSeen === null || lastSeen >= now) return null;
  return now - lastSeen >= LAUNCH_MIN_GAP_MS ? lastSeen : null;
}

/** Back in front of the app: a brief only after more than AWAY_GAP_MS away. */
export function briefSinceOnReturn(lastSeen: number | null, now: number): number | null {
  if (lastSeen === null || lastSeen >= now) return null;
  return now - lastSeen > AWAY_GAP_MS ? lastSeen : null;
}

/** A brief already showing keeps its older start: two absences read as one. */
export function mergeSince(current: number | null, next: number | null): number | null {
  if (current === null) return next;
  if (next === null) return current;
  return Math.min(current, next);
}

/** "From 11 hours": the largest whole unit of the absence. */
export function awayFor(since: number, now: number): { unit: 'minutes' | 'hours' | 'days'; count: number } {
  const minutes = Math.max(0, Math.floor((now - since) / 60000));
  if (minutes < 60) return { unit: 'minutes', count: Math.max(1, minutes) };
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return { unit: 'hours', count: hours };
  return { unit: 'days', count: Math.floor(hours / 24) };
}

/* ---- what it says --------------------------------------------------------- */

/** The fields of a ledger card the brief reads. */
export interface BriefTask {
  status: string;
  doneAt?: string;
  completedAt?: string;
  updatedAt?: string;
}

/** One hive log line (ActivitySource's ActivityEvent has these two always). */
export interface BriefEvent { at: number; kind: string }

/** The fields of an inbox entry the brief reads. */
export interface BriefEntry {
  id: string;
  kind: string;
  priority: number;
  score: number;
  createdAt: number;
}

/** One telemetry usage sample: a session's cost so far and when it last reported. */
export interface BriefCostSample { usd: number; ts: number }

export interface BriefInput {
  since: number;
  now: number;
  tasks: readonly BriefTask[];
  events: readonly BriefEvent[];
  entries: readonly BriefEntry[];
  /** Undefined when the telemetry could not be read at all. */
  cost?: readonly BriefCostSample[];
}

export interface BriefSummary {
  since: number;
  /** Cards closed since. */
  done: number;
  /** Questions in the inbox now. */
  questions: number;
  /** Journal alert rows since. */
  failures: number;
  /** Spend of the sessions that reported since; null when there is no cost data (or none was spent). */
  usd: number | null;
  /** Meeting minutes since. */
  minutes: number;
  /** The inbox item to start with, if any. */
  topId: string | null;
  /** Nothing to say: the card stays hidden. */
  empty: boolean;
}

function ms(v: string | undefined): number | null {
  if (!v) return null;
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : null;
}

/** When a done card was closed: the hygiene stamp, the hand stamp, else its last touch. Null when unknown or not done. */
export function doneAtMs(task: BriefTask): number | null {
  if (task.status !== 'done') return null;
  return ms(task.doneAt) ?? ms(task.completedAt) ?? ms(task.updatedAt);
}

/** The most important item: lowest priority number, then the higher score, then the one waiting longest. */
export function topEntry(entries: readonly BriefEntry[]): BriefEntry | null {
  let best: BriefEntry | null = null;
  for (const e of entries) {
    if (e.kind === 'minutes') continue;
    if (!best
      || e.priority < best.priority
      || (e.priority === best.priority && e.score > best.score)
      || (e.priority === best.priority && e.score === best.score && e.createdAt < best.createdAt)) best = e;
  }
  return best;
}

function inWindow(at: number, since: number, now: number): boolean {
  return at >= since && at <= now;
}

export function buildBrief(input: BriefInput): BriefSummary {
  const { since, now } = input;
  let done = 0;
  for (const task of input.tasks) {
    const at = doneAtMs(task);
    if (at !== null && inWindow(at, since, now)) done += 1;
  }
  let failures = 0;
  for (const e of input.events) {
    if (e.at > 0 && inWindow(e.at, since, now) && categoryOfKind(e.kind, e) === 'alerts') failures += 1;
  }
  let questions = 0;
  let minutes = 0;
  for (const e of input.entries) {
    if (e.kind === 'question') questions += 1;
    else if (e.kind === 'minutes' && inWindow(e.createdAt, since, now)) minutes += 1;
  }
  let usd: number | null = null;
  if (input.cost) {
    let sum = 0;
    for (const s of input.cost) {
      if (Number.isFinite(s.usd) && s.usd > 0 && Number.isFinite(s.ts) && inWindow(s.ts, since, now)) sum += s.usd;
    }
    usd = sum > 0 ? sum : null;
  }
  const top = topEntry(input.entries);
  return {
    since, done, questions, failures, usd, minutes,
    topId: top ? top.id : null,
    empty: done === 0 && questions === 0 && failures === 0 && minutes === 0 && usd === null
  };
}
