/** IPC for integrations, provider keys, custom secrets and connection tests (split out of main/index.ts). */
import { officePaths } from '../../core/paths';
import { app, ipcMain } from 'electron';
import { join } from 'node:path';
import { draftForTest } from '../../core/integrationTest';
import { integrationActivity } from '../integrationActivity';
import * as integrations from '../integrations';
import { appKeyFilesIn } from '../sealedStore';
import { CUSTOM_SECRET_PREFIX, customSecretNames, customSecretRef, secretNameProblem } from '../../shared/customSecrets';
import { validateBaseUrl, buildAuthRequest, resolveUpstreamUrl, probePathFor, probeQueryFor, INTEGRATION_TEMPLATES } from '../../shared/integrations';
import { integrationHandlers } from '../integrationIpc';
import { keyCheckHandlers } from '../keyCheck';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type IntegrationsIpcDeps = Pick<MainContext, 'BACKEND_KEY_ENV' | 'brokerGrants' | 'hive' | 'providerKeyRef'>;

export function registerIntegrationsIpc(deps: IntegrationsIpcDeps): void {
  ipcMain.handle('integrations:list', (evt) => {
    return integrations.listRecordsRedacted();
  });
  ipcMain.handle('integrations:templates', () => INTEGRATION_TEMPLATES);
  const integrationIpc = integrationHandlers({
    upsertRecord: integrations.upsertRecord,
    setIntegrationSecret: integrations.setIntegrationSecret,
    removeRecord: integrations.removeRecord,
    onChanged: () => { deps.brokerGrants.onIntegrationsChanged(); }
  });
  ipcMain.handle('integrations:upsert', (_evt, record: unknown) => integrationIpc.upsert(record));
  ipcMain.handle('integrations:setSecret', (_evt, payload: unknown) => integrationIpc.setSecret(payload));
  // The form's Save: a record, and then its key when the person typed one.
  ipcMain.handle('integrations:save', (_evt, payload: unknown) => {
    const p = (payload ?? {}) as { record?: unknown; secret?: unknown };
    const up = integrationIpc.upsert(p.record);
    if (!up.ok) return { ok: false, error: up.error };
    if (typeof p.secret === 'string' && p.secret.length > 0) {
      // The address this window showed: the key is sealed for it and no other.
      const shown = (p.record as { baseUrl?: unknown } | null)?.baseUrl;
      const ss = integrationIpc.setSecret({ id: up.record.id, secret: p.secret, baseUrl: typeof shown === 'string' ? shown : up.record.baseUrl });
      if (!ss.ok) return { ok: false, error: ss.error };
    }
    return { ok: true };
  });
  ipcMain.handle('integrations:remove', (_evt, payload: unknown) => integrationIpc.remove(payload));
  void app.whenReady().then(() => {
    // The secrets an older version kept are sealed, held or dropped before anything reads one
    // (sealedStore.ts). Names and counts only are ever logged, never a value.
    try {
      const moved = integrations.moveOldSecrets({
        // Keys the app keeps for itself in the data folder, this build's or another
        // build's that shares the folder: a value that matches one is never moved.
        appKeyFiles: appKeyFilesIn(officePaths().userData()),
        isAgentKey: (ref) => (ref.startsWith('apikey:') && Object.hasOwn(deps.BACKEND_KEY_ENV, ref.slice('apikey:'.length)))
          || (ref.startsWith(CUSTOM_SECRET_PREFIX) && secretNameProblem(ref.slice(CUSTOM_SECRET_PREFIX.length)) === null)
      });
      if (moved.skipped) console.warn(`[secrets] the saved keys of an older version were not looked at (${moved.skipped}); they read as not set`);
      else if (moved.decisions.length) {
        const n = (f: (d: (typeof moved.decisions)[number]) => boolean): number => moved.decisions.filter(f).length;
        console.warn(`[secrets] saved keys of an older version: ${n((d) => d.action === 'seal')} ready, ${n((d) => d.action === 'drop')} must be set again`);
      }
      // What an earlier 0.5.8 start held or dropped, back in use. Counts only.
      if (moved.released?.length || moved.recovered?.length) console.warn(`[secrets] keys an earlier 0.5.8 start held or dropped, in use again: ${moved.released?.length ?? 0} released, ${moved.recovered?.length ?? 0} kept again`);
    } catch (e) { console.error('[secrets] the saved keys of an older version could not be moved:', e); }
  });
  // ─── IPC: per-CLI-provider BYOK keys (write-only) ────────────────────────────
  // API keys for the backend model-providers the non-Claude CLIs use are stored
  // WRITE-ONLY under `apikey:<backend>` in the same encrypted broker. The renderer
  // can SET a key and ASK whether one is set (boolean) — it can never read the
  // plaintext back. Keys are materialized MAIN-ONLY at spawn (spawnAgentCore). Base
  // URLs are non-secret and ride HarnessConfig.providerBaseUrls (normal config save).
  ipcMain.handle('providerKey:set', (_evt, payload: unknown) => {
    const p = (payload ?? {}) as { backend?: unknown; key?: unknown };
    if (typeof p.backend !== 'string' || !(p.backend in deps.BACKEND_KEY_ENV)) return { ok: false, error: 'unknown backend' };
    if (typeof p.key !== 'string' || !p.key) return { ok: false, error: 'key required' };
    return integrations.setSecret(deps.providerKeyRef(p.backend), { kind: 'env' }, p.key);
  });
  ipcMain.handle('providerKey:has', (_evt, backend: unknown) =>
    typeof backend === 'string' ? integrations.hasSecret(deps.providerKeyRef(backend)) : false);
  ipcMain.handle('providerKey:clear', (_evt, backend: unknown) => {
    if (typeof backend !== 'string' || !(backend in deps.BACKEND_KEY_ENV)) return { ok: false, error: 'unknown backend' };
    try { integrations.deleteSecret(deps.providerKeyRef(backend)); return { ok: true }; }
    catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  });
  ipcMain.handle('customSecret:list', (evt) => {
    return customSecretNames(integrations.listSecretRefs());
  });
  ipcMain.handle('customSecret:set', (_evt, payload: unknown) => {
    const p = (payload ?? {}) as { name?: unknown; value?: unknown };
    if (typeof p.name !== 'string') return { ok: false, error: 'name required' };
    const problem = secretNameProblem(p.name);
    if (problem) return { ok: false, error: `${p.name || 'name'}: ${problem === 'reserved' ? 'the harness sets this one itself' : 'use only capitals, digits and underscores'}` };
    if (typeof p.value !== 'string' || !p.value) return { ok: false, error: 'value required' };
    const saved = integrations.setSecret(customSecretRef(p.name), { kind: 'env' }, p.value);
    return saved;
  });
  // The key check (preview 15): keys that wait for the person's yes, and Done. Values never leave main.
  const PROVIDER_NAMES: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', openrouter: 'OpenRouter', groq: 'Groq' };
  const keyCheck = keyCheckHandlers({
    held: integrations.heldSecrets,
    lastMove: integrations.lastSecretMove,
    lost: integrations.lostSecrets,
    seenLost: integrations.seenLostSecrets,
    oldRefs: integrations.oldSecretRefs,
    skipSeen: integrations.seenSecretSkip,
    seeSkip: integrations.seeSecretSkip,
    records: integrations.listRecords,
    release: integrations.releaseHeldSecret,
    forget: integrations.forgetHeldSecret,
    switchOff: integrations.disableRecord,
    providerName: (ref) => (ref.startsWith('apikey:') && Object.hasOwn(deps.BACKEND_KEY_ENV, ref.slice('apikey:'.length)) ? PROVIDER_NAMES[ref.slice('apikey:'.length)] ?? ref.slice('apikey:'.length) : undefined),
    envName: (ref) => (ref.startsWith(CUSTOM_SECRET_PREFIX) && secretNameProblem(ref.slice(CUSTOM_SECRET_PREFIX.length)) === null ? ref.slice(CUSTOM_SECRET_PREFIX.length) : undefined),
    onChanged: () => deps.brokerGrants.onIntegrationsChanged()
  });
  ipcMain.handle('integrations:keyCheck', () => keyCheck.list());
  ipcMain.handle('integrations:keyCheckAnswer', (_evt, payload: unknown) => keyCheck.answer(payload));
  ipcMain.handle('customSecret:remove', (_evt, name: unknown) => {
    if (typeof name !== 'string' || secretNameProblem(name)) return { ok: false, error: 'unknown secret' };
    try { integrations.deleteSecret(customSecretRef(name)); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    return { ok: true };
  });
  // Probe an integration's reachability through the broker's own auth path (admin-only;
  // runs in main, so the secret is used but never returned — only the upstream status).
  ipcMain.handle('integrations:test', async (evt, payload: unknown) => {
    const p = (payload ?? {}) as { id?: unknown; path?: unknown };
    // Test before Connect, with the token typed on the form and nothing kept (core/integrationTest.ts).
    const typed = draftForTest(payload);
    if (typed && 'error' in typed) return { ok: false, error: typed.error };
    if (!typed && (typeof p.id !== 'string' || !p.id)) return { ok: false, error: 'id required' };
    const rec = typed ? typed.rec : integrations.getRecord(p.id as string);
    if (!rec) return { ok: false, error: 'unknown integration' };
    const probe = validateBaseUrl(rec.baseUrl);
    if (!probe.ok) return { ok: false, error: probe.error };
    // Confine the probe path through the SAME gate as the worker forward() path, so an
    // absolute URL / backslash-host / traversal in p.path can't override the origin and
    // exfiltrate the secret to an attacker host. Resolve (and reject) BEFORE the secret
    // is ever materialized, so a bad path never even decrypts it.
    // 0.5.5: with no path asked for, the record's (or its template's) read only
    // probe path, not the bare baseUrl that 404s whatever the key.
    const probePath = typeof p.path === 'string' && p.path ? p.path : probePathFor(INTEGRATION_TEMPLATES, rec);
    const target = resolveUpstreamUrl(rec.baseUrl, probePath);
    if (!target) return { ok: false, error: 'path escapes the integration baseUrl', code: 'bad_request' };
    let secret: string | undefined;
    if (typed) {
      secret = typed.secret;
    } else {
      secret = integrations.getSecret(rec.secretRef, { kind: 'http', url: rec.baseUrl });
    }
    // Both halves: a query-parameter API carries its credential in the URL, so a
    // probe that merged only the headers would report 401 on a working key.
    const { headers, query } = buildAuthRequest(rec, secret);
    for (const [k, v] of Object.entries(query)) target.searchParams.set(k, v);
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15_000);
      // 0.5.6: monday.com takes its GraphQL query in a POST body, so a GET
      // cannot confirm a good token; its template names a read only query.
      const gql = typeof p.path === 'string' && p.path ? '' : probeQueryFor(INTEGRATION_TEMPLATES, rec);
      const r = gql
        ? await fetch(target, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ query: gql }), redirect: 'manual', signal: ac.signal })
        : await fetch(target, { method: 'GET', headers, redirect: 'manual', signal: ac.signal });
      clearTimeout(timer);
      if (!typed) logConnTest(rec.id, r.ok, r.status);
      return { ok: r.ok, status: r.status };
    } catch (e) {
      if (!typed) logConnTest(rec.id, false);
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  /** One `conn-test` line for the connection's Activity tab (0.5.6): passed or
   *  not, and the status. Never the URL, its query or the error text. */
  function logConnTest(id: string, ok: boolean, status?: number): void {
    try { deps.hive.appendLog({ kind: 'conn-test', id, ok, ...(status !== undefined ? { status } : {}) }); } catch { /* hive not bootstrapped yet */ }
  }
  // The Integrations screen's Activity tab (0.5.6): the last events of one
  // integration, newest first, from the tail of the hive log
  // (./integrationActivity.ts). A key of any other shape is an empty list.
  ipcMain.handle('integrations:activity', (evt, key: unknown) => {
    // In a window on an office: that office's own log.
    const root = deps.hive.root();
    let reg: ReturnType<typeof deps.hive.registry> = { godId: null, agents: {} };
    try { reg = deps.hive.registry(); } catch { /* names fall back to ids */ }
    const nameOf = (id: string): string | undefined => reg.agents[id]?.name ?? (id === 'god' && reg.godId ? reg.agents[reg.godId]?.name : undefined);
    return integrationActivity(root ? join(root, 'log.jsonl') : null, key, { nameOf });
  });
}
