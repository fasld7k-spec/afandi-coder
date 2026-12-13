/** Types of the hive: messages, tasks, registry rows and spawn injections (split out of main/hive.ts). */
import type { AgentProvider } from '../../shared/agentProvider';
import type { RestoreHold } from '../../shared/agentLive';
import type { MeetingTag } from '../../shared/meeting';

/** The subset of HarnessConfig the hive consumes for the default-MCP merge.
 *  Kept as a local shape so hive.ts never imports the foundation-owned config
 *  module just for a type. */
export type McpDefaultsMap = { [id: string]: { enabled: boolean } } | undefined;

// ─── Types ──────────────────────────────────────────────────────────────────

/** `note` (0.5.6) is an `inform` that needs no reply. Since 26 Oct 2026 it
 *  wakes its receiver like any message; only the app's own notes about a temp
 *  wait for the next wake, 30 minutes at most (shared/hiveNudge.ts wakesReceiver). */
export type MessageAct = 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done' | 'note';

/** What `settleInbox` did to a released worker's mailbox. */
export interface SettledInbox {
  /** Unread messages filed under inbox/.done. */
  moved: number;
  /** Unread messages left pending because they arrived after the cut-off. */
  kept: number;
  /** The filed messages that asked for something — their sender never gets
   *  an answer, and deserves to hear so instead of waiting on a dead worker.
   *  `conversation` lets the caller tell the worker's own work order (which
   *  it just completed) from a genuinely unanswered request. */
  unanswered: Array<{ id: string; act: MessageAct; from: string; subject: string; conversation: string }>;
}

export interface HiveMessage {
  id: string;
  conversation: string;
  in_reply_to: string | null;
  from: string;
  to: string;                 // an agentId, 'god', or 'broadcast'
  act: MessageAct;
  subject: string;
  body: string;
  hops: number;
  requires_reply: boolean;
  needs_human: boolean;
  created_at: string;
  /** The piece of work this belongs to (0.5.6): a card id, a pull request, a
   *  short name. Optional; read through workIdOf (shared/workId.ts), which
   *  falls back to `conversation`. */
  work?: string;
  /** Quick choices on mail to the human (phase 4, shared/mailChoices.ts): drawn
   *  as buttons in the Inbox. At most 8, cleaned by normalize(). */
  options?: Array<{ label: string; detail?: string }>;
  /** On the human's reply to such mail: the picked indexes, counting from 0. */
  chosen?: number[];
  /** A decision this mail records (plan 2026-12-09): one line, appended by the app to the project's
   *  decisions.md (main/projectBriefStore.ts). Cleaned by normalize(). */
  decision?: string;
  /** A reply to an opinion meeting (shared/meeting.ts), as `md-send --meeting <id> --opinion|--votes|--recommendation`
   *  writes it. Cleaned by normalize() through cleanMeetingTag. */
  meeting?: MeetingTag;
  /** A research paper to save (secretary plan, 2026-12-11), as `md-send --research` without `--meeting` writes it.
   *  Kept by normalize() only when it is exactly `true`. Taken only from the secretary: router.routeOnce saves it
   *  (main/researchSave.ts) under `work` (a project id or `office`) before routing; sent to {@link RESEARCH_RECORD}
   *  it is then consumed (filed, delivered to nobody), to anyone else it is routed as usual as well. From any other
   *  sender the flag is ignored and the mail is routed as if it had none. */
  research?: true;
}

/** The recipient of a research paper that is only saved (`md-send --research` with no `--to`). Never an agent's
 *  inbox: the secretary's paper to it is consumed once saved; mail to it that the save did not take (from anyone
 *  else, or a save that failed) reaches routing and is bounced to god as an unknown recipient. */
export const RESEARCH_RECORD = 'record';

/** One hive message reshaped for the voice read-layer (`hive:messages`): the
 *  operator-briefing view of an inbox/outbox message. `subject` and `body` are
 *  REDACTED main-side (see {@link redactSecrets}) before this ever leaves the
 *  main process — the renderer/voice layer never sees a raw body, and never a
 *  secret. PII-free + secret-free by construction. */
