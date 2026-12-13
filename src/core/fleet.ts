/**
 * THE LIVE FLEET SNAPSHOT.
 *
 * `<hive>/fleet.json` is what Michael reads to see who is on the floor: one
 * row per agent from the registry, with its breaker level, tokens, spend and
 * inbox backlog. The `floor` field (whether the launch picker has been
 * dismissed) is the window's answer, which the caller passes in.
 */
import { join } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { modelBlurb } from '../shared/modelBlurb';
import type { HiveManager } from '../main/hive';
import { isLive } from '../shared/agentLive';
import type { TelemetryCollector } from '../main/telemetry';
import type { CostLedgerTotals } from '../main/costLifetime';
import type { CircuitBreaker } from '../main/breaker';
import type { AgentProblem } from '../shared/agentProblems';

export interface FleetDeps {
  hive: HiveManager;
  telemetry: Pick<TelemetryCollector, 'snapshot'>;
  costTotals: Pick<CostLedgerTotals, 'refresh' | 'usdFor'>;
  breaker: Pick<CircuitBreaker, 'levelFor'>;
  /** The hook listener's own health, published as `hooks`. */
  hookHealth: () => unknown;
  /** An agent's context as its status line last said it (the hook listener's `contextFor`). */
  contextFor: (agentId: string) => { tokens: number; limit: number } | undefined;
  /** A model's level when it has no written note: estimated from models.dev (main/modelGuide.ts). */
  levelOf?: (provider: string | undefined, model: string | null) => { level: number | null; estimated: boolean } | undefined;
  /** The owner's liking for a model, −3..+3 (main/modelGuide.ts modelPrefOf; shared/modelPreference.ts). */
  prefOf?: (provider: string | undefined, model: string | null, agentId?: string) => number;
  /** Whether the floor has been let start: the window's answer in the app. */
  floor: () => string;
  /** Plan 9 Dec, Phase 3: what is wrong with an agent now (main/agentProblems.ts), its row's `problems`. */
  problemsFor?: (agentId: string) => AgentProblem[];
}

/** Each agent's engine and model from the floor roster (`<home>/roster.json`,
 *  next to the hive), read again only when the file changes. The hive registry
 *  keeps neither, and god needs both to give a job to the right model. */
let rosterCache: { path: string; mtime: number; byId: Map<string, { provider?: string; model?: string }> } | null = null;
export function rosterModels(hiveRoot: string): Map<string, { provider?: string; model?: string }> {
  const path = join(hiveRoot, '..', 'roster.json');
  try {
    const mtime = statSync(path).mtimeMs;
    if (rosterCache && rosterCache.path === path && rosterCache.mtime === mtime) return rosterCache.byId;
    const snap = JSON.parse(readFileSync(path, 'utf8')) as { agents?: unknown[] };
    const byId = new Map<string, { provider?: string; model?: string }>();
    for (const a of Array.isArray(snap.agents) ? snap.agents : []) {
      if (!a || typeof a !== 'object') continue;
      const r = a as Record<string, unknown>;
      if (typeof r.id !== 'string') continue;
      byId.set(r.id, {
        provider: typeof r.provider === 'string' ? r.provider : undefined,
        model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : undefined
      });
    }
    rosterCache = { path, mtime, byId };
    return byId;
  } catch {
    return rosterCache?.byId ?? new Map();
  }
}

/** Build + write the live fleet snapshot Michael reads (`<hive>/fleet.json`).
 *  Always-on (independent of the heartbeat) since `claude agents` can't see the
 *  hive's sibling sessions. PII-free; never throws (called from a timer). */
