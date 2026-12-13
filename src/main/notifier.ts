/**
 * THE ONE DESKTOP NOTIFIER (owner, 2026-12-09: "the notifications are poor").
 *
 * Every toast the app shows goes through here, and so does every "the owner should know" event
 * the phone alerts (ntfy / Telegram) send: both listen to `emitAttention`. Before this the app
 * had four raw `new Notification({ title, body }).show()` calls: no click, no icon, no grouping,
 * no limit, and the Stop hook alone fired one for EVERY turn of EVERY agent (60 in the 26 hours
 * of hive log read on 9 Dec; 33 of them the manager's own turns).
 *
 * What a toast goes through, in order (Notifier.post):
 *   1. its category is on (Settings: needs you, done, problems, limits, info; info off by default);
 *   2. the same toast within DEDUPE_MS is dropped (also from the history);
 *   3. it lands in the in-app history (the inbox shows it as an alert until read);
 *   4. the master switch (`notifications`), quiet hours (needs-you may pass), and focus: no toast
 *      while the window is focused and already shows that thing; a needs-you toast still shows
 *      when focused, unless the inbox is open (a chat message's: unless its conversation is open);
 *   5. batching: the first of a category shows at once, more within BATCH_MS become one toast
 *      ("3 agents finished: Omar, Ali, Hoda"); and a cap of CAP_PER_MIN toasts a minute, the
 *      rest held and folded into the next batch.
 *
 * No electron import: the toast, the window, the config and the clock are deps
 * (notifierWiring.ts hands Electron's). test/notifier.test.cjs.
 */

/* ---- the events ------------------------------------------------------------ */

export type AttentionCategory = 'needsYou' | 'done' | 'problems' | 'limits' | 'info';
export const ATTENTION_CATEGORIES: readonly AttentionCategory[] = ['needsYou', 'done', 'problems', 'limits', 'info'];

export type AttentionKind =
  // needs you
  | 'approval' | 'question' | 'decision' | 'choice' | 'build-paused'
  // done
  | 'card-done' | 'build-done' | 'report' | 'voice-done'
  // problems
  | 'stuck' | 'crashed' | 'breaker' | 'ci-failed' | 'needs-fix' | 'hooks-down' | 'restart-needed'
  // limits
  | 'limit-hit' | 'twin-switch'
  // info
  | 'agent-finished' | 'agent-idle';

const CATEGORY_OF: Record<AttentionKind, AttentionCategory> = {
  approval: 'needsYou', question: 'needsYou', decision: 'needsYou', choice: 'needsYou', 'build-paused': 'needsYou',
  'card-done': 'done', 'build-done': 'done', report: 'done', 'voice-done': 'done',
  stuck: 'problems', crashed: 'problems', breaker: 'problems', 'ci-failed': 'problems', 'needs-fix': 'problems',
  'hooks-down': 'problems', 'restart-needed': 'problems',
  'limit-hit': 'limits', 'twin-switch': 'limits',
  'agent-finished': 'info', 'agent-idle': 'info'
};

export function categoryOf(kind: AttentionKind): AttentionCategory {
  return CATEGORY_OF[kind] ?? 'info';
}

/** Where a click goes. The renderer maps it onto its own navigation (useNotifyRouting). */
export type AttentionView = 'agent' | 'approval' | 'card' | 'inbox' | 'board' | 'fleet' | 'floor' | 'projects' | 'chat';
export interface AttentionTarget { view: AttentionView; agentId?: string; taskId?: string }

export interface AttentionEvent {
  kind: AttentionKind;
  /** The agent it is about (its id), and its display name when the source knows it. */
  agentId?: string;
  name?: string;
  /** A card it is about: its key (HAG-7). */
  taskId?: string;
  /** One line of detail. Cleaned before it is shown (cleanLine): never code, secrets or long text. */
  text?: string;
  /** A count for the kinds that have one (restart-needed). */
  count?: number;
  /** For a twin switch: whose work moved. */
  from?: string;
  /** A Full Build's project id. */
  project?: string;
  /** A limit hit with no twin left to take the work. */
  noTwin?: boolean;
  /** Two events with the same key within DEDUPE_MS are one. Default: kind, agent, card and text. */
  key?: string;
  /** Where a click goes; a default per kind otherwise (defaultTarget). */
  target?: AttentionTarget;
  /** The inbox already shows this thing (a question, mail to the person, a needs-a-fix notice):
   *  the in-app history keeps it but the inbox does not list it twice. */
  inInbox?: boolean;
  at?: number;
}

