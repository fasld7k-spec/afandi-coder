/**
 * PULL REQUESTS AND CI FOR A CARD (owner, 2026-12-09).
 *
 * When a card's work is done and reviewed in a project that has a GitHub remote, the manager asks the
 * app (control-requests/<author>.json, `"action": "pr"`, `"card"`) to open a pull request from the
 * author's branch. The app then watches the PR's checks and review comments and mails the author.
 *
 * THE PUSH RULE. The app pushes only when the project's `allowPr` is on (projects.json, set by the
 * owner in the project's settings; default off). It never pushes to the default branch (nor to main
 * or master), never force pushes, never deletes a branch, and NEVER MERGES: merging stays the owner's.
 *
 * `<hive>/projects/<id>/prs.json` holds one record per PR the app opened. The watch polls each open
 * one with backoff (2, 4, 6, 8, then every 10 minutes) for at most 24 hours after the last push.
 *
 * Pure: no fs, no child processes. main/prFlow.ts runs it. test/pr-flow.test.cjs.
 */

export const PRS_FILE = 'prs.json';

/** The first poll after a PR opens or a push, and the longest wait between two polls. */
export const PR_POLL_FIRST_MS = 2 * 60_000;
export const PR_POLL_MAX_MS = 10 * 60_000;
/** A PR is watched this long after it opened or was last pushed, then left alone. */
export const PR_WATCH_MS = 24 * 60 * 60_000;
/** The failing log tail mailed to the author. */
export const LOG_TAIL_LINES = 80;
export const LOG_TAIL_CHARS = 6000;
/** One review comment in the author's mail, and all of them together. */
const COMMENT_CHARS = 1500;
const COMMENTS_CHARS = 8000;
/** Comment ids remembered per PR (the oldest drop off). */
const SEEN_MAX = 500;

export type ChecksState = 'none' | 'pending' | 'passing' | 'failing';
export type PrState = 'open' | 'merged' | 'closed';

export interface PrRecord {
  number: number;
  url: string;
  /** owner/name on github.com. */
  repo: string;
  branch: string;
  base: string;
  card: string;
  /** The agent whose work it is: CI failures and review comments go to it. */
  author: string;
  projectId: string;
  openedAt: string;
  lastPushAt: string;
  /** The commit GitHub has at the PR's head, as last read. */
  headSha?: string;
  state: PrState;
  checks: ChecksState;
  /** The failing checks' names, when failing. */
  failing?: string[];
  checksAt?: string;
  /** Polls since the last change (drives the backoff). */
  quietPolls: number;
  nextPollAt: number;
  watching: boolean;
  /** Why the watch ended: merged, closed, timeout, gone. */
  stopReason?: string;
  /** Head commits whose CI failure the author was already told about. */
  failNotified: string[];
  /** Comment and review ids already sent to the author. */
  seenComments: string[];
}

export interface PrsFile { prs: PrRecord[] }

const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.slice(0, max) : '');
const strs = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-max) : []);
const CHECKS: readonly ChecksState[] = ['none', 'pending', 'passing', 'failing'];
const STATES: readonly PrState[] = ['open', 'merged', 'closed'];

