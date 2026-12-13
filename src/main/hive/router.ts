/**
 * The message router: normalise, deliver, bounce and drain every outbox.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isTempAgentId } from '../../shared/tempAgent';
import { canReceiveInbox, bridgeOf } from '../../shared/agentProvider';
import { selectBroadcastTargets, heldBroadcastSkips, isStandByBroadcast, isStatusOnlyReply, STANDBY_PREFIX, STATUS_PREFIX } from '../../shared/broadcast';
import { cleanWorkId } from '../../shared/workId';
import { cleanDecision } from '../../shared/projectBrief';
import { GATEWAY_ID } from '../gatewayStore';
import { cleanMeetingTag } from '../../shared/meeting';
import { mailChosen, mailOptions } from '../../shared/mailChoices';
import { isLive } from '../../shared/agentLive';
import { isOfficeStaff } from '../../shared/officeStaff';
import { RESEARCH_RECORD, type MessageAct, type HiveMessage } from './types';
import { HOP_CAP, stamp, shortRand, isSafeMessageId, repairLiteralLineBreaksInJsonStrings, repairLoneBackslashesInJsonStrings, ambiguousBackslashesInJsonStrings, isoTimeOrNull } from './helpers';
import type { HiveManager } from '../hive';
import { peerThread, peerEscalation, PEER_ROUND_CAP, CC_PREFIX, type PeerThread } from './peerThreads';
import { ownerStopNote, ownerStopOf } from '../stopWork';
/** Agent|stop pairs the manager was already told about (one note per stop). */
const toldOwnerStop = new Set<string>();
import { parseProjects } from '../../shared/projects';
import { noteFailure } from '../../core/failureLog';
import { OFFICE_WORK, saveResearchPaper } from '../researchSave';

// — messaging —

/** Normalize a partial message into a full HiveMessage.
 *
 *  The id becomes the inbox filename. On the agent outbox path the harness
 *  OWNS it (`harnessId`, public #566): outbox JSON is agent authored, and a
 *  sender id used to flow straight into deliver(), so a duplicate id
 *  overwrote earlier mail, a path like id quarantined it unlogged, and `../`
 *  wrote outside the hive. Other callers (the UI) keep their id when it is a plain name; an unsafe
 *  one is replaced, never used as a path. */
export function normalize(this: HiveManager, partial: Partial<HiveMessage>, from: string, opts: { harnessId?: boolean } = {}): HiveMessage {
  const act = (partial.act ?? 'inform') as MessageAct;
  return {
    id: !opts.harnessId && isSafeMessageId(partial.id) ? partial.id : `${stamp()}-${shortRand()}`,
    conversation: partial.conversation ?? `conv-${shortRand()}`,
    in_reply_to: partial.in_reply_to ?? null,
    from: partial.from ?? from,
    to: partial.to ?? 'god',
    act,
    subject: partial.subject ?? '',
    body: partial.body ?? '',
    // hops is harness owned (public #563). An agent written value is only a
    // carried count: clamp it to 0..HOP_CAP so an echoed relay keeps
    // climbing toward the cap while a copied forward `hops: 13` cannot read
    // as a runaway loop. Only a harness bounce moves it (bounceToGod).
    hops: Math.max(0, Math.min(typeof partial.hops === 'number' && Number.isFinite(partial.hops) ? Math.floor(partial.hops) : 0, HOP_CAP)),
    // A note (0.5.6) never asks for a reply, whatever its sender wrote.
    requires_reply: act === 'note' ? false : partial.requires_reply ?? ['request', 'query', 'propose'].includes(act),
    needs_human: partial.needs_human ?? false,
    // Kept only when it reads as a time, and written back as ISO so the
    // floor's newest first sort (string order) holds. An agent that writes
    // "", "now" or a local time string gets the routing time instead: a bad
    // created_at blanked the orchestrator screen (PR 856).
    created_at: isoTimeOrNull(partial.created_at) ?? new Date().toISOString(),
    // The optional work id (0.5.6), kept as one short line or not at all.
    ...(cleanWorkId(partial.work) ? { work: cleanWorkId(partial.work) } : {}),
    // Quick choices (phase 4, shared/mailChoices.ts): buttons on mail to the
    // human, and the pick on the human's reply. Kept only when valid.
    ...(mailOptions(partial.options) ? { options: mailOptions(partial.options) } : {}),
    ...(mailChosen(partial.chosen) ? { chosen: mailChosen(partial.chosen) } : {}),
    // A decision for the project's decisions.md (plan 2026-12-09), one line or not at all.
    ...(cleanDecision(partial.decision) ? { decision: cleanDecision(partial.decision) } : {}),
    // A reply to an opinion meeting (md-send --meeting), kept only when well formed.
    ...(cleanMeetingTag(partial.meeting) ? { meeting: cleanMeetingTag(partial.meeting) } : {}),
    // A research paper to save (md-send --research), only as the literal true.
    ...(partial.research === true ? { research: true as const } : {})
  };
}

