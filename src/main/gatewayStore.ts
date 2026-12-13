/**
 * The office gateway's store (design 2026-12-11-office-gateway-design.md).
 *
 * A Claude Code session outside the office sends a request through the gateway
 * routes (integrationBroker.ts, gatewayService.ts); it goes to an agent as hive
 * mail from the sender `gateway`. The agent answers with `md-send --to gateway`,
 * and the router hands that mail here before normal routing (hive.setGatewayIntercept),
 * so it is filed under its request and never delivered or wakes anyone.
 *
 * A reply is matched to its request by, in order: `in_reply_to` naming a message
 * of the request (the request mail or a reply to it); `conversation` `gw-<id>`;
 * a `GW-XXXXXX` in its subject; else, when its sender has exactly one open request,
 * that one. A reply that matches nothing is kept as
 * unmatched (the newest UNMATCHED_KEPT) and logged; it is consumed all the same.
 *
 * Records live in one JSON file, written atomically after each change and read
 * at start, so a request survives an app restart. Logs never carry a title, a
 * subject or a body. No electron import: unit-testable under plain node.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { HiveMessage } from './hive/types';

/** The reserved sender and recipient of gateway mail. */
export const GATEWAY_ID = 'gateway';

export const GATEWAY_LIMITS = {
  maxOpen: 20,
  maxKept: 500,
  keepMs: 30 * 86_400_000,
  expireOpenMs: 86_400_000,
  maxTextBytes: 65_536,
  maxWaitS: 120
} as const;

/** Unmatched replies kept, newest last. */
const UNMATCHED_KEPT = 50;

export type GatewayStatus = 'sent' | 'working' | 'question' | 'turn-ended' | 'answered' | 'refused' | 'cancelled' | 'expired';

export interface GatewayReply { msgId: string; from: string; act: string; subject: string; body: string; at: string }

export interface GatewayRequest {
  id: string;
  to: string;
  title: string;
  session?: string;
  cwd?: string;
  work?: string;
  status: GatewayStatus;
  createdAt: string;
  updatedAt: string;
  rev: number;
  /** The hive message ids this request sent (the request, then each follow-up). */
  msgIds: string[];
  /** When the request mail went out (epoch ms). */
  deliveredAt: number;
  /** When the target's next turn after delivery opened (UserPromptSubmit). */
  pickedUpAt?: number;
  replies: GatewayReply[];
}

export interface GatewayStoreDeps {
  file: () => string;
  now?: () => number;
  log?: (e: Record<string, unknown>) => void;
}

const FINAL: ReadonlySet<GatewayStatus> = new Set(['answered', 'refused', 'cancelled', 'expired']);

