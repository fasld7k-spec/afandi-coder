/**
 * USAGE LIMITS IN WORDS, for agents (founder ask, 26 Oct 2026; limits-bar BRIEF.md, last section).
 *
 * Two shapes of one snapshot (shared/usageLimits.ts, the store Stanley's main/usageLimits.ts keeps):
 *   limitsText     the table `md-limits` prints, one block per engine;
 *   limitsSummary  the one line god's live roster carries each turn.
 * Both say each reading's age and each window's reset as a time from now, so
 * an office in another time zone reads the same words. Nothing is guessed: an
 * engine with no reading says so, and one the app could not read on its last
 * ask (`failed`) gives its older figures as the last ones, with their age,
 * never as current (Stanley, PR 675, the same words as the panel). Pure: no
 * fs, no electron.
 */
import { limitsView, limitWindowName, windowGroups, type EngineLimits, type LimitEngine, type LimitWindow, type UsageLimitsSnapshot } from './usageLimits';

/** At or above this a window is near its limit: pick another engine for new work. */
export const LIMIT_NEAR_PERCENT = 80;

const ENGINE_NAME: Readonly<Record<LimitEngine, string>> = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', grok: 'Grok Build', opencode: 'OpenCode'
};

const STATE_WORDS: Readonly<Record<Exclude<EngineLimits['state'], 'ok'>, string>> = {
  'no-reading': 'no reading yet (Claude Code reports after an agent\'s reply)',
  'not-available': 'not available (reports no limits)',
  'not-installed': 'not installed here'
};

/** A span as "45s", "12m", "3h 5m", "2d 4h". */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Whole percent as the panel shows it: above 0 and under 1 is 1, above 99 and under 100 is 99. */
function wholePct(n: number): number {
  if (n > 0 && n < 1) return 1;
  if (n > 99 && n < 100) return 99;
  return Math.round(n);
}

/** "<1%" for a use above 0 and under 1, so a little use never reads as none. */
function pct(n: number): string {
  return n > 0 && n < 1 ? '<1%' : `${wholePct(n)}%`;
}

/** "resets in 2h 10m", "reset since this reading", or "" when the engine gave no time. */
function reset(w: LimitWindow, now: number): string {
  if (w.resetsAt === null) return '';
  return w.resetsAt <= now ? 'reset since this reading' : `resets in ${span(w.resetsAt - now)}`;
}

/** Near by the figure shown, so 79.6 printed as 80% says NEAR LIMIT too. */
function near(w: LimitWindow, now: number): boolean {
  return wholePct(w.usedPercent) >= LIMIT_NEAR_PERCENT && !(w.resetsAt !== null && w.resetsAt <= now);
}

/** An agent's name from its id, for "from <name>"; nothing known leaves the id. */
export type AgentNameOf = (id: string) => string | null | undefined;

/** The table `md-limits` prints. `where` names the office ("this computer"). */
export function limitsText(snap: UsageLimitsSnapshot, where: string, now: number = snap.readAt, nameOf?: AgentNameOf): string {
  const lines = [`Usage limits on ${where}. Each engine's own numbers as last seen here; nothing is guessed.`];
  for (const e of limitsView(snap).engines) {
    const name = `${ENGINE_NAME[e.engine] ?? e.engine}${e.label ? ` (${e.label})` : ''}`;
    const old = e.failed && e.state === 'ok' && e.asOf !== null;
    if (e.failed && !old && e.state !== 'not-installed') { lines.push(`${name}: could not read it just now.`); continue; }
    if (e.state !== 'ok') { lines.push(`${name}: ${STATE_WORDS[e.state]}`); continue; }
    const from = e.fromAgent ? `from ${nameOf?.(e.fromAgent) || e.fromAgent}` : '';
    const about = [old || e.asOf === null ? '' : `as of ${span(now - e.asOf)} ago`, e.plan ? `plan ${e.plan}` : '', from]
      .filter(Boolean).join(', ');
    lines.push(old
      ? `${name}: could not read it just now. The last figures were ${span(now - (e.asOf as number))} ago${about ? ` (${about})` : ''}:`
      : `${name}${about ? ` (${about})` : ''}:`);
    for (const g of windowGroups(e)) {
      for (const w of g.windows) {
        const bits = [`${g.group ? `${g.group}, ` : ''}${limitWindowName(w)}`, `${pct(w.usedPercent)} used`, reset(w, now), near(w, now) ? 'NEAR LIMIT' : '']
          .filter(Boolean);
        lines.push(`  ${bits.join('  ')}`);
      }
    }
  }
  lines.push(`At ${LIMIT_NEAR_PERCENT}% or more a window is near its limit. New work goes first to the same model on another account (its twin), then to another engine, else it waits for the reset. An agent at 0% gets no new work: its open card moves to its twin with its handoff.`);
  return lines.join('\n');
}