/** Atomically deliver a message into a recipient agent's inbox.
 *  Returns false when the recipient has no inbox, so the caller can bounce and
 *  log the drop rather than let the message vanish. */
export function deliver(this: HiveManager, msg: HiveMessage, toId: string): boolean {
  const inbox = join(this.agentDir(toId), 'inbox');
  if (!existsSync(inbox)) {
    if (!this.demandWake || !this.registry().agents[toId]) return false;
    mkdirSync(inbox, { recursive: true });
  }
  // normalize() guarantees this; the check keeps any future caller from
  // turning an id into a path.
  if (!isSafeMessageId(msg.id)) throw new Error(`hive: refusing an unsafe message id ${JSON.stringify(msg.id)}`);
  this.atomicWriteJson(join(inbox, `${msg.id}.json`), msg);
  // Urgent mail to a busy agent rides its next tool hook instead of waiting for the turn end (main/midTurnMail.ts).
  // After the write, so the file a cut note names exists; never in the way of the delivery itself.
  try { this.midTurnMail?.(msg, toId); } catch { /* the wake path still carries it */ }
  try { if (!isTempAgentId(toId) && this.registry().agents[toId]?.role !== 'temp') this.demandWake?.(toId); } catch { /* mail is durable; the demand beat retries */ }
  return true;
}

/** One harness bounce of `msg` to god: bump the hop counter, rewrite the
 *  subject, and drop with a hop-cap log once the counter passes HOP_CAP.
 *  Agents cannot move hops past the cap (normalize clamps what they wrote),
 *  so this fuse fires only on a real relay loop, a bounced mail that keeps
 *  coming back undeliverable (public #563). */
export function bounceToGod(this: HiveManager, msg: HiveMessage, godId: string, subject: string): void {
  const hops = msg.hops + 1;
  if (hops > HOP_CAP) {
    // loop guard — drop a runaway message rather than let agents ping-pong.
    // There's no human queue to fall back on; the god agent owns conflicts.
    this.appendLog({ kind: 'drop', reason: 'hop-cap', from: msg.from, to: msg.to, id: msg.id });
    return;
  }
  this.deliver({ ...msg, hops, to: godId, subject }, godId);
}