/** Read prs.json into clean records; anything malformed is dropped, never thrown. */
export function parsePrs(raw: unknown): PrRecord[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as PrsFile).prs) ? (raw as PrsFile).prs : [];
  const out: PrRecord[] = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const r = p as unknown as Record<string, unknown>;
    const number = typeof r.number === 'number' && Number.isInteger(r.number) && r.number > 0 ? r.number : 0;
    if (!number || !repoOk(str(r.repo)) || branchProblem(str(r.branch)) !== null) continue;
    out.push({
      number,
      url: str(r.url),
      repo: str(r.repo),
      branch: str(r.branch),
      base: str(r.base),
      card: str(r.card, 64),
      author: str(r.author, 128),
      projectId: str(r.projectId, 80),
      openedAt: str(r.openedAt, 40),
      lastPushAt: str(r.lastPushAt, 40) || str(r.openedAt, 40),
      ...(typeof r.headSha === 'string' && /^[0-9a-f]{7,64}$/.test(r.headSha) ? { headSha: r.headSha } : {}),
      state: STATES.includes(r.state as PrState) ? r.state as PrState : 'open',
      checks: CHECKS.includes(r.checks as ChecksState) ? r.checks as ChecksState : 'none',
      ...(Array.isArray(r.failing) ? { failing: strs(r.failing, 20) } : {}),
      ...(typeof r.checksAt === 'string' ? { checksAt: r.checksAt } : {}),
      quietPolls: typeof r.quietPolls === 'number' && r.quietPolls >= 0 ? Math.floor(r.quietPolls) : 0,
      nextPollAt: typeof r.nextPollAt === 'number' && Number.isFinite(r.nextPollAt) ? r.nextPollAt : 0,
      watching: r.watching !== false,
      ...(typeof r.stopReason === 'string' ? { stopReason: r.stopReason.slice(0, 40) } : {}),
      failNotified: strs(r.failNotified, 50),
      seenComments: strs(r.seenComments, SEEN_MAX),
    });
  }
  return out;
}

/** owner/name as GitHub spells it. */
export function repoOk(repo: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(repo) && !repo.includes('..');
}

/** Branches the app never pushes to, whatever the repository's default is. */
const NEVER_PUSH = new Set(['main', 'master', 'head', 'trunk', 'develop', 'production', 'release']);

/** Why the app will not push this branch, or null. `base` is the repository's default branch. */
export function branchProblem(branch: string, base?: string): string | null {
  const b = branch.trim();
  if (!b || b === 'HEAD') return 'The author is not on a branch (detached HEAD).';
  if (b.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(b) || b.startsWith('-') || b.startsWith('/') || b.endsWith('/')
    || b.endsWith('.') || b.endsWith('.lock') || b.includes('..') || b.includes('//') || b.includes('@{')) {
    return `The branch name "${b.slice(0, 80)}" is not one the app pushes.`;
  }
  if (base && b === base) return `The work is on the default branch (${base}); the app never pushes it. Ask the author to move it to its own branch.`;
  if (NEVER_PUSH.has(b.toLowerCase())) return `The app never pushes to ${b}.`;
  return null;
}

/** The https address the app pushes to: github.com only, by name, never a remote's own URL. */
export function pushUrl(repo: string): string | null {
  return repoOk(repo) ? `https://github.com/${repo}.git` : null;
}

/** owner/name from a GitHub remote address (https or ssh), or null for anything else. */
export function repoFromRemote(url: string): string | null {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m && repoOk(m[1]) ? m[1] : null;
}

/** One card, as much of it as the PR needs. */
export interface PrCard {
  id: string;
  title: string;
  description?: string;
  result?: string;
  status?: string;
  assignee?: string;
  coder?: string;
  reviewer?: string;
}

/** Why a PR is not opened for this card by this author, or null. */
export function prCardProblem(card: PrCard | null, author: string): string | null {
  if (!card) return 'No card has this key.';
  if (card.status !== 'done') return `Card ${card.id} is not done yet (${card.status ?? 'no status'}); open a PR when its work is done and reviewed.`;
  if (card.coder !== author && card.assignee !== author) return `Card ${card.id} is not ${author}'s work (coder/assignee).`;
  return null;
}

const oneLine = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max);

