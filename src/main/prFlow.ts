/**
 * Opening a card's pull request and watching its CI (shared/prFlow.ts holds the rules).
 *
 *  - openPr: the manager's control request `"action": "pr"`. Checks the card (done, the author's),
 *    the project (allowPr on, a GitHub repository), the author's branch (never the default branch,
 *    nothing uncommitted), pushes the branch (no force), opens the PR with `gh pr create` and records
 *    it in <hive>/projects/<id>/prs.json.
 *  - PrWatch: every minute, each watched PR whose time has come is polled: its state, new commits on
 *    the author's branch (pushed, no force), `gh pr checks`, and new review comments. A failure sends
 *    the author the failing log tail; comments go to the author too. Never a merge.
 *
 * Electron free: gh, git, the push, the board and the mail are handed in (main/prWiring.ts), so
 * test/pr-flow.test.cjs runs it against a fake gh.
 */
import {
  branchProblem, ciFailedMail, commentsMail, commentsOf, failedRunIds, newComments, nextPollDelay, prCardProblem, prText,
  repoOk, summarizeChecks, trimLog, watchExpired,
  type CheckRow, type PrCard, type PrRecord
} from '../shared/prFlow';
import { projectForTask, type Project } from '../shared/projects';
import { findSection } from '../shared/recovery';
import { redactSecrets } from '../shared/redactSecrets';

export interface RunResult { code: number; out: string; err: string }

export interface PrFlowDeps {
  /** `gh <args>` in `cwd` (stdin optional). Never throws: a spawn failure is code -1. */
  gh(cwd: string, args: string[], stdin?: string): Promise<RunResult>;
  /** `git <args>` in `cwd`. Never throws. */
  git(cwd: string, args: string[]): Promise<RunResult>;
  /** Push refs/heads/<branch> to https://github.com/<repo>.git, never forced. */
  push(cwd: string, repo: string, branch: string): Promise<{ ok: boolean; error?: string }>;
  projects(): Project[];
  cards(): Array<PrCard & { alias?: string }>;
  /** The author's working folder (its worktree, else its cwd). */
  workdirOf(agentId: string): string | null;
  /** The author's handoff.md, whole. */
  handoffOf(agentId: string): string | null;
  nameOf(agentId: string): string;
  readPrs(projectId: string): PrRecord[];
  writePrs(projectId: string, list: PrRecord[]): void;
  /** Mail from 'system' to an agent ('god' for the manager). */
  mail(to: string, subject: string, body: string, work?: string): void;
  log(event: Record<string, unknown>): void;
  /** The PR chips changed (the window re-reads them). */
  changed?(): void;
  now?(): number;
}

export type OpenResult = { ok: true; pr: PrRecord; existed?: boolean } | { ok: false; error: string };

const firstLine = (s: string): string => (s.trim().split(/\r?\n/)[0] ?? '').slice(0, 300);