export function routeMessage(this: HiveManager, msg: HiveMessage): void {
  // The office gateway (main/gatewayStore.ts): mail to `gateway` is a reply to a Claude Code session outside the
  // office. The gateway store files it; it is never delivered to an agent and wakes no one. With no store, dropped.
  if (msg.to === GATEWAY_ID) {
    let taken = false;
    try { taken = this.gatewayIntercept?.(msg) === true; } catch { taken = false; }
    if (!taken) this.appendLog({ kind: 'gateway-drop', id: msg.id, from: msg.from });
    return;
  }
  let reg = this.registry();
  const godId = reg.godId ?? 'god';
  // The hive has no separate human-approval queue — approvals are native to
  // each agent's Claude Code session (and approvable remotely). A message aimed
  // at "human" is handled by the god/orchestrator, the human's proxy here.
  const resolveTo = (to: string): string => (to === 'human' || to === 'god' ? godId : to);
  // 12 Dec 2026: an employee on the roster who has never started here has no registry row (the first start writes
  // it), so mail to them, from anyone (the meeting's 'human', the gateway, god, a peer), had no inbox and bounced to
  // god as undeliverable. The app's rosterEnroll gives the row a sleeping employee has (enrollSleeping) first; the
  // mail below is then filed and wakes them through the demand start like any sleeping employee's.
  if (msg.to !== 'broadcast' && this.rosterEnroll) {
    const to = resolveTo(msg.to);
    if (to !== godId && to !== RESEARCH_RECORD && to !== msg.from && !reg.agents[to]) {
      let meta: ReturnType<NonNullable<HiveManager['rosterEnroll']>> = null;
      try { meta = this.rosterEnroll(to); } catch { meta = null; }
      if (meta && meta.id === to && this.enrollSleeping(meta)) reg = this.registry();
    }
  }
  // 9 Dec 2026 (peerThreads.ts): mail between two workers who share a card or
  // a project goes straight to the peer, with a [cc] copy to god below (quiet,
  // or waking when peerEscalation says god is needed). Past PEER_ROUND_CAP
  // messages on one thread it goes to god instead.
  let peer: PeerThread | null = null;
  if (msg.to !== 'broadcast') {
    try {
      const isWorker = (a: string): boolean => {
        const row = reg.agents[a];
        return !!row && a !== godId && !isOfficeStaff(row) && !isTempAgentId(a) && row.role !== 'temp';
      };
      const to = resolveTo(msg.to);
      if (isWorker(msg.from) || msg.from === godId) {
        const ledger = this.tasks() as { tasks?: unknown };
        peer = peerThread(this, {
          cards: Array.isArray(ledger?.tasks) ? ledger.tasks : [],
          projects: msg.from === godId || !isWorker(to) ? [] : readProjectsFile(this.root()),
          isWorker
        }, { from: msg.from, to, work: msg.work }, godId);
      }
    } catch { peer = null; /* a ledger that cannot be read: route as before */ }
  }
  if (peer?.capped) {
    this.appendLog({ kind: 'peer-round-cap', id: msg.id, from: msg.from, to: msg.to, work: peer.card, round: peer.round, cap: PEER_ROUND_CAP });
    msg = { ...msg, to: godId, subject: `[round cap: ${peer.pair[0]} and ${peer.pair[1]} passed ${PEER_ROUND_CAP} messages on ${peer.card}; this was for ${msg.to}, step in] ${msg.subject}` };
  }
  const targets = msg.to === 'broadcast'
    // The roster for fan-out is the ACTIVE registry: skip the send-only prep
    // assistant and any archived agent (closed tab). Hookless providers are
    // NOT skipped — the per-target path below already serves them a terminal
    // work order, so excluding them here only made a broadcast invisible to an
    // agent that direct mail reaches fine. See selectBroadcastTargets.
    ? selectBroadcastTargets(reg.agents, msg.from)
    // Never deliver to self — guards a god → "human" message looping back to god.
    : [resolveTo(msg.to)].filter((t) => t !== msg.from);
  if (msg.to === 'broadcast') {
    const skipped = heldBroadcastSkips(reg.agents, msg.from);
    if (skipped.length) this.appendLog({ kind: 'broadcast-skip-held', id: msg.id, skipped });
  }
  // Targets that actually took delivery. The log below reports these instead of
  // intent, so a bounced or dropped message can never read as delivered.
  const delivered: string[] = [];
  // No agents/<t>/inbox — an id that isn't on the floor. This was the one
  // delivery failure with neither bounce nor log, so the sender saw a routed
  // message and the mail simply ceased to exist. Record the drop beside the
  // hop-cap one and bounce to god, mirroring the undeliverable bounces below.
  const unknownRecipient = (t: string): void => {
    this.appendLog({ kind: 'drop', reason: 'no-inbox', from: msg.from, to: t, id: msg.id });
    if (t !== godId) {
      this.bounceToGod(msg, godId, `[undeliverable — no agent "${t}" on this floor; check the id against the roster] ${msg.subject}`);
    }
  };
  for (const t of targets) {
    // RESEARCH_RECORD is where a research paper is saved, never a mailbox, even
    // if an agent carries that id: mail that reaches routing addressed to it
    // (no research flag, a paper from anyone but the secretary, or one the save
    // did not take: routeOnce's takeResearch) is an unknown recipient.
    if (t === RESEARCH_RECORD) { unknownRecipient(t); continue; }
    // The send-only prep assistant must never be a delivery target: it doesn't
    // drain an inbox, so direct mail to it would rot unread (observed live: a
    // task brief plus the follow-up reprimand about the unread inbox, both
    // unread for hours). Bounce such mail to god instead, so the sender's intent
    // surfaces immediately and nothing is silently lost.
    if (reg.agents[t]?.isAssistant) {
      this.bounceToGod(msg, godId, `[bounced — "${t}" is the send-only prep assistant; route work to a real agent] ${msg.subject}`);
      continue;
    }
    // The office secretary takes requests from the manager and the owner only (owner's decision, secretary plan):
    // mail from god, `human` and `system` (the app's meeting mail) is delivered as to any agent; anyone else's goes
    // to god with who asked, and the sender is told (secretaryBounce).
    if (reg.agents[t]?.isSecretary && !secretaryTakesFrom(msg.from, reg)) {
      secretaryBounce.call(this, msg, t, godId);
      continue;
    }
    // An ARCHIVED recipient (its terminal is gone) still has an inbox, so the
    // mail lands there, reads as delivered and stays unread. Filing it is
    // right: a worker re-hired under the same id reads it on its first turn.
    // But the sender learned nothing, so god kept mailing dead agents for
    // hours. Mail that expects an answer is now filed AND its sender told at
    // once that no one is there; inform only mail is filed quietly. Before
    // the provider branches on purpose: with no terminal there is nothing to
    // hand a work order to. The notice is ROUTED, so a hookless sender gets
    // it the way it gets any mail; it never asks for a reply, so no loop
    // (public #512).
    // A stopped agent (0.5.8, shared/agentLive.ts) has no terminal either.
    const target = reg.agents[t];
    const demandDelivery = !!this.demandWake && !!target && !isTempAgentId(t) && target.role !== 'temp';
    // F27: so does a row that reads live with no terminal. Its mail waited
    // and its sender, seeing a live row, waited for an answer.
    const noSession = t !== godId && !!target && isLive(target) && this.hasNoSession(t, target);
    if (!demandDelivery && t !== godId && target && (!isLive(target) || noSession)) {
      const gone = target.archived ? 'archived' : 'stopped';
      if (this.deliver(msg, t)) delivered.push(t);
      this.appendLog({ kind: 'archived-recipient', from: msg.from, to: t, id: msg.id, act: msg.act, ...(noSession ? { noSession: true } : target.archived ? {} : { stopped: true }) });
      const sender = reg.agents[msg.from];
      if (msg.requires_reply && sender && isLive(sender)) {
        this.routeMessage(this.normalize({
          to: msg.from,
          act: 'inform',
          in_reply_to: msg.id,
          conversation: msg.conversation,
          work: msg.work,
          hops: msg.hops + 1,
          requires_reply: false,
          subject: noSession
            ? `[no one is there to answer: "${t}" has no session] ${msg.subject}`
            : `[no one is there to answer — "${t}" is ${gone}] ${msg.subject}`,
          body: (noSession
            ? `Your ${msg.act} to ${t} was filed in its inbox, but ${t} has no running session, so nothing reads it until ${t} is started. `
            : `Your ${msg.act} to ${t} was filed in its inbox, but ${t} has no live terminal (${gone}), `
              + `so it will only be read if ${t} is restored or re-hired under the same id. `)
            + 'If you need this done now, route it to an agent on the live roster or hire one.'
        }, 'system'));
      }
      continue;
    }
    // A provider without safe-idle lifecycle state (a hookless custom command)
    // would let direct mail rot unread. Claude and bridged Antigravity/Codex
    // receive directly into inbox/ for guarded renderer delivery. Otherwise try
    // a terminal work-order handoff to its REPL (#53);
    // if the renderer is unavailable, bounce to god to relay. God is exempt
    // (the bounce target).
    if (!demandDelivery && t !== godId && !canReceiveInbox(reg.agents[t]?.provider)) {
      if (!this.emitTerminalHandoff(msg, t)) {
        this.bounceToGod(msg, godId, `[undeliverable — "${t}" runs ${reg.agents[t]?.provider ?? 'a hookless CLI'} and the terminal handoff failed (renderer unavailable); relay this to it] ${msg.subject}`);
      } else delivered.push(t);
      continue;
    }
    // 1d — proxy-tier providers (qwen) CAN receive inbox, but only via a
    // SYNTHESIZED Stop, which just advances the cursor — the sidecar observes the
    // CLI's stream and can't inject a drain reason back into its turn. So the real
    // mail rides the terminal work-order path verbatim, exactly like a hookless
    // provider; the synthesized Stop→drain keeps the cursor in step.
    const proxyDesc = bridgeOf(reg.agents[t]?.provider);
    if (!demandDelivery && t !== godId && proxyDesc?.kind === 'proxy' && proxyDesc.inboxDelivery === 'terminal') {
      if (!this.emitTerminalHandoff(msg, t)) {
        this.bounceToGod(msg, godId, `[undeliverable — "${t}" runs ${reg.agents[t]?.provider ?? 'a proxy-tier CLI'} and the terminal handoff failed (renderer unavailable); relay this to it] ${msg.subject}`);
      } else delivered.push(t);
      continue;
    }
    // 0.5.6: a `done` god has nothing to do with reaches it as a note
    // (setQuietDone). The sender's own copy stays `done`.
    const quiet = t === godId && msg.act === 'done' && this.isQuietDone(msg.from);
    if (this.deliver(quiet ? { ...msg, act: 'note', requires_reply: false } : msg, t)) { delivered.push(t); continue; }
    unknownRecipient(t);
  }
  this.appendLog({ kind: 'message', from: msg.from, to: msg.to, act: msg.act, subject: msg.subject, id: msg.id, delivered });
  // 9 Dec 2026: the manager's mail to an agent under the owner's stop waits silently. Tell him
  // once per agent and stop why, so he asks the owner to press Resume instead of waiting.
  if (msg.from === godId) {
    for (const t of delivered) {
      if (t === godId) continue;
      const stop = ownerStopOf(this.root(), t);
      if (!stop) continue;
      const key = `${t}|${stop.scope}|${stop.at}`;
      if (toldOwnerStop.has(key)) continue;
      toldOwnerStop.add(key);
      try {
        this.send({ to: godId, act: 'inform', requires_reply: false, subject: `[stopped] ${this.registry().agents[t]?.name ?? t} is stopped by the owner`, body: ownerStopNote(stop, this.registry().agents[t]?.name ?? t) }, 'system');
      } catch { /* best effort */ }
    }
  }
  // God's copy of peer mail. Usually a note, written straight into its inbox
  // without the demand wake and held by its "[cc]" subject (hiveNudge
  // heldNote), so god reads it with its next wake. When the mail needs god (the
  // person, a decision, a blocker, the work done: peerEscalation) the copy is
  // delivered as an inform that wakes him, subject "[peer <reason>]".
  if (peer && !peer.capped && delivered.length) {
    try {
      const godInbox = join(this.agentDir(godId), 'inbox');
      if (existsSync(godInbox)) {
        const ccId = isSafeMessageId(`${msg.id}-cc`) ? `${msg.id}-cc` : `${stamp()}-${shortRand()}`;
        const wake = peerEscalation(msg);
        if (wake) {
          const cc: HiveMessage = { ...msg, id: ccId, to: godId, act: 'inform', requires_reply: false, subject: `[peer ${wake}: ${msg.from} to ${msg.to}] ${msg.subject}` };
          this.deliver(cc, godId);
        } else {
          const cc: HiveMessage = { ...msg, id: ccId, to: godId, act: 'note', requires_reply: false, subject: `${CC_PREFIX} ${msg.subject}` };
          this.atomicWriteJson(join(godInbox, `${ccId}.json`), cc);
        }
        this.appendLog({ kind: 'peer-cc', id: ccId, of: msg.id, from: msg.from, to: msg.to, work: peer.card, via: peer.via, round: peer.round, ...(wake ? { wake } : {}) });
      }
    } catch { /* the peer has its mail; the copy is best effort */ }
  }
  this.emitMessage(msg, targets);
}