export function isFinalStatus(s: GatewayStatus): boolean {
  return FINAL.has(s);
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const GW_ID_RE = /GW-[A-Z2-7]{6}/;

export function newGatewayId(): string {
  const bytes = randomBytes(6);
  let out = 'GW-';
  for (const b of bytes) out += BASE32[b & 31];
  return out;
}

interface Waiter { rev: number; resolve: () => void; timer: ReturnType<typeof setTimeout> }

export class GatewayStore {
  private requests = new Map<string, GatewayRequest>();
  private orphans: GatewayReply[] = [];
  private readonly waiters = new Map<string, Set<Waiter>>();

  constructor(private readonly deps: GatewayStoreDeps) {}

  private now(): number { return this.deps.now ? this.deps.now() : Date.now(); }
  private iso(): string { return new Date(this.now()).toISOString(); }
  private log(e: Record<string, unknown>): void { try { this.deps.log?.(e); } catch { /* a log never stops the store */ } }

  /** Read the file. A missing or unreadable file is an empty store. */
  load(): void {
    this.requests.clear();
    this.orphans = [];
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(this.deps.file(), 'utf8')); } catch { return; }
    const data = (raw ?? {}) as { requests?: unknown; unmatched?: unknown };
    if (Array.isArray(data.requests)) {
      for (const r of data.requests) {
        const req = r as GatewayRequest;
        if (req && typeof req.id === 'string' && GW_ID_RE.test(req.id) && typeof req.to === 'string' && Array.isArray(req.replies) && Array.isArray(req.msgIds)) {
          this.requests.set(req.id, req);
        }
      }
    }
    if (Array.isArray(data.unmatched)) this.orphans = (data.unmatched as GatewayReply[]).slice(-UNMATCHED_KEPT);
  }

  private save(): void {
    const file = this.deps.file();
    const body = JSON.stringify({ version: 1, requests: [...this.requests.values()], unmatched: this.orphans }) + '\n';
    const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    let made = false;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const fd = openSync(tmp, 'wx', 0o600);
      made = true;
      try { writeSync(fd, body); } finally { closeSync(fd); }
      renameSync(tmp, file);
    } catch (e) {
      if (made) { try { rmSync(tmp, { force: true }); } catch { /* noop */ } }
      this.log({ kind: 'gateway-save-failed', error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** A request changed: bump it, save, wake its waiters. */
  private touch(req: GatewayRequest, status?: GatewayStatus): void {
    const before = req.status;
    if (status) req.status = status;
    req.rev += 1;
    req.updatedAt = this.iso();
    this.save();
    if (req.status !== before) this.log({ kind: 'gateway', id: req.id, to: req.to, status: req.status });
    this.wake(req.id, req.rev);
  }

  private wake(id: string, rev: number): void {
    const set = this.waiters.get(id);
    if (!set) return;
    for (const w of [...set]) {
      if (rev > w.rev) { clearTimeout(w.timer); set.delete(w); w.resolve(); }
    }
    if (!set.size) this.waiters.delete(id);
  }

  openCount(): number {
    let n = 0;
    for (const r of this.requests.values()) if (!isFinalStatus(r.status)) n++;
    return n;
  }

  create(input: { to: string; title: string; session?: string; cwd?: string; work?: string }): GatewayRequest | { error: 'too_many_open' } {
    this.sweep();
    if (this.openCount() >= GATEWAY_LIMITS.maxOpen) return { error: 'too_many_open' };
    let id = newGatewayId();
    while (this.requests.has(id)) id = newGatewayId();
    const at = this.iso();
    const req: GatewayRequest = {
      id, to: input.to, title: input.title,
      ...(input.session ? { session: input.session } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.work ? { work: input.work } : {}),
      status: 'sent', createdAt: at, updatedAt: at, rev: 1, msgIds: [], deliveredAt: this.now(), replies: []
    };
    this.requests.set(id, req);
    this.save();
    this.log({ kind: 'gateway', id, to: req.to, status: req.status });
    return req;
  }

  /** The hive message id of mail this request sent (the request or a follow-up). */
  noteSent(id: string, msgId: string): void {
    const req = this.requests.get(id);
    if (!req || !msgId) return;
    req.msgIds.push(msgId);
    req.deliveredAt = this.now();
    delete req.pickedUpAt;
    this.save();
  }

  private match(msg: HiveMessage): GatewayRequest | undefined {
    const ref = msg.in_reply_to;
    if (ref) {
      for (const r of this.requests.values()) {
        if (r.msgIds.includes(ref) || r.replies.some((x) => x.msgId === ref)) return r;
      }
    }
    const conv = typeof msg.conversation === 'string' && msg.conversation.startsWith('gw-') ? msg.conversation.slice(3) : '';
    if (conv && this.requests.has(conv)) return this.requests.get(conv);
    const m = GW_ID_RE.exec(typeof msg.subject === 'string' ? msg.subject : '');
    if (m && this.requests.has(m[0])) return this.requests.get(m[0]);
    // No id at all: when the sender has exactly one open request addressed to it, the reply is that one's.
    const open = [...this.requests.values()].filter((r) => r.to === msg.from && !isFinalStatus(r.status));
    return open.length === 1 ? open[0] : undefined;
  }

  /** The router's intercept: mail to `gateway` is filed here and consumed; any other mail is not ours. */
  accept(msg: HiveMessage): boolean {
    if (!msg || msg.to !== GATEWAY_ID) return false;
    const reply: GatewayReply = {
      msgId: String(msg.id ?? ''),
      from: String(msg.from ?? ''),
      act: String(msg.act ?? 'inform'),
      subject: String(msg.subject ?? ''),
      body: String(msg.body ?? ''),
      at: this.iso()
    };
    const req = this.match(msg);
    if (!req) {
      this.orphans.push(reply);
      if (this.orphans.length > UNMATCHED_KEPT) this.orphans = this.orphans.slice(-UNMATCHED_KEPT);
      this.save();
      this.log({ kind: 'gateway-unmatched', msgId: reply.msgId, from: reply.from, act: reply.act });
      return true;
    }
    req.replies.push(reply);
    let status = req.status;
    if (status === 'expired' || status === 'cancelled') status = 'sent';
    if (reply.act === 'done') status = 'answered';
    else if (reply.act === 'refuse') status = 'refused';
    else if (reply.act === 'query') status = 'question';
    else if (status !== 'answered' && status !== 'refused') status = 'working';
    this.touch(req, status);
    return true;
  }

  get(id: string): GatewayRequest | undefined {
    return this.requests.get(id);
  }

  list(limit: number): Array<Omit<GatewayRequest, 'replies' | 'msgIds'> & { replyCount: number }> {
    const n = Math.max(0, Math.floor(limit));
    return [...this.requests.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .slice(0, n)
      .map(({ replies, msgIds: _m, ...rest }) => ({ ...rest, replyCount: replies.length }));
  }

  cancel(id: string): boolean {
    const req = this.requests.get(id);
    if (!req) return false;
    this.touch(req, 'cancelled');
    return true;
  }

  /** A follow-up on a final request opens it again. */
  reopen(id: string): void {
    const req = this.requests.get(id);
    if (!req || !isFinalStatus(req.status)) return;
    this.touch(req, 'sent');
  }

  lastReplyMsgId(id: string): string | null {
    const req = this.requests.get(id);
    const last = req?.replies[req.replies.length - 1];
    return last?.msgId || null;
  }

  /** The target's hooks: its next prompt after delivery picks the request up; the Stop that ends that
   *  turn with no reply since marks it `turn-ended` (a signal, not a failure). */
  noteHook(agentId: string, event: string, at: number): void {
    for (const req of this.requests.values()) {
      if (req.to !== agentId || isFinalStatus(req.status)) continue;
      if (event === 'UserPromptSubmit') {
        if (req.pickedUpAt === undefined && at >= req.deliveredAt) { req.pickedUpAt = at; this.save(); }
      } else if (event === 'Stop') {
        if (req.pickedUpAt === undefined || at <= req.pickedUpAt) continue;
        if (req.status !== 'sent' && req.status !== 'working') continue;
        const since = req.pickedUpAt;
        const answered = req.replies.some((x) => Date.parse(x.at) >= since);
        if (!answered) this.touch(req, 'turn-ended');
      }
    }
  }

  /** Expire open requests with no reply for a day; drop records past 30 days, then keep the newest 500,
   *  dropping final ones first. */
  sweep(): void {
    const now = this.now();
    let changed = false;
    for (const req of this.requests.values()) {
      if (isFinalStatus(req.status)) continue;
      const lastReply = req.replies.length ? Date.parse(req.replies[req.replies.length - 1].at) : 0;
      const since = Math.max(Date.parse(req.createdAt), req.deliveredAt || 0, lastReply || 0);
      if (now - since > GATEWAY_LIMITS.expireOpenMs) { this.touch(req, 'expired'); }
    }
    for (const [id, req] of this.requests) {
      if (now - Date.parse(req.updatedAt) > GATEWAY_LIMITS.keepMs) { this.requests.delete(id); changed = true; }
    }
    if (this.requests.size > GATEWAY_LIMITS.maxKept) {
      const byAge = [...this.requests.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
      let over = this.requests.size - GATEWAY_LIMITS.maxKept;
      for (const req of byAge) {
        if (over <= 0) break;
        if (isFinalStatus(req.status)) { this.requests.delete(req.id); over--; changed = true; }
      }
      for (const req of byAge) {
        if (over <= 0) break;
        if (this.requests.has(req.id)) { this.requests.delete(req.id); over--; changed = true; }
      }
    }
    if (changed) this.save();
  }

  unmatched(): GatewayReply[] {
    return [...this.orphans];
  }

  /** Resolves once the request's rev passes `rev`, or after `ms`. An unknown request resolves at once. */
  waitForChange(id: string, rev: number, ms: number): Promise<void> {
    const req = this.requests.get(id);
    if (!req || req.rev > rev || ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let set = this.waiters.get(id);
      if (!set) { set = new Set(); this.waiters.set(id, set); }
      const w: Waiter = {
        rev,
        resolve,
        timer: setTimeout(() => { set!.delete(w); if (!set!.size) this.waiters.delete(id); resolve(); }, ms)
      };
      set.add(w);
    });
  }
}