/** The one line in god's live roster. Engines that are not installed are left out. Null with nothing to say. */
export function limitsSummary(snap: UsageLimitsSnapshot, now: number = snap.readAt): string | null {
  const parts: string[] = [];
  let anyNear = false;
  for (const e of limitsView(snap).engines) {
    if (e.state === 'not-installed') continue;
    const name = `${ENGINE_NAME[e.engine] ?? e.engine}${e.label ? ` (${e.label})` : ''}`;
    const old = e.failed && e.state === 'ok' && e.asOf !== null;
    if (e.failed && !old) { parts.push(`${name} could not be read just now`); continue; }
    if (e.state !== 'ok') { parts.push(`${name} ${e.state === 'no-reading' ? 'no reading yet' : 'not available'}`); continue; }
    const ws = windowGroups(e).map((g) => (g.group ? `${g.group} ` : '') + g.windows.map((w) => {
      const n = near(w, now);
      anyNear ||= n;
      return `${w.kind === '5h' ? '5h' : w.kind === 'weekly' ? 'wk' : limitWindowName(w)} ${pct(w.usedPercent)}${n ? ' NEAR LIMIT' : ''}`;
    }).join(' '));
    const age = e.asOf !== null ? span(now - e.asOf) : '';
    parts.push(old
      ? `${name} could not be read just now, last figures ${age} ago: ${ws.join(', ')}`
      : `${name} ${ws.join(', ')}${age ? ` (${age} ago)` : ''}`);
  }
  if (!parts.length) return null;
  return `[LIMITS] ${parts.join('; ')}.`
    + (anyNear ? ' New work for a NEAR LIMIT account goes to the twin first (same model, other account; the roster names it), then another engine, else waits for the reset.' : '')
    + ' `md-limits` shows resets and detail.';
}

export type LimitAccountList = ReadonlyArray<{ id: string; engine: string; agents?: string[]; default?: boolean }>;

/** THE account key an agent spends from, as main/usageLimits.ts publishes its rows: `engine#id` for a
 *  non default account that lists the agent, else the engine's main sign in (the engine's name; a
 *  `default: true` account IS that main row, whoever it lists). One resolver for ingestion, the roster
 *  rows and twin selection, so they can never disagree. Null with no engine. */
export function limitAccountKey(agentId: string | undefined, engine: string | undefined, accounts: LimitAccountList): string | null {
  if (!engine) return null;
  const own = agentId ? accounts.find((a) => a.engine === engine && !a.default && a.agents?.includes(agentId)) : undefined;
  return own ? `${engine}#${own.id}` : engine;
}

/** The limits row an agent spends from: the account that names it in config
 *  `limitAccounts`, else its engine's main sign in. Null for an engine that
 *  keeps no limits here (OpenCode's free models, an unknown engine). */
export function limitRowFor(
  snap: UsageLimitsSnapshot, agentId: string, engine: string | undefined, accounts: LimitAccountList
): EngineLimits | null {
  const key = limitAccountKey(agentId, engine, accounts);
  if (!key) return null;
  const rows = limitsView(snap).engines;
  return rows.find((e) => (e.key ?? e.engine) === key) ?? (key !== engine ? null : rows.find((e) => e.engine === engine && !e.key) ?? null);
}