/** Who may mail the secretary: the manager (god), the owner (`human`) and the app (`system`). */
function secretaryTakesFrom(from: string, reg: ReturnType<HiveManager['registry']>): boolean {
  return from === 'human' || from === 'system' || from === (reg.godId ?? 'god') || reg.agents[from]?.isGod === true;
}

/** The note a sender gets when its mail to the secretary went to the manager. */
export const SECRETARY_BOUNCE_NOTE = 'The secretary takes requests from the manager only; your request went to him.';

/**
 * Mail to the secretary from an agent other than the manager: it goes to god with who asked for what, and the sender
 * gets a note (from `system`, never asking for a reply). A member of an open meeting's opinions round is also told
 * the command for a question to the secretary in that meeting (hive.meetingAskOf, main/meetingStore.ts).
 */
function secretaryBounce(this: HiveManager, msg: HiveMessage, secretaryId: string, godId: string): void {
  this.appendLog({ kind: 'secretary-bounce', from: msg.from, to: secretaryId, id: msg.id });
  this.bounceToGod(msg, godId, `[for the secretary — from ${msg.from}] ${msg.subject}`);
  if (!this.registry().agents[msg.from]) return;
  let meetingId: string | null = null;
  try { meetingId = this.meetingAskOf?.(msg.from) ?? null; } catch { meetingId = null; }
  const body = meetingId
    ? `${SECRETARY_BOUNCE_NOTE} To ask the secretary in this meeting, use: md-send --meeting ${meetingId} --ask-secretary --body "<question>"`
    : SECRETARY_BOUNCE_NOTE;
  try {
    this.routeMessage(this.normalize({
      to: msg.from,
      act: 'note',
      in_reply_to: msg.id,
      conversation: msg.conversation,
      work: msg.work,
      hops: msg.hops + 1,
      requires_reply: false,
      subject: `[sent to the manager, not the secretary] ${msg.subject}`,
      body
    }, 'system'));
  } catch { /* best effort: god has the mail */ }
}