export class PrFlow {
  private busy = new Set<string>();
  private polling = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private deps: PrFlowDeps) {}

  private now(): number { return this.deps.now ? this.deps.now() : Date.now(); }
  private safe<T>(fn: () => T, fallback: T): T { try { return fn(); } catch { return fallback; } }

  /** The manager asked for a PR for `cardKey`, written by `author`. */
  async openPr(author: string, cardKey: string): Promise<OpenResult> {
    const key = `${author}|${cardKey}`;
    if (this.busy.has(key)) return { ok: false, error: 'A PR for this card is already being opened.' };
    this.busy.add(key);
    try { return await this.open(author, cardKey); }
    catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    finally { this.busy.delete(key); }
  }

  private async open(author: string, cardKey: string): Promise<OpenResult> {
    const card = this.safe(() => this.deps.cards(), []).find((c) => c.id === cardKey || c.alias === cardKey) ?? null;
    const cardProblem = prCardProblem(card, author);
    if (cardProblem || !card) return { ok: false, error: cardProblem ?? 'No card.' };
    const workdir = this.safe(() => this.deps.workdirOf(author), null);
    if (!workdir) return { ok: false, error: `${author} has no working folder the app knows.` };
    const projects = this.safe(() => this.deps.projects(), []);
    const projectId = projectForTask({ id: card.id, assignee: card.assignee ?? author, cwd: workdir }, projects);
    const project = projects.find((p) => p.id === projectId);
    if (!project) return { ok: false, error: `Card ${card.id} belongs to no project; a PR is opened only for a project whose owner allowed it.` };
    if (project.allowPr !== true) return { ok: false, error: `Project "${project.name}" does not allow pushes and PRs (allowPr is off). Only the owner turns it on, in the project's settings.` };

    const view = await this.deps.gh(workdir, ['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef']);
    let repo = '';
    let base = '';
    try {
      const v = JSON.parse(view.out) as { nameWithOwner?: string; defaultBranchRef?: { name?: string } };
      repo = v.nameWithOwner ?? '';
      base = v.defaultBranchRef?.name ?? '';
    } catch { /* below */ }
    if (view.code !== 0 || !repoOk(repo) || !base) return { ok: false, error: `No GitHub repository found for ${workdir}${view.err ? `: ${firstLine(view.err)}` : ''}.` };

    const head = await this.deps.git(workdir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = head.code === 0 ? head.out.trim() : '';
    const bad = branchProblem(branch, base);
    if (bad) return { ok: false, error: bad };
    const status = await this.deps.git(workdir, ['status', '--porcelain', '--untracked-files=no']);
    if (status.code !== 0) return { ok: false, error: `git status failed in ${workdir}: ${firstLine(status.err)}` };
    if (status.out.trim()) return { ok: false, error: `${this.deps.nameOf(author)} has uncommitted changes on ${branch}; ask for a commit first.` };

    // Already ours: the same card's PR on the same branch.
    const mine = this.safe(() => this.deps.readPrs(project.id), []);
    const known = mine.find((r) => r.repo === repo && r.branch === branch && r.state === 'open');
    if (known) return { ok: true, pr: known, existed: true };

    const pushed = await this.deps.push(workdir, repo, branch);
    if (!pushed.ok) return { ok: false, error: `The push of ${branch} failed: ${pushed.error ?? 'unknown'}` };
    const sha = await this.deps.git(workdir, ['rev-parse', 'HEAD']);
    const headSha = sha.code === 0 && /^[0-9a-f]{7,64}$/.test(sha.out.trim()) ? sha.out.trim() : undefined;

    // A PR someone opened for this branch already is adopted, not doubled.
    const listed = await this.deps.gh(workdir, ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'number,url']);
    let number = 0;
    let url = '';
    try {
      const rows = JSON.parse(listed.out) as Array<{ number?: number; url?: string }>;
      if (Array.isArray(rows) && rows[0]?.number) { number = rows[0].number; url = rows[0].url ?? ''; }
    } catch { /* none */ }
    const existed = number > 0;
    if (!existed) {
      const handoff = findSection(this.safe(() => this.deps.handoffOf(author), null), [card.id, card.alias]);
      const text = prText(card, {
        handoff: handoff ? redactSecrets(handoff) : null,
        authorName: this.deps.nameOf(author),
        ...(card.reviewer ? { reviewerName: this.deps.nameOf(card.reviewer) } : {}),
        projectName: project.name,
      });
      const made = await this.deps.gh(workdir, ['pr', 'create', '--repo', repo, '--base', base, '--head', branch, '--title', text.title, '--body-file', '-'], text.body);
      const m = /https:\/\/github\.com\/[^\s]+\/pull\/(\d+)/.exec(made.out);
      if (made.code !== 0 || !m) return { ok: false, error: `gh pr create failed: ${firstLine(made.err || made.out) || `exit ${made.code}`}` };
      number = Number(m[1]);
      url = m[0];
    }
    const nowIso = new Date(this.now()).toISOString();
    const pr: PrRecord = {
      number, url, repo, branch, base, card: card.id, author, projectId: project.id, openedAt: nowIso, lastPushAt: nowIso,
      ...(headSha ? { headSha } : {}),
      state: 'open', checks: 'pending', quietPolls: 0, nextPollAt: this.now() + nextPollDelay(0), watching: true,
      failNotified: [], seenComments: [],
    };
    this.safe(() => this.deps.writePrs(project.id, [...mine.filter((r) => !(r.repo === repo && r.number === number)), pr]), undefined);
    this.safe(() => this.deps.log({ kind: 'pr-opened', project: project.id, card: card.id, author, number, repo, branch, adopted: existed || undefined }), undefined);
    this.safe(() => this.deps.changed?.(), undefined);
    return { ok: true, pr, existed };
  }

  /** Every watched PR of every project, for the window's chips. */
  all(): PrRecord[] {
    const out: PrRecord[] = [];
    for (const p of this.safe(() => this.deps.projects(), [])) out.push(...this.safe(() => this.deps.readPrs(p.id), []));
    return out;
  }

  /** One pass: each watched PR whose time has come is polled, one after another. */
  async tick(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const p of this.safe(() => this.deps.projects(), [])) {
        const list = this.safe(() => this.deps.readPrs(p.id), []);
        for (const rec of list) {
          if (!rec.watching || rec.nextPollAt > this.now()) continue;
          const next = await this.poll(rec, p).catch(() => ({ ...rec, quietPolls: rec.quietPolls + 1, nextPollAt: this.now() + nextPollDelay(rec.quietPolls + 1) }));
          // Re-read before writing: another record may have been added meanwhile.
          const fresh = this.safe(() => this.deps.readPrs(p.id), list);
          this.safe(() => this.deps.writePrs(p.id, fresh.map((r) => (r.repo === rec.repo && r.number === rec.number ? next : r))), undefined);
        }
      }
    } finally { this.polling = false; }
  }

  start(everyMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick().catch(() => { /* never thrown */ }); }, everyMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One poll of one PR. Returns the record to keep. */
  async poll(rec: PrRecord, project: Project): Promise<PrRecord> {
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    let r: PrRecord = { ...rec };
    let changed = false;
    const dir = this.safe(() => this.deps.workdirOf(rec.author), null) || project.cwd || '';
    if (!dir) return this.stopWatch(r, 'gone');

    const view = await this.deps.gh(dir, ['pr', 'view', String(rec.number), '--repo', rec.repo, '--json', 'state,headRefOid,comments,reviews']);
    let parsed: { state?: string; headRefOid?: string } | null = null;
    try { parsed = JSON.parse(view.out); } catch { parsed = null; }
    if (view.code !== 0 || !parsed) {
      return { ...r, quietPolls: r.quietPolls + 1, nextPollAt: now + nextPollDelay(r.quietPolls + 1) };
    }
    const state = String(parsed.state ?? '').toUpperCase();
    if (state === 'MERGED' || state === 'CLOSED') {
      r = this.stopWatch({ ...r, state: state === 'MERGED' ? 'merged' : 'closed' }, state.toLowerCase());
      this.safe(() => this.deps.log({ kind: 'pr-ended', number: r.number, repo: r.repo, state: r.state }), undefined);
      this.safe(() => this.deps.changed?.(), undefined);
      return r;
    }
    if (parsed.headRefOid && /^[0-9a-f]{7,64}$/.test(parsed.headRefOid)) r.headSha = parsed.headRefOid;

    // New commits on the author's branch: pushed to the PR (never forced), only while the project allows it.
    if (project.allowPr === true && branchProblem(r.branch, r.base) === null) {
      const local = await this.deps.git(dir, ['rev-parse', `refs/heads/${r.branch}`]);
      const sha = local.code === 0 ? local.out.trim() : '';
      if (/^[0-9a-f]{7,64}$/.test(sha) && r.headSha && sha !== r.headSha) {
        const pushed = await this.deps.push(dir, r.repo, r.branch);
        this.safe(() => this.deps.log({ kind: pushed.ok ? 'pr-pushed' : 'pr-push-failed', number: r.number, repo: r.repo, error: pushed.ok ? undefined : pushed.error }), undefined);
        if (pushed.ok) { r = { ...r, headSha: sha, lastPushAt: nowIso, checks: 'pending', quietPolls: 0 }; changed = true; }
      }
    }

    // Review comments, then checks.
    const inline = await this.deps.gh(dir, ['api', `repos/${r.repo}/pulls/${r.number}/comments`, '--paginate']);
    let inlineRows: unknown = [];
    try { inlineRows = inline.code === 0 ? JSON.parse(inline.out) : []; } catch { inlineRows = []; }
    const fresh = newComments(r.seenComments, commentsOf(parsed, inlineRows));
    r.seenComments = fresh.seen;
    if (fresh.fresh.length) {
      const m = commentsMail(r, fresh.fresh.map((c) => ({ ...c, body: redactSecrets(c.body) })));
      this.safe(() => this.deps.mail(r.author, m.subject, m.body, r.card), undefined);
      this.safe(() => this.deps.log({ kind: 'pr-comments', number: r.number, repo: r.repo, count: fresh.fresh.length }), undefined);
      changed = true;
    }

    const checks = await this.deps.gh(dir, ['pr', 'checks', String(r.number), '--repo', r.repo, '--json', 'name,state,bucket,link']);
    let rows: CheckRow[] = [];
    // gh exits 8 while checks are pending and 1 when one failed; the JSON is printed either way.
    try { const v = JSON.parse(checks.out); if (Array.isArray(v)) rows = v; } catch { rows = []; }
    const sum = summarizeChecks(rows);
    const noChecks = rows.length === 0 && /no checks/i.test(checks.err);
    const nextChecks = rows.length || noChecks ? sum.state : r.checks;
    if (nextChecks !== r.checks) changed = true;
    r = { ...r, checks: nextChecks, checksAt: nowIso, ...(sum.state === 'failing' ? { failing: sum.failing.map((f) => f.name ?? '').filter(Boolean).slice(0, 20) } : {}) };
    if (sum.state !== 'failing') delete r.failing;

    if (sum.state === 'failing' && r.headSha && !r.failNotified.includes(r.headSha)) {
      const tails: string[] = [];
      for (const id of failedRunIds(sum.failing)) {
        const log = await this.deps.gh(dir, ['run', 'view', id, '--repo', r.repo, '--log-failed']);
        if (log.code === 0 && log.out.trim()) tails.push(log.out);
      }
      const tail = redactSecrets(trimLog(tails.join('\n')));
      const m = ciFailedMail(r, sum.failing, tail);
      this.safe(() => this.deps.mail(r.author, m.subject, m.body, r.card), undefined);
      this.safe(() => this.deps.log({ kind: 'pr-ci-failed', number: r.number, repo: r.repo, author: r.author, failing: r.failing }), undefined);
      r.failNotified = [...r.failNotified, r.headSha].slice(-50);
    }

    if (watchExpired(r, now)) {
      r = this.stopWatch(r, 'timeout');
      this.safe(() => this.deps.log({ kind: 'pr-watch-ended', number: r.number, repo: r.repo, reason: 'timeout' }), undefined);
    } else {
      const quiet = changed ? 0 : r.quietPolls + 1;
      r = { ...r, quietPolls: quiet, nextPollAt: now + nextPollDelay(quiet) };
    }
    if (changed) this.safe(() => this.deps.changed?.(), undefined);
    return r;
  }

  private stopWatch(r: PrRecord, reason: string): PrRecord {
    return { ...r, watching: false, stopReason: reason, nextPollAt: 0 };
  }
}
