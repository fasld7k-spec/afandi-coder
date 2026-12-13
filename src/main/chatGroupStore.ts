/**
 * General chat groups on disk, next to the chat logs (`<userData>/chat`):
 *
 * - `groups.json`: every group (shared/chatGroups.ts ChatGroup), written whole, `.tmp` then rename. One that cannot
 *   be parsed is noted and moved aside (`groups.json.broken-<time>`) before anything is written, so the next save
 *   never overwrites the groups it held.
 * - `group-<id>.jsonl`: the owner's group messages (GroupSend), one per line, append only; a broken line is skipped.
 *   Each member's own conversation keeps its own copy (his chat log); delete removes only these two.
 * - Members are checked against the live registry (`liveCheck`, read once per call) when they come in. One who leaves it (archived,
 *   removed) stays in the stored list but is left out of `list()`'s members; back in the registry, back in the
 *   group. His past sends stay as they were.
 * - Each change calls `emit(id)` ('group:changed').
 * - No folder (the host has none yet): every call is empty, false or an error. Nothing here throws; failures go to
 *   noteFailure.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noteFailure } from '../core/failureLog';
import { safeAgentId } from './chatLogStore';
import { GROUP_ID_RE } from '../shared/chatLog';
import { GROUP_NAME_MAX, newGroupId, validGroup, type ChatGroup, type GroupSend } from '../shared/chatGroups';

const GROUPS_FILE = 'groups.json';

export interface ChatGroupStoreOpts {
  /** Reads the registry once and returns, for that read, whether an agent is in it and not archived. Called once per
   *  list or change, not once per member. */
  liveCheck?: () => (agentId: string) => boolean;
  now?: () => number;
  rand?: () => number;
  /** A group changed ('group:changed'). */
  emit?: (id: string) => void;
}

type Result = ChatGroup | { error: string } | null;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const copy = (g: ChatGroup): ChatGroup => ({ ...g, members: [...g.members] });

/** A group read from groups.json, kept only when its shape is a group's. */
function asGroup(v: unknown): ChatGroup | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const g = v as Record<string, unknown>;
  if (typeof g.id !== 'string' || !GROUP_ID_RE.test(g.id) || typeof g.name !== 'string') return null;
  if (!Array.isArray(g.members) || !g.members.every(safeAgentId)) return null;
  if (!finite(g.createdAt) || !finite(g.updatedAt)) return null;
  return {
    id: g.id, name: g.name, members: [...new Set(g.members as string[])], createdAt: g.createdAt, updatedAt: g.updatedAt,
    ...(finite(g.readAt) ? { readAt: g.readAt } : {})
  };
}

/** A send read from a group's log, kept only when its shape is a send's. */
function asSend(line: string): GroupSend | null {
  try {
    const v = JSON.parse(line) as Record<string, unknown> | null;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    if (typeof v.id !== 'string' || !finite(v.at) || typeof v.text !== 'string') return null;
    if (!v.sends || typeof v.sends !== 'object' || Array.isArray(v.sends)) return null;
    return v as unknown as GroupSend;
  } catch {
    return null;
  }
}

export class ChatGroupStore {
  /** The groups of the folder last read, in the order they were made. */
  private cache: { dir: string; groups: ChatGroup[] } | null = null;
  private readonly liveCheck: () => (agentId: string) => boolean;
  private readonly now: () => number;
  private readonly rand: () => number;
  private readonly emit: (id: string) => void;

  /** `dir`: `<userData>/chat`, or null while there is none. */
  constructor(private readonly dir: () => string | null, opts: ChatGroupStoreOpts = {}) {
    this.liveCheck = opts.liveCheck ?? (() => () => true);
    this.now = opts.now ?? Date.now;
    this.rand = opts.rand ?? Math.random;
    this.emit = opts.emit ?? (() => {});
  }

  /** One read of the registry, as a check. A registry that cannot be read leaves members in: dropping everyone on a
   *  hiccup would be worse. */
  private liveNow(): (agentId: string) => boolean {
    let check: (agentId: string) => boolean;
    try { check = this.liveCheck(); } catch (e) { noteFailure('group.isLive', e); return () => true; }
    return (agentId) => {
      try { return check(agentId); } catch (e) { noteFailure('group.isLive', e); return true; }
    };
  }

