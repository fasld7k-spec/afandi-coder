/**
 * TWINS AND LIMIT HITS (design/plan-2026-12-09.md, Phase 2: Hoda out, Hoda 2 free).
 *
 * On 8 Dec Hoda (Antigravity, account "hoda") ran out of plan; nothing said so,
 * the manager kept giving her work, and Hoda 2 (the same model on account
 * "hoda2", 90% left) was never used. Two things fix it:
 *  - a TWIN is another live agent on the same model that spends from another
 *    account. God's roster names each agent's twin and what it has left.
 *  - a LIMIT HIT (an agent's account at 0% left, or an engine error saying the
 *    limit was hit) is told to the manager once per agent per reset window,
 *    naming the twin, and shown to the owner in the Inbox.
 *
 * Pure: no fs, no electron. Main (limitWatch.ts) and the roster read these.
 */
import { exhaustedResetAt, limitAccountKey, limitRowFor, planLeftPercent, span, type LimitAccountList } from './limitsText';
import type { UsageLimitsSnapshot } from './usageLimits';

/** An agent as fleet.json lists it, only what twins need. */
export interface TwinAgent {
  id: string;
  name?: string;
  provider?: string;
  model?: string | null;
  isGod?: boolean;
  onHold?: boolean;
}

export type AccountList = LimitAccountList;

/** The limits engine an agent's provider spends from (agy and gemini are Antigravity). */
export function limitEngineOf(provider: string | undefined): string | undefined {
  return provider === 'agy' || provider === 'gemini' ? 'antigravity' : provider;
}

/** The account an agent spends from, as the limits rows key it: `engine#id` for an account
 *  that lists it, else the engine's main sign in (the engine's name). */
export function accountKeyOf(agentId: string, engine: string | undefined, accounts: AccountList): string | null {
  // The same resolver as the limits rows and the roster (shared/limitsText.ts limitAccountKey).
  return limitAccountKey(agentId, engine, accounts);
}

export interface Twin { id: string; name: string; left: number | null }

/** Percent left of the plan an agent spends from; null when nothing is known. */
export function agentPlanLeft(snap: UsageLimitsSnapshot | null, a: TwinAgent, accounts: AccountList, now: number): number | null {
  if (!snap) return null;
  return planLeftPercent(limitRowFor(snap, a.id, limitEngineOf(a.provider), accounts), now, a.model);
}

/** When an agent's exhausted plan resets; null when it is not exhausted or no time was given. */
export function agentResetAt(snap: UsageLimitsSnapshot | null, a: TwinAgent, accounts: AccountList, now: number): number | null {
  if (!snap) return null;
  return exhaustedResetAt(limitRowFor(snap, a.id, limitEngineOf(a.provider), accounts), now, a.model);
}

/** Every twin of an agent: another live agent on the same model and engine that spends from another
 *  account, never the manager (it does not take work) or an agent on hold, with what it has left. */
function twinsOf(agent: TwinAgent, all: readonly TwinAgent[], snap: UsageLimitsSnapshot | null, accounts: AccountList, now: number): Twin[] {
  const engine = limitEngineOf(agent.provider);
  if (!engine || !agent.model) return [];
  const mine = accountKeyOf(agent.id, engine, accounts);
  const out: Twin[] = [];
  for (const b of all) {
    if (b.id === agent.id || b.isGod || b.onHold || b.model !== agent.model || limitEngineOf(b.provider) !== engine) continue;
    if (accountKeyOf(b.id, engine, accounts) === mine) continue;
    out.push({ id: b.id, name: b.name || b.id, left: agentPlanLeft(snap, b, accounts, now) });
  }
  return out;
}

/**
 * An agent's twin to give work to: the one with the most plan left; "no reading yet" ranks below
 * any known figure above 0. A twin known to be out (0% left) is never offered: work moved there
 * would stop again at once. Null when there is none (twinsAllOut tells "one exists but is out").
 */
export function findTwin(agent: TwinAgent, all: readonly TwinAgent[], snap: UsageLimitsSnapshot | null, accounts: AccountList, now: number): Twin | null {
  let best: Twin | null = null;
  const rank = (left: number | null): number => (left === null ? 0.5 : left + 1);
  for (const t of twinsOf(agent, all, snap, accounts, now)) {
    if (t.left === 0) continue;
    if (!best || rank(t.left) > rank(best.left)) best = t;
  }
  return best;
}

/** True when the agent has twins and every one of them is known to be out (0% left). */
export function twinsAllOut(agent: TwinAgent, all: readonly TwinAgent[], snap: UsageLimitsSnapshot | null, accounts: AccountList, now: number): boolean {
  const ts = twinsOf(agent, all, snap, accounts, now);
  return ts.length > 0 && ts.every((t) => t.left === 0);
}

