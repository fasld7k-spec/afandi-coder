/**
 * Reads what shared/modelEstimate.ts counts, from the hive on disk: cost-ledger.jsonl (every row),
 * the turn ends in log.jsonl (`hook-seen` Stop / StopFailure) and the cards, live and archived
 * (done cards leave tasks.json for tasks-archive.json after two days). Read only, never throws.
 *
 * main/modelGuide.ts rebuilds the table every ten minutes (setModelCosts); `md-estimate` asks the
 * broker, which answers from the last table (estimateAnswer), and the Full Build header shows the
 * estimate of the manager's "staff" line (planSummary).
 */
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import {
  computeModelCosts, estimatePlan, estimateText,
  type CostTable, type EstimateAgent, type LedgerRow, type PlanEstimate, type PlanSummary, type TurnEnd
} from '../shared/modelEstimate';
import { readAllCards } from './modelRecordStore';
import { seedTurns } from '../core/turnLog';

/** Both files are trimmed to 4 MB (shared/retention.ts); a bigger one is read from its tail. */
const TAIL_BYTES = 16 * 1024 * 1024;

/** The file's last TAIL_BYTES (all of a smaller file) as text, the cut first line dropped; '' when unreadable.
 *  Only the tail is read from disk. */
export async function tail(path: string, bytes = TAIL_BYTES): Promise<string> {
  let fh: FileHandle | null = null;
  try {
    fh = await open(path, 'r');
    const size = (await fh.stat()).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    let got = 0;
    while (got < buf.length) {
      const { bytesRead } = await fh.read(buf, got, buf.length - got, start + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    const text = buf.subarray(0, got).toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; } finally { await fh?.close().catch(() => undefined); }
}

export function parseLedger(text: string): LedgerRow[] {
  const out: LedgerRow[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { const r = JSON.parse(line) as LedgerRow; if (r && typeof r === 'object') out.push(r); } catch { /* a half written line */ }
  }
  return out;
}

/** The turn ends, and the time of the log's first line (where the turn log begins). */
export function parseTurnLog(text: string): { turns: TurnEnd[]; logFrom: number | null } {
  const turns: TurnEnd[] = [];
  let logFrom: number | null = null;
  for (const line of text.split('\n')) {
    if (!line) continue;
    const turn = line.includes('"hook-seen"') && (line.includes('"Stop"') || line.includes('"StopFailure"'));
    if (!turn && logFrom !== null) continue;
    try {
      const e = JSON.parse(line) as { ts?: unknown; kind?: unknown; event?: unknown; agentId?: unknown };
      if (logFrom === null && typeof e.ts === 'number') logFrom = e.ts;
      if (e.kind === 'hook-seen' && (e.event === 'Stop' || e.event === 'StopFailure')) turns.push({ agentId: e.agentId, ts: e.ts });
    } catch { /* a cut or broken line */ }
  }
  return { turns, logFrom };
}

/** Every model's dollars, turns and turns per finished card over the last 30 days. */
export async function readModelCosts(root: string, modelOf: (agentId: string) => string | undefined, skip: (agentId: string) => boolean, now = Date.now()): Promise<CostTable> {
  try {
    const [ledger, log] = await Promise.all([tail(join(root, 'cost-ledger.jsonl')), tail(join(root, 'log.jsonl'))]);
    const { turns, logFrom } = parseTurnLog(log);
    // The floor's work card reads the turn ends from memory between rebuilds (core/turnLog.ts). A log that
    // read as '' (missing, unreadable or empty) seeds nothing: the week in memory is kept.
    if (log) seedTurns(turns.filter((t): t is { agentId: string; ts: number } => typeof t.agentId === 'string' && typeof t.ts === 'number'), now);
    const cards = readAllCards(root);
    return computeModelCosts({ rows: parseLedger(ledger), turns, logFrom, cards, modelOf, skip, now });
  } catch (e) {
    console.error('[model cost]', e);
    return { from: now, now, models: new Map() };
  }
}

let table: CostTable | null = null;
let agents: EstimateAgent[] = [];
/** Set by main/modelGuide.ts at each rebuild: the table and the floor's agents with their models. */
export function setModelCosts(next: CostTable, floor: EstimateAgent[]): void { table = next; agents = floor; }

/** The last table (null before the first rebuild), for hive:workCards. */
export function costTableNow(): CostTable | null { return table; }

/** The "provider|model" an agent runs, from the last rebuild's floor; undefined when it was not on it. */
export function modelKeyOf(agentId: string): string | undefined { return agents.find((a) => a.id === agentId)?.key; }

/** What the broker's `GET /estimate?plan=...` answers (`md-estimate`): the lines, the total and the text.
 *  Before the first table (a minute after start) the text says "not ready yet". */
export function estimateAnswer(plan: string): PlanEstimate & { text: string } {
  const e = estimatePlan(table, plan, agents);
  return { ...e, text: estimateText(e) };
}

/** The Full Build header's estimate for the manager's "staff" line (ready false: no estimate yet). */
export function planSummary(staff: string): PlanSummary {
  return estimatePlan(table, staff, agents).total;
}

/** A build being discussed with a "staff" line gets `estimate`; any other is as it was. */
export function withPlanEstimate<T extends { phase: string; staff?: string }>(s: T): T | (T & { estimate: PlanSummary }) {
  return s.phase === 'discuss' && s.staff ? { ...s, estimate: planSummary(s.staff) } : s;
}