export interface VoiceMessage {
  id: string;
  conversation: string;
  from: string;
  to: string;
  act: MessageAct;
  /** REDACTED subject line. */
  subject: string;
  /** REDACTED message body. */
  body: string;
  requires_reply: boolean;
  /** Which mailbox folder this copy was read from, relative to `owner`. */
  direction: 'inbox' | 'outbox';
  /** The agent whose mailbox this copy lives in. */
  owner: string;
  /** True when read from an archived/handled subfolder (inbox/.done, outbox/.sent). */
  archived: boolean;
  created_at: string;
  /** The message's quick choices (phase 4), labels and details REDACTED like the body. */
  options?: Array<{ label: string; detail?: string }>;
}

/** One question→answer exchange with the human, recorded ON the task card so
 *  the decision trail stays with the work it unblocked. */
export interface HumanQA {
  q: string;
  a?: string;
  askedAt?: string;
  answeredAt?: string;
  dismissedAt?: string;
  /** The agent whose question this is (0.5.3); scopes it to that agent's tab. */
  from?: string;
  /** A choice (optional; an entry without these works as before): the options shown, the
   *  index of the advised one, whether several may be picked, and the indexes the human
   *  picked (written by the app with `a`, which still carries the answer as text). Indexes
   *  count from 0; renderer/src/components/humanQuestion.ts validates them. */
  options?: Array<{ label: string; detail?: string }>;
  recommended?: number;
  multi?: boolean;
  chosen?: number[];
  /** An approval (plan 2026-12-09 phase 4): the ask is a yes or no on going
   *  ahead, drawn in the Inbox as "Approve and continue" / "No". The answer
   *  still arrives as text in `a`. Optional; only `true` counts. */
  approval?: boolean;
}

/** Which Ask Me entry an answer is for: its question, its askedAt
 *  when the window had one, else `nth` (how many earlier entries share that
 *  q), and the option labels the card showed (answerQuestions). */
export interface HumanQARef { q: string; askedAt?: string; nth?: number; labels?: string[] }
/** What an answer writes on that entry: an answer (`chosen` as RAW option
 *  positions), or a dismissal. */
export type HumanQAChange = { a: string; answeredAt: string; chosen?: number[] } | { dismissedAt: string };

export interface HiveTask {
  /** The ticket key the harness assigns (V53-299), or an older card's own id. */
  id: string;
  /** The id a writer gave the card before the harness keyed it (0.5.3). A
   *  dependsOn, blockedBy or humanQA naming it still resolves (resolveTask). */
  alias?: string;
  title: string;
  description?: string;
  assignee?: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  dependsOn: string[];
  priority: number;
  createdAt: string;
  /** First-class human feedback: the god appends {q} when a card can only
   *  proceed with the human's input (status goes blocked); the harness UI
   *  fills in {a}. The full history stays on the card forever. */
  humanQA?: HumanQA[];
  /** Outcome summary of the finished card. Optional. */
  result?: string;
  /** The agent ids that write and review this card (9 Dec 2026, peerThreads.ts):
   *  their mail to each other with the card's key in `work` goes direct, with
   *  a non-waking [cc] note to god. Optional; set by god. */
  coder?: string;
  reviewer?: string;
  /** The kind of work (frontend, backend, tests, review, docs, research, other), set by god on every
   *  card (rule 10); the model record counts per kind (shared/modelRecord.ts cardKind). */
  kind?: string;
  /** "Done when": 1 to 5 short, measurable checks god writes when he makes the card (G2). The author
   *  reports against each and the reviewer's verdict names each. Optional; read through shared/doneWhen.ts. */
  doneWhen?: string[];
  /** Two solutions (G3): two writers on different engines ("coders") solve the card alone, each on its
   *  own branch; "reviewer" (neither) picks or merges, then god sets "coder" to the winner and deletes
   *  the other branch. Optional; read through shared/solveTwice.ts. */
  solveTwice?: boolean;
  coders?: string[];
}

export interface AgentMeta {
  id: string;
  name: string;
  /** Which CLI this agent runs on. Defaults to 'claude' when unset (legacy). */
  provider?: AgentProvider;
  role?: string;
  capabilities?: string[];
  cwd: string;
  isGod?: boolean;
  /** Michael's prep assistant — enriches prompts and forwards them to Michael.
   *  Send-only: excluded from broadcast fan-out so it never drains an inbox. */
  isAssistant?: boolean;
  /** The office secretary (secretary plan, 2026-12-11; id SECRETARY_ID in shared/officeStaff.ts). It researches for
   *  the manager and the owner: left out of every place that hands out work, but it has an inbox (mail only from
   *  god, human and system). Kept across a respawn that does not carry it (agentSpawn.ensureAgent). */
  isSecretary?: boolean;
}