/** The roster's word for a twin: "twin: Hoda 2 90% left", or "twin: Hoda 2 no reading". */
export function twinWords(t: Twin): string {
  return `twin: ${t.name} ${t.left === null ? 'no reading' : `${t.left}% left`}`;
}

/** An engine's structured error that means the plan's limit was hit (Claude Code's StopFailure
 *  `error` "rate_limit", Codex's "usage_limit_exceeded", a message naming a usage limit). */
const LIMIT_ERROR = /(?:rate|usage|plan)[_ -]?limit|quota[_ -]?exceeded|hit your (?:usage )?limit/i;
/** Words only a spent plan or usage allowance uses; a bare "rate limit" may be a short throttle. */
const PLAN_LIMIT = /(?:usage|plan)[_ -]?limit|quota[_ -]?exceeded|hit your (?:usage )?limit/i;
/** A short throttle: a per minute or per second limit, too many requests, a retry in seconds or a few minutes. */
const TRANSIENT_LIMIT = /per[_ -]?(?:minute|second|min\b|sec\b)|\b(?:rpm|tpm|rps)\b|requests? per|too many requests|try again in \d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?)\b|try again in (?:[1-4]|a few)\s*(?:m|mins?|minutes?)\b/i;
/** A retry_after / retry-after (seconds) under this is a throttle, not a spent plan. */
const TRANSIENT_RETRY_S = 5 * 60;

function errorText(values: unknown[]): string {
  return values.map((v) => (typeof v === 'string' ? v : !!v && typeof v === 'object' ? safeJson(v) : '')).filter(Boolean).join(' ');
}

/** A rate limit that is only a short throttle (a 429 with a short retry, "try again in 20 seconds",
 *  a per minute limit). It passes by itself: it is no limit hit and sends no handoff notice.
 *  Plan or usage words anywhere in the error make it a plan hit, whatever else it says. */
export function isTransientLimitError(...values: unknown[]): boolean {
  const text = errorText(values);
  if (!text || PLAN_LIMIT.test(text)) return false;
  if (!LIMIT_ERROR.test(text) && !/\b429\b|too many requests/i.test(text)) return false;
  if (TRANSIENT_LIMIT.test(text)) return true;
  const retry = /retry[_ -]?after["'\s:=]+(\d+(?:\.\d+)?)/i.exec(text);
  return !!retry && Number(retry[1]) < TRANSIENT_RETRY_S;
}

/** The plan's (or usage) limit was hit: a limit error that is not a short throttle. */
export function isLimitError(...values: unknown[]): boolean {
  return LIMIT_ERROR.test(errorText(values)) && !isTransientLimitError(...values);
}
function safeJson(v: unknown): string {
  try { return JSON.stringify(v).slice(0, 2000); } catch { return ''; }
}

/** The newest row of a Codex session file's tail that settles it: an error row that is a limit
 *  error ({ ts }), or anything the agent said after it, or another error ({ ts: null }, nothing to
 *  tell). Null when the tail holds none of these (read further back).
 *  A `task_complete` alone does not mean the turn worked: Codex can close a failed turn with one.
 *  Its own error fields are read first; with none, the scan goes on back through the same turn
 *  (while the rows' turn_id, where both carry one, matches; until the agent spoke or the turn
 *  began), so a limit error that ended the turn is still found. */
export function scanCodexLimitError(text: string): { ts: number | null } | null {
  const lines = text.split(/\r?\n/);
  const tsOf = (ev: { timestamp?: unknown }): number | null => {
    const ts = typeof ev.timestamp === 'string' ? Date.parse(ev.timestamp) : NaN;
    return Number.isFinite(ts) ? ts : null;
  };
  /** Once a task_complete with no error was passed: the turn it closed (its turn_id, '' when none). */
  let completed: string | null = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.includes('"event_msg"')) continue;
    let row: unknown;
    try { row = JSON.parse(line); } catch { continue; }
    const ev = row as { type?: unknown; timestamp?: unknown; payload?: Record<string, unknown> };
    if (ev?.type !== 'event_msg' || !ev.payload || typeof ev.payload !== 'object') continue;
    const p = ev.payload;
    const kind = p.type;
    const turn = typeof p.turn_id === 'string' ? p.turn_id : '';
    // A row of another turn than the completed one: that turn ended with no error.
    if (completed && turn && turn !== completed) return { ts: null };
    if (kind === 'task_complete') {
      if (completed !== null) return { ts: null };
      const errs = [p.error, p.codex_error_info, p.error_info, p.error_message].filter((e) => e !== undefined && e !== null);
      if (errs.length) return isLimitError(...errs) ? { ts: tsOf(ev) } : { ts: null };
      completed = turn;
      continue;
    }
    if (kind === 'agent_message' || kind === 'user_message' || kind === 'task_started') return { ts: null };
    if (kind !== 'error') continue;
    if (!isLimitError(p.message, p.codex_error_info)) return { ts: null };
    return { ts: tsOf(ev) };
  }
  // Nothing settles it yet (even past a completion: its turn may hold an error further back).
  return null;
}