export function writeFleet(d: FleetDeps): void {
  const { hive, telemetry, costTotals, breaker } = d;
  if (!hive.enabled()) return;
  try {
    const reg = hive.registry();
    const snap = telemetry.snapshot();
    const usageById = new Map(snap.usage.map((u) => [u.agentId, u]));
    const now = Date.now();
    // Async + incremental; returns immediately and never throws into the timer.
    const hiveRoot = hive.root();
    if (hiveRoot) void costTotals.refresh(join(hiveRoot, 'cost-ledger.jsonl'));
    const models = hiveRoot ? rosterModels(hiveRoot) : new Map<string, { provider?: string; model?: string }>();
    const problemsOf = (id: string): AgentProblem[] => { try { return d.problemsFor?.(id) ?? []; } catch { return []; } };
    const agents = Object.entries(reg.agents)
      .filter(([, a]) => isLive(a) || a.sleeping)
      .map(([id, a]) => {
        const u = usageById.get(id);
        const spans = snap.spans[id] ?? [];
        const tokens = u ? u.input + u.output + u.cacheRead + u.cacheCreation : 0;
        // `usd` is LIFETIME (reset-corrected). Until the first fold completes we
        // fall back to the session figure rather than publishing a cold $0.
        const lifetime = costTotals.usdFor(id);
        const sessionUsd = u ? Number(u.usd.toFixed(4)) : 0;
        // The context fill god's roster shows as ctx NN%, so any
        // agent can watch it and ask for a compact (compact-requests/).
        const ctx = d.contextFor(id);
        // What the agent runs and what it is good for (shared/modelBlurb.ts), so god
        // gives hard work to a strong model and routine work to a light or free one.
        const m = models.get(id);
        const model = m?.model ?? null;
        const blurb = model ? modelBlurb(model, 'en') : null;
        const written = blurb && !blurb.fromModelsDev;
        const guess = !written ? d.levelOf?.(m?.provider ?? a.provider, model) : undefined;
        return {
          id,
          sleeping: a.sleeping === true,
          status: a.sleeping ? 'sleeping' : a.status,
          name: a.name,
          role: a.role ?? (a.isGod ? 'orchestrator' : 'agent'),
          provider: m?.provider ?? a.provider ?? 'claude',
          model,
          modelLevel: written ? blurb.level : guess?.level ?? null,
          modelLevelEstimated: !written && !!guess?.estimated,
          modelPref: d.prefOf?.(m?.provider ?? a.provider, model ?? null, a.id) || 0,
          modelCan: blurb?.can ?? null,
          modelBestFor: blurb?.bestFor || null,
          cwd: a.cwd,
          isGod: !!a.isGod,
          breaker: breaker.levelFor(id),
          tokens,
          usd: lifetime === null ? sessionUsd : Number(lifetime.toFixed(4)),
          sessionUsd,
          lastTool: spans.length ? spans[spans.length - 1].tool : null,
          lastActiveSecAgo: u ? Math.round((now - u.ts) / 1000) : null,
          inboxBacklog: hive.inboxBacklog(id),
          onHold: !!a.onHold,
          contextTokens: ctx?.tokens ?? null,
          contextLimit: ctx?.limit ?? null,
          contextPct: ctx && ctx.limit > 0 ? Math.round((ctx.tokens / ctx.limit) * 100) : null,
          // Phase 3: empty when all is well; god's roster opens with an [ATTENTION] line built from these.
          problems: problemsOf(id)
        };
      });
    // An agent whose process ended on its own has no terminal and is not on the floor's rows, but the
    // manager must still see that it crashed: listed apart, so nothing routes work to it.
    const stopped = Object.entries(reg.agents)
      .filter(([, a]) => !isLive(a) && !a.sleeping && !a.archived)
      .map(([id, a]) => ({ id, name: a.name, isGod: !!a.isGod, provider: models.get(id)?.provider ?? a.provider ?? 'claude', problems: problemsOf(id) }))
      .filter((r) => r.problems.some((p) => p.kind === 'exited'));
    // `hooks` is the hook socket's own health: god and the operator can read
    // from fleet.json whether the socket path hooks (SessionStart, the status
    // line, non Claude shims) are being enforced at all.
    hive.writeFleetSnapshot({ ts: now, floor: d.floor(), agents, ...(stopped.length ? { stopped } : {}), hooks: d.hookHealth() });
  } catch (e) {
    console.error('[fleet] snapshot failed:', e);
  }
}