export interface RegistryAgent extends AgentMeta {
  status: 'idle' | 'working' | 'blocked' | 'gone';
  sleeping?: boolean;
  lastSeen: number;
  /** A PERSON archived or stopped it (0.5.8; src/shared/agentLive.ts). The
   *  record is retained (not deleted) so its history/memory survive. It is not
   *  started at the next launch; Reopen brings it back. */
  archived?: boolean;
  /** No terminal right now and nobody chose that: it exited, crashed, was killed
   *  from outside, the breaker stopped it, or the app quit (0.5.8). Restored at
   *  the next launch. Every reader skips it as it skips an archived agent, via
   *  `isLive` in src/shared/agentLive.ts. */
  stopped?: boolean;
  /** Runs in a row that ended on their own within QUICK_EXIT_MS of starting.
   *  Kept across spawns on purpose: each restart is a spawn. */
  quickExits?: number;
  /** Why the automatic restore leaves this stopped agent alone. A spawn clears it. */
  restoreHold?: RestoreHold;
  /** The human has this agent 1:1 and Michael must leave it alone until they
   *  flip it back. Held agents stay ACTIVE and keep their terminal — this is
   *  "do not dispatch to them", not "they are gone", which is why it is its own
   *  flag rather than a reuse of `archived` or a breaker level. */
  onHold?: boolean;
  /** Most recent Claude Code session_id seen for this agent (Lane A #6.6a),
   *  captured from hook payloads. Doubles as the `--resume` key (idempotent
   *  resume after a crash/restart) AND the cost accounting/dedup key on every
   *  AgentUsageSample / cost-ledger row. */
  sessionId?: string;
  /** The keys `sessionId` displaced, most recent first, bounded (0.5.3 bug 1).
   *  The current key is not always the agent's conversation: see
   *  shared/resumeKey.ts. A restart walks these when the current key has no
   *  transcript, so the real session is still findable. */
  sessionHistory?: string[];
  /** Sessions the CLI refused to reopen, most recent first, bounded (0.5.8). A
   *  restart never tries one of these again: see shared/resumeRetry.ts. */
  refusedSessions?: string[];
  /** Whether `cwd` is actually usable for a (re)spawn — i.e. an ABSOLUTE path
   *  that exists as a directory. Computed + persisted at spawn so the roster
   *  reliably exposes each worker's environment validity. A non-absolute fragment
   *  (e.g. "ClaudeTerminalHarness") spawns into a nonexistent dir and fails; this
   *  flag makes that visible instead of letting it slip through silently. */
  cwdValid?: boolean;
  /** Its standing goal. This computer keeps its agents' goals in the window's store. */
  goal?: string;
  /** Its portrait, the cast member and the accent. This computer keeps its agents' in the window's store. */
  character?: string;
  accent?: string;
}

export interface Registry {
  godId: string | null;
  agents: Record<string, RegistryAgent>;
  /** 'person' once the 0.5.7 archived flags were moved to the 0.5.8 meaning
   *  (migrateArchivedMeaning). Absent on a registry 0.5.8 has not opened yet. */
  archivedMeaning?: 'person';
}

/** Build env + extra spawn args that make an agent process hive-aware. */
export interface SpawnInjection {
  args: string[];
  env: Record<string, string>;
  /** The hive-protocol seed to TYPE into the TUI after boot rather than pass on
   *  argv — set only for `seedDelivery:'type-into-tui'` providers (Crush), whose
   *  bare TUI rejects a positional seed. The renderer types it through the same
   *  per-pty write-chain as the inbox-wake nudge. (ondev-b) */
  seedPrompt?: string;
  /** Set when the agent spawned in a DEGRADED posture the user should know about
   *  (today: the proxy-bridge sidecar never bound after retries, so a proxy-tier
   *  agent such as Crush runs without hive events). Human-readable, one line. */
  degraded?: string;
}