/** A usage limit error as the newest row of a Codex session file's tail, with its time; null otherwise. */
export function parseCodexLimitErrorTail(text: string): { ts: number } | null {
  const r = scanCodexLimitError(text);
  return r && r.ts !== null ? { ts: r.ts } : null;
}

/** With no reset time given, one notice per agent in this long. */
export const LIMIT_HIT_UNKNOWN_RESET_MS = 60 * 60_000;

/**
 * One notice per key per reset window. A hit is new when the key has none, when the last one's
 * reset has passed, or (no reset given) when the last one is over an hour old. A key is an agent
 * (the manager's message) or an account (the owner's alert).
 */
export class LimitHitDedupe {
  private readonly last = new Map<string, { resetsAt: number | null; at: number }>();

  shouldSend(key: string, resetsAt: number | null, now: number): boolean {
    const prev = this.last.get(key);
    if (prev) {
      if (prev.resetsAt !== null ? now < prev.resetsAt : now - prev.at < LIMIT_HIT_UNKNOWN_RESET_MS) {
        // A reset time learned later replaces an unknown one, without a second notice.
        if (prev.resetsAt === null && resetsAt !== null) this.last.set(key, { resetsAt, at: prev.at });
        return false;
      }
    }
    this.last.set(key, { resetsAt, at: now });
    return true;
  }
}

/** "in 2h 10m", or "at its reset (time not reported)". */
function resetWords(resetsAt: number | null, now: number): string {
  return resetsAt === null ? 'its reset (time not reported)' : `the reset in ${span(Math.max(0, resetsAt - now))}`;
}

/** The manager's message about a limit hit: subject and body. `twin` is one with plan left (an
 *  exhausted one is never named as the place for work); `twinOut` says the agent's twins exist but
 *  are all out too (twinsAllOut), so the work goes to another engine or waits for the reset. */
export function limitHitMessage(name: string, resetsAt: number | null, now: number, twin: Twin | null, twinOut = false): { subject: string; body: string } {
  const live = twin && twin.left !== 0 ? twin : null;
  const out = !live && (twinOut || !!twin);
  const twinPart = live
    ? `twin ${live.name} has ${live.left === null ? 'no reading yet' : `${live.left}% left`}`
    : out ? 'its twin is out too' : 'no twin on this model';
  const subject = `[limit] ${name} is out of plan until ${resetWords(resetsAt, now)}; ${twinPart}`;
  const body = [
    `${name} has hit its plan limit and cannot work until ${resetWords(resetsAt, now)}.`,
    `Give ${name} no new work. Move its open card to `
      + (live
        ? `${live.name} (${live.id}), the same model on another account,`
        : out
          ? 'an agent on another engine (its twin on this model is out of plan too),'
          : 'an agent on another engine (no other account runs this model),')
      + ` with ${name}'s handoff section (its handoff.md) and the card's key, set the card's assignee, and tell the human in one line.`,
    out ? 'If no agent on another engine can take it, hold the card until the reset.' : ''
  ].filter(Boolean).join(' ');
  return { subject, body };
}

/** What the owner's Inbox alert carries (main's hive:degraded, reason `limit-hit`): the window
 *  writes it in the person's language from these. */
export interface LimitHitNotice { twin: string | null; twinLeft: number | null; resetsAt: number | null }

export const LIMIT_HIT_REASON = 'limit-hit';

export function encodeLimitHit(n: LimitHitNotice): string {
  return JSON.stringify(n);
}

export function decodeLimitHit(message: string): LimitHitNotice | null {
  try {
    const v = JSON.parse(message) as Partial<LimitHitNotice>;
    if (!v || typeof v !== 'object') return null;
    return {
      twin: typeof v.twin === 'string' && v.twin ? v.twin : null,
      twinLeft: typeof v.twinLeft === 'number' && Number.isFinite(v.twinLeft) ? v.twinLeft : null,
      resetsAt: typeof v.resetsAt === 'number' && Number.isFinite(v.resetsAt) ? v.resetsAt : null
    };
  } catch { return null; }
}
