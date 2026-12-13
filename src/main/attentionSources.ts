/**
 * WHERE ATTENTION EVENTS COME FROM (the notifier, main/notifier.ts).
 *
 * The app already writes down everything the owner should hear of; this reads those records
 * instead of adding a call at each site:
 *  - log.jsonl lines as they are written (attentionFromLog): a twin switch, an agent the recovery
 *    ladder gave up on, a crash, Full Build (a project's or an agent's) done or paused, CI failed;
 *  - what the hive pushes to the window (attentionFromEmit): a needs-a-fix notice, a limit hit;
 *  - the chat log as the recorder writes it (attentionFromChat): a message with choices, the manager's
 *    message meant for the owner (mail to the person is a chat entry, so it notifies here);
 *  - the task ledger, read every few seconds (CardWatch): a card that became done, a new question.
 * Pure: no electron, no fs. test/notifier.test.cjs.
 */
import type { AttentionEvent } from './notifier';
import type { AlertFacts, AlertKind } from '../shared/phoneAlerts';
import { openQuestion } from '../shared/humanAsk';
import { decodeLimitHit, LIMIT_HIT_REASON } from '../shared/limitHit';
import type { ChatEntry } from '../shared/chatLog';
import { splitChoices } from '../shared/chatChoices';
import { parseStatusLine } from '../shared/statusLine';

export type NameOf = (agentId: string | undefined) => string | undefined;

const s = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** One log.jsonl line → an attention event, or null for the lines that are not news to the owner. */
export function attentionFromLog(ev: Record<string, unknown>, nameOf: NameOf, projectName: NameOf = () => undefined): AttentionEvent | null {
  if (!ev || typeof ev.kind !== 'string') return null;
  switch (ev.kind) {
    case 'recover-switch': {
      // The seamless switch to a twin on another account, after a limit hit. A switch the manager
      // asked for is his own doing: no toast.
      if (ev.reason !== 'limit') return null;
      const to = s(ev.to), from = s(ev.from);
      return { kind: 'twin-switch', agentId: to, name: nameOf(to), from: nameOf(from) ?? from, taskId: s(ev.card), key: `twin|${from}|${to}|${s(ev.card) ?? ''}` };
    }
    case 'recover-escalated': {
      // Out of plan with no twin: the limit alert already told the owner.
      if (ev.reason === 'limit-no-twin') return null;
      const id = s(ev.agentId);
      return { kind: ev.reason === 'exited' ? 'crashed' : 'stuck', agentId: id, name: nameOf(id), taskId: s(ev.card), key: `stuck|${id}|${s(ev.card) ?? ''}` };
    }
    case 'recover-exhausted':
    case 'recover-repeat-failure': {
      const id = s(ev.agentId);
      return { kind: 'stuck', agentId: id, name: nameOf(id), taskId: s(ev.card), key: `stuck|${id}|${s(ev.card) ?? ''}` };
    }
    case 'agent-exit': {
      if (ev.abnormal !== true) return null;
      const id = s(ev.agentId);
      return { kind: 'crashed', agentId: id, name: nameOf(id), key: `crashed|${id}` };
    }
    case 'restore-hold': {
      if (ev.hold !== 'crash-loop') return null;
      const id = s(ev.agentId);
      return { kind: 'crashed', agentId: id, name: nameOf(id), key: `crashed|${id}` };
    }
    case 'fullbuild-done':
      return { kind: 'build-done', text: projectName(s(ev.project)) ?? s(ev.project), project: s(ev.project), key: `build-done|${s(ev.project) ?? ''}` };
    case 'fullbuild-paused':
      return { kind: 'build-paused', text: projectName(s(ev.project)) ?? s(ev.project), project: s(ev.project), key: `build-paused|${s(ev.project) ?? ''}` };
    // Full Build per agent (main/agentBuildStore.ts): the same two notices, about the agent; a click opens it,
    // where its switch is. Its on/off/resume lines are the owner's own doing: no notice.
    case 'agentbuild-done':
    case 'agentbuild-paused': {
      const id = s(ev.agentId);
      const kind = ev.kind === 'agentbuild-done' ? 'build-done' : 'build-paused';
      const name = nameOf(id);
      return { kind, agentId: id, name, text: name ?? id, key: `${kind}|agent:${id ?? ''}`, target: id ? { view: 'agent', agentId: id } : { view: 'inbox' } };
    }
    // The PR watch (main/prFlow.ts) logs `pr-ci-failed` once per failing head commit:
    // { number, repo, author, failing: check names }. The author is the agent that mails the fix.
    case 'ci-failed':
    case 'pr-ci-failed': {
      const num = typeof ev.number === 'number' || typeof ev.number === 'string' ? ev.number : ev.pr;
      const pr = typeof num === 'number' || typeof num === 'string' ? `#${num}` : '';
      const card = s(ev.card);
      const id = s(ev.author) ?? s(ev.agentId);
      const failing = Array.isArray(ev.failing) ? ev.failing.filter((x): x is string => typeof x === 'string').slice(0, 3).join(', ') : '';
      return {
        kind: 'ci-failed', taskId: card ?? (pr ? `PR ${pr}` : undefined), agentId: id, name: nameOf(id), text: failing || undefined,
        target: card ? { view: 'card', taskId: card } : id ? { view: 'agent', agentId: id } : { view: 'board' },
        key: `ci|${s(ev.repo) ?? ''}|${pr}|${failing}`
      };
    }
    default:
      return null;
  }
}

