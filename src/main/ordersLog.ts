/**
 * `<hive>/orders.json`: what the person told the office through the order line
 * (redesign 2026-12, blueprint 3.11), newest last, so the receipts button can
 * show the last orders and what became of them. The renderer reaches it through
 * IPC (ipc/hiveIpc.ts, 'orders:list' / 'orders:append').
 *
 * Takes the hive root, not the HiveManager, so test/orders-log.test.cjs can use
 * a temp dir. Nothing here throws: a missing or broken file reads as no orders,
 * and a failed write answers { ok: false }.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ORDERS_FILE = 'orders.json';
/** The file keeps the newest this many; older ones fall off the front. */
export const ORDERS_CAP = 500;
/** One order's text is cut at this many characters in the log (the message itself is not). */
export const ORDER_TEXT_MAX = 4000;

export type OrderLogIntent = 'request' | 'query' | 'inform';
export type OrderLogTarget = { kind: 'god' } | { kind: 'agent'; id: string };

export interface OrderLogEntry {
  id: string;
  /** ISO time the order was sent. */
  at: string;
  /** What the person typed (cut at ORDER_TEXT_MAX). */
  text: string;
  target: OrderLogTarget;
  intent: OrderLogIntent;
  projectId?: string;
  /** The cards it became, when someone recorded them. */
  taskIds?: string[];
  /** The hive message id, for an order sent to Sayed. */
  messageId?: string;
}

export function ordersFile(root: string): string {
  return join(root, ORDERS_FILE);
}

function nonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function isIntent(v: unknown): v is OrderLogIntent {
  return v === 'request' || v === 'query' || v === 'inform';
}

function targetOf(v: unknown): OrderLogTarget | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const t = v as Record<string, unknown>;
  if (t.kind === 'god') return { kind: 'god' };
  if (t.kind === 'agent' && nonEmpty(t.id)) return { kind: 'agent', id: t.id };
  return null;
}

/** A stored entry, checked field by field; null when it is not an order. */
function readEntry(v: unknown): OrderLogEntry | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const target = targetOf(r.target);
  if (!nonEmpty(r.id) || !nonEmpty(r.at) || typeof r.text !== 'string' || !target) return null;
  const out: OrderLogEntry = {
    id: r.id,
    at: r.at,
    text: r.text,
    target,
    intent: isIntent(r.intent) ? r.intent : 'request'
  };
  if (nonEmpty(r.projectId)) out.projectId = r.projectId;
  if (Array.isArray(r.taskIds)) {
    const ids = r.taskIds.filter(nonEmpty);
    if (ids.length) out.taskIds = ids;
  }
  if (nonEmpty(r.messageId)) out.messageId = r.messageId;
  return out;
}

/** Parse the file's contents (`{ orders: [...] }`, or a bare array). Bad entries are dropped. */
export function parseOrders(raw: unknown): OrderLogEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { orders?: unknown }).orders)
      ? (raw as { orders: unknown[] }).orders
      : [];
  const out: OrderLogEntry[] = [];
  for (const v of list) {
    const e = readEntry(v);
    if (e) out.push(e);
  }
  return out;
}

/** All orders, oldest first. [] with no hive, no file, or a broken one. */
export function readOrders(root: string | null | undefined): OrderLogEntry[] {
  if (!root) return [];
  try {
    return parseOrders(JSON.parse(readFileSync(ordersFile(root), 'utf8')));
  } catch {
    return [];
  }
}

function newId(now: Date): string {
  return `o-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Turn what the renderer sent into an entry: id and time are filled in when absent. */
export function orderFromInput(input: unknown, now: Date = new Date()): OrderLogEntry | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>;
  const target = targetOf(r.target);
  if (typeof r.text !== 'string' || !r.text.trim() || !target) return null;
  const at = nonEmpty(r.at) && Number.isFinite(Date.parse(r.at)) ? r.at : now.toISOString();
  return readEntry({
    ...r,
    id: nonEmpty(r.id) ? r.id : newId(now),
    at,
    text: r.text.length > ORDER_TEXT_MAX ? r.text.slice(0, ORDER_TEXT_MAX) : r.text,
    target
  });
}

function writeOrders(root: string, list: OrderLogEntry[]): void {
  mkdirSync(root, { recursive: true });
  const file = ordersFile(root);
  // A name of its own, so two writers never share one temp file.
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ orders: list }, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* never written */ }
    throw e;
  }
}

/** Add one order at the end, keeping the newest ORDERS_CAP. Never throws. */
export function appendOrder(
  root: string | null | undefined,
  input: unknown,
  now: Date = new Date()
): { ok: true; entry: OrderLogEntry } | { ok: false; error: string } {
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  const entry = orderFromInput(input, now);
  if (!entry) return { ok: false, error: 'invalid order' };
  try {
    const list = readOrders(root).filter((o) => o.id !== entry.id);
    list.push(entry);
    writeOrders(root, list.length > ORDERS_CAP ? list.slice(list.length - ORDERS_CAP) : list);
    return { ok: true, entry };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
