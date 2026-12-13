/**
 * Mailbox and memory reads: voice messages, message scans, memory index rows.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecrets } from '../../shared/redactSecrets';
import { mailOptions } from '../../shared/mailChoices';
import type { MemoryIndexRow } from '../memoryIndex';
import type { HiveMessage, VoiceMessage } from './types';
import { type VoiceMessagesOptions, isoTimeOrNull } from './helpers';
import type { HiveManager } from '../hive';

/** Whether an agent has recorded NON-TRIVIAL memory — i.e. has appended real
 *  notes beyond the boilerplate header ensureAgent seeds. Lets the voice
 *  read-layer answer "what has the team remembered" and enumerate who has
 *  anything worth reading (every registered agent technically has a memory.md,
 *  but most of the floor's history lives in a handful of them). Cheap: reads a
 *  small markdown file; never throws. Works for ANY id, active OR archived. */
export function hasMemory(this: HiveManager, id: string): boolean {
  const p = join(this.agentDir(id), 'memory.md');
  if (!existsSync(p)) return false;
  try {
    // A fresh seed is ~90 chars (one header line + the prompt). Anything
    // meaningfully longer means the agent appended durable facts.
    return readFileSync(p, 'utf8').trim().length > 200;
  } catch { return false; }
}

/** One row per registered agent, active and archived alike, for the memory
 *  index a temp reads at spawn (0.4.11, memoryIndex.ts). `empty` is the
 *  existing hasMemory() judgement; size and time come from a stat so a file
 *  that was never written still gets a row with its would be path. Never
 *  throws: a stat failure reads as never written. */
export function memoryIndexRows(this: HiveManager): MemoryIndexRow[] {
  const root = this.root();
  if (!root) return [];
  const reg = this.registry();
  const rows: MemoryIndexRow[] = [];
  for (const [id, agent] of Object.entries(reg.agents ?? {})) {
    const path = join(this.agentDir(id), 'memory.md');
    let bytes = 0;
    let updatedAt: string | undefined;
    try {
      const st = statSync(path);
      bytes = st.size;
      updatedAt = st.mtime.toISOString();
    } catch { /* never written */ }
    rows.push({
      id,
      name: agent?.name || id,
      role: agent?.role,
      cwd: agent?.cwd,
      path,
      bytes,
      updatedAt,
      empty: !this.hasMemory(id),
      archived: !!agent?.archived
    });
  }
  return rows;
}

export function* voiceMessagesSteps(this: HiveManager, opts: VoiceMessagesOptions): Generator<void, VoiceMessage[]> {
  const root = this.root();
  if (!root) return [];
  const agentsDir = join(root, 'agents');
  if (!existsSync(agentsDir)) return [];

  const wantId = typeof opts.id === 'string' ? opts.id.trim() : '';
  const onlyAgent = typeof opts.agentId === 'string' ? opts.agentId.trim() : '';
  const includeArchived = opts.includeArchived !== false; // default true

  let owners: string[];
  try {
    owners = onlyAgent
      ? [onlyAgent]
      : readdirSync(agentsDir).filter((id) => !id.startsWith('.') && existsSync(this.agentDir(id)));
  } catch {
    return [];
  }

  const seen = new Set<string>();
  const out: VoiceMessage[] = [];
  for (const owner of owners) {
    const base = this.agentDir(owner);
    const folders: Array<{ dir: string; direction: 'inbox' | 'outbox'; archived: boolean }> = [
      { dir: join(base, 'inbox'), direction: 'inbox', archived: false },
      { dir: join(base, 'outbox'), direction: 'outbox', archived: false }
    ];
    if (includeArchived) {
      folders.push({ dir: join(base, 'inbox', '.done'), direction: 'inbox', archived: true });
      folders.push({ dir: join(base, 'outbox', '.sent'), direction: 'outbox', archived: true });
    }
    for (const f of folders) {
      for (const m of yield* this.listMessagesSteps(f.dir)) {
        if (!m || typeof m.id !== 'string' || seen.has(m.id)) continue;
        seen.add(m.id);
        if (wantId && m.id !== wantId) continue;
        // Raw here, redacted below once the list is cut: redacting all
        // 5,790 floor messages to return 200 was most of this call's cost.
        out.push({
          id: m.id,
          conversation: m.conversation,
          from: m.from,
          to: m.to,
          act: m.act,
          subject: m.subject,
          body: m.body,
          requires_reply: !!m.requires_reply,
          direction: f.direction,
          owner,
          archived: f.archived,
          created_at: m.created_at,
          // Quick choices (phase 4): an outbox/.sent copy is the raw file, so cleaned here too.
          ...(mailOptions(m.options) ? { options: mailOptions(m.options) } : {})
        });
      }
    }
  }

  // Newest first by ISO created_at (lexicographic == chronological for ISO-8601).
  out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const lim = wantId ? 1 : typeof opts.limit === 'number' && isFinite(opts.limit)
    ? Math.max(1, Math.min(200, Math.round(opts.limit)))
    : 12;
  const cut = out.slice(0, lim);
  // The screens' read of the whole floor (the voice layer asks for far fewer): on a busy floor the newest 200 of all
  // mail is minutes old, and the person's own messages scrolled out of their thread. Theirs stay, as many again.
  if (!onlyAgent && !wantId && lim >= 200) cut.push(...out.slice(lim).filter((m) => m.from === 'human' || m.to === 'human').slice(0, lim));
  // SECURITY: every row that leaves this function is redacted, main-side.
  return cut.map((m) => ({
    ...m,
    subject: redactSecrets(m.subject),
    body: redactSecrets(m.body),
    ...(m.options ? { options: m.options.map((o) => ({ label: redactSecrets(o.label), ...(o.detail ? { detail: redactSecrets(o.detail) } : {}) })) } : {})
  }));
}

/** listMessages() as steps: one step per file, so a background scan can
 *  give the app a turn in the middle of a folder of 500. */
export function* listMessagesSteps(this: HiveManager, dir: string): Generator<void, HiveMessage[]> {
  if (!existsSync(dir)) { this.messageCache.delete(dir); return []; }
  let files: string[];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
  const prev = this.messageCache.get(dir);
  // Rebuilt from the current listing, so a moved or deleted file drops out.
  const next = new Map<string, { size: number; mtimeMs: number; msg: HiveMessage | null }>();
  const out: HiveMessage[] = [];
  for (const f of files) {
    const full = join(dir, f);
    let st: { size: number; mtimeMs: number };
    try { st = statSync(full); } catch { continue; }
    let hit = prev?.get(f);
    if (!hit || hit.size !== st.size || hit.mtimeMs !== st.mtimeMs) {
      let msg: HiveMessage | null = null;
      try { msg = JSON.parse(readFileSync(full, 'utf8')) as HiveMessage; } catch { /* torn or not JSON: skipped, retried when it changes */ }
      // A raw draft (a quarantined bad-* file, or one whose archive rewrite
      // failed) keeps whatever time its agent wrote, or none: the file's own
      // time stands in, so no reader gets a created_at that is not a date.
      if (msg && typeof msg === 'object' && !isoTimeOrNull(msg.created_at)) msg = { ...msg, created_at: new Date(st.mtimeMs).toISOString() };
      hit = { size: st.size, mtimeMs: st.mtimeMs, msg };
    }
    next.set(f, hit);
    // A shallow copy, so a caller that edits a message cannot edit the cache.
    if (hit.msg !== null) out.push({ ...hit.msg });
    yield;
  }
  this.messageCache.set(dir, next);
  return out;
}
