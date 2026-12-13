import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { IntegrationActivityItem, IntegrationActivityKey } from '../../shared/integrationActivity';
import type { IntegrationRecord, IntegrationTemplate } from '../../shared/integrations';
import type { IntegrationRecordView } from '../index';

/** Integrations, custom secrets, provider keys, and Realtime Michael (voice). Part of `window.cth` (see ../index.ts). */
export const integrationsApi = {
  // ─── Integrations registry (Phase 2 — labeled REST endpoints via the secret broker) ──
  // Bridges the §6 IPC surface for the Settings UI. WRITE-ONLY secret contract end to
  // end: `integrationsList` returns records with secretRef redacted to `hasSecret`;
  // `integrationsSetSecret` takes a secret ONE WAY (never echoed); NO method ever
  // returns a secret value to the renderer. Method names match registryClient's
  // feature-detection (camelCase ↔ colon-channel), so its real path activates as-is.
  // Custom secrets (Keys & Secrets): names out, values in, never a value out.
  customSecretList: (): Promise<string[]> => ipcRenderer.invoke('customSecret:list'),
  customSecretSet: (req: { name: string; value: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('customSecret:set', req),
  customSecretRemove: (name: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('customSecret:remove', name),
  integrationsList: (): Promise<IntegrationRecordView[]> =>
    ipcRenderer.invoke('integrations:list'),
  integrationsTemplates: (): Promise<IntegrationTemplate[]> =>
    ipcRenderer.invoke('integrations:templates'),
  integrationsUpsert: (record: IntegrationRecord): Promise<{ ok: true; record: IntegrationRecord } | { ok: false; error: string }> =>
    ipcRenderer.invoke('integrations:upsert', record),
  /** Keys that wait for the person's yes (masked, never a value), and Done. */
  integrationsKeyCheck: (): Promise<{
    integrations: Array<{ ref: string; shown: string; name: string; url: string }>;
    keys: Array<{ ref: string; shown: string; name: string; provider: boolean; head: string; tail: string; length: number }>;
    lost: Array<{ ref: string; name: string; kind: 'integration' | 'key' }>;
    unchecked: boolean;
    uncheckedNames: Array<{ name: string; kind: 'integration' | 'key' }>;
    notInUse: boolean;
  }> => ipcRenderer.invoke('integrations:keyCheck'),
  integrationsKeyCheckAnswer: (req: { answers: Array<{ ref: string; shown: string; keep: boolean }>; lost?: string[]; unchecked?: boolean }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('integrations:keyCheckAnswer', req),
  integrationsSetSecret: (req: { id: string; secret: string; baseUrl: string }): Promise<{ ok: boolean; error?: string; held?: boolean }> =>
    ipcRenderer.invoke('integrations:setSecret', req),
  /** The form's Save: the record, and its key when one was typed. One call, so both are saved or neither. */
  integrationsSave: (req: { record: IntegrationRecord; secret?: string }): Promise<{ ok: boolean; error?: string; code?: string }> =>
    ipcRenderer.invoke('integrations:save', req),
  integrationsRemove: (req: { id: string }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('integrations:remove', req),
  integrationsTest: (req: { id: string; path?: string } | { draft: unknown; secret: string }): Promise<{ ok: boolean; status?: number; error?: string }> =>
    ipcRenderer.invoke('integrations:test', req),
  /** 0.5.6: the Integrations screen's Activity tab (shared/integrationActivity.ts). */
  integrationsActivity: (key: IntegrationActivityKey): Promise<IntegrationActivityItem[]> =>
    ipcRenderer.invoke('integrations:activity', key),
  // Per-CLI-provider BYOK keys — WRITE-ONLY. `providerKeySet` stores a backend key one
  // way (never echoed); `providerKeyHas` returns only a boolean; no method ever returns
  // the plaintext. Keys are materialized MAIN-ONLY at spawn.
  providerKeySet: (req: { backend: string; key: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('providerKey:set', req),
  providerKeyHas: (backend: string): Promise<boolean> =>
    ipcRenderer.invoke('providerKey:has', backend),
  providerKeyClear: (backend: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('providerKey:clear', backend),
  // Realtime Michael (voice orchestrator) — MAIN mints a short-lived EPHEMERAL token
  // from the BYOK OpenAI key; the real key NEVER crosses IPC. `realtimeHasOpenAiKey`
  // is a presence boolean only (gates the voice toggle, like providerKeyHas).
  realtimeHasOpenAiKey: (): Promise<boolean> =>
    ipcRenderer.invoke('realtime:hasKey'),
  realtimeMintToken: (
    req?: { model?: string }
  ): Promise<
    | { ok: true; token: string; expiresAt: number | null; sessionConfig: { model: string } }
    | { ok: false; error: string; code?: string }
  > => ipcRenderer.invoke('realtime:mintToken', req ?? {}),
  // rt-5 voice ACTIONS — the renderer holds NO policy; main (realtimeActions.ts) owns
  // the tiering, two-step verbal confirm, hard allowlist, and michael-voice
  // attribution. These just forward {verb,...args} and speak back `spoken`.
  realtimeAction: (
    payload: { verb: string } & Record<string, unknown>
  ): Promise<{ ok: boolean; spoken: string; needsConfirm?: boolean }> =>
    ipcRenderer.invoke('realtime:action', payload),
  realtimeActionConfirm: (
    req: { phrase: string }
  ): Promise<{ ok: boolean; spoken: string; needsConfirm?: boolean }> =>
    ipcRenderer.invoke('realtime:action:confirm', req),
  realtimeActionCancel: (): Promise<{ ok: boolean; spoken: string; needsConfirm?: boolean }> =>
    ipcRenderer.invoke('realtime:action:cancel'),
  // rt-12 completion seam — a voice-dispatched task finished. `summary` is the
  // human-speakable line Michael relays; the rest is context for a toast/log.
  onRealtimeCompletion: (
    cb: (evt: { correlationId: string; kind: string; targetAgentId: string; taskId?: string; summary: string; completedAt: number; objective?: string }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on('realtime:completion', listener);
    return () => ipcRenderer.removeListener('realtime:completion', listener);
  },
  /** Tell main whether a live voice session is open (drives queue-vs-push for completions). */
  realtimeSetSessionLive: (live: boolean): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('realtime:setSessionLive', live),
  /** Drain completions that arrived while no session was open (warm-start catch-up). */
  realtimeDrainCompletions: (): Promise<
    { correlationId: string; kind: string; targetAgentId: string; taskId?: string; summary: string; completedAt: number; objective?: string }[]
  > => ipcRenderer.invoke('realtime:drainCompletions'),
  /** Block until a tracked task completes (or times out) — backs the wait_for tool. */
  realtimeWaitFor: (
    taskId: string,
    timeoutMs?: number
  ): Promise<{ summary: string; targetAgentId: string; taskId?: string } | { timedOut: true; taskId: string }> =>
    ipcRenderer.invoke('realtime:waitFor', taskId, timeoutMs),
  /** v0.3.4: coalesced floor deltas pushed while a voice session is live — the
   *  renderer injects them into the conversation as silent items. */
  onRealtimeFloorDelta: (cb: (evt: { text: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { text: string }) => cb(payload);
    ipcRenderer.on('realtime:floorDelta', listener);
    return () => ipcRenderer.removeListener('realtime:floorDelta', listener);
  },
  /** v0.3.4: main-staged queue insertions (voice clear_context) — the renderer
   *  enqueues so delivery rides every existing safety gate. */
  onRealtimeEnqueue: (cb: (evt: { agentId: string; text: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; text: string }) => cb(payload);
    ipcRenderer.on('realtime:enqueue', listener);
    return () => ipcRenderer.removeListener('realtime:enqueue', listener);
  },
};
