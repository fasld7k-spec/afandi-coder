/**
 * JSON and log storage helpers: cost ledger, atomic writes, authority shape, stale git locks.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { existsSync, writeFileSync, renameSync, statSync, rmSync, appendFileSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { noteFailure } from '../../core/failureLog';
import type { AgentUsageSample } from '../usage';
import { shortRand } from './helpers';
import type { HiveManager } from '../hive';

/**
 * Append one cost sample to the durable, append-only ledger at
 * `<root>/cost-ledger.jsonl` (Lane A #6.6d). This is the SOLE durable cost
 * store; its row is exactly the shape Kevin (#4) reserves for the cost_ledger
 * SQLite table, so migration is a mechanical INSERT…SELECT.
 *
 * 🔒 PII: persist ONLY the allowlisted AgentUsageSample — NEVER a raw OTel
 * record (those carry user.email / account / org / hashed-user-id). The sample
 * is PII-free by construction upstream (the provider's normalize step), so we
 * add no redaction here; we just must not widen what we write. The file lives
 * at the hive ROOT, so `mempalace mine` (which only scans per-agent dirs) never
 * ingests it — no palace noise, no MINE_IGNORE entry needed.
 *
 * Like appendLog: append to disk now (durable immediately), let it ride the
 * next natural commit. Best-effort — never throws into the beat.
 */
export function appendCostLedger(this: HiveManager, sample: AgentUsageSample): void {
  const root = this.root();
  if (!root) return;
  // Fully snake_case so the row maps 1:1 onto Kevin's (#4) cost_ledger SQLite
  // columns (agent_id, session_id, ts, input, output, cache_read,
  // cache_creation, model, usd) — migration is a straight INSERT…SELECT.
  const row = {
    agent_id: sample.agentId,
    session_id: sample.sessionId,
    ts: sample.ts,
    input: sample.input,
    output: sample.output,
    cache_read: sample.cacheRead,
    cache_creation: sample.cacheCreation,
    model: sample.model,
    usd: sample.usd
  };
  try { appendFileSync(join(root, 'cost-ledger.jsonl'), JSON.stringify(row) + '\n', 'utf8'); } catch (e) { noteFailure('storage.appendCostLedger', e); /* noop */ }
}

/** The shape `p` must keep when it is the agent list or the board, else null. */
export function authorityShape(this: HiveManager, p: string): 'registry' | 'tasks' | null {
  const root = this.root();
  if (!root) return null;
  if (p === join(root, 'registry.json')) return 'registry';
  if (p === join(root, 'tasks.json')) return 'tasks';
  return null;
}

export function atomicWriteJson(this: HiveManager, p: string, data: unknown): void {
  // The agent list and the board are never written over while damaged: what
  // was read from them is empty, so a write would erase them. Skipped, not
  // thrown, so a spawn or a timer carries on; the banner names the file.
  const shape = this.authorityShape(p);
  if (shape && this.damage.damaged(p, shape)) {
    console.error(`[hive] ${basename(p)} is damaged: this write was not made`);
    return;
  }
  const tmp = `${p}.tmp-${shortRand()}`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    // Windows refuses a rename for a moment while another process (a reader,
    // the virus scanner) has the target open: EPERM / EBUSY / EACCES. Wait and
    // try again a few times instead of failing the whole step (9 Dec 2026).
    // Log review, 9 Dec 2026: 5 tries (600 ms in all) were not enough at start-up, when every agent
    // spawns at once and the agents' own shells read registry.json: two spawns failed. Now 10 tries
    // (about 2.2 s), then the content is written over the file in place, which Windows allows while a
    // reader holds it open for reading. Not atomic, but a reader then sees the old or the new file
    // (one write call), and the step goes on instead of failing.
    for (let attempt = 0; ; attempt++) {
      try { renameSync(tmp, p); break; } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw e;
        if (attempt >= 9) {
          writeFileSync(p, readFileSync(tmp, 'utf8'), 'utf8');
          try { rmSync(tmp, { force: true }); } catch { /* disposable */ }
          console.warn(`[hive] ${basename(p)}: rename refused (${code}) 10 times; written in place`);
          break;
        }
        const until = Date.now() + 40 * (attempt + 1);
        while (Date.now() < until) { /* a short synchronous wait: this write is synchronous */ }
      }
    }
    if (shape) this.damage.wrote(p);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* the temp file is disposable */ }
    throw e;
  }
}

export function clearStaleLock(this: HiveManager, root: string): void {
  // Never the lock of a git step the queue is running right now: a long
  // `add -A` on a big hive can hold index.lock past the threshold.
  if (this.commits.isGitRunning()) return;
  const STALE_THRESHOLD_MS = 10_000;
  try {
    for (const lock of ['index.lock', 'HEAD.lock']) {
      const path = join(root, '.git', lock);
      if (existsSync(path) && Date.now() - statSync(path).mtimeMs > STALE_THRESHOLD_MS) rmSync(path);
    }
  } catch (e) { noteFailure('storage.clearStaleLock', e); /* noop */ }
}