/* ---- the bus: one emit, every listener (desktop and phone) ------------------- */

type AttentionListener = (e: AttentionEvent & { at: number; category: AttentionCategory }) => void;
const listeners = new Set<AttentionListener>();

/** Listen to every attention event (the desktop notifier, the phone alerts). Returns the unsubscribe. */
export function onAttention(fn: AttentionListener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Tell the owner something. Every source calls this; never throws into the caller. */
export function emitAttention(e: AttentionEvent): void {
  if (!e || typeof e.kind !== 'string' || !(e.kind in CATEGORY_OF)) return;
  const ev = { ...e, at: typeof e.at === 'number' ? e.at : Date.now(), category: categoryOf(e.kind) };
  for (const l of [...listeners]) {
    try { l(ev); } catch { /* one listener never stops another */ }
  }
}

/* ---- the owner's settings ---------------------------------------------------- */

export interface QuietHours {
  on: boolean;
  /** 'HH:MM', local time. Start after end wraps midnight (22:00 to 08:00). */
  start: string;
  end: string;
  /** Needs-you toasts still come through in quiet hours. */
  allowNeedsYou: boolean;
}
export interface NotifyPrefs {
  categories: Record<AttentionCategory, boolean>;
  /** The default sound; a category without it is silent. */
  sound: Record<AttentionCategory, boolean>;
  quiet: QuietHours;
}

export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  categories: { needsYou: true, done: true, problems: true, limits: true, info: false },
  sound: { needsYou: true, done: false, problems: true, limits: false, info: false },
  quiet: { on: false, start: '22:00', end: '08:00', allowNeedsYou: true }
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** config.notify, cleaned: anything missing or wrong takes the default. */
export function notifyPrefsOf(raw: unknown): NotifyPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof NotifyPrefs, unknown>>;
  const flags = (v: unknown, d: Record<AttentionCategory, boolean>): Record<AttentionCategory, boolean> => {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const out = { ...d };
    for (const c of ATTENTION_CATEGORIES) if (typeof o[c] === 'boolean') out[c] = o[c] as boolean;
    return out;
  };
  const q = (r.quiet && typeof r.quiet === 'object' ? r.quiet : {}) as Partial<Record<keyof QuietHours, unknown>>;
  const d = DEFAULT_NOTIFY_PREFS.quiet;
  return {
    categories: flags(r.categories, DEFAULT_NOTIFY_PREFS.categories),
    sound: flags(r.sound, DEFAULT_NOTIFY_PREFS.sound),
    quiet: {
      on: typeof q.on === 'boolean' ? q.on : d.on,
      start: typeof q.start === 'string' && HHMM.test(q.start) ? q.start : d.start,
      end: typeof q.end === 'string' && HHMM.test(q.end) ? q.end : d.end,
      allowNeedsYou: typeof q.allowNeedsYou === 'boolean' ? q.allowNeedsYou : d.allowNeedsYou
    }
  };
}