/** What is LEFT of an agent's plan, for its row in god's roster:
 *  "plan left 5h 88%, wk 4% NEAR LIMIT (resets in 2d 3h)". The tightest window
 *  carries its reset; nothing known says so rather than guessing. */
export function quotaLeftWords(e: EngineLimits | null, now: number): string {
  if (!e) return 'plan: no limits reported';
  if (e.state === 'not-installed') return 'plan: engine not installed';
  if (e.state !== 'ok') return e.state === 'no-reading' ? 'plan left: no reading yet' : 'plan: no limits reported';
  const all = windowGroups(e).flatMap((g) => g.windows.map((w) => ({ g: g.group, w })));
  if (!all.length) return 'plan left: no reading yet';
  const live = (w: LimitWindow) => !(w.resetsAt !== null && w.resetsAt <= now);
  const left = (w: LimitWindow) => (live(w) ? Math.max(0, 100 - wholePct(w.usedPercent)) : 100);
  let tight = all[0];
  for (const x of all) if (left(x.w) < left(tight.w)) tight = x;
  const ws = all.map(({ g, w }) => {
    const name = w.kind === '5h' ? '5h' : w.kind === 'weekly' ? 'wk' : limitWindowName(w);
    return `${g ? `${g} ` : ''}${name} ${left(w)}%${near(w, now) ? ' NEAR LIMIT' : ''}`;
  });
  const r = reset(tight.w, now);
  const stale = e.failed ? ', last reading' : e.asOf !== null && now - e.asOf > 6 * 3_600_000 ? `, read ${span(now - e.asOf)} ago` : '';
  return `plan left ${ws.join(', ')}${r && left(tight.w) < 100 ? ` (${r})` : ''}${stale}`;
}

/** An Antigravity row's windows for one model: the groups whose name carries the model's family
 *  ("gemini-4-hydrogen-high" reads the "Gemini Models" group), all of them when none does or the
 *  windows have no groups. Plan 9 Dec, Phase 2: a Claude group at 0 must not mark a Gemini agent out. */
function windowsFor(e: EngineLimits, model?: string | null): LimitWindow[] {
  const family = (model ?? '').toLowerCase().split(/[-/_ .]/).find(Boolean);
  if (!family) return e.windows;
  const mine = e.windows.filter((w) => w.group && w.group.toLowerCase().includes(family));
  return mine.length ? mine : e.windows;
}

/** Whole percent LEFT of a plan in its tightest live window (a window whose reset has passed counts
 *  100), or null when nothing is known (no row, no reading, no windows). Plan 9 Dec, Phase 2. */
export function planLeftPercent(e: EngineLimits | null, now: number, model?: string | null): number | null {
  if (!e || e.state !== 'ok') return null;
  const ws = windowsFor(e, model);
  if (!ws.length) return null;
  let min = 100;
  for (const w of ws) {
    const live = !(w.resetsAt !== null && w.resetsAt <= now);
    if (live) min = Math.min(min, Math.max(0, 100 - wholePct(w.usedPercent)));
  }
  return min;
}

/** When an exhausted plan comes back: the latest reset of its live windows at 0% left, null when
 *  none is exhausted or the engine gave no time. */
export function exhaustedResetAt(e: EngineLimits | null, now: number, model?: string | null): number | null {
  if (!e || e.state !== 'ok') return null;
  let at: number | null = null;
  for (const w of windowsFor(e, model)) {
    if (w.resetsAt !== null && w.resetsAt <= now) continue;
    if (100 - wholePct(w.usedPercent) > 0) continue;
    if (w.resetsAt !== null && (at === null || w.resetsAt > at)) at = w.resetsAt;
  }
  return at;
}

/** What the broker's `GET /limits` answers (`md-limits`): the snapshot, where it was read, and its table. */
export function limitsAnswer(snap: UsageLimitsSnapshot, where: string, nameOf?: AgentNameOf): UsageLimitsSnapshot & { where: string; text: string } {
  return { ...limitsView(snap), where, text: limitsText(snap, where, snap.readAt, nameOf) };
}
