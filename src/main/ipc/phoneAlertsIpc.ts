/**
 * IPC for the owner's phone alerts (shared/phoneAlerts.ts, main/phoneAlerts.ts), and the one sender
 * the rest of main calls: `alertOwner(kind, facts)`.
 *
 * The window writes the ntfy topic and the Telegram token here and never reads them back: `get`
 * says only whether each is kept. They are sealed for the one address they are sent to
 * (integrations.ts setSecret, `http` use), so they can never go anywhere else.
 */
import { ipcMain } from 'electron';
import { readConfig, writeConfig } from '../config';
import { deleteSecret, getSecret, setSecret } from '../integrations';
import { PhoneAlerts } from '../phoneAlerts';
import {
  ALERT_KINDS, NTFY_TOPIC_REF, TELEGRAM_API, TELEGRAM_TOKEN_REF, cleanAlertsConfig, cleanNtfyServer, kindsOf, ntfyTopicOk,
  telegramChatOk, telegramTokenOk,
  type AlertFacts, type AlertKind, type PhoneAlertsConfig, type PhoneAlertsView
} from '../../shared/phoneAlerts';
import type { MainContext } from '../index';

type PhoneAlertsIpcDeps = Pick<MainContext, 'hive'>;

let sender: PhoneAlerts | null = null;

/** Tell the owner's phone. Best effort, never throws, does nothing until the owner set it up. */
export function alertOwner(kind: AlertKind, facts: AlertFacts = {}): void {
  if (!sender) return;
  void sender.alert(kind, facts).catch(() => undefined);
}

function view(): PhoneAlertsView {
  const cfg = cleanAlertsConfig(readConfig().phoneAlerts);
  let hasNtfyTopic = false;
  let hasTelegramToken = false;
  try { hasNtfyTopic = !!cfg.ntfyServer && ntfyTopicOk(getSecret(NTFY_TOPIC_REF, { kind: 'http', url: cfg.ntfyServer })); } catch { /* no */ }
  try { hasTelegramToken = telegramTokenOk(getSecret(TELEGRAM_TOKEN_REF, { kind: 'http', url: TELEGRAM_API })); } catch { /* no */ }
  return {
    enabled: cfg.enabled === true,
    ntfyServer: cfg.ntfyServer ?? '',
    hasNtfyTopic,
    telegramChatId: cfg.telegramChatId ?? '',
    hasTelegramToken,
    kinds: kindsOf(cfg),
  };
}

/** What the window may send. A secret given as '' is removed; left out, it is kept. */
interface SavePatch {
  enabled?: unknown;
  ntfyServer?: unknown;
  ntfyTopic?: unknown;
  telegramChatId?: unknown;
  telegramToken?: unknown;
  kinds?: unknown;
}

function save(raw: unknown): { ok: true; view: PhoneAlertsView } | { ok: false; error: string } {
  const p = (raw && typeof raw === 'object' ? raw : {}) as SavePatch;
  const old = cleanAlertsConfig(readConfig().phoneAlerts);
  const next: PhoneAlertsConfig = { ...old };
  if (typeof p.enabled === 'boolean') next.enabled = p.enabled;

  if (p.ntfyServer !== undefined) {
    if (p.ntfyServer === '') delete next.ntfyServer;
    else {
      const server = cleanNtfyServer(p.ntfyServer);
      if (!server) return { ok: false, error: 'server' };
      next.ntfyServer = server;
    }
  }
  if (p.telegramChatId !== undefined) {
    if (p.telegramChatId === '') delete next.telegramChatId;
    else if (!telegramChatOk(typeof p.telegramChatId === 'string' ? p.telegramChatId.trim() : p.telegramChatId)) return { ok: false, error: 'chat' };
    else next.telegramChatId = (p.telegramChatId as string).trim();
  }
  if (p.kinds && typeof p.kinds === 'object') {
    const k = p.kinds as Record<string, unknown>;
    const kinds: Partial<Record<AlertKind, boolean>> = { ...(next.kinds ?? {}) };
    for (const kind of ALERT_KINDS) if (typeof k[kind] === 'boolean') { if (k[kind]) delete kinds[kind]; else kinds[kind] = false; }
    if (Object.keys(kinds).length) next.kinds = kinds; else delete next.kinds;
  }

  // The topic, sealed for the server it is sent to. A new server with no new topic carries the kept one over.
  const topicIn = typeof p.ntfyTopic === 'string' ? p.ntfyTopic.trim() : undefined;
  if (topicIn !== undefined && topicIn !== '' && !ntfyTopicOk(topicIn)) return { ok: false, error: 'topic' };
  const tokenIn = typeof p.telegramToken === 'string' ? p.telegramToken.trim() : undefined;
  if (tokenIn !== undefined && tokenIn !== '' && !telegramTokenOk(tokenIn)) return { ok: false, error: 'token' };

  if (topicIn === '' || p.ntfyServer === '') deleteSecret(NTFY_TOPIC_REF);
  else if (topicIn) {
    if (!next.ntfyServer) return { ok: false, error: 'server' };
    const r = setSecret(NTFY_TOPIC_REF, { kind: 'http', url: next.ntfyServer }, topicIn);
    if (!r.ok) return { ok: false, error: 'store' };
  } else if (old.ntfyServer && next.ntfyServer && old.ntfyServer !== next.ntfyServer) {
    const kept = getSecret(NTFY_TOPIC_REF, { kind: 'http', url: old.ntfyServer });
    if (ntfyTopicOk(kept)) {
      const r = setSecret(NTFY_TOPIC_REF, { kind: 'http', url: next.ntfyServer }, kept);
      if (!r.ok) return { ok: false, error: 'store' };
    }
  }
  if (tokenIn === '') deleteSecret(TELEGRAM_TOKEN_REF);
  else if (tokenIn) {
    const r = setSecret(TELEGRAM_TOKEN_REF, { kind: 'http', url: TELEGRAM_API }, tokenIn);
    if (!r.ok) return { ok: false, error: 'store' };
  }

  writeConfig({ phoneAlerts: next });
  return { ok: true, view: view() };
}

export function registerPhoneAlertsIpc(deps: PhoneAlertsIpcDeps): void {
  sender = new PhoneAlerts({
    config: () => readConfig().phoneAlerts,
    secret: (ref, url) => getSecret(ref, { kind: 'http', url }),
    fetch: (url, init) => fetch(url, init),
    log: (event) => { try { deps.hive.appendLog(event); } catch { /* hive not up yet */ } },
  });
  ipcMain.handle('phoneAlerts:get', () => view());
  ipcMain.handle('phoneAlerts:save', (_evt, patch: unknown) => {
    const r = save(patch);
    // Names only: which fields changed, never a value.
    if (r.ok) { try { deps.hive.appendLog({ kind: 'phone-alerts-set', enabled: r.view.enabled, ntfy: r.view.hasNtfyTopic, telegram: r.view.hasTelegramToken }); } catch { /* best-effort */ } }
    return r;
  });
  ipcMain.handle('phoneAlerts:test', async () => {
    if (!sender) return { ok: false, sent: [], errors: [], skipped: 'no-channel' };
    return sender.test();
  });
}