/** A channel the hive pushes to the window → an attention event, or null. */
export function attentionFromEmit(channel: string, payload: unknown, nameOf: NameOf): AttentionEvent | null {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  // Mail to the person (needsHuman / flagged) is a `mail` entry in the sender's chat now, and the Inbox no longer
  // lists it: that entry notifies (attentionFromChat), not the push.
  if (channel === 'hive:message') return null;
  if (channel === 'hive:degraded') {
    const id = s(p.agentId);
    const name = s(p.name) ?? nameOf(id);
    if (p.reason === LIMIT_HIT_REASON) {
      const n = decodeLimitHit(String(p.message ?? ''));
      const text = n?.twin ? `${n.twin}${typeof n.twinLeft === 'number' ? ` (${n.twinLeft}%)` : ''}` : undefined;
      return { kind: 'limit-hit', agentId: id, name, text: text ? `→ ${text}` : undefined, ...(n && n.twin === null ? { noTwin: true } : {}), key: `limit|${id}|${n?.resetsAt ?? ''}`, inInbox: true };
    }
    // Same key as breakerToast's needs-fix, so a spawn that both pushes the notice and toasts it shows once.
    return { kind: 'needs-fix', agentId: id, name, text: s(p.message), key: `needs-fix|${s(p.message) ?? ''}`, inInbox: true };
  }
  return null;
}

/** The first non-empty line of a message, markdown bold dropped (a status line reads `Done · HAG-3 · 3/3`). */
function firstLine(text: string): string | undefined {
  const line = text.split(/\r?\n/).find((l) => l.trim());
  return line ? line.replace(/\*\*/g, '').trim() || undefined : undefined;
}

/**
 * A chat entry the recorder just wrote (chatRecorder.ts `told`) → an attention event, or null. The owner hears only
 * what is meant for him (spec 2026-12-10 chat channel, «Notifications»):
 *  - any agent's finish, reply or mail that carries choices (a ```choices block, or mail options) → 'choice';
 *  - else the manager's mail, or his finish or steered reply whose text opens with the REPLY FORMAT status line
 *    → 'decision';
 *  - else null: a worker's plain message, and the manager's internal turns (a worker's mail, the roster, a Full
 *    Build step), which write no status line. A click opens that conversation.
 */
