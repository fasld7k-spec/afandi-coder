// Eng. Sayed's current plan, as the plan ribbon draws it (blueprint 3.1 / 6.6).
//
// The hive keeps no structured plan: board.md is freeform and tasks.json is a
// kanban. Sayed's rule 11 ("plan first") makes him write the plan as a short
// numbered list, to the person and in his dispatches, so the ribbon reads the
// newest message of his that holds one, and falls back to a "plan" section of
// board.md. His answers to the person are on his screen now (the chat), not in
// mail: his chat's finish and reply texts count as messages to the human
// (chatPlanMessages). Pure data, no React and no store, so
// test/plan-model.test.cjs can drive it through load-ts.

import type { ChatEntry } from '@shared/chatLog';

export interface PlanStep {
  /** 1-based, as written. */
  n: number;
  /** The step's own line, without its number and done mark. */
  text: string;
  done: boolean;
  /** The agent who owns it, when one is named (or the message went to one). */
  ownerId?: string;
}

export interface Plan {
  source: 'message' | 'board';
  /** The message subject, when it had one. */
  title?: string;
  steps: PlanStep[];
  /** Epoch ms the plan was written (0 for the board, which keeps no time). */
  at: number;
  /** The message it came from. */
  messageId?: string;
}

export interface PlanAgent { id: string; name: string }

export interface PlanMessage {
  id: string;
  from: string;
  to: string;
  subject?: string;
  body: string;
  created_at?: string;
  direction?: 'inbox' | 'outbox';
}

/** A list needs this many steps to be a plan, not a stray "1." */
export const MIN_PLAN_STEPS = 2;

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function toAsciiDigits(s: string): string {
  let out = '';
  for (const ch of s) {
    const a = ARABIC_DIGITS.indexOf(ch);
    const p = PERSIAN_DIGITS.indexOf(ch);
    out += a >= 0 ? String(a) : p >= 0 ? String(p) : ch;
  }
  return out;
}

