/**
 * MODEL PROFILES from models.dev (shared/modelProfile.ts says what is kept).
 *
 * The public list at https://models.dev/api.json is fetched at most once a day
 * and kept in the app's data folder, so a profile shows with no network too.
 * The request carries nothing of the person's: a plain GET of a public file.
 * What it returns is data only, parsed field by field; never run or shown raw.
 */
import { app } from 'electron';
import { readFile, writeFile, stat, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentProvider } from '../shared/agentProvider';
import { findProfile, type ModelProfile } from '../shared/modelProfile';

const URL = 'https://models.dev/api.json';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;
/** The file is about 5 MB; anything far larger is not it. */
const MAX_BYTES = 64 * 1024 * 1024;

let data: unknown = null;
let loading: Promise<void> | null = null;

function cachePath(): string {
  return join(app.getPath('userData'), 'models-dev.json');
}

async function fetchFresh(): Promise<unknown | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(URL, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > MAX_BYTES) return null;
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    await mkdir(dirname(cachePath()), { recursive: true }).catch(() => undefined);
    await writeFile(cachePath(), text, 'utf8').catch(() => undefined);
    return parsed;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Load the kept copy, and fetch a new one when it is missing or older than a day. */
function ensureLoaded(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    const st = await stat(cachePath()).catch(() => null);
    if (st && data === null) {
      try { data = JSON.parse(await readFile(cachePath(), 'utf8')); } catch { data = null; }
    }
    if (!st || Date.now() - st.mtimeMs > MAX_AGE_MS || data === null) {
      const fresh = await fetchFresh();
      if (fresh) data = fresh;
    }
  })().finally(() => {
    // A failed fetch may be tried again on the next ask; a good copy is kept for the day.
    setTimeout(() => { loading = null; }, data ? MAX_AGE_MS : 60_000);
  });
  return loading;
}

/** The profile of an agent's model, or null when models.dev does not list it (or could not be read). */
export async function modelProfile(provider: AgentProvider | undefined, model: string | undefined): Promise<ModelProfile | null> {
  await ensureLoaded();
  return findProfile(data, provider, model);
}
