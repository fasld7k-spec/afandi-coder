/**
 * The chat contacts, shared by the chat view and the rail's unread badge:
 * one list read from main (window.cth.chatContacts), read again when a
 * conversation changes (chat:changed), when a turn opens or closes (the
 * UserPromptSubmit / Stop hooks: a turn's start is not an entry until it
 * ends), and when the owner read a conversation (refreshChatContacts).
 * Read only while someone listens; reads are coalesced.
 */
import { useSyncExternalStore } from 'react';

export type ChatContact = Awaited<ReturnType<typeof window.cth.chatContacts>>[number];

const EMPTY: ChatContact[] = [];
/** Hook events that open or close a turn. */
const TURN_HOOKS: ReadonlySet<string> = new Set(['UserPromptSubmit', 'Stop']);
/** Changes closer together than this are read once. */
const COALESCE_MS = 150;

let contacts: ChatContact[] = EMPTY;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let reading = false;
let readAgain = false;

async function read(): Promise<void> {
  if (reading) { readAgain = true; return; }
  reading = true;
  try {
    const next = await window.cth.chatContacts();
    contacts = Array.isArray(next) ? next : EMPTY;
    for (const l of listeners) l();
  } catch { /* keep what is shown */ } finally {
    reading = false;
    if (readAgain) { readAgain = false; refreshChatContacts(); }
  }
}

/** Read the contacts again soon (coalesced). */
export function refreshChatContacts(): void {
  if (timer || !listeners.size) return;
  timer = setTimeout(() => { timer = null; void read(); }, COALESCE_MS);
}

function start(): void {
  const offChat = window.cth.onChatChanged?.(() => refreshChatContacts());
  const offHook = window.cth.onHiveHookEvent?.((e) => { if (TURN_HOOKS.has(e.event)) refreshChatContacts(); });
  unsubscribe = () => { offChat?.(); offHook?.(); };
  void read();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(fn);
    if (listeners.size) return;
    unsubscribe?.();
    unsubscribe = null;
    if (timer) { clearTimeout(timer); timer = null; }
  };
}

const snapshot = (): ChatContact[] => contacts;

/** Every contact main knows (agents not archived), as last read. */
export function useChatContacts(): ChatContact[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The rail's badge: every unread employee message, all conversations. */
export function useChatUnread(): number {
  const list = useChatContacts();
  let n = 0;
  for (const c of list) n += c.unread;
  return n;
}