/* "1. x", "1) x", "1 - x", "١. x", "**1.** x", "Step 1: x", "### 1. x" */
const STEP_RE = /^\s{0,3}(?:#{1,6}\s*)?(?:\*\*)?(?:step\s+|خطوة\s+)?([0-9٠-٩۰-۹]{1,2})(?:\*\*)?\s*[.)\-:–—]\s*(?:\*\*)?\s*(.+?)\s*$/i;
const DONE_LEAD_RE = /^(?:\[[xX✓✔]\]|✓|✔|✅|☑)\s*/;
const TODO_LEAD_RE = /^\[\s?\]\s*/;
const DONE_TAIL_RE = /\s*[([]\s*(?:done|finished|complete|completed|تم|خلص|خلصت|منتهي)\s*[)\]]\s*$|\s*[—–-]\s*(?:done|تم)\s*$|\s*(?:✓|✔|✅)\s*$/i;
const STRIKE_RE = /^~~(.+)~~$/;

/** One line as a numbered step, or null. */
export function parseStepLine(line: string): { n: number; text: string; done: boolean } | null {
  const m = STEP_RE.exec(line);
  if (!m) return null;
  const n = Number(toAsciiDigits(m[1]));
  if (!Number.isFinite(n) || n < 1) return null;
  let text = m[2].trim();
  let done = false;
  if (DONE_LEAD_RE.test(text)) { done = true; text = text.replace(DONE_LEAD_RE, ''); }
  else text = text.replace(TODO_LEAD_RE, '');
  if (DONE_TAIL_RE.test(text)) { done = true; text = text.replace(DONE_TAIL_RE, ''); }
  const strike = STRIKE_RE.exec(text.trim());
  if (strike) { done = true; text = strike[1]; }
  text = text.replace(/\*\*/g, '').trim();
  if (!text) return null;
  return { n, text, done };
}

/**
 * Every numbered list in `text` that runs 1, 2, 3... (blank lines, indented
 * lines and bullets under a step stay inside the list; any other line ends
 * it). Lists shorter than MIN_PLAN_STEPS are dropped.
 */
export function numberedLists(text: string): Array<Array<{ n: number; text: string; done: boolean }>> {
  const lists: Array<Array<{ n: number; text: string; done: boolean }>> = [];
  let cur: Array<{ n: number; text: string; done: boolean }> = [];
  const close = () => {
    if (cur.length >= MIN_PLAN_STEPS) lists.push(cur);
    cur = [];
  };
  for (const raw of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const step = parseStepLine(raw);
    if (step) {
      if (cur.length > 0 && step.n === cur[cur.length - 1].n + 1) { cur.push(step); continue; }
      close();
      if (step.n === 1) cur.push(step);
      continue;
    }
    if (cur.length === 0) continue;
    // Inside a list: a blank line, an indented line or a bullet belongs to the step.
    if (raw.trim() === '' || /^\s+\S/.test(raw) || /^\s*[-*•·]\s/.test(raw)) continue;
    close();
  }
  close();
  return lists;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Where `needle` stands as a whole word in `hay` (letters of any script count), or -1. */
function wordIndex(hay: string, needle: string): number {
  if (!needle) return -1;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])(@?)${escapeRe(needle)}(?=$|[^\\p{L}\\p{N}_])`, 'iu');
  const m = re.exec(hay);
  return m ? m.index + m[1].length : -1;
}

/**
 * The agent a step names first (by @id, @name or the name as a whole word).
 * At the same place the longer name wins ("Ali Hassan" over "Ali").
 */
export function ownerOf(text: string, agents: readonly PlanAgent[]): string | undefined {
  let best: { at: number; len: number; id: string } | undefined;
  for (const a of agents) {
    for (const key of [a.name, a.id]) {
      const k = key?.trim();
      if (!k) continue;
      const at = wordIndex(text, k);
      if (at < 0) continue;
      if (!best || at < best.at || (at === best.at && k.length > best.len)) best = { at, len: k.length, id: a.id };
    }
  }
  return best?.id;
}

function stepsOf(list: Array<{ n: number; text: string; done: boolean }>, agents: readonly PlanAgent[], fallbackOwner?: string): PlanStep[] {
  return list.map((s) => {
    const ownerId = ownerOf(s.text, agents) ?? fallbackOwner;
    return ownerId ? { ...s, ownerId } : { ...s };
  });
}

function timeOf(iso: string | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
}

/** The last section of board.md whose heading says plan (or خطة), as its numbered list. */
export function boardPlanList(board: string): Array<{ n: number; text: string; done: boolean }> | null {
  const lines = String(board ?? '').replace(/\r\n?/g, '\n').split('\n');
  let found: Array<{ n: number; text: string; done: boolean }> | null = null;
  for (let i = 0; i < lines.length; i++) {
    const h = /^\s{0,3}#{1,6}\s+(.*)$/.exec(lines[i]);
    if (!h || !/\bplan\b|خط(?:ة|ه|تي)/i.test(h[1])) continue;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = /^\s{0,3}(#{1,6})\s+/.exec(lines[j]);
      // A step written as a heading ("### 1. x") stays in the section.
      if (next && !parseStepLine(lines[j])) break;
      body.push(lines[j]);
    }
    const lists = numberedLists(body.join('\n'));
    if (lists.length > 0) found = lists[0];
  }
  return found;
}

export interface PickPlanInput {
  messages: readonly PlanMessage[];
  /** Every id the orchestrator writes as (his agent id, and 'god'). */
  godIds: readonly string[];
  board?: string;
  agents: readonly PlanAgent[];
  now: number;
  /** A plan older than this is not "current". Default 48 hours. */
  maxAgeMs?: number;
}

export const PLAN_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/**
 * The manager's chat as plan messages: each finish (its whole last reply; its short words only when they are not
 * cut) and each steered reply, written by `godId` to the human at the entry's time. Other entries are not his words.
 */
export function chatPlanMessages(entries: readonly ChatEntry[], godId: string): PlanMessage[] {
  const out: PlanMessage[] = [];
  for (const e of entries) {
    let body = '';
    if (e.kind === 'finish') body = e.text ?? (e.words.endsWith('…') ? '' : e.words);
    else if (e.kind === 'reply') body = e.text;
    if (!body.trim() || !Number.isFinite(e.at)) continue;
    out.push({ id: `chat:${e.id}`, from: godId, to: 'human', body, created_at: new Date(e.at).toISOString(), direction: 'outbox' });
  }
  return out;
}

/** Ids that never own a step: the person and the floor. */
const NOT_AN_OWNER = new Set(['human', 'broadcast', 'system', '']);

/**
 * Sayed's current plan: the newest message he wrote that holds a numbered
 * list (its last list), else the plan section of board.md, else null. A step
 * that names nobody belongs to the agent the message went to.
 */
export function pickPlan(input: PickPlanInput): Plan | null {
  const gods = new Set(input.godIds.filter(Boolean));
  const maxAge = input.maxAgeMs ?? PLAN_MAX_AGE_MS;
  const known = new Set(input.agents.map((a) => a.id));
  const mine = input.messages
    .filter((m) => m && gods.has(m.from) && m.direction !== 'inbox')
    .map((m) => ({ m, at: timeOf(m.created_at) }))
    .sort((a, b) => b.at - a.at);
  for (const { m, at } of mine) {
    if (at > 0 && input.now - at > maxAge) break;
    const lists = numberedLists(m.body);
    if (lists.length === 0) continue;
    const to = String(m.to ?? '');
    const fallback = !NOT_AN_OWNER.has(to) && !gods.has(to) && known.has(to) ? to : undefined;
    const plan: Plan = {
      source: 'message',
      steps: stepsOf(lists[lists.length - 1], input.agents, fallback),
      at,
      messageId: m.id
    };
    const title = m.subject?.trim();
    if (title) plan.title = title;
    return plan;
  }
  const list = input.board ? boardPlanList(input.board) : null;
  if (list) return { source: 'board', steps: stepsOf(list, input.agents), at: 0 };
  return null;
}

/** How far along: done steps over all of them. */
export function planProgress(plan: Pick<Plan, 'steps'>): { done: number; total: number } {
  return { done: plan.steps.filter((s) => s.done).length, total: plan.steps.length };
}

/** A key that changes only when what the ribbon draws changes. */
export function planKey(plan: Plan | null): string {
  if (!plan) return '';
  return `${plan.source}|${plan.messageId ?? ''}|${plan.title ?? ''}|${plan.steps.map((s) => `${s.n}:${s.done ? 1 : 0}:${s.ownerId ?? ''}:${s.text}`).join('\u0001')}`;
}
