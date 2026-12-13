/**
 * Reads what shared/modelRecord.ts counts, from the hive on disk: the cards (tasks.json and tasks-archive.json), every agent's mail
 * (inbox, outbox and their filed copies) and log.jsonl, the last 30 days only. And the owner's
 * strong / weak overrides, <hive>/model-notes.json (shared/modelTraits.ts). Read only. Never throws.
 *
 * Filed mail never changes, so a parsed message is kept by path and mtime, and a rebuild every ten
 * minutes (main/modelGuide.ts) reads only new files.
 */
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeModelRecords, RECORD_WINDOW_MS,
  type ModelRecord, type RecordCard, type RecordLogEvent, type RecordMessage
} from '../shared/modelRecord';
import { sanitizeModelNotes, type ModelNotesOverrides } from '../shared/modelTraits';

/** Only the tail of a big log is read. */
const LOG_TAIL_BYTES = 16 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_CACHED = 50_000;

/** provider|model → its roster record line ("record: 12 done, …; by kind: <top 2>"), set by main/modelGuide.ts at each
 *  rebuild, read by the roster row (hive/agentPrompt.ts rosterContext). */
let recordLines = new Map<string, string>();
export function setModelRecordLines(lines: Map<string, string>): void { recordLines = lines; }
export function modelRecordOf(provider: string | undefined, model: string | null | undefined): string | undefined {
  return model ? recordLines.get(`${provider ?? 'claude'}|${model}`) : undefined;
}

const msgCache = new Map<string, { mtime: number; m: RecordMessage | null }>();

function readMessage(path: string, mtime: number): RecordMessage | null {
  const hit = msgCache.get(path);
  if (hit && hit.mtime === mtime) return hit.m;
  let m: RecordMessage | null = null;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : undefined);
    m = { from: str('from'), to: str('to'), act: str('act'), subject: str('subject'), body: str('body')?.slice(0, 8000), work: str('work'), created_at: str('created_at') };
  } catch { m = null; }
  if (msgCache.size >= MAX_CACHED) msgCache.clear();
  msgCache.set(path, { mtime, m });
  return m;
}

/** Every message of every agent's mail folders changed since `since`. */
export function readRecentMail(root: string, since: number): RecordMessage[] {
  const out: RecordMessage[] = [];
  let agents: string[] = [];
  try { agents = readdirSync(join(root, 'agents')).filter((n) => !n.startsWith('.')); } catch { return out; }
  for (const id of agents) {
    const base = join(root, 'agents', id);
    for (const dir of [join(base, 'inbox'), join(base, 'inbox', '.done'), join(base, 'outbox'), join(base, 'outbox', '.sent')]) {
      let names: string[] = [];
      try { names = readdirSync(dir); } catch { continue; }
      for (const n of names) {
        if (!n.endsWith('.json')) continue;
        const p = join(dir, n);
        try {
          const st = statSync(p);
          if (!st.isFile() || st.mtimeMs < since || st.size > MAX_MESSAGE_BYTES) continue;
          const m = readMessage(p, st.mtimeMs);
          if (m) out.push(m);
        } catch { /* gone or unreadable */ }
      }
    }
  }
  return out;
}

function readCardFile(path: string): RecordCard[] {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { tasks?: unknown };
    return Array.isArray(raw?.tasks) ? (raw.tasks.filter((c) => c && typeof c === 'object' && typeof (c as RecordCard).id === 'string') as RecordCard[]) : [];
  } catch { return []; }
}

/** The live cards, tasks.json. */
export function readCards(root: string): RecordCard[] {
  return readCardFile(join(root, 'tasks.json'));
}

/** The cards, live and archived: done cards leave tasks.json for tasks-archive.json after two days, and
 *  both the record and the cost table count them. A card in both files (mid-move) counts once, live. */
export function readAllCards(root: string): RecordCard[] {
  const live = readCards(root);
  const ids = new Set(live.map((c) => c.id));
  return [...live, ...readCardFile(join(root, 'tasks-archive.json')).filter((c) => !ids.has(c.id))];
}

export function readLogEvents(root: string, since: number): RecordLogEvent[] {
  const path = join(root, 'log.jsonl');
  let text = '';
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
  } catch { return []; }
  const out: RecordLogEvent[] = [];
  for (const line of text.split('\n')) {
    // Only the kinds counted, so a big log is not parsed line by line.
    if (!line.includes('"limit-hit"') && !line.includes('"codex-screen-stuck"') && !line.includes('"agent-exit"')) continue;
    try {
      const e = JSON.parse(line) as RecordLogEvent;
      if (typeof e.ts === 'number' && e.ts >= since) out.push(e);
    } catch { /* a cut first line or a broken one */ }
  }
  return out;
}

/** Every model's record over the last 30 days, also per kind of card (`roleOf`: an agent's role, the
 *  last hint at a card's kind). */
export function readModelRecords(root: string, modelOf: (agentId: string) => string | undefined, now = Date.now(), roleOf?: (agentId: string) => string | undefined): Map<string, ModelRecord> {
  const since = now - RECORD_WINDOW_MS;
  try {
    return computeModelRecords({ cards: readAllCards(root), messages: readRecentMail(root, since), events: readLogEvents(root, since), modelOf, roleOf, now });
  } catch (e) {
    console.error('[model record]', e);
    return new Map();
  }
}

/** The owner's strong / weak overrides, `<hive>/model-notes.json`; {} when absent or broken. */
export function readModelNotes(root: string): ModelNotesOverrides {
  try { return sanitizeModelNotes(JSON.parse(readFileSync(join(root, 'model-notes.json'), 'utf8'))); } catch { return {}; }
}