function minutesOf(hhmm: string): number {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

/** Whether `when` (local time) falls in the quiet hours. Equal start and end is no quiet time. */
export function inQuietHours(q: QuietHours, when: Date): boolean {
  if (!q.on) return false;
  const s = minutesOf(q.start), e = minutesOf(q.end);
  if (s === e) return false;
  const now = when.getHours() * 60 + when.getMinutes();
  return s < e ? now >= s && now < e : now >= s || now < e;
}

/* ---- the words --------------------------------------------------------------- */

/** Flat keys under the locale's `notify` object (`title.approval`, `batch.done`, ...). */
export type NotifyStrings = Record<string, string>;

/** English, the same text as locales/en.json `notify` (the renderer sends the chosen language's). */
export const EN_NOTIFY_STRINGS: NotifyStrings = {
  'agent': 'An agent',
  'title.approval': '{{name}} needs your approval',
  'title.question': '{{name}} has a question',
  'title.decision': '{{name}} needs you',
  'title.choice': '{{name}} is waiting for your choice',
  'title.build-paused': 'Full Build paused',
  'title.card-done': '{{card}} done',
  'title.build-done': 'Full Build finished',
  'title.report': 'Final report ready',
  'title.voice-done': '{{name}} finished a task',
  'title.stuck': '{{name}} is stuck',
  'title.crashed': '{{name}} stopped unexpectedly',
  'title.breaker': '{{name}} stopped by the guardrail',
  'title.ci-failed': 'CI failed on {{card}}',
  'title.needs-fix': '{{name}} needs a fix',
  'title.hooks-down': 'Agent hooks are down',
  'title.restart-needed': 'Agents need a restart',
  'title.limit-hit': '{{name}} is out of plan',
  'title.twin-switch': '{{name}} took over',
  'title.agent-finished': '{{name}} finished',
  'title.agent-idle': '{{name}} is waiting',
  'body.approval': 'Waiting for a yes in its terminal.',
  'body.restart-needed': '{{count}} agent terminals did not survive sleep. Open them to resume.',
  'body.twin-switch': "{{from}}'s work moved to {{name}}.",
  'body.hooks-down': 'Every agent hook is allowed and no cost is recorded until this recovers.',
  'batch.needsYou': '{{count}} agents need you: {{names}}',
  'batch.done': '{{count}} agents finished: {{names}}',
  'batch.problems': '{{count}} problems: {{names}}',
  'batch.limits': '{{count}} plan limits: {{names}}',
  'batch.info': '{{count}} updates: {{names}}',
  'batch.more': '+{{count}} more',
  'batch.body': 'Open the app to see them all.'
};

/** The flat key map of a locale's `notify` object (nested `{ title: { approval } }` too). */
export function flattenNotifyStrings(raw: unknown): NotifyStrings {
  const out: NotifyStrings = {};
  const walk = (node: unknown, prefix: string): void => {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string') out[key] = v;
      else walk(v, key);
    }
  };
  walk(raw, '');
  return out;
}

function fill(tpl: string, vars: Record<string, string | number | undefined>): string {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => (vars[k] === undefined ? '' : String(vars[k])));
}

/** Things that look like a secret: provider keys, bearer tokens, long hex or base64 runs. */
const SECRET = /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[abpr]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_.-]+|[A-Fa-f0-9]{32,}|[A-Za-z0-9+/_-]{40,}={0,2})\b/g;
export const LINE_MAX = 120;

/** One short line for a toast: no code blocks or inline code, no secrets, no line breaks, at most `max` characters. */
export function cleanLine(s: unknown, max = LINE_MAX): string {
  if (typeof s !== 'string') return '';
  let t = s.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');
  t = t.replace(/(?:bearer|token|password|api[_-]?key|secret)\s*[:=]\s*\S+/gi, '[hidden]');
  t = t.replace(SECRET, '[hidden]');
  // The first line only: a toast is one line, and the rest of a message is for the app.
  t = (t.split(/\r?\n/).find((l) => l.trim()) ?? '').replace(/\s+/g, ' ').trim();
  if (t.length > max) t = `${t.slice(0, max - 1).trimEnd()}…`;
  return t;
}

function str(strings: NotifyStrings | null | undefined, key: string): string {
  const v = strings?.[key];
  return typeof v === 'string' && v ? v : EN_NOTIFY_STRINGS[key] ?? '';
}

function nameOf(e: AttentionEvent, strings: NotifyStrings | null | undefined): string {
  return cleanLine(e.name || e.agentId || '', 40) || str(strings, 'agent');
}

