/**
 * PHONE ALERTS (owner, 2026-12-09): a push to the owner's phone when something needs them.
 *
 * OPT IN, OFF BY DEFAULT. Nothing is sent until the owner turns it on in Settings AND fills in a
 * channel: ntfy (https://ntfy.sh or their own server, and a private topic) and/or a Telegram bot
 * (token and chat id). It sends data to an outside service, so it stays off until then.
 *
 * WHAT IS SENT: a short title only, built here from fixed words, an agent's or a project's name and
 * a card key. Never a mail's subject or body, code, file contents, paths or secrets.
 *
 * SECRETS: the ntfy topic and the Telegram token are kept in the sealed secret store
 * (main/integrations.ts setSecret), each sealed for the one address it is sent to. They are never in
 * config.json, never logged, never in an agent's context (refs `alert:*` are not ones an agent can
 * name, main/agentSecrets.ts). config.json keeps only the switch, the ntfy server and the chat id.
 *
 * When: a needs_human mail, a Full Build's final report, an agent waiting on the owner's approval,
 * and an agent out of plan with no twin left. Each kind can be turned off; the same alert is sent at
 * most once per ALERT_GAP_MS, and at most ALERTS_PER_HOUR in all.
 *
 * Pure: no fs, no network. main/phoneAlerts.ts sends. test/phone-alerts.test.cjs.
 */

export const ALERT_KINDS = ['needsHuman', 'fullBuildDone', 'blocked', 'plansOut'] as const;
export type AlertKind = typeof ALERT_KINDS[number];

export const NTFY_TOPIC_REF = 'alert:ntfy-topic';
export const TELEGRAM_TOKEN_REF = 'alert:telegram-token';
export const TELEGRAM_API = 'https://api.telegram.org';
export const DEFAULT_NTFY_SERVER = 'https://ntfy.sh';

/** The same alert (kind and subject) again within this long is dropped. */
export const ALERT_GAP_MS = 10 * 60_000;
export const ALERTS_PER_HOUR = 20;
const TITLE_MAX = 110;

/** In config.json under `phoneAlerts`. No secret lives here. */
export interface PhoneAlertsConfig {
  enabled?: boolean;
  /** The ntfy server, https (http only on this machine or the local network). */
  ntfyServer?: string;
  /** The Telegram chat the bot writes to. */
  telegramChatId?: string;
  /** A kind set to false is not sent. Absent means on. */
  kinds?: Partial<Record<AlertKind, boolean>>;
}

/** What the window is shown: the settings and whether each secret is there, never its value. */
export interface PhoneAlertsView {
  enabled: boolean;
  ntfyServer: string;
  hasNtfyTopic: boolean;
  telegramChatId: string;
  hasTelegramToken: boolean;
  kinds: Record<AlertKind, boolean>;
}

const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+\.local)$/i;

/** The ntfy server as kept (origin and path, no trailing slash), or null when not acceptable. */
export function cleanNtfyServer(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 300) return null;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && PRIVATE_HOST.test(u.hostname))) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

/** ntfy's own rule for a topic name. */
export function ntfyTopicOk(t: unknown): t is string {
  return typeof t === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(t);
}

export function telegramTokenOk(t: unknown): t is string {
  return typeof t === 'string' && /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/.test(t);
}

export function telegramChatOk(c: unknown): c is string {
  return typeof c === 'string' && /^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/.test(c);
}

/** config.json's value read into a clean one. */
export function cleanAlertsConfig(raw: unknown): PhoneAlertsConfig {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const kinds: Partial<Record<AlertKind, boolean>> = {};
  const k = o.kinds && typeof o.kinds === 'object' ? o.kinds as Record<string, unknown> : {};
  for (const kind of ALERT_KINDS) if (k[kind] === false) kinds[kind] = false;
  const server = cleanNtfyServer(o.ntfyServer);
  return {
    enabled: o.enabled === true,
    ...(server ? { ntfyServer: server } : {}),
    ...(telegramChatOk(o.telegramChatId) ? { telegramChatId: o.telegramChatId } : {}),
    ...(Object.keys(kinds).length ? { kinds } : {}),
  };
}

export function kindsOf(cfg: PhoneAlertsConfig): Record<AlertKind, boolean> {
  return Object.fromEntries(ALERT_KINDS.map((k) => [k, cfg.kinds?.[k] !== false])) as Record<AlertKind, boolean>;
}

/** A name for a title: one line, printable, short. Never more than a name. */
export function nameWord(s: unknown, max = 40): string {
  if (typeof s !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export interface AlertFacts { agent?: string; project?: string; card?: string }

/** The title for one alert. Fixed words plus names only. */
export function alertTitle(kind: AlertKind | 'test', f: AlertFacts = {}): string {
  const agent = nameWord(f.agent) || 'An agent';
  const card = /^[A-Za-z0-9._-]{1,32}$/.test(f.card ?? '') ? ` (${f.card})` : '';
  let t: string;
  switch (kind) {
    case 'needsHuman': t = `${agent} needs you${card}`; break;
    case 'fullBuildDone': t = `Full Build finished${f.project ? `: ${nameWord(f.project)}` : ''}, report ready`; break;
    case 'blocked': t = `${agent} is waiting for your decision`; break;
    case 'plansOut': t = `${agent} is out of plan and no twin is left`; break;
    default: t = 'Afandi Coder: test alert'; break;
  }
  return t.slice(0, TITLE_MAX);
}

/** One HTTP request to send, built without the network. */
export interface AlertRequest { channel: 'ntfy' | 'telegram'; url: string; body: string; headers: Record<string, string> }

/** ntfy's JSON publish (UTF-8 safe, so Arabic names arrive). */
export function ntfyRequest(server: string, topic: string, title: string, urgent: boolean): AlertRequest {
  return {
    channel: 'ntfy',
    url: `${server}/`,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, title: 'Afandi Coder', message: title, priority: urgent ? 4 : 3, tags: ['bell'] }),
  };
}

export function telegramRequest(token: string, chatId: string, title: string): AlertRequest {
  return {
    channel: 'telegram',
    url: `${TELEGRAM_API}/bot${token}/sendMessage`,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: title, disable_web_page_preview: true }),
  };
}

/** Drops repeats and floods. */
export class AlertGate {
  private last = new Map<string, number>();
  private sent: number[] = [];
  constructor(private now: () => number = Date.now) {}

  /** True when this alert may go now (and counts it). */
  pass(kind: string, subject: string): boolean {
    const t = this.now();
    const key = `${kind}|${subject}`;
    const prev = this.last.get(key);
    if (prev !== undefined && t - prev < ALERT_GAP_MS) return false;
    this.sent = this.sent.filter((s) => t - s < 60 * 60_000);
    if (this.sent.length >= ALERTS_PER_HOUR) return false;
    this.last.set(key, t);
    this.sent.push(t);
    if (this.last.size > 500) for (const [k, v] of this.last) if (t - v >= ALERT_GAP_MS) this.last.delete(k);
    return true;
  }
}
