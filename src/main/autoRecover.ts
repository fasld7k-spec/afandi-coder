/**
 * AUTOMATIC RECOVERY in main (owner, 2026-12-09; the rules are in shared/recovery.ts).
 *
 *  - onLimitHit: LimitWatch found an agent out of plan. Its doing cards go to its twin with plan left
 *    (seamless handoff, below) and the manager gets one line; with no such twin, the manager gets a
 *    ranked list and the exact control request. Returns true when it told the manager itself, so
 *    LimitWatch sends no second "[limit]" message.
 *  - beat (every BEAT_MS): the stall ladder over agents with a doing card (nudge, Esc plus re-prompt,
 *    restart resuming, fresh session from the handoff; escalation after 2 failed fixes), and every
 *    REPEAT_CHECK_MS the cards that keep failing with one model.
 *  - handoff: the seamless switch, for the app and for the manager's control request "handoff":
 *    a checkpoint asked of a live agent (else built from the card, its last mail and its changed
 *    files), the section copied to the new agent's handoff.md, the card reassigned through the hive's
 *    own patchTasks, a wake mail that says to read the handoff and go on, and "X → Y because Z" to
 *    the manager. Every step is logged to log.jsonl.
 *
 * No electron import: every effect is a dep (index.ts wires them). test/auto-recover.test.cjs.
 */
import { isOfficeStaff } from '../shared/officeStaff';
import {
  CHECKPOINT_WAIT_MS, StallLadder, RepeatFailures, autoRecoverOn, continuePrompt, doingCardsOf, fallbackSection, findCard, findSection, handoffPatch,
  handoffCheckpointText, mayTakeWork, nameOf, noTwinRequest, nudgeText, rankReplacements, rankStronger, rePromptText, repeatFailureMessage,
  reviewFails, stallEscalation, switchNote, upsertSection, isTemp,
  type Candidate, type MailLike, type RecoverAgent, type RecoverCard, type StallStep
} from '../shared/recovery';

export const BEAT_MS = 30_000;
export const REPEAT_CHECK_MS = 5 * 60_000;
/** How often a waited-for checkpoint is looked for. */
const CHECKPOINT_POLL_MS = 5_000;

export interface AutoRecoverDeps {
  /** The config (main/config.ts readConfig); `autoRecover` false turns all of this off. */
  config(): { autoRecover?: unknown } | null;
  agents(): RecoverAgent[];
  cards(): RecoverCard[];
  /** hive.patchTasks: the ids patched. */
  patchTasks(patches: ReadonlyArray<{ id: string; patch: { assignee?: string; coder?: string; coders?: string[] } }>): string[];
  /** A message from 'system' (hive.send). */
  send(msg: { to: string; act: 'request' | 'inform'; subject: string; body: string; work?: string; requires_reply?: boolean }): void;
  log(event: Record<string, unknown>): void;
  /** The control-requests folder, for the commands the manager is given. */
  controlDir(): string;
  /** What ranking needs of an agent: its level, plan left and the owner's liking. */
  candidate(a: RecoverAgent): Candidate;
  /** The agent's limit hit while it lasts (LimitWatch.limitHitFor). */
  limitHit(agentId: string): { resetsAt: number | null } | null;
  // Liveness.
  live(agentId: string): boolean;
  exited(agentId: string): { exitCode?: number; signal?: number; at: number } | null;
  lastOutputAt(agentId: string): number;
  lastHookAt(agentId: string): number;
  /** Paused, halted, a person's decision pending, a held screen. */
  heldByControl(agentId: string): boolean;
  /** A window is open to run a restart in. */
  canRestart(): boolean;
  // Effects.
  type(agentId: string, text: string, escapeFirst: boolean): boolean;
  restart(agentId: string, fresh: boolean, reason: string): boolean;
  steer(agentId: string, text: string): void;
  // Files.
  handoffPath(agentId: string): string | null;
  readHandoff(agentId: string): string | null;
  writeHandoff(agentId: string, text: string): void;
  handoffWrittenAt(agentId: string): number;
  workdirOf(agentId: string): string | null;
  changedFiles(dir: string): Promise<string[]>;
  lastMailFrom(agentId: string, cardId: string): MailLike | null;
  recentMail(): MailLike[];
  modelOf(agentId: string): string | null;
  now?(): number;
  sleep?(ms: number): Promise<void>;
}

export class AutoRecover {
  private readonly ladder = new StallLadder();
  private readonly repeats = new RepeatFailures();
  private readonly inFlight = new Set<string>();
  private lastRepeatCheck = -Infinity;
  private fails: ReadonlyMap<string, number> = new Map();