/** A toast's title and one-line body. */
export function wordsFor(e: AttentionEvent, strings?: NotifyStrings | null): { title: string; body: string } {
  const vars = { name: nameOf(e, strings), card: cleanLine(e.taskId ?? '', 24), count: e.count ?? '', from: cleanLine(e.from ?? '', 40) };
  const title = cleanLine(fill(str(strings, `title.${e.kind}`) || e.kind, vars), 64);
  const own = cleanLine(e.text);
  const fallback = str(strings, `body.${e.kind}`);
  const body = own || (fallback ? cleanLine(fill(fallback, vars)) : '');
  return { title, body };
}

/** One toast for several: "3 agents finished: Omar, Ali, Hoda" (the count is of who, not of events). */
export function batchWords(category: AttentionCategory, events: readonly AttentionEvent[], strings?: NotifyStrings | null): { title: string; body: string } {
  const names: string[] = [];
  for (const e of events) {
    const n = e.kind === 'card-done' && !e.name && !e.agentId ? cleanLine(e.taskId ?? '', 24) : nameOf(e, strings);
    if (n && !names.includes(n)) names.push(n);
  }
  const shown = names.slice(0, 3).join(', ');
  const more = names.length > 3 ? ` ${fill(str(strings, 'batch.more'), { count: names.length - 3 })}` : '';
  const title = cleanLine(fill(str(strings, `batch.${category}`), { count: names.length || events.length, names: shown + more }), 80);
  return { title, body: str(strings, 'batch.body') };
}

/** Where a click on this kind goes when the source names no target. */
export function defaultTarget(e: AttentionEvent): AttentionTarget {
  const agent = (view: AttentionView): AttentionTarget => (e.agentId ? { view, agentId: e.agentId } : { view: 'inbox' });
  switch (e.kind) {
    case 'approval': return agent('approval');
    case 'question': case 'decision': case 'choice': return { view: 'inbox' };
    case 'card-done': case 'ci-failed': return e.taskId ? { view: 'card', taskId: e.taskId } : { view: 'board' };
    case 'build-paused': case 'build-done': return { view: 'projects' };
    case 'limit-hit': return { view: 'fleet' };
    case 'hooks-down': case 'restart-needed': return { view: 'inbox' };
    default: return agent('agent');
  }
}

/* ---- the notifier -------------------------------------------------------------- */

export const DEDUPE_MS = 2 * 60_000;
export const BATCH_MS = 4_000;
export const CAP_PER_MIN = 6;
export const HISTORY_MAX = 100;

/** What the focused window shows now (the renderer reports it on every change). */
export interface WindowView {
  focused: boolean;
  /** The nav view ('workspace', 'board', 'inbox', ...). */
  view?: string;
  agentId?: string;
  /** The card whose detail is open. */
  taskId?: string;
  /** The inbox region or view is on screen. */
  inboxOpen?: boolean;
}

/** One entry of the in-app history (the bell / inbox). */
export interface NoticeRecord {
  id: string;
  at: number;
  kind: AttentionKind;
  category: AttentionCategory;
  title: string;
  body: string;
  target: AttentionTarget;
  read: boolean;
  inInbox: boolean;
  agentId?: string;
  /** The agent's display name, for a batch line. */
  name?: string;
  taskId?: string;
}

export interface ToastSpec {
  /** The id a click reports back (the first record's, or a batch's own). */
  id: string;
  title: string;
  body: string;
  silent: boolean;
  category: AttentionCategory;
  target: AttentionTarget;
  /** The history records this toast covers: a click marks them read. */
  ids: string[];
}

export interface NotifierDeps {
  show(t: ToastSpec): void;
  config(): { notifications?: unknown; notify?: unknown } | null;
  window(): WindowView;
  strings(): NotifyStrings | null;
  /** The history changed (sent to the windows). */
  changed?(): void;
  now?(): number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(h: unknown): void;
}

interface Bucket { items: NoticeRecord[]; timer: unknown; lastShown: number }