/** A knowledge store that is off: what a paper is saved with when the app set none (hive.setResearchKnowledge). */
const NO_KNOWLEDGE = { active: () => false, ingestText: () => undefined };

/**
 * The secretary's research paper (`md-send --research`, the message's `research` flag), saved before routing to
 * `<hive>/projects/<work>/research/` when `work` is a project in projects.json, else `<hive>/research/` (the office) and into the knowledge store when it is on
 * (main/researchSave.ts). True when the message is consumed: sent to RESEARCH_RECORD and saved. Sent to anyone
 * else it is routed as usual as well; a paper to the record the save did not take goes on to routing, which bounces
 * it to god as an unknown recipient. From any sender but the secretary the flag is ignored (false, nothing saved).
 */
function takeResearch(this: HiveManager, msg: HiveMessage): boolean {
  if (msg.research !== true || this.registry().agents[msg.from]?.isSecretary !== true) return false;
  // Only a project in projects.json gets a research folder of its own; any other `work` (a card id, a made-up name,
  // none) is the office's, so a paper never makes a projects/<id> folder for a project that does not exist.
  const work = msg.work ?? '';
  const projectId = work !== OFFICE_WORK && readProjectsFile(this.root()).some((p) => (p as { id?: unknown }).id === work)
    ? work : OFFICE_WORK;
  const path = saveResearchPaper(
    { root: this.root(), knowledge: this.researchKnowledge ?? NO_KNOWLEDGE },
    { projectId, title: msg.subject, text: msg.body, stamp: Date.now() }
  );
  this.appendLog({ kind: path ? 'research-saved' : 'research-save-failed', from: msg.from, id: msg.id, work: msg.work ?? null, ...(path ? { path } : {}) });
  return !!path && msg.to === RESEARCH_RECORD;
}

