/**
 * Sending the owner's phone alerts (shared/phoneAlerts.ts holds the rules).
 *
 * Electron free: the config, the sealed secrets and fetch are handed in (ipc/phoneAlertsIpc.ts), so
 * test/phone-alerts.test.cjs runs it with a fake fetch. Never throws; never logs a topic, a token, a
 * URL that carries one, or the title.
 */
import {
  AlertGate, NTFY_TOPIC_REF, TELEGRAM_API, TELEGRAM_TOKEN_REF, alertTitle, cleanAlertsConfig, kindsOf, ntfyRequest, ntfyTopicOk,
  telegramChatOk, telegramRequest, telegramTokenOk,
  type AlertFacts, type AlertKind, type AlertRequest, type PhoneAlertsConfig
} from '../shared/phoneAlerts';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>;

export interface PhoneAlertsDeps {
  config(): unknown;
  /** The sealed secret for `ref`, opened for sending to `url` only (integrations.ts getSecret). */
  secret(ref: string, url: string): string | undefined;
  fetch: FetchLike;
  log(event: Record<string, unknown>): void;
  now?(): number;
}

export interface SendResult { ok: boolean; sent: Array<'ntfy' | 'telegram'>; errors: string[]; skipped?: 'off' | 'kind-off' | 'no-channel' | 'repeat' }

const SEND_TIMEOUT_MS = 10_000;

export class PhoneAlerts {
  private gate: AlertGate;
  constructor(private deps: PhoneAlertsDeps) {
    this.gate = new AlertGate(deps.now ?? Date.now);
  }

  private cfg(): PhoneAlertsConfig {
    try { return cleanAlertsConfig(this.deps.config()); } catch { return {}; }
  }

  /** The requests one title makes, from what is filled in. Secrets are read here and only here. */
  private requests(cfg: PhoneAlertsConfig, title: string, urgent: boolean): AlertRequest[] {
    const out: AlertRequest[] = [];
    if (cfg.ntfyServer) {
      let topic: string | undefined;
      try { topic = this.deps.secret(NTFY_TOPIC_REF, cfg.ntfyServer); } catch { topic = undefined; }
      if (ntfyTopicOk(topic)) out.push(ntfyRequest(cfg.ntfyServer, topic, title, urgent));
    }
    if (cfg.telegramChatId && telegramChatOk(cfg.telegramChatId)) {
      let token: string | undefined;
      try { token = this.deps.secret(TELEGRAM_TOKEN_REF, TELEGRAM_API); } catch { token = undefined; }
      if (telegramTokenOk(token)) out.push(telegramRequest(token, cfg.telegramChatId, title));
    }
    return out;
  }

  private async send(reqs: AlertRequest[], what: string): Promise<SendResult> {
    const sent: Array<'ntfy' | 'telegram'> = [];
    const errors: string[] = [];
    for (const r of reqs) {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), SEND_TIMEOUT_MS) : null;
      try {
        const res = await this.deps.fetch(r.url, { method: 'POST', headers: r.headers, body: r.body, ...(ctl ? { signal: ctl.signal } : {}) });
        if (res.ok) sent.push(r.channel);
        else errors.push(`${r.channel}: HTTP ${res.status}`);
      } catch (e) {
        // The error's words are not kept: a fetch error can carry the URL, and Telegram's URL holds the token.
        errors.push(`${r.channel}: ${e instanceof Error && e.name === 'AbortError' ? 'timed out' : 'not reached'}`);
      } finally { if (timer) clearTimeout(timer); }
    }
    try { this.deps.log({ kind: 'phone-alert', alert: what, sent, errors: errors.length ? errors : undefined }); } catch { /* best-effort */ }
    return { ok: sent.length > 0, sent, errors };
  }

  /** Something needs the owner. Sent only when on, the kind on, a channel filled in, and not a repeat. */
  async alert(kind: AlertKind, facts: AlertFacts = {}): Promise<SendResult> {
    const cfg = this.cfg();
    if (!cfg.enabled) return { ok: false, sent: [], errors: [], skipped: 'off' };
    if (!kindsOf(cfg)[kind]) return { ok: false, sent: [], errors: [], skipped: 'kind-off' };
    const title = alertTitle(kind, facts);
    const reqs = this.requests(cfg, title, kind !== 'fullBuildDone');
    if (!reqs.length) return { ok: false, sent: [], errors: [], skipped: 'no-channel' };
    if (!this.gate.pass(kind, title)) return { ok: false, sent: [], errors: [], skipped: 'repeat' };
    return this.send(reqs, kind);
  }

  /** The Settings "Send test" button: sent whether or not alerts are switched on, to what is filled in. */
  async test(): Promise<SendResult> {
    const reqs = this.requests(this.cfg(), alertTitle('test'), false);
    if (!reqs.length) return { ok: false, sent: [], errors: [], skipped: 'no-channel' };
    return this.send(reqs, 'test');
  }
}