/** Whether the focused window already shows what this target points at. */
export function showing(w: WindowView, t: AttentionTarget): boolean {
  switch (t.view) {
    case 'agent': case 'approval': return w.view === 'workspace' && !!t.agentId && w.agentId === t.agentId;
    case 'card': return !!t.taskId && w.taskId === t.taskId;
    case 'chat': return w.view === 'chat' && !!t.agentId && w.agentId === t.agentId;
    case 'inbox': return w.view === 'inbox' || w.inboxOpen === true;
    default: return w.view === t.view;
  }
}

const BATCH_TARGET: Record<AttentionCategory, AttentionTarget> = {
  needsYou: { view: 'inbox' }, done: { view: 'board' }, problems: { view: 'inbox' }, limits: { view: 'fleet' }, info: { view: 'floor' }
};

export class Notifier {
  private readonly records: NoticeRecord[] = [];
  private readonly seen = new Map<string, number>();
  private readonly buckets = new Map<AttentionCategory, Bucket>();
  private readonly shownAt: number[] = [];
  private seq = 0;

  constructor(private readonly deps: NotifierDeps) {}

  private now(): number { return this.deps.now ? this.deps.now() : Date.now(); }
  private setTimer(fn: () => void, ms: number): unknown {
    if (this.deps.setTimer) return this.deps.setTimer(fn, ms);
    const h = setTimeout(fn, ms);
    (h as { unref?: () => void }).unref?.();
    return h;
  }
  private clearTimer(h: unknown): void {
    if (this.deps.clearTimer) this.deps.clearTimer(h);
    else clearTimeout(h as ReturnType<typeof setTimeout>);
  }
  private prefs(): NotifyPrefs {
    try { return notifyPrefsOf(this.deps.config()?.notify); } catch { return DEFAULT_NOTIFY_PREFS; }
  }
  private master(): boolean {
    try { return this.deps.config()?.notifications === true; } catch { return false; }
  }
  private changed(): void { try { this.deps.changed?.(); } catch { /* window gone */ } }

  /** Take one event. Returns its history record, or null when it was dropped (category off, duplicate). */
  post(e: AttentionEvent): NoticeRecord | null {
    if (!e || !(e.kind in CATEGORY_OF)) return null;
    const now = this.now();
    const category = categoryOf(e.kind);
    const prefs = this.prefs();
    if (!prefs.categories[category]) return null;

    const key = e.key ?? [e.kind, e.agentId ?? '', e.taskId ?? '', cleanLine(e.text)].join('|');
    const last = this.seen.get(key);
    if (last !== undefined && now - last < DEDUPE_MS) return null;
    this.seen.set(key, now);
    if (this.seen.size > 500) for (const [k, at] of this.seen) if (now - at >= DEDUPE_MS) this.seen.delete(k);

    let strings: NotifyStrings | null = null;
    try { strings = this.deps.strings(); } catch { strings = null; }
    const { title, body } = wordsFor(e, strings);
    const target = e.target ?? defaultTarget(e);
    const rec: NoticeRecord = {
      id: `n${now.toString(36)}-${(++this.seq).toString(36)}`, at: now, kind: e.kind, category, title, body, target,
      read: false, inInbox: e.inInbox === true,
      ...(e.agentId ? { agentId: e.agentId } : {}), ...(e.name ? { name: e.name } : {}), ...(e.taskId ? { taskId: e.taskId } : {})
    };
    this.records.unshift(rec);
    if (this.records.length > HISTORY_MAX) this.records.length = HISTORY_MAX;
    this.changed();

    if (!this.master()) return rec;
    if (inQuietHours(prefs.quiet, new Date(now)) && !(category === 'needsYou' && prefs.quiet.allowNeedsYou)) return rec;
    let w: WindowView = { focused: false };
    try { w = this.deps.window() ?? w; } catch { /* no window: show */ }
    // A chat message (needs-you too) is seen when its conversation is open.
    const seen = category === 'needsYou' && target.view !== 'chat' ? (w.inboxOpen === true || w.view === 'inbox') : showing(w, target);
    if (w.focused && seen) return rec;

    this.enqueue(category, rec);
    return rec;
  }

