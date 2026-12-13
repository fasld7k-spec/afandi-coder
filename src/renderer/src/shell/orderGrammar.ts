// The grammar of the order line (redesign 2026-12, blueprint 3.11). Pure: no
// React, no store, no window, so test/order-grammar.test.cjs drives it through
// load-ts.
//
//   plain text           -> Eng. Sayed, as a request
//   @name text           -> that agent's own queue (unknown name: Sayed, with a warning)
//   #project text        -> the project's id rides along
//   /command args        -> a command (/meeting, /hire, /board, /inbox ...)
//   //text               -> plain text that starts with one '/'
//
// Names match Arabic or Latin, ignoring case and diacritics, with أ/إ/آ/ٱ->ا,
// ة->ه and ى->ي, and '_' standing for a space (so @Eng._Sayed and #موقع_حصتي work).

export type OrderIntent = 'request' | 'query' | 'inform';

export type OrderTarget =
  | { kind: 'god' }
  | { kind: 'agent'; id: string }
  | { kind: 'unknownAgent'; name: string };

export type OrderCommandName =
  | 'meeting' | 'hire' | 'settings'
  | 'floor' | 'chat' | 'board' | 'fleet' | 'inbox' | 'knowledge' | 'journal' | 'machines' | 'projects';

export interface OrderCommand {
  name: OrderCommandName;
  args: string;
}

export type OrderWarning =
  | { code: 'unknownAgent'; name: string }
  | { code: 'unknownProject'; name: string }
  | { code: 'unknownCommand'; name: string }
  /** The order skips Sayed and goes straight to someone he plans for. */
  | { code: 'managed'; id: string }
  /** A second @name: only the first one routes, the rest stay in the text. */
  | { code: 'extraMention'; name: string };

export interface OrderAgentRef {
  id: string;
  name: string;
  /** Sayed plans this agent's work (not on hold, not Sayed himself). */
  managed?: boolean;
}

export interface OrderProjectRef {
  id: string;
  name: string;
}

export interface OrderContext {
  agents: readonly OrderAgentRef[];
  projects: readonly OrderProjectRef[];
  /** The agent whose workspace is open: the default target when the text names nobody. */
  selectedAgentId?: string;
  godId: string;
  /** The intent chip, when the person picked one; it wins over the default. */
  intent?: OrderIntent;
  /** The project lens: attached when the text names no #project. */
  lensProjectId?: string;
}

export interface ParsedOrder {
  target: OrderTarget;
  intent: OrderIntent;
  projectId?: string;
  command?: OrderCommand;
  /** What is sent: the text without the leading @name / #project (or a command's args). */
  body: string;
  warnings: OrderWarning[];
  /** True when the text itself named the target (@name), not the default. */
  explicitTarget: boolean;
}

/* ---- normalising --------------------------------------------------------- */

// Arabic harakat, tanween, shadda, sukun, superscript alef, Quranic marks, tatweel.
const ARABIC_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۜ۟-۪ۨ-ۭـ]/g;
const LATIN_MARKS = /[̀-ͯ]/g;

/** The form two names are compared in. */
export function normalizeName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(LATIN_MARKS, '')
    .replace(ARABIC_MARKS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase()
    .replace(/[_\s]+/g, ' ')
    .trim();
}

/* ---- commands ------------------------------------------------------------ */