/** The PR's title and body, from the card and the author's handoff section for it. */
export function prText(card: PrCard, o: { handoff?: string | null; authorName: string; reviewerName?: string; projectName?: string }): { title: string; body: string } {
  const title = oneLine(`${card.id}: ${card.title}`, 120);
  const parts = [
    card.description?.trim() ? `## What\n${card.description.trim().slice(0, 4000)}` : '',
    card.result?.trim() ? `## Result\n${card.result.trim().slice(0, 3000)}` : '',
    o.handoff?.trim() ? `## Handoff\n${o.handoff.trim().slice(0, 6000)}` : '',
    [
      '---',
      `Card ${card.id}${o.projectName ? ` · project ${o.projectName}` : ''} · written by ${o.authorName}${o.reviewerName ? ` · reviewed by ${o.reviewerName}` : ''}.`,
      'Opened by Afandi Coder. The app does not merge: merging is the owner\'s.',
    ].join('\n'),
  ];
  return { title, body: parts.filter(Boolean).join('\n\n') };
}

/** One row of `gh pr checks --json name,state,bucket,link`. */
export interface CheckRow { name?: string; state?: string; bucket?: string; link?: string }

/** All checks in one word: failing beats pending beats passing; no checks is none. */
export function summarizeChecks(rows: readonly CheckRow[]): { state: ChecksState; failing: CheckRow[] } {
  const live = rows.filter((r) => r && r.bucket !== 'skipping');
  const failing = live.filter((r) => r.bucket === 'fail' || r.bucket === 'cancel');
  if (failing.length) return { state: 'failing', failing };
  if (live.some((r) => r.bucket === 'pending' || !r.bucket)) return { state: 'pending', failing: [] };
  return { state: live.length ? 'passing' : 'none', failing: [] };
}

/** The Actions run ids behind failing checks (from their links), each once. */
export function failedRunIds(rows: readonly CheckRow[]): string[] {
  const ids = new Set<string>();
  for (const r of rows) {
    const m = /\/actions\/runs\/(\d{1,20})(?:\/|$)/.exec(r.link ?? '');
    if (m) ids.add(m[1]);
  }
  return [...ids].slice(0, 3);
}

/** The last lines of a log, at most LOG_TAIL_CHARS. */
export function trimLog(text: string, lines = LOG_TAIL_LINES, chars = LOG_TAIL_CHARS): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n').trimEnd();
  const tail = clean.split('\n').slice(-lines).join('\n');
  return tail.length > chars ? tail.slice(tail.length - chars) : tail;
}

/** The wait before the next poll: 2, 4, 6, 8 minutes, then 10 (quietPolls since the last change). */
export function nextPollDelay(quietPolls: number): number {
  return Math.min(PR_POLL_MAX_MS, PR_POLL_FIRST_MS * (Math.max(0, Math.floor(quietPolls)) + 1));
}

/** The watch is over: 24 hours since the PR opened or was last pushed. */
export function watchExpired(rec: Pick<PrRecord, 'openedAt' | 'lastPushAt'>, now: number): boolean {
  const last = Math.max(Date.parse(rec.openedAt) || 0, Date.parse(rec.lastPushAt) || 0);
  return last > 0 && now - last >= PR_WATCH_MS;
}

/** The mail to the author when CI fails. */
export function ciFailedMail(rec: Pick<PrRecord, 'number' | 'url' | 'branch' | 'card'>, failing: readonly CheckRow[], logTail: string): { subject: string; body: string } {
  const names = [...new Set(failing.map((r) => oneLine(r.name ?? 'a check', 60)))];
  const summary = names.slice(0, 4).join(', ') + (names.length > 4 ? ` and ${names.length - 4} more` : '');
  return {
    subject: oneLine(`CI failed on PR #${rec.number}: ${summary} — fix on the same branch`, 200),
    body: [
      `CI failed on PR #${rec.number} (${rec.url}) for card ${rec.card}: ${summary}.`,
      `Fix it on the same branch, ${rec.branch}, and commit. Do not open a new branch or PR and do not push: the app pushes your commits to the PR and watches CI again.`,
      logTail ? `\nFailing log (last lines):\n\`\`\`\n${logTail}\n\`\`\`` : '\nThe failing log could not be read; open the PR\'s checks.',
    ].join('\n'),
  };
}