  constructor(private readonly deps: AutoRecoverDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private on(): boolean { try { return autoRecoverOn(this.deps.config()); } catch { return true; } }
  private safe<T>(fn: () => T, fallback: T): T { try { return fn(); } catch { return fallback; } }
  private log(event: Record<string, unknown>): void { this.safe(() => this.deps.log(event), undefined); }
  private sleep(ms: number): Promise<void> {
    return this.deps.sleep ? this.deps.sleep(ms) : new Promise((r) => { const t = setTimeout(r, ms); (t as { unref?: () => void }).unref?.(); });
  }

  private ranked(from: RecoverAgent, agents: readonly RecoverAgent[], stronger = false): Candidate[] {
    const me = this.safe(() => this.deps.candidate(from), null);
    const cands = agents.filter((a) => mayTakeWork(a, from.id) && !this.deps.limitHit(a.id)).map((a) => this.safe(() => this.deps.candidate(a), null)).filter((c): c is Candidate => !!c);
    return stronger ? rankStronger(me?.level ?? null, from.provider, from.model, cands) : rankReplacements(me?.level ?? null, cands);
  }

  // ─── 1. Out of plan ────────────────────────────────────────────────────────

  /** LimitWatch saw `agentId` run out of plan; `twin` is its twin with the most plan left (never one at 0%).
   *  True when the manager was told here. */
  onLimitHit(agentId: string, resetsAt: number | null, twin: { id: string; name: string; left: number | null } | null): boolean {
    if (!this.on()) return false;
    const agents = this.safe(() => this.deps.agents(), []);
    const a = agents.find((x) => x.id === agentId);
    if (!a || a.isGod) return false;
    const cards = doingCardsOf(agentId, this.safe(() => this.deps.cards(), []));
    if (!cards.length) return false;
    const reset = resetsAt === null ? 'reset not reported' : `resets ${new Date(resetsAt).toISOString()}`;
    if (twin && twin.left !== 0) {
      for (const card of cards) {
        void this.handoff(agentId, twin.id, { card: card.id, why: `${nameOf(a)} is out of plan (${reset}); ${twin.name} is the same model on another account`, by: 'app', reason: 'limit' });
      }
      return true;
    }
    const ranked = this.ranked(a, agents);
    for (const card of cards) {
      const { subject, body } = noTwinRequest({ agent: a, card, resetsAt, now: this.now(), ranked, controlDir: this.deps.controlDir() });
      this.safe(() => this.deps.send({ to: 'god', act: 'request', subject, body, work: card.id, requires_reply: false }), undefined);
      this.log({ kind: 'recover-escalated', agentId, card: card.id, reason: 'limit-no-twin', suggested: ranked.slice(0, 5).map((c) => c.id) });
    }
    return true;
  }

  // ─── 4. Seamless handoff ───────────────────────────────────────────────────

  /**
   * Move `card` (default: every doing card of `fromId`) to `toId`. Never throws. `by` is who asked: the
   * app (limit, stall) or the manager's control request.
   */
  async handoff(fromId: string, toId: string, o: { card?: string; why: string; by: 'app' | 'god'; reason?: string }): Promise<{ ok: boolean; error?: string; cards?: string[] }> {
    const agents = this.safe(() => this.deps.agents(), []);
    const from = agents.find((x) => x.id === fromId);
    const to = agents.find((x) => x.id === toId);
    if (!from) return { ok: false, error: `No agent ${fromId}.` };
    if (!to || !mayTakeWork(to, fromId)) return { ok: false, error: `${toId} cannot take work (unknown, the manager, a temp, held or archived).` };
    const all = this.safe(() => this.deps.cards(), []);
    const cards = o.card ? [findCard(o.card, all)].filter((c): c is RecoverCard => !!c && c.status !== 'done') : doingCardsOf(fromId, all);
    if (!cards.length) return { ok: false, error: o.card ? `No open card ${o.card}.` : `${fromId} has no doing card.` };
    const moved: string[] = [];
    for (const card of cards) {
      if (this.inFlight.has(card.id)) continue;
      this.inFlight.add(card.id);
      try {
        await this.moveOne(from, to, card, o);
        moved.push(card.id);
      } catch (e) {
        this.log({ kind: 'recover-handoff-failed', from: fromId, to: toId, card: card.id, error: e instanceof Error ? e.message : String(e) });
      } finally {
        this.inFlight.delete(card.id);
      }
    }
    return moved.length ? { ok: true, cards: moved } : { ok: false, error: 'The handoff is already under way or failed; see log.jsonl.' };
  }

  private async moveOne(from: RecoverAgent, to: RecoverAgent, card: RecoverCard, o: { why: string; by: 'app' | 'god'; reason?: string }): Promise<void> {
    // G3: a writer of a card solved twice hands on its place in "coders" (and "assignee" only when it holds it);
    // never to the other writer, so it is refused before anything is asked or written.
    const patch = handoffPatch(card, from.id, to.id);
    if (!patch) throw new Error(`${to.id} is the other writer of ${card.id}`);
    const ids = [card.id, card.alias];
    // A checkpoint from the agent itself when it can still answer: a live terminal, not out of plan.
    let source: 'agent' | 'existing' | 'built' = 'built';
    const alive = this.deps.live(from.id) && !this.deps.limitHit(from.id) && !this.deps.exited(from.id);
    const path = this.deps.handoffPath(from.id);
    if (alive && path) {
      const asked = this.now();
      this.safe(() => this.deps.steer(from.id, handoffCheckpointText(card, nameOf(to), path)), undefined);
      this.log({ kind: 'recover-checkpoint-asked', agentId: from.id, card: card.id });
      while (this.now() - asked < CHECKPOINT_WAIT_MS) {
        if (this.safe(() => this.deps.handoffWrittenAt(from.id), 0) > asked) { source = 'agent'; break; }
        await this.sleep(CHECKPOINT_POLL_MS);
      }
    }
    let section = findSection(this.safe(() => this.deps.readHandoff(from.id), null), ids);
    if (section && source !== 'agent') source = 'existing';
    const workdir = this.safe(() => this.deps.workdirOf(from.id), null);
    if (!section || source === 'existing') {
      // Built from what the app knows when the agent wrote nothing for this card; added under its own
      // section when there was one, so its words come first.
      let files: string[] = [];
      if (workdir) { try { files = await this.deps.changedFiles(workdir); } catch { files = []; } }
      const built = fallbackSection({ card, from, why: o.why, now: this.now(), lastMail: this.safe(() => this.deps.lastMailFrom(from.id, card.id), null), files, workdir });
      section = section ? `${section}\n\n_The app's notes at the handoff:_\n${built.split('\n').slice(2).join('\n')}` : built;
    }
    this.safe(() => this.deps.writeHandoff(to.id, upsertSection(this.deps.readHandoff(to.id), section!)), undefined);
    const patched = this.safe(() => this.deps.patchTasks([{ id: card.id, patch }]), [] as string[]);
    if (!patched.includes(card.id)) throw new Error(`card ${card.id} could not be reassigned`);
    const handoffPath = this.safe(() => this.deps.handoffPath(to.id), null);
    this.safe(() => this.deps.send({
      to: to.id, act: 'request', requires_reply: false, work: card.id,
      subject: `[handoff] ${card.id} from ${nameOf(from)}: read the handoff and continue`,
      body: continuePrompt({ card, from, handoffPath, workdir, why: o.why })
    }), undefined);
    if (this.deps.live(from.id)) this.safe(() => this.deps.steer(from.id, `[handoff] Card ${card.id} now belongs to ${nameOf(to)} (${to.id}). Stop work on it; do not report on it.`), undefined);
    const note = switchNote(nameOf(from), nameOf(to), o.why);
    const reviewerClash = card.reviewer === to.id ? ` ${nameOf(to)} was its reviewer: name another.` : '';
    this.safe(() => this.deps.send({ to: 'god', act: 'inform', requires_reply: false, work: card.id, subject: `[switch] ${card.id}: ${note}`, body: `${note}. Card ${card.id} reassigned, handoff copied (${source === 'agent' ? 'checkpoint written by the agent' : source === 'existing' ? 'its handoff section plus the app\'s notes' : 'built by the app from the card, its mail and changed files'}), ${nameOf(to)} told to continue.${reviewerClash} Nothing to do unless you disagree.` }), undefined);
    this.log({ kind: 'recover-switch', from: from.id, to: to.id, card: card.id, why: o.why, by: o.by, reason: o.reason, checkpoint: source });
  }

  // ─── 2 and 3. The beat ─────────────────────────────────────────────────────

  beat(): void {
    if (!this.on()) return;
    const now = this.now();
    const agents = this.safe(() => this.deps.agents(), []);
    const cards = this.safe(() => this.deps.cards(), []);
    for (const a of agents) {
      // Office staff (the manager, his assistant, the secretary) hold no cards: nothing to recover.
      if (isOfficeStaff(a) || a.archived) { this.ladder.forget(a.id); continue; }
      const card = doingCardsOf(a.id, cards)[0] ?? null;
      const exited = this.safe(() => this.deps.exited(a.id), null);
      const live = this.safe(() => this.deps.live(a.id), false);
      const hookAt = this.safe(() => this.deps.lastHookAt(a.id), 0);
      const actions = this.ladder.decide({
        id: a.id, card: card?.id ?? null, live, exited: !live && !!exited,
        lastOutputAt: this.safe(() => this.deps.lastOutputAt(a.id), 0), lastHookAt: hookAt, hooks: hookAt > 0,
        held: !!a.onHold || !!a.sleeping || !!this.deps.limitHit(a.id) || this.safe(() => this.deps.heldByControl(a.id), false),
        canRestart: !isTemp(a) && this.safe(() => this.deps.canRestart(), false)
      }, now);
      if (card) for (const act of actions) this.act(a, card, act, agents, exited);
    }
    // Card statuses are watched every beat (a bounce can be short); the mail is read every REPEAT_CHECK_MS.
    if (now - this.lastRepeatCheck >= REPEAT_CHECK_MS) {
      this.lastRepeatCheck = now;
      this.fails = this.safe(() => reviewFails(cards, this.deps.recentMail()), new Map<string, number>());
    }
    this.checkRepeats(agents, cards);
  }

  private act(a: RecoverAgent, card: RecoverCard, act: ReturnType<StallLadder['decide']>[number], agents: RecoverAgent[], exit: { exitCode?: number; signal?: number } | null): void {
    switch (act.kind) {
      case 'step': this.step(a, card, act.step); return;
      case 'failed': this.log({ kind: 'recover-step-failed', agentId: a.id, card: card.id, step: act.step, failures: act.failures }); return;
      case 'recovered': this.log({ kind: 'recover-recovered', agentId: a.id, card: card.id, step: act.step }); return;
      case 'exhausted': this.log({ kind: 'recover-exhausted', agentId: a.id, card: card.id, tried: act.tried }); return;
      case 'escalate': {
        const ranked = this.ranked(a, agents);
        const { subject, body } = stallEscalation({ agent: a, card, failures: act.failures, tried: act.tried, quietMs: act.quietMs, exited: act.exited, exit, ranked, controlDir: this.deps.controlDir() });
        this.safe(() => this.deps.send({ to: 'god', act: 'request', requires_reply: false, work: card.id, subject, body }), undefined);
        this.log({ kind: 'recover-escalated', agentId: a.id, card: card.id, reason: act.exited ? 'exited' : 'stalled', failures: act.failures, tried: act.tried, suggested: ranked.slice(0, 3).map((c) => c.id) });
      }
    }
  }

  private step(a: RecoverAgent, card: RecoverCard, step: StallStep): void {
    const now = this.now();
    const quiet = now - Math.max(this.safe(() => this.deps.lastOutputAt(a.id), 0), this.safe(() => this.deps.lastHookAt(a.id), 0));
    let ok = false;
    if (step === 'nudge') ok = this.safe(() => this.deps.type(a.id, nudgeText(card, quiet), false), false);
    else if (step === 'escape') ok = this.safe(() => this.deps.type(a.id, rePromptText(card, this.deps.handoffPath(a.id)), true), false);
    else {
      if (step === 'fresh') this.ensureSection(a, card);
      // The first prompt of the restarted session rides its wake mail (the worker wake types it once the CLI is up).
      this.safe(() => this.deps.send({
        to: a.id, act: 'request', requires_reply: false, work: card.id,
        subject: `[recover] ${step === 'fresh' ? 'New session' : 'Restarted'}: continue ${card.id}`,
        body: continuePrompt({ card, from: a, handoffPath: this.deps.handoffPath(a.id), workdir: null, why: step === 'fresh' ? 'your last session hung and a new one was started' : 'your terminal was restarted', own: true })
      }), undefined);
      ok = this.safe(() => this.deps.restart(a.id, step === 'fresh', `recover: ${step}`), false);
    }
    this.log({ kind: 'recover-step', agentId: a.id, card: card.id, step, ok, quietMs: quiet });
  }

  /** Before a fresh session: the agent's handoff.md holds a section for the card, built when it has none. */
  private ensureSection(a: RecoverAgent, card: RecoverCard): void {
    const text = this.safe(() => this.deps.readHandoff(a.id), null);
    if (findSection(text, [card.id, card.alias])) return;
    const section = fallbackSection({ card, from: a, why: 'its session hung', now: this.now(), lastMail: this.safe(() => this.deps.lastMailFrom(a.id, card.id), null), files: [], workdir: this.safe(() => this.deps.workdirOf(a.id), null) });
    this.safe(() => this.deps.writeHandoff(a.id, upsertSection(text, section)), undefined);
  }

  private checkRepeats(agents: RecoverAgent[], cards: RecoverCard[]): void {
    const due = this.repeats.check(cards, this.fails, (id) => this.safe(() => this.deps.modelOf(id), null));
    for (const d of due) {
      const author = agents.find((x) => x.id === d.author);
      if (!author) continue;
      const ranked = this.ranked(author, agents, true);
      const { subject, body } = repeatFailureMessage({ card: d.card, author, count: d.count, ranked, controlDir: this.deps.controlDir() });
      this.safe(() => this.deps.send({ to: 'god', act: 'request', requires_reply: false, work: d.card.id, subject, body }), undefined);
      this.log({ kind: 'recover-repeat-failure', agentId: author.id, card: d.card.id, model: d.model, count: d.count, suggested: ranked.slice(0, 3).map((c) => c.id) });
    }
  }
}