const COMMAND_ALIASES: Record<OrderCommandName, readonly string[]> = {
  meeting: ['meeting', 'meet', 'اجتماع'],
  hire: ['hire', 'وظف', 'توظيف'],
  settings: ['settings', 'اعدادات', 'الاعدادات'],
  floor: ['floor', 'office', 'دور', 'الدور', 'مكتب', 'المكتب'],
  chat: ['chat', 'شات', 'الشات', 'دردشه', 'الدردشه', 'محادثه', 'المحادثه'],
  board: ['board', 'tasks', 'لوحه', 'اللوحه', 'مهام', 'المهام'],
  inbox: ['inbox', 'وارد', 'الوارد'],
  fleet: ['fleet', 'team', 'employees', 'اسطول', 'الاسطول', 'فريق', 'الفريق', 'موظفين', 'الموظفين'],
  knowledge: ['knowledge', 'memory', 'معرفه', 'المعرفه', 'ذاكره', 'الذاكره'],
  journal: ['journal', 'activity', 'يوميات', 'اليوميات', 'سجل', 'السجل', 'دفتر', 'الدفتر'],
  machines: ['machines', 'devices', 'اجهزه', 'الاجهزه'],
  // A tab of the team (store navigate opens it), not a place of its own.
  projects: ['projects', 'مشاريع', 'المشاريع']
};

const COMMAND_BY_ALIAS: ReadonlyMap<string, OrderCommandName> = (() => {
  const m = new Map<string, OrderCommandName>();
  for (const [name, aliases] of Object.entries(COMMAND_ALIASES) as Array<[OrderCommandName, readonly string[]]>) {
    for (const a of aliases) m.set(normalizeName(a), name);
  }
  return m;
})();

/** The command a typed word stands for, or null. */
export function commandFor(word: string): OrderCommandName | null {
  return COMMAND_BY_ALIAS.get(normalizeName(word)) ?? null;
}

/** Commands that only move the stage to a view: every place of the office
 *  (railModel OFFICE_PLACES), and Projects, the team's tab. */
export const VIEW_COMMANDS: ReadonlySet<OrderCommandName> = new Set<OrderCommandName>(
  ['floor', 'chat', 'board', 'fleet', 'inbox', 'knowledge', 'journal', 'machines', 'projects']
);

/* ---- leading @name / #project -------------------------------------------- */

/** Punctuation that may follow a name without being part of it: "@Ali: do it". */
const TRAILING_PUNCT = /[.:,،؛;!?؟]+$/;
const MAX_NAME_WORDS = 6;

interface Words { words: string[]; rest: (k: number) => string }

/** Split `s` (no leading sigil) into its first words, keeping a way back to the text after k of them. */
function wordsOf(s: string): Words {
  const re = /\S+/g;
  const words: string[] = [];
  const ends: number[] = [];
  let m: RegExpExecArray | null;
  while (words.length < MAX_NAME_WORDS && (m = re.exec(s)) !== null) {
    words.push(m[0]);
    ends.push(m.index + m[0].length);
  }
  return { words, rest: (k) => (k <= 0 ? s : s.slice(ends[k - 1])) };
}

interface NameMatch<T> { item: T | null; name: string; rest: string }

/**
 * The longest run of leading words that names an item (by name or by id).
 * With none, the first word (less trailing punctuation) is the unknown name.
 */
function matchLeadingName<T extends { id: string; name: string }>(s: string, items: readonly T[]): NameMatch<T> {
  const { words, rest } = wordsOf(s);
  if (words.length === 0) return { item: null, name: '', rest: s };
  const byName = new Map<string, T>();
  const byId = new Map<string, T>();
  for (const it of items) {
    const n = normalizeName(it.name);
    if (n && !byName.has(n)) byName.set(n, it);
    byId.set(it.id.toLowerCase(), it);
  }
  for (let k = words.length; k >= 1; k--) {
    const raw = words.slice(0, k).join(' ');
    for (const cand of [raw, raw.replace(TRAILING_PUNCT, '')]) {
      const hit = byName.get(normalizeName(cand)) ?? (k === 1 ? byId.get(cand.toLowerCase()) : undefined);
      if (hit && cand.length > 0) return { item: hit, name: cand, rest: rest(k) };
    }
  }
  return { item: null, name: words[0].replace(TRAILING_PUNCT, ''), rest: rest(1) };
}

/* ---- the parser ---------------------------------------------------------- */

function defaultIntent(ctx: OrderContext): OrderIntent {
  return ctx.intent ?? 'request';
}