/** projects.json, read fresh for each peer message (shared/projects.ts parses it; never throws). */
function readProjectsFile(root: string | null): unknown[] {
  if (!root) return [];
  try { return parseProjects(JSON.parse(readFileSync(join(root, 'projects.json'), 'utf8'))); } catch { return []; }
}

/** Tell the renderer a message was routed, with its resolved recipients, so
 *  the floor can fly an envelope from the sender to each one. Best-effort. */
export function emitMessage(this: HiveManager, msg: HiveMessage, targets: string[]): void {
  this.emit?.('hive:message', {
    id: msg.id,
    from: msg.from,
    to: msg.to,
    act: msg.act,
    subject: msg.subject,
    targets,
    // Coral-tints the floor envelope for a message the agent flagged for the
    // human (now routed to the god proxy). Cosmetic only — no queue behind it.
    needsHuman: msg.to === 'human',
    // For the owner's notifications (main/attentionSources.ts): mail flagged for the person,
    // whether it carries quick choices, and the card it is about.
    ...(msg.needs_human === true && msg.from !== 'human' ? { flagged: true } : {}),
    ...(msg.to === 'human' || msg.needs_human === true ? {
      ...(Array.isArray(msg.options) && msg.options.length ? { choices: msg.options.length } : {}),
      ...(msg.work ? { work: msg.work } : {})
    } : {})
  });
  try { this.onRouted?.(msg); } catch { /* an observer never stops routing */ }
}

/** Non-Claude providers cannot drain hive inbox; hand direct mail to the
 *  renderer so it can queue a terminal work order for the target PTY. */
export function emitTerminalHandoff(this: HiveManager, msg: HiveMessage, targetId: string): boolean {
  const event = {
    id: msg.id,
    from: msg.from,
    to: targetId,
    act: msg.act,
    subject: msg.subject,
    body: msg.body,
    requiresReply: msg.requires_reply,
    createdAt: msg.created_at
  };
  const delivered = this.emit?.('hive:terminalHandoff', event) === true;
  this.appendLog({
    kind: 'terminal-handoff',
    from: msg.from,
    to: targetId,
    act: msg.act,
    subject: msg.subject,
    id: msg.id,
    delivered
  });
  return delivered;
}

/** The outbox repairs, narrowest first; JSON.parse is the acceptance gate.
 *  Literal line breaks alone keep their old log; anything needing the
 *  backslash repair (alone or after the line-break one) is 'lone-backslash'.
 *  A backslash repair that would have to guess (a path whose `\n` or `\t`
 *  may be a folder name, ambiguousBackslashesInJsonStrings) is not made:
 *  `ambiguous`, and the file is quarantined like an irreparable one. */
function repairOutboxJson(raw: string): { partial: Partial<HiveMessage>; repair: string } | { ambiguous: true } | null {
  const tryParse = (text: string): Partial<HiveMessage> | null => {
    try { return JSON.parse(text) as Partial<HiveMessage>; } catch { return null; }
  };
  const lines = repairLiteralLineBreaksInJsonStrings(raw);
  if (lines.changed) {
    const p = tryParse(lines.text);
    if (p) return { partial: p, repair: 'literal-line-break' };
  }
  const slashes = repairLoneBackslashesInJsonStrings(lines.text);
  if (slashes.changed) {
    if (ambiguousBackslashesInJsonStrings(raw)) return { ambiguous: true };
    const p = tryParse(slashes.text);
    if (p) return { partial: p, repair: lines.changed ? 'literal-line-break+lone-backslash' : 'lone-backslash' };
  }
  return null;
}

const AMBIGUOUS_BACKSLASH_REASON = 'a path mixes lone backslashes with ones that read as escapes (\\n, \\t, ...), so what it meant cannot be known';

/** Drafts whose claim failed and was logged, per manager, so a stuck file logs once. */
const claimFailures = new WeakMap<object, Set<string>>();

/** Claim an outbox draft by moving it into outbox/.sent BEFORE it is routed or
 *  its sender told. A draft that cannot be moved (no .sent, a locked or
 *  unwritable folder) is left untouched for the next tick and logged once, so
 *  it is never delivered again under a fresh id nor noticed every tick. */
function claimDraft(this: HiveManager, id: string, outbox: string, f: string, dest: string): boolean {
  const key = `${id}/${f}`;
  let seen = claimFailures.get(this);
  if (!seen) { seen = new Set(); claimFailures.set(this, seen); }
  try {
    mkdirSync(join(outbox, '.sent'), { recursive: true });
    renameSync(join(outbox, f), dest);
    seen.delete(key);
    return true;
  } catch {
    if (!seen.has(key)) {
      seen.add(key);
      try { this.appendLog({ kind: 'outbox-claim-failed', from: id, file: f }); } catch { /* best effort */ }
    }
    return false;
  }
}