  private load(): { dir: string; groups: ChatGroup[] } | null {
    const dir = this.dir();
    if (!dir) return null;
    if (this.cache?.dir === dir) return this.cache;
    let groups: ChatGroup[] = [];
    const file = join(dir, GROUPS_FILE);
    try {
      const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (!Array.isArray(v)) throw new SyntaxError('groups.json is not a list');
      groups = v.map(asGroup).filter((g): g is ChatGroup => !!g);
    } catch (e) {
      // None yet starts empty.
      if ((e as { code?: unknown }).code !== 'ENOENT') {
        if (!(e instanceof SyntaxError)) {
          noteFailure('group.read', e);
          return null;
        }
        // A broken file is noted and moved aside first, so the next save cannot overwrite what it held; when it
        // cannot be moved, nothing is written (null) and the next call tries again.
        noteFailure('group.broken', e);
        try {
          renameSync(file, `${file}.broken-${this.now()}`);
        } catch (err) {
          noteFailure('group.broken', err);
          return null;
        }
      }
    }
    this.cache = { dir, groups };
    return this.cache;
  }

  /** Write `groups` as the folder's groups.json; the cache follows only once it is on disk. */
  private save(at: { dir: string }, groups: ChatGroup[]): boolean {
    try {
      mkdirSync(at.dir, { recursive: true });
      const file = join(at.dir, GROUPS_FILE);
      writeFileSync(`${file}.tmp`, JSON.stringify(groups, null, 1), 'utf8');
      renameSync(`${file}.tmp`, file);
      this.cache = { dir: at.dir, groups };
      return true;
    } catch (e) {
      noteFailure('group.save', e);
      return false;
    }
  }

  /** Change one group (a copy of it): `fn` returns the changed group, an error, or null for "nothing to do". */
  /** `live`: the registry, read once for this change. */
  private change(
    id: string, fn: (g: ChatGroup, live: (agentId: string) => boolean) => ChatGroup | { error: string } | 'same' | null
  ): Result {
    try {
      const at = this.load();
      if (!at || typeof id !== 'string') return null;
      const i = at.groups.findIndex((g) => g.id === id);
      if (i === -1) return null;
      const live = this.liveNow();
      const r = fn(copy(at.groups[i]), live);
      if (r === 'same') return this.view(at.groups[i], live);
      if (!r || 'error' in r) return r;
      const groups = [...at.groups];
      groups[i] = r;
      if (!this.save(at, groups)) return { error: 'chat.group.err.save' };
      this.emit(id);
      return this.view(r, live);
    } catch (e) {
      noteFailure('group.change', e);
      return null;
    }
  }

  /** A group as the renderer sees it: members out of the registry (`live`) left out. */
  private view(g: ChatGroup, live: (agentId: string) => boolean): ChatGroup {
    return { ...copy(g), members: g.members.filter((m) => live(m)) };
  }

  /** Every group, in the order made; members only those live in the registry (read once). */
  list(): ChatGroup[] {
    try {
      const at = this.load();
      if (!at) return [];
      const live = this.liveNow();
      return at.groups.map((g) => this.view(g, live));
    } catch (e) {
      noteFailure('group.list', e);
      return [];
    }
  }

  /** A new group: the name trimmed, members once each, only those live in the registry. */
  create(name: string, members: string[]): ChatGroup | { error: string } {
    try {
      const n = typeof name === 'string' ? name.trim() : '';
      const live = this.liveNow();
      const ms = Array.isArray(members) ? [...new Set(members.filter((m) => safeAgentId(m) && live(m)))] : [];
      const why = validGroup(n, ms);
      if (why) return { error: why };
      const at = this.load();
      if (!at) return { error: 'chat.group.err.save' };
      const taken = new Set(at.groups.map((g) => g.id));
      let id = newGroupId(this.rand);
      for (let tries = 0; taken.has(id) && tries < 100; tries++) id = newGroupId(this.rand);
      if (taken.has(id)) return { error: 'chat.group.err.save' };
      const t = this.now();
      const g: ChatGroup = { id, name: n, members: ms, createdAt: t, updatedAt: t };
      if (!this.save(at, [...at.groups, g])) return { error: 'chat.group.err.save' };
      this.emit(id);
      return copy(g);
    } catch (e) {
      noteFailure('group.create', e);
      return { error: 'chat.group.err.save' };
    }
  }