export function attentionFromChat(agentId: string, entry: ChatEntry, godId: string, nameOf: NameOf): AttentionEvent | null {
  if (!agentId || !entry) return null;
  // A finish with no `text` (a steered reply carries its last reply) has nothing to tell: its `words` drop the
  // status line's bold, and the `reply` entry is told on its own.
  if (entry.kind !== 'finish' && entry.kind !== 'reply' && entry.kind !== 'mail') return null;
  const text = entry.text;
  if (typeof text !== 'string') return null;
  const split = splitChoices(text);
  const choices = !!split.choices || (entry.kind === 'mail' && !!entry.options?.length);
  const god = !!godId && agentId === godId;
  // The manager's reply to a steered send is his answer to the owner, read like his finish.
  const kind = choices ? 'choice'
    : god && (entry.kind === 'mail' || parseStatusLine(text)) ? 'decision'
      : null;
  if (!kind) return null;
  const line = firstLine(split.body);
  // inInbox: the chat and its unread badge list it; the Inbox does not add an alert of its own.
  return {
    kind, agentId, name: nameOf(agentId), ...(line ? { text: line } : {}),
    key: `chat|${entry.id}`, target: { view: 'chat', agentId }, inInbox: true
  };
}

/** A card as the watch reads it. */
export interface WatchCard { id?: unknown; title?: unknown; status?: unknown; assignee?: unknown; humanQA?: unknown }

/**
 * Card changes since the last read: a card that became done, and a new open question.
 * The first read only learns the ledger (nothing that was already so is news).
 */
export class CardWatch {
  private status = new Map<string, string>();
  private asks = new Map<string, string>();
  private primed = false;

  constructor(private readonly nameOf: NameOf) {}

  read(cards: readonly WatchCard[]): AttentionEvent[] {
    const out: AttentionEvent[] = [];
    const status = new Map<string, string>();
    const asks = new Map<string, string>();
    for (const c of Array.isArray(cards) ? cards : []) {
      const id = s(c?.id);
      if (!id) continue;
      const st = s(c.status) ?? '';
      status.set(id, st);
      const q = openQuestion<{ q?: unknown; askedAt?: unknown }>(c as { humanQA?: unknown; status?: unknown });
      const qKey = q ? `${String(q.q)}|${String(q.askedAt ?? '')}` : '';
      if (qKey) asks.set(id, qKey);
      if (!this.primed) continue;
      const assignee = s(c.assignee);
      const was = this.status.get(id);
      if (st === 'done' && was !== undefined && was !== 'done') {
        out.push({ kind: 'card-done', taskId: id, agentId: assignee, name: this.nameOf(assignee), text: s(c.title), key: `card-done|${id}` });
      }
      if (qKey && this.asks.get(id) !== qKey) {
        out.push({ kind: 'question', taskId: id, agentId: assignee, name: this.nameOf(assignee), text: typeof q?.q === 'string' ? q.q : undefined, key: `ask|${id}|${qKey}`, target: { view: 'inbox' }, inInbox: true });
      }
    }
    this.status = status;
    this.asks = asks;
    this.primed = true;
    return out;
  }
}

/**
 * The owner's phone (shared/phoneAlerts.ts) hears the same events as the desktop: this picks the
 * ones it sends and its facts (names and keys only). Null for the rest.
 */
export function phoneAlertOf(e: AttentionEvent): { kind: AlertKind; facts: AlertFacts } | null {
  const card = e.taskId ? { card: e.taskId } : {};
  switch (e.kind) {
    case 'approval': return { kind: 'blocked', facts: { agent: e.name || e.agentId } };
    // A question the agent's own CLI asks (an elicitation) waits like an approval; one on a card is mail-like.
    case 'question': return e.taskId ? { kind: 'needsHuman', facts: { agent: e.name || e.agentId, ...card } } : { kind: 'blocked', facts: { agent: e.name || e.agentId } };
    case 'decision': case 'choice': return { kind: 'needsHuman', facts: { agent: e.name || e.agentId, ...card } };
    case 'build-done': return { kind: 'fullBuildDone', facts: { project: e.text || e.project } };
    case 'limit-hit': return e.noTwin ? { kind: 'plansOut', facts: { agent: e.name || e.agentId } } : null;
    default: return null;
  }
}