  private bucket(c: AttentionCategory): Bucket {
    let b = this.buckets.get(c);
    if (!b) { b = { items: [], timer: null, lastShown: -Infinity }; this.buckets.set(c, b); }
    return b;
  }

  private capWait(now: number): number {
    while (this.shownAt.length && now - this.shownAt[0] >= 60_000) this.shownAt.shift();
    return this.shownAt.length < CAP_PER_MIN ? 0 : this.shownAt[0] + 60_000 - now;
  }

  private enqueue(c: AttentionCategory, rec: NoticeRecord): void {
    const b = this.bucket(c);
    const now = this.now();
    if (!b.timer && now - b.lastShown >= BATCH_MS && this.capWait(now) === 0) {
      this.showNow(c, [rec]);
      b.timer = this.setTimer(() => this.flush(c), BATCH_MS);
      return;
    }
    b.items.push(rec);
    if (!b.timer) b.timer = this.setTimer(() => this.flush(c), Math.max(BATCH_MS - (now - b.lastShown), this.capWait(now), 1));
  }

  private flush(c: AttentionCategory): void {
    const b = this.bucket(c);
    b.timer = null;
    // Read ones are gone from the toast too: the person already saw them in the app.
    b.items = b.items.filter((r) => !r.read);
    if (!b.items.length) return;
    const wait = this.capWait(this.now());
    if (wait > 0) { b.timer = this.setTimer(() => this.flush(c), wait); return; }
    const items = b.items;
    b.items = [];
    this.showNow(c, items);
    b.timer = this.setTimer(() => this.flush(c), BATCH_MS);
  }

  private showNow(c: AttentionCategory, items: NoticeRecord[]): void {
    const now = this.now();
    const b = this.bucket(c);
    b.lastShown = now;
    this.shownAt.push(now);
    const prefs = this.prefs();
    let spec: ToastSpec;
    if (items.length === 1) {
      const r = items[0];
      spec = { id: r.id, title: r.title, body: r.body, silent: !prefs.sound[c], category: c, target: r.target, ids: [r.id] };
    } else {
      let strings: NotifyStrings | null = null;
      try { strings = this.deps.strings(); } catch { strings = null; }
      const evs: AttentionEvent[] = items.map((r) => ({ kind: r.kind, agentId: r.agentId, taskId: r.taskId, name: r.name }));
      const words = batchWords(c, evs, strings);
      const agents = new Set(items.map((r) => r.agentId ?? ''));
      // One agent: its target. Several, all chat messages: the chat. Else the category's view.
      const one = agents.size === 1 && !agents.has('') ? items[0].target
        : items.every((r) => r.target.view === 'chat') ? { view: 'chat' as const } : BATCH_TARGET[c];
      spec = { id: `b${now.toString(36)}-${(++this.seq).toString(36)}`, title: words.title, body: words.body, silent: !prefs.sound[c], category: c, target: one, ids: items.map((r) => r.id) };
    }
    try { this.deps.show(spec); } catch { /* a toast is best effort */ }
  }

  /** The history, newest first. */
  history(): NoticeRecord[] { return this.records.map((r) => ({ ...r, target: { ...r.target } })); }

  unreadCount(): number { return this.records.filter((r) => !r.read).length; }

  /** Mark records read: by id, or all of them. */
  markRead(ids: readonly string[] | 'all'): number {
    let n = 0;
    const want = ids === 'all' ? null : new Set(ids);
    for (const r of this.records) if (!r.read && (!want || want.has(r.id))) { r.read = true; n++; }
    if (n) this.changed();
    return n;
  }

  /** A toast was clicked: its records are read; returns where to go. */
  click(t: Pick<ToastSpec, 'ids' | 'target'>): AttentionTarget {
    this.markRead(t.ids);
    return t.target;
  }

  /** Stop every timer (quit, tests). */
  dispose(): void {
    for (const b of this.buckets.values()) if (b.timer) { this.clearTimer(b.timer); b.timer = null; }
  }
}