/** 9 Dec 2026: a quarantined outbox file used to be silent, so the manager
 *  told the human "we started" while his first two orders lay dropped. The
 *  sender now hears at once, as a routed inform from 'system'. No loop: the
 *  notice is written straight to an inbox, never to an outbox, it asks for no
 *  reply, and nothing is sent for a 'system' sender or an id not on the floor. */
function notifyMalformedOutbox(this: HiveManager, senderId: string, file: string, err: unknown): void {
  if (senderId === 'system' || senderId === 'human') return;
  try {
    if (!this.registry().agents[senderId]) return;
    const reason = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim().slice(0, 160);
    this.routeMessage(this.normalize({
      to: senderId,
      act: 'inform',
      requires_reply: false,
      subject: `[not sent: your outbox file ${file} is not valid JSON: ${reason}]`,
      body: `Your outbox file ${file} could not be read as JSON (${reason}), so nobody received it; it was moved to outbox/.sent/bad-${file}. `
        + 'Write the message again as a new file: write paths with forward slashes (D:/folder/file), or create the file with the Write tool or JSON.stringify so every quote and backslash is escaped. '
        + 'If you told anyone it was sent, correct that.'
    }, 'system'));
  } catch { /* best effort: the drop is already logged */ }
}

/** 9 Dec 2026 (noise): a stand-by broadcast, or a status-only reply to the
 *  manager, is written straight into the inboxes as a quiet note (subject
 *  STANDBY_PREFIX / STATUS_PREFIX, act 'note', no reply asked) without the
 *  demand wake; wakesReceiver never wakes for it, so it rides each receiver's
 *  next wake. Returns false to route the message as usual. Not in a turn that
 *  began with a person's words, and never for 'system' or a temp. */
function fileQuietly(this: HiveManager, msg: HiveMessage): boolean {
  if (msg.from === 'system' || msg.from === 'human' || isTempAgentId(msg.from) || this.isFounderTurn(msg.from)) return false;
  const reg = this.registry();
  const godId = reg.godId ?? 'god';
  let kind: 'standby' | 'status' | null = null;
  let targets: string[] = [];
  if (isStandByBroadcast(msg)) {
    kind = 'standby';
    targets = selectBroadcastTargets(reg.agents, msg.from);
  } else if ((msg.to === 'god' || msg.to === 'human' || msg.to === godId) && msg.from !== godId && isStatusOnlyReply(msg)) {
    kind = 'status';
    targets = [godId];
  }
  if (!kind) return false;
  const prefix = kind === 'standby' ? STANDBY_PREFIX : STATUS_PREFIX;
  const note: HiveMessage = { ...msg, act: 'note', requires_reply: false, subject: `${prefix} ${msg.subject}`.trim() };
  const filed: string[] = [];
  for (const t of targets) {
    const inbox = join(this.agentDir(t), 'inbox');
    if (!existsSync(inbox)) continue;
    this.atomicWriteJson(join(inbox, `${msg.id}.json`), { ...note, to: kind === 'standby' ? msg.to : t });
    filed.push(t);
  }
  this.appendLog({ kind: kind === 'standby' ? 'broadcast-standby' : 'status-note', from: msg.from, to: msg.to, id: msg.id, delivered: filed });
  this.emitMessage(note, filed);
  return true;
}

/** 9 Dec 2026: the router now also runs on fs.watch events, ~50 ms after an
 *  agent starts writing a draft, so a file may still be half written. An
 *  unparsable draft younger than this is left for the next pass (the writer's
 *  own close fires another event; the poll is the fallback), never quarantined. */
export const YOUNG_DRAFT_MS = 1000;

/** True when the file at `full` was modified less than YOUNG_DRAFT_MS ago. */
export function isYoungDraft(full: string, now = Date.now()): boolean {
  try { return now - statSync(full).mtimeMs < YOUNG_DRAFT_MS; } catch { return false; }
}

/** Does a recursive fs.watch event on agents/ name a draft in an outbox
 *  (`<id>/outbox/<f>.json`, either separator)? A missing name (some platforms
 *  give none) counts, to be safe. outbox/.sent and inbox writes don't, so the
 *  router's own moves don't trigger it again. */
export function isOutboxDraftEvent(file: string | Buffer | null | undefined): boolean {
  if (file == null) return true;
  const parts = String(file).split(/[\\/]/).filter(Boolean);
  if (parts.length < 2) return false;
  if (parts.length === 2) return parts[1] === 'outbox'; // the folder itself changed
  // md-send writes <name>.json.tmp and renames it: the rename's event names the .json.
  return parts.length === 3 && parts[1] === 'outbox' && !parts[2].startsWith('.') && !parts[2].endsWith('.tmp');
}

/** `keyTasks: false` skips keying tasks.json: the watcher-driven passes leave
 *  it to the poll tick, which runs it at most once per tasks.json change.
 *  `waitYoung: true` (the router loop) leaves an unreadable draft younger
 *  than YOUNG_DRAFT_MS for the next pass; a direct call routes or
 *  quarantines it at once, as before. */