function targetOf(agent: OrderAgentRef, ctx: OrderContext): OrderTarget {
  return agent.id === ctx.godId ? { kind: 'god' } : { kind: 'agent', id: agent.id };
}

function managedWarning(target: OrderTarget, ctx: OrderContext): OrderWarning[] {
  if (target.kind !== 'agent') return [];
  const a = ctx.agents.find((x) => x.id === target.id);
  return a?.managed ? [{ code: 'managed', id: a.id }] : [];
}

/** Read one order. Never throws; empty text gives an empty body to Sayed. */
export function parseOrder(text: string, ctx: OrderContext): ParsedOrder {
  const warnings: OrderWarning[] = [];
  const intent = defaultIntent(ctx);
  let s = (text ?? '').replace(/^\s+/, '');

  // '//' escapes a leading slash: plain text.
  if (s.startsWith('//')) {
    return withDefaults(s.slice(1).trim(), ctx, warnings, intent, false, undefined);
  }

  // A command.
  if (s.startsWith('/')) {
    const m = /^\/(\S*)\s*([\s\S]*)$/.exec(s);
    const word = m ? m[1] : '';
    const name = word ? commandFor(word) : null;
    if (name) {
      let args = (m ? m[2] : '').trim();
      let projectId: string | undefined;
      // "/meeting #site" names the project the command is about.
      if (args.startsWith('#')) {
        const pm = matchLeadingName(args.slice(1), ctx.projects);
        if (pm.item) projectId = pm.item.id;
        else if (pm.name) warnings.push({ code: 'unknownProject', name: pm.name });
        args = pm.rest.trim();
      }
      if (projectId === undefined && ctx.lensProjectId) projectId = ctx.lensProjectId;
      const out: ParsedOrder = { target: { kind: 'god' }, intent, command: { name, args }, body: args, warnings, explicitTarget: false };
      if (projectId !== undefined) out.projectId = projectId;
      return out;
    }
    // Not a command: it goes to Sayed as the words typed, with a note.
    warnings.push({ code: 'unknownCommand', name: word });
    return withDefaults(s.trim(), ctx, warnings, intent, false, undefined, true);
  }

  // Leading @name and #project, in either order, at most one of each.
  let target: OrderTarget | undefined;
  let projectId: string | undefined;
  let sawSigil = false;
  for (let guard = 0; guard < 2; guard++) {
    if (target === undefined && s.startsWith('@') && s.length > 1 && !/^\s/.test(s.slice(1))) {
      sawSigil = true;
      const am = matchLeadingName(s.slice(1), ctx.agents);
      if (am.item) target = targetOf(am.item, ctx);
      else {
        target = { kind: 'unknownAgent', name: am.name };
        warnings.push({ code: 'unknownAgent', name: am.name });
      }
      s = am.rest.replace(/^\s+/, '');
      continue;
    }
    if (projectId === undefined && s.startsWith('#') && s.length > 1 && !/^\s/.test(s.slice(1))) {
      sawSigil = true;
      const pm = matchLeadingName(s.slice(1), ctx.projects);
      if (pm.item) projectId = pm.item.id;
      else warnings.push({ code: 'unknownProject', name: pm.name });
      // An unknown #word is dropped from the body too: it was meant as a tag.
      projectId = projectId ?? '';
      s = pm.rest.replace(/^\s+/, '');
      continue;
    }
    break;
  }
  if (projectId === '') projectId = undefined;

  // A second leading @name does not fan out; say so.
  if (target !== undefined && s.startsWith('@') && s.length > 1) {
    const second = matchLeadingName(s.slice(1), ctx.agents);
    if (second.name) warnings.push({ code: 'extraMention', name: second.name });
  }

  return withDefaults(s.trim(), ctx, warnings, intent, sawSigil, target, false, projectId);
}