  /** A new name (trimmed, checked as at creation); null when there is no such group. */
  rename(id: string, name: string): Result {
    return this.change(id, (g) => {
      const n = typeof name === 'string' ? name.trim() : '';
      if (!n || n.length > GROUP_NAME_MAX) return { error: 'chat.group.err.name' };
      return n === g.name ? 'same' : { ...g, name: n, updatedAt: this.now() };
    });
  }

  /** One more member, live in the registry; null when there is no such group or agent. Already in: no change. */
  addMember(id: string, agentId: string): Result {
    if (!safeAgentId(agentId)) return null;
    return this.change(id, (g, live) => {
      if (!live(agentId)) return null;
      return g.members.includes(agentId) ? 'same' : { ...g, members: [...g.members, agentId], updatedAt: this.now() };
    });
  }

  /** One member out; null when he is not in it. Never below two live members ('chat.group.err.members'). */
  removeMember(id: string, agentId: string): Result {
    return this.change(id, (g, live) => {
      if (!g.members.includes(agentId)) return null;
      const members = g.members.filter((m) => m !== agentId);
      if (members.filter((m) => live(m)).length < 2) return { error: 'chat.group.err.members' };
      return { ...g, members, updatedAt: this.now() };
    });
  }

  /** The owner read the group up to `at`; an older time never moves it back. */
  markRead(id: string, at: number): void {
    if (!finite(at)) return;
    this.change(id, (g) => (g.readAt ?? 0) >= at ? 'same' : { ...g, readAt: at });
  }

  /** Remove the group and its log. False when there was no such group (or it could not be written). */
  delete(id: string): boolean {
    try {
      const at = this.load();
      if (!at || !at.groups.some((g) => g.id === id)) return false;
      if (!this.save(at, at.groups.filter((g) => g.id !== id))) return false;
      try { rmSync(join(at.dir, `group-${id}.jsonl`), { force: true }); } catch (e) { noteFailure('group.deleteLog', e); }
      this.emit(id);
      return true;
    } catch (e) {
      noteFailure('group.delete', e);
      return false;
    }
  }

  /**
   * Everyone whose chat log may hold the group's replies: every member it keeps (one out of the registry too: his
   * past replies stay in the group) and anyone one of its sends went to. Empty when there is no such group.
   */
  readers(id: string): string[] {
    try {
      const g = this.load()?.groups.find((x) => x.id === id);
      if (!g) return [];
      const ids = new Set(g.members);
      for (const s of this.sends(id)) for (const m of Object.keys(s.sends)) if (safeAgentId(m)) ids.add(m);
      return [...ids];
    } catch (e) {
      noteFailure('group.readers', e);
      return [];
    }
  }

  /** The owner's messages to the group, oldest first (as appended). */
  sends(id: string): GroupSend[] {
    try {
      const at = this.load();
      if (!at || !at.groups.some((g) => g.id === id)) return [];
      let text = '';
      try { text = readFileSync(join(at.dir, `group-${id}.jsonl`), 'utf8'); } catch (e) {
        if ((e as { code?: unknown }).code !== 'ENOENT') noteFailure('group.sends', e);
        return [];
      }
      return text.split('\n').filter((l) => l.trim()).map(asSend).filter((s): s is GroupSend => !!s);
    } catch (e) {
      noteFailure('group.sends', e);
      return [];
    }
  }

  /** One more of the owner's group messages; the group's `updatedAt` becomes its time. False: no such group. */
  appendSend(id: string, send: GroupSend): boolean {
    try {
      const at = this.load();
      if (!at || !at.groups.some((g) => g.id === id)) return false;
      const file = join(at.dir, `group-${id}.jsonl`);
      let lead = '';
      // A line cut short by a crash is ended first, so the new one stays whole.
      try { const old = readFileSync(file, 'utf8'); if (old && !old.endsWith('\n')) lead = '\n'; } catch { /* none yet */ }
      appendFileSync(file, `${lead}${JSON.stringify(send)}\n`, 'utf8');
      // An older time (a clock set back) leaves updatedAt as it was; the message is in either way.
      if (at.groups.some((g) => g.id === id && g.updatedAt < send.at)) {
        this.save(at, at.groups.map((g) => g.id === id ? { ...g, updatedAt: send.at } : g));
      }
      this.emit(id);
      return true;
    } catch (e) {
      noteFailure('group.appendSend', e);
      return false;
    }
  }
}