export function routeOnce(this: HiveManager, opts: { keyTasks?: boolean; waitYoung?: boolean } = {}): number {
  const root = this.root();
  if (!root) return 0;
  if (opts.keyTasks !== false) {
    try { this.keyAgentTasks(); } catch { /* keying is best effort; routing must go on */ }
  }
  const agentsDir = join(root, 'agents');
  if (!existsSync(agentsDir)) return 0;
  let routed = 0;
  for (const id of readdirSync(agentsDir)) {
    const outbox = join(agentsDir, id, 'outbox');
    if (!existsSync(outbox)) continue;
    for (const f of readdirSync(outbox)) {
      // A draft still being written (md-send writes `<name>.json.tmp`, then
      // renames it) is never read half done.
      if (f.endsWith('.tmp') || !f.endsWith('.json')) continue;
      const full = join(outbox, f);
      // Where the draft lies once claimDraft moved it.
      let claimed: string | null = null;
      try {
        const raw = readFileSync(full, 'utf8');
        let partial: Partial<HiveMessage>;
        let repairLog: Record<string, unknown> | null = null;
        try {
          partial = JSON.parse(raw) as Partial<HiveMessage>;
        } catch (parseErr) {
          // Possibly still being written: retry next pass, don't repair or quarantine.
          if (opts.waitYoung && isYoungDraft(full)) continue;
          const fixed = repairOutboxJson(raw);
          if (!fixed || 'ambiguous' in fixed) {
            if (!claimDraft.call(this, id, outbox, f, join(outbox, '.sent', `bad-${f}`))) continue;
            this.appendLog({ kind: 'drop', reason: fixed ? 'ambiguous-backslash' : 'malformed-json', from: id, file: f });
            notifyMalformedOutbox.call(this, id, f, fixed ? new Error(AMBIGUOUS_BACKSLASH_REASON) : parseErr);
            continue;
          }
          partial = fixed.partial;
          repairLog = fixed.repair === 'literal-line-break'
            ? { kind: 'outbox-repair', from: id, file: f, repair: 'literal-line-break' }
            // 9 Dec 2026: a raw Windows path (`"D:\sayed afandy"`) dropped the
            // manager's first two work orders; the file is now delivered.
            : { kind: 'repaired-json', from: id, file: f, repair: fixed.repair };
        }
        const sent = join(outbox, '.sent', f);
        // Claim first (archive, don't reprocess): a draft that cannot be
        // archived is not routed at all, rather than routed every tick.
        if (!claimDraft.call(this, id, outbox, f, sent)) continue;
        claimed = sent;
        if (repairLog) this.appendLog(repairLog);
        const msg = this.normalize(partial, id, { harnessId: true });
        msg.from = id; // sender is authoritative — the owning directory
        // 0.5.6 (founder, 17 Oct 2026): a temp works on one person's errand,
        // from the app, so what it sends an agent is read now:
        // its note is delivered as an inform, which wakes. Notes the app
        // itself writes ("a temp cloned from you is done") stay notes.
        // 26 Oct 2026 (founder): so is an agent's note sent in a turn that
        // began with a person's words: chat, an ASK ME answer
        // (setFounderTurn).
        if (msg.act === 'note' && (isTempAgentId(id) || this.isFounderTurn(id))) msg.act = 'inform';
        // A reply to an opinion meeting goes to the meeting store first: an
        // opinion, a vote or a recommendation is filed there and never
        // delivered, so god is not woken by it (main/meetingStore.ts).
        // The secretary's research paper is saved next; one only for the record is consumed there.
        if (this.meetingIntercept?.(msg)) { /* consumed */ } else if (takeResearch.call(this, msg)) { /* saved only */ } else if (!fileQuietly.call(this, msg)) this.routeMessage(msg);
        // The archive holds the message as routed, not the agent's draft: the
        // harness id (#566) is what the recipient's copy carries, so the
        // floor scan's dedup by id still sees one message, and from and
        // created_at are filled for the per sender mail count. Best effort.
        try { this.atomicWriteJson(sent, msg); } catch { /* the raw draft stays archived */ }
        routed++;
      } catch (e) {
        // Not claimed yet and still young: most likely the writer holds it
        // open (EBUSY on Windows). Retry next pass.
        if (opts.waitYoung && claimed === null && isYoungDraft(full)) continue;
        // A file we could not read or a delivery that threw. Quarantine so we
        // don't spin on it, and log the drop like the malformed json paths
        // above so the loss is observable (public #566). No error payload in
        // the hive log; the reason goes to the app's own local log (9 Dec 2026).
        noteFailure('router.routeOnce', e);
        this.appendLog({ kind: 'drop', reason: 'delivery-failed', from: id, file: f });
        try { renameSync(claimed ?? full, join(outbox, '.sent', `bad-${f}`)); } catch { /* noop */ }
      }
    }
  }
  if (routed > 0) this.commit(`hive: routed ${routed} message(s)`);
  return routed;
}