/** A review comment or review, as the author is told about it. */
export interface PrComment { id: string; who: string; body: string; where?: string; kind: 'comment' | 'review' | 'inline' }

/** The comments not sent before, oldest first, and the ids to remember. Empty bodies count as seen. */
export function newComments(seen: readonly string[], list: readonly PrComment[]): { fresh: PrComment[]; seen: string[] } {
  const known = new Set(seen);
  const fresh: PrComment[] = [];
  const next = [...seen];
  for (const c of list) {
    if (!c.id || known.has(c.id)) continue;
    known.add(c.id);
    next.push(c.id);
    if (c.body.trim()) fresh.push(c);
  }
  return { fresh, seen: next.slice(-SEEN_MAX) };
}

/** The mail to the author with new review comments. */
export function commentsMail(rec: Pick<PrRecord, 'number' | 'url' | 'branch' | 'card'>, fresh: readonly PrComment[]): { subject: string; body: string } {
  let used = 0;
  const rows: string[] = [];
  for (const c of fresh) {
    const row = `- ${c.who}${c.where ? ` on ${c.where}` : ''}${c.kind === 'review' ? ' (review)' : ''}: ${c.body.trim().slice(0, COMMENT_CHARS)}`;
    if (used + row.length > COMMENTS_CHARS) { rows.push(`- and ${fresh.length - rows.length} more on the PR.`); break; }
    rows.push(row);
    used += row.length;
  }
  return {
    subject: `Review comments on PR #${rec.number} (${rec.card})`,
    body: [
      `New review comments on PR #${rec.number} (${rec.url}):`,
      ...rows,
      '',
      `Address them on the same branch, ${rec.branch}, and commit; the app pushes to the PR. Reply on the PR only through the manager.`,
    ].join('\n'),
  };
}

/** gh's JSON for `pr view --json comments,reviews` and `api .../pulls/N/comments`, flattened. */
export function commentsOf(view: unknown, inline: unknown): PrComment[] {
  const out: PrComment[] = [];
  const v = view && typeof view === 'object' ? view as { comments?: unknown; reviews?: unknown } : {};
  const login = (a: unknown): string => (a && typeof a === 'object' && typeof (a as { login?: unknown }).login === 'string' ? (a as { login: string }).login : 'someone');
  for (const c of Array.isArray(v.comments) ? v.comments : []) {
    if (c && typeof c === 'object') out.push({ id: `c:${str((c as { id?: unknown }).id, 80)}`, who: login((c as { author?: unknown }).author), body: str((c as { body?: unknown }).body, 4000), kind: 'comment' });
  }
  for (const r of Array.isArray(v.reviews) ? v.reviews : []) {
    if (r && typeof r === 'object') out.push({ id: `r:${str((r as { id?: unknown }).id, 80)}`, who: login((r as { author?: unknown }).author), body: str((r as { body?: unknown }).body, 4000), kind: 'review' });
  }
  for (const c of Array.isArray(inline) ? inline : []) {
    if (!c || typeof c !== 'object') continue;
    const o = c as { id?: unknown; user?: unknown; body?: unknown; path?: unknown; line?: unknown };
    const where = typeof o.path === 'string' ? `${o.path}${typeof o.line === 'number' ? `:${o.line}` : ''}` : undefined;
    out.push({ id: `i:${String(o.id ?? '')}`, who: login(o.user), body: str(o.body, 4000), kind: 'inline', ...(where ? { where } : {}) });
  }
  return out.filter((c) => c.id.length > 2);
}

/** What the window shows on a card's PR chip. */
export interface PrChipView { number: number; url: string; card: string; author: string; state: PrState; checks: ChecksState; watching: boolean }

export function chipOf(rec: PrRecord): PrChipView {
  return { number: rec.number, url: rec.url, card: rec.card, author: rec.author, state: rec.state, checks: rec.checks, watching: rec.watching };
}