function withDefaults(
  body: string,
  ctx: OrderContext,
  warnings: OrderWarning[],
  intent: OrderIntent,
  sawSigil: boolean,
  target: OrderTarget | undefined,
  forceGod = false,
  projectId?: string
): ParsedOrder {
  let resolved: OrderTarget;
  const explicitTarget = target !== undefined;
  if (target !== undefined) resolved = target;
  else if (forceGod || sawSigil) resolved = { kind: 'god' };
  else {
    // In a workspace the open agent is who the person is talking to.
    const sel = ctx.selectedAgentId ? ctx.agents.find((a) => a.id === ctx.selectedAgentId) : undefined;
    resolved = sel ? targetOf(sel, ctx) : { kind: 'god' };
  }
  warnings.push(...managedWarning(resolved, ctx));
  const out: ParsedOrder = { target: resolved, intent, body, warnings, explicitTarget };
  const pid = projectId ?? ctx.lensProjectId;
  if (pid) out.projectId = pid;
  return out;
}

/* ---- receipts: which tickets an order became ----------------------------- */

export interface OrderReceiptIn {
  id: string;
  at: string;
  target: { kind: 'god' } | { kind: 'agent'; id: string };
  taskIds?: string[];
}

export interface TaskLite {
  id: string;
  createdAt: string;
  assignee?: string;
  status: string;
}

/** How long after an order a new card may still be its result. */
export const RECEIPT_WINDOW_MS = 30 * 60 * 1000;
export const RECEIPT_MAX_TICKETS = 3;

function ms(iso: string): number {
  const n = Date.parse(iso);
  return Number.isFinite(n) ? n : NaN;
}

/** Same lane: Sayed's orders follow each other; an agent's follow that agent's. */
function sameLane(a: OrderReceiptIn['target'], b: OrderReceiptIn['target']): boolean {
  if (a.kind === 'god') return b.kind === 'god';
  return b.kind === 'agent' && b.id === a.id;
}

/**
 * The cards each order most likely became. Recorded `taskIds` win. Otherwise
 * a card counts when it was made after the order, before the next order in the
 * same lane (Sayed's, or that agent's) and within RECEIPT_WINDOW_MS; for an
 * agent's own queue it must also be assigned to that agent. A card is given to
 * one order only, direct orders first (their match is the surer one). Returns
 * order id -> cards, oldest first.
 */
export function ticketsForOrders(orders: readonly OrderReceiptIn[], tasks: readonly TaskLite[]): Map<string, TaskLite[]> {
  const out = new Map<string, TaskLite[]>();
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  const sorted = [...orders].filter((o) => Number.isFinite(ms(o.at))).sort((a, b) => ms(a.at) - ms(b.at));
  const taken = new Set<string>();
  for (const o of orders) {
    for (const id of o.taskIds ?? []) taken.add(id);
  }
  const datedTasks = tasks
    .filter((t) => Number.isFinite(ms(t.createdAt)))
    .sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
  const pass = (wantGod: boolean): void => {
    for (let i = 0; i < sorted.length; i++) {
      const o = sorted[i];
      if ((o.target.kind === 'god') !== wantGod) continue;
      if (o.taskIds && o.taskIds.length > 0) {
        out.set(o.id, o.taskIds.map((id) => byId.get(id)).filter((t): t is TaskLite => !!t));
        continue;
      }
      const from = ms(o.at);
      let until = from + RECEIPT_WINDOW_MS;
      for (let j = i + 1; j < sorted.length; j++) {
        if (sameLane(o.target, sorted[j].target)) { until = Math.min(until, ms(sorted[j].at)); break; }
      }
      const assignee = o.target.kind === 'agent' ? o.target.id : undefined;
      const found: TaskLite[] = [];
      for (const t of datedTasks) {
        if (found.length >= RECEIPT_MAX_TICKETS) break;
        const at = ms(t.createdAt);
        if (at < from || at >= until || taken.has(t.id)) continue;
        if (assignee !== undefined && t.assignee !== assignee) continue;
        found.push(t);
        taken.add(t.id);
      }
      out.set(o.id, found);
    }
  };
  pass(false);
  pass(true);
  return out;
}
