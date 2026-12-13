// Afandi Coder — Copyright (c) 2026 م.سيد أفندي — https://sayedafandy.com/ — MIT licence (see LICENSE and NOTICE).
import { contextBridge } from 'electron';
import type { AgentProvider } from '../shared/agentProvider';
import type { CustomAvatar } from '../shared/avatars';
export type { HireManifest } from '../shared/hire';
import type { IntegrationRecord } from '../shared/integrations';
export type { IntegrationRecord, IntegrationTemplate } from '../shared/integrations';
export type { ToolStatus } from '../shared/toolCatalog';
export type { HookEvent } from '../shared/hookEvents';
export type { LocalSkill, CatalogSkill } from '../main/skills';
export type {
  ContextRule, ContextTriggerConfig
} from '../shared/triggers';
import type { TaskHygieneConfig } from '../shared/taskHygiene';
import type { GraphicsMode } from '../shared/graphicsMode';
import type { PlanSummary } from '../shared/modelEstimate';
export type { BaseSpec, ChangeEntry, Checkpoint, ReviewResult } from '../main/checkpoints';
import { mergeApi } from './mergeApi';
import { chatApi } from './api/chat';
import { chatGroupsApi } from './api/chatGroups';
import { configApi } from './api/config';
import { controlApi } from './api/control';
import { filesApi } from './api/files';
import { gitApi } from './api/git';
import { hiveApi } from './api/hive';
import { integrationsApi } from './api/integrations';
import { meetingApi } from './api/meeting';
import { memoryApi } from './api/memory';
import { projectsApi } from './api/projects';
import { ptyApi } from './api/pty';
import { systemApi } from './api/system';
import { tasksApi } from './api/tasks';
import { telemetryApi } from './api/telemetry';
import { prayerApi } from './api/prayer';

/** Renderer-visible integration record: the secretRef handle is redacted to a
 *  presence boolean. Matches main `integrations.listRecordsRedacted()` — the
 *  write-only secret contract (spec §2): a secret value is NEVER returned over IPC. */
export type IntegrationRecordView = Omit<IntegrationRecord, 'secretRef'> & { hasSecret: boolean };

// Injected at build time from package.json (see electron.vite.config.ts).
declare const __APP_VERSION__: string;

/** The renderer's roster as mirrored to `<harnessHome>/roster.json`. The agent
 *  entries stay `unknown` here for the same reason main leaves them opaque: the
 *  store owns that shape, and repeating it in the bridge would mean editing two
 *  files every time an agent gains a field. */
export interface RosterSnapshot {
  version: 1;
  savedAt: string;
  agents: unknown[];
  archived: unknown[];
  restorable: unknown[];
  queues: Record<string, unknown[]>;
  selectedId: string | null;
}

export interface HiveAgentMeta {
  id: string;
  name: string;
  /** Which CLI this agent runs on (claude/codex/grok/antigravity/custom); defaults claude. */
  provider?: AgentProvider;
  role?: string;
  capabilities?: string[];
  cwd: string;
  isGod?: boolean;
  /** Michael's prep assistant — send-only; enriches prompts and forwards them. */
  isAssistant?: boolean;
  /** The office secretary (shared/officeStaff.ts): mail only from god, human and system; left out of work. */
  isSecretary?: boolean;
}

/** One order from the order line, as `<hive>/orders.json` keeps it. Mirror of
 *  OrderLogEntry in src/main/ordersLog.ts. */
export interface OrderLogEntry {
  id: string;
  at: string;
  text: string;
  target: { kind: 'god' } | { kind: 'agent'; id: string };
  intent: 'request' | 'query' | 'inform';
  projectId?: string;
  taskIds?: string[];
  messageId?: string;
}

/** The Inbox's own state, as `<hive>/inbox-state.json` keeps it. Mirror of
 *  InboxState in src/main/inboxState.ts (and renderer/src/inbox/inboxModel.ts). */
export interface InboxSnooze {
  id: string;
  /** Epoch ms. */
  until?: number;
  untilAgentIdle?: string;
  untilTaskDone?: string;
}
/** One archived item, with an optional snapshot for the history. */
export interface InboxArchived {
  id: string;
  at: number;
  kind?: 'question' | 'approval' | 'review' | 'message' | 'alert' | 'minutes';
  priority?: 0 | 1 | 2 | 3;
  title?: string;
  titleKey?: string;
  agentId?: string;
  taskId?: string;
  createdAt?: number;
}
export interface InboxState {
  pinned: string[];
  archived: InboxArchived[];
  snoozed: InboxSnooze[];
  /** Epoch ms: the quiet hour ends then. */
  quietUntil?: number;
}
/** One meeting's minutes (`<hive>/projects/<id>/meetings/*.md`). Mirror of InboxMinutes in src/main/inboxState.ts. */
export interface InboxMinutes {
  projectId: string;
  path: string;
  title: string;
  /** Last modified, epoch ms. */
  at: number;
}

export interface HiveMessage {
  id: string;
  conversation: string;
  in_reply_to: string | null;
  from: string;
  to: string;
  act: 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done' | 'note';
  subject: string;
  body: string;
  hops: number;
  requires_reply: boolean;
  needs_human: boolean;
  created_at: string;
  /** The piece of work this belongs to (0.5.6), when its sender named one. */
  work?: string;
  /** Quick choices on mail to the human (phase 4, shared/mailChoices.ts). */
  options?: Array<{ label: string; detail?: string }>;
  /** On the human's reply to such mail: the picked indexes, from 0. */
  chosen?: number[];
}

/** A hive message reshaped for the voice read-layer (`hive:messages`). `subject`
 *  and `body` are REDACTED in the main process before crossing this boundary —
 *  the renderer never receives a raw body or a secret. Mirror of `VoiceMessage`
 *  in src/main/hive.ts. */
export interface VoiceMessage {
  id: string;
  conversation: string;
  from: string;
  to: string;
  act: HiveMessage['act'];
  subject: string;
  body: string;
  requires_reply: boolean;
  direction: 'inbox' | 'outbox';
  owner: string;
  archived: boolean;
  created_at: string;
  /** Quick choices (phase 4), redacted like the body. */
  options?: Array<{ label: string; detail?: string }>;
}

export interface HiveRegistry {
  godId: string | null;
  /** `archived` agents have had their terminal closed — retained + flagged, not
   *  deleted; only live-PTY agents are 'active'. */
  agents: Record<string, HiveAgentMeta & {
    status: string;
    lastSeen: number;
    archived?: boolean;
    sessionId?: string;
  }>;
}

/** One row of the consolidated voice read-layer directory (`hive:agentDirectory`):
 *  everything the office-floor sidebar + telemetry know for an agent, joined into
 *  one PII-free record. Includes archived agents. */
export interface AgentDirectoryEntry {
  id: string;
  name: string;
  role: string;
  provider: string;
  /** Live model id (normalized), if any usage has been recorded — else null. */
  model: string | null;
  status: string;
  cwd: string | null;
  /** Whether `cwd` is an absolute, existing directory (spawn-usable). */
  cwdValid: boolean | null;
  archived: boolean;
  /** No terminal and nobody chose that (0.5.8): restored at the next launch. */
  stopped: boolean;
  isGod: boolean;
  isAssistant: boolean;
  isSecretary: boolean;
  sessionId: string | null;
  /** Whether the agent has recorded non-trivial memory beyond the seed header. */
  hasMemory: boolean;
  inboxBacklog: number;
  breaker: string;
  tokens: number;
  /** Aggregate spend; carried for completeness — the voice layer speaks tokens. */
  usd: number;
  lastTool: string | null;
  lastActiveSecAgo: number | null;
  contextTokens: number | null;
  contextLimit: number | null;
  contextPct: number | null;
}

export interface AgentDirectory {
  godId: string | null;
  agents: AgentDirectoryEntry[];
}

/** One question→answer exchange with the human, recorded ON the task card. */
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

/** A card on the task kanban, persisted to hive/tasks.json. */
export interface HiveTask {
  id: string;
  title: string;
  description?: string;
  assignee?: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  dependsOn: string[];
  priority: number;
  createdAt: string;
  /** First-class human feedback: god appends {q}, the harness UI fills {a};
   *  the full history stays on the card. */
  humanQA?: HumanQA[];
  /** Outcome summary of the finished task. */
  result?: string;
}

/** A message the router just delivered, with its resolved recipient ids. Drives
 *  the envelope-handoff animation on the office floor. `needsHuman` is set when
 *  the sender aimed at "human" (now routed to the god proxy) — cosmetic tint
 *  only; there is no approval queue. */
export interface HiveRouteEvent {
  id: string;
  from: string;
  to: string;
  act: 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done' | 'note';
  subject: string;
  targets: string[];
  needsHuman: boolean;
}

/** A direct hive message addressed to a provider that cannot drain hive inbox.
 *  The renderer turns this into a queued terminal work order for that agent. */
export interface HiveTerminalHandoffEvent {
  id: string;
  from: string;
  to: string;
  act: 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done' | 'note';
  subject: string;
  body: string;
  requiresReply: boolean;
  createdAt: string;
}

export interface SpawnPtyOptions {
  id: string;
  cwd: string;
  command: string;
  /** Which CLI to spawn; usually inferred from `command` in the main process. */
  provider?: AgentProvider;
  args?: string[];
  cols?: number;
  rows?: number;
  /** When present, the agent is provisioned in the hive at spawn. */
  hive?: HiveAgentMeta;
  /** When true (and cwd is a git repo), spawn the agent in its own git worktree. */
  isolate?: boolean;
  /** When true, continue the agent's prior CLI session if one was recorded
   *  (provider-aware: Claude/Grok `--resume`, Antigravity `--conversation`). For
   *  Claude the main process looks up the session id from the hive registry and
   *  seeds its transcript into the cwd's project dir (#1 — restore on restart). */
  resume?: boolean;
  /** Fail before spawning when a requested resume cannot be attached. */
  requireResume?: boolean;
  /** Explicit Claude session id to resume (#2 — Add Agent "resume session"). The
   *  main process seeds that session's `.jsonl` into the target cwd's project dir
   *  (copying it from wherever it lives) and launches `claude --resume <id>`. */
  resumeSessionId?: string;
}

export interface PtyExit { exitCode: number; signal?: number | undefined }

/** A recurring auto-dispatched mission fired on an interval by the scheduler. */
export interface ScheduledMission {
  id: string;
  label: string;
  intervalMs: number;
  to: string;
  body: string;
  enabled: boolean;
  autoCompact?: boolean;
  lastFiredAt?: number;
  /** Mission flavor; 'heartbeat' (Lane A #1) is a context-aware adaptive beat. */
  kind?: 'dispatch' | 'heartbeat' | 'compact';
  /** Heartbeat only: floor-quiet threshold in ms. */
  quietThresholdMs?: number;
  /** The agent that made it through a connections request (0.5.5). */
  createdBy?: string;
}

/** Circuit-breaker thresholds (Lane A #6.6b). Mirrors src/main/config.ts. */
export interface KnowledgeGraphConfig {
  enabled?: boolean;
  rootPath?: string;
}

export interface CircuitBreakerConfig {
  enabled?: boolean;
  hardStop?: boolean;
  repeatedToolLimit?: number;
  errorStormLimit?: number;
  tokenVelocityPerMin?: number;
}

export interface HarnessConfig {
  onboardingComplete: boolean;
  /** Onboarding audience ('technical' | 'non-technical'); drives onboarding copy.
   *  Mirrors src/main/config.ts. */
  audience?: 'technical' | 'non-technical';
  harnessHome: string | null;
  /** Recently-opened hive home folders (most-recent first). Mirrors src/main/config.ts. */
  recentHives?: string[];
  /** Skip the launch-time hive picker and reopen harnessHome (#595). Mirrors
   *  main + renderer HarnessConfig. */
  openLastHiveOnLaunch?: boolean;
  registeredRepos: string[];
  autoMode: boolean;
  /** May the orchestrator start agents on its own? Default false. Mirrors
   *  src/main/config.ts; written by Settings and the orchestrator's screen. */
  orchestratorMaySpawn?: boolean;
  /** How many ephemeral workers may run at once. Default 4. Mirrors
   *  src/main/config.ts; written by the orchestrator's Budget & breaker tab. */
  maxConcurrentWorkers?: number;
  maxTempsPerAgent?: number;
  /** The manager's mode (shared/managerMode.ts); unset reads as 'normal'. Mirrors src/main/config.ts. */
  managerMode?: 'normal' | 'higher' | 'higherPlus' | 'superPlus' | 'speed';
  /** Savings mode (shared/savingsMode.ts); unset reads as 'off'. Mirrors src/main/config.ts. */
  savingsMode?: 'off' | 'save' | 'super';
  godHelperModel?: 'haiku' | 'sonnet' | 'off';
  /** Wider access and browser for everyone (both off by default). Mirrors src/main/config.ts. */
  agentFullAccess?: boolean;
  agentsGetBrowser?: boolean;
  /** Per agent desktop switches (agent ids): Codex computer use, Claude in Chrome. Mirrors src/main/config.ts. */
  agentComputerUse?: string[];
  agentChrome?: string[];
  defaultCommand: string;
  defaultModel?: string;
  /** Which provider+model powers the GOD orchestrator ("Michael"). Default
   *  'claude' / 'claude-opus-5-5'. Mirrors src/main/config.ts. */
  godProvider?: AgentProvider;
  godModel?: string;
  /** A hand edited orchestrator command (0.5.3 bug 20). Wins over the line
   *  derived from godProvider and godModel; see shared/godCommand.ts. */
  godCommand?: string;
  /** Type /remote-control into a Claude manager at boot (phone approvals). Off
   *  unless true (owner, 2026-12-08: the Remote Control menu got in the way). */
  godRemoteControl?: boolean;
  /** Per-server consent for the default MCP bundle, keyed by catalog id. Mirrors
   *  src/main/config.ts. */
  mcpDefaults?: { [id: string]: { enabled: boolean } };
  semanticMemory: boolean;
  embeddingModel: 'minilm' | 'embeddinggemma';
  missions?: ScheduledMission[];
  opsStandupSeeded?: boolean;
  heartbeatSeeded?: boolean;
  notifications?: boolean;
  /** How the desktop notifier tells the owner (main/notifier.ts notifyPrefsOf cleans it; anything
   *  missing takes the default): which categories toast, which play the default sound, and the
   *  quiet hours ('HH:MM' local; needs-you may still come through). `notifications` is the master switch. */
  notify?: {
    categories?: Partial<Record<'needsYou' | 'done' | 'problems' | 'limits' | 'info', boolean>>;
    sound?: Partial<Record<'needsYou' | 'done' | 'problems' | 'limits' | 'info', boolean>>;
    quiet?: { on?: boolean; start?: string; end?: string; allowNeedsYou?: boolean };
  };
  /** Opt-in strong keep-alive (prevent-display-sleep). Mirrors main + renderer
   *  HarnessConfig so updateConfig({ strongKeepalive }) is typed across the bridge. */
  strongKeepalive?: boolean;
  /** Keep my agent order and the saved sidebar order. Mirrors src/main/config.ts. */
  keepAgentOrder?: boolean;
  agentOrder?: string[];
  projectOrder?: string[];
  /** Custom avatars from the sprite editor. Mirrors src/main/config.ts. */
  avatars?: CustomAvatar[];
  /** Realtime Michael voice loop — true ONLY while a session holds the mic
   *  (renderer session sets it at start()/stop()); the main mic permission gate
   *  reads it. Default off. */
  realtimeVoiceEnabled?: boolean;
  /** Realtime voice idle auto-disconnect (ms); default 180000 (3 min), 0 = never.
   *  Tuned in Settings → Connections → Voice; the cost cap stays the runaway guard. */
  realtimeIdleDisconnectMs?: number;
  costCapUsd?: number;
  /** 0.5.6: token limits per period (shared/tokenLimits). */
  tokenLimits?: import('../shared/tokenLimits').TokenLimits;
  /** Each agent's own token cap (agent id to work tokens); written only through `setAgentTokenCap`. */
  agentTokenCaps?: Record<string, number>;
  /** Per-agent MCP overrides (see shared/agentMcp.ts). */
  agentMcp?: Record<string, Record<string, { enabled: boolean }>>;
  /** Skills turned off per agent, agent id → skill folder names (shared/agentSkills.ts). */
  agentSkillsOff?: Record<string, string[]>;
  /** The Codex agents whose own memories are copied into search (shared/codexMemory.ts). */
  agentCodexMemoryOn?: string[];
  autoDeliveryPausedAgents?: string[];
  maxTurns?: number;
  circuitBreaker?: CircuitBreakerConfig;
  /** Enterprise Knowledge Graph (multimodal context for agents). Default OFF. */
  knowledgeGraph?: KnowledgeGraphConfig;
  /** Terminal theme, mirrored into each agent's per-session Claude settings. */
  terminalTheme?: 'light' | 'dark';
  /** The season the office is dressed for (0.5.5); unset means 'halloween'. */
  seasonalTheme?: 'halloween' | 'none';
  /** Which shell the window draws: always 'mission' since the office cleanup (2026-12-10); a stored 'classic' reads as 'mission'. */
  layout?: 'mission' | 'classic';
  /** Settings, Graphics: 'auto' (absent), 'gpu' or 'cpu'; applies on the next start. */
  graphicsMode?: GraphicsMode;
  /** The project `.codex` folders a person allowed for hive Codex agents. */
  codexLayerOptIns?: string[];
  /** Allow those folders without asking inside the office's own folders and
   *  registered repos. Default off. Mirrors src/main/config.ts. */
  autoAllowCodexFolders?: boolean;
  /** Per-CLI-provider local/self-hosted base URL (Ollama/LM Studio/vLLM, …) for the
   *  OpenCode/Crush/pi/qwen engines; applied at spawn. API KEYS are NOT stored here —
   *  they live write-only in the secret broker. */
  providerBaseUrls?: Partial<Record<AgentProvider, string>>;
  /** Per-CLI-provider default model slug, used to pre-fill the model picker. */
  providerDefaultModels?: Partial<Record<AgentProvider, string>>;
  /** The owner's liking per model, `provider|model` → −3..+3 (shared/modelPreference.ts);
   *  written only through `setModelPreference`. */
  modelPreference?: Record<string, number>;
  /** Hygiene sweep thresholds (v0.4.9 W-A). Mirrors main + renderer
   *  HarnessConfig so updateConfig({ taskHygiene }) is typed across the bridge. */
  taskHygiene?: Partial<TaskHygieneConfig>;
  /** 0.5.3: ticket key prefix (V53); see main config.ts. */
  ticketPrefix?: string;
  /** The standing house response style brief (v0.4.10). Mirrors main + renderer
   *  HarnessConfig so updateConfig({ responseStyle }) is typed across the bridge. */
  responseStyle?: string;
  /** Claude Code's own output style for the agents this app starts (0.5.3
   *  feature 19). Unset means Concise; 'default' turns it off. */
  claudeOutputStyle?: string;
}

export interface MemoryStatus {
  available: boolean;
  enabled: boolean;
  active: boolean;
  initialized: boolean;
  palacePath: string | null;
  model: 'minilm' | 'embeddinggemma';
  bin: string | null;
}

/** Enterprise Knowledge Graph — corpus status, one document, and a search hit. */
export interface KnowledgeStatus {
  enabled: boolean;
  root: string;
  docCount: number;
  chunkCount: number;
  byModality: Record<string, number>;
}
export interface KnowledgeDoc {
  id: string;
  title: string;
  source: string;
  modality: string;
  mime: string | null;
  origExt: string;
  bytes: number;
  tags: string[];
  caption: string | null;
  chunkCount: number;
  addedAt: string;
  extractor: string;
  truncated: boolean;
}
export interface KnowledgeHit {
  docId: string;
  title: string;
  source: string;
  modality: string;
  chunkIdx: number;
  score: number;
  snippet: string;
}
export interface KnowledgeIngestResult {
  ok: boolean;
  results: Array<{ ok: boolean; srcPath: string; docId?: string; chunkCount?: number; error?: string }>;
  error?: string;
}

export interface DirEntry {
  name: string;
  isDir: boolean;
  size: number;
  mtime: number;
}

/** One match from a repo-wide search (0.4.9 phase 9). `line` and `col` are
 *  1-based so they can be handed straight to the editor, and `length` comes
 *  from the matcher so the renderer never re-runs the pattern and disagrees
 *  with main about what matched. */
export interface SearchHit {
  rel: string;
  line: number;
  col: number;
  text: string;
  length: number;
}

/** What a file operation answers with. `rel` is where the thing ended up,
 *  which is not always where it was asked to go (a rename normalises). */
export type FsOpResult = { ok: true; path: string; rel: string } | { ok: false; error: string };

export interface GitCommit {
  sha: string;
  shortSha: string;
  parents: string[];
  subject: string;
  author: string;
  time: number;
  refs: string[];
}
export interface GitStatusEntry { path: string; index: string; worktree: string }
export interface GitStatus { staged: GitStatusEntry[]; unstaged: GitStatusEntry[]; untracked: string[] }
/** A single file's two sides for a working-tree-vs-HEAD diff (see main git.getDiff). */
export interface GitDiff {
  ok: true;
  path: string;
  relPath: string;
  head: string;
  working: string;
  headExists: boolean;
  workingExists: boolean;
  isBinary: boolean;
}

/** v0.3.4 git visualization — mirrors src/main/git.ts GitCommit / GitCommitFile. */
export interface GitCommitRow {
  sha: string;
  shortSha: string;
  parents: string[];
  subject: string;
  author: string;
  time: number;
  refs: string[];
}
export interface GitFileChange {
  path: string;
  status: string;
  oldPath?: string;
}

/** Real token usage + estimated USD cost summed from an agent's Claude Code
 *  transcripts under ~/.claude/projects. Reconciler/fallback path — now priced
 *  PER MODEL (not Sonnet-for-everyone). The live path uses AgentUsageSample. */
export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number;
  /** Most-recently-seen model id (normalized), if any priced record was found. */
  model?: string;
}

/** Live cumulative cost/token snapshot from the OTel collector (the locked
 *  cross-lane seam). PII-free by construction. Mirrors telemetry.ts. */
export interface AgentUsageSample {
  agentId: string;
  sessionId: string;
  ts: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  model: string;
  usd: number;
}

/** One tool invocation for the per-agent span waterfall (#7B.2). Ephemeral. */
export interface ToolSpan {
  agentId: string;
  sessionId: string;
  ts: number;
  tool: string;
  success: boolean;
  durationMs: number;
  decision?: 'accept' | 'reject';
  error?: string;
}

/** Power-resume signal (mirrors the emitter in src/main). Fired after the Mac
 *  wakes from sleep / unlocks: `dead` lists PTY ids that were live before sleep
 *  but emitted nothing after resume (wedged terminals); `total` is how many were
 *  checked. The renderer auto-respawns exactly the `dead` ids. */
export interface PowerResumeEvent {
  reason: string;
  awayMs: number | null;
  dead: string[];
  total: number;
}

/** Stop buttons (plan 2026-12-09 Phase 4): 'afterStep' stops at the next hook, 'now' at once. */
export type StopMode = 'afterStep' | 'now';
/** A project's Full Build state (`<hive>/projects/<id>/build.json`). Mirror of BuildState in src/shared/fullBuild.ts. */
export interface FullBuildState {
  projectId: string;
  phase: 'discuss' | 'building' | 'done' | 'stopped';
  goal: string;
  spec: string;
  agreed: boolean;
  checklist: Array<{ id: string; title: string; accept: string; status: 'todo' | 'doing' | 'done' | 'blocked'; evidence: string; blocker?: string }>;
  createdAt: string;
  started?: string;
  finished?: string;
  stoppedAt?: string;
  turns: number;
  prompts: number;
  noProgress: number;
  lastDone: number;
  approachChanges: number;
  paused?: 'stalled' | 'turnCap';
  reportAsked?: boolean;
  /** The writers, their cards and reviewers, as md-estimate takes them; written by the manager. */
  staff?: string;
  /** While discussing with a "staff" line: the app's estimate of it (shared/modelEstimate.ts PlanSummary);
   *  `ready` false when nothing in it has enough work on file yet. */
  estimate?: PlanSummary;
}

/** What a Stop task / Stop project / Stop all did (main/stopWork.ts). */
export interface StopResult {
  ok: boolean;
  error?: string;
  scope?: string;
  halted: string[];
  escaped: string[];
  killedTemps: string[];
  cancelledRequests: string[];
  blockedCards: string[];
}
/** An active stop: `all`, `project:<id>` or `task:<card id>`. */
export interface ActiveStop { scope: string; mode: StopMode; at: string }

/** Per-agent operator-control state (#7C.1–7C.3). */
export interface AgentControlSnapshot {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  gatedTools: string[];
  pendingSteers: number;
}

/** Circuit-breaker state (Lane A #6 → this lane's avatars/meter). */
export interface BreakerState {
  agentId: string;
  level: 'healthy' | 'steering' | 'constrained' | 'stopped';
  reason: string;
  ts: number;
}

/** Live telemetry push payload (channel `telemetry:event`). */
export type TelemetryEvent =
  | { kind: 'usage'; sample: AgentUsageSample }
  | { kind: 'tool_result'; span: ToolSpan }
  | { kind: 'api_error'; agentId: string; sessionId: string; ts: number; error: string };

/** Cold-start backfill from the collector. */
export interface TelemetrySnapshot {
  usage: AgentUsageSample[];
  spans: Record<string, ToolSpan[]>;
}

/** One captured user prompt from the SQLite command_history table. */
export interface CommandHistoryEntry {
  id: number;
  agentId: string;
  cwd: string | null;
  text: string;
  ts: number;
}

/** A GitHub issue, normalized for the renderer (labels/assignees flattened to names). */
export interface GHIssue {
  number: number;
  title: string;
  body: string;
  url: string;
  labels: string[];
  assignees: string[];
}

/** A CI (GitHub Actions) workflow run, normalized for the renderer. */
export interface CIRun {
  name: string;
  status: string;
  conclusion: string | null;
  url: string;
}

/** One live god-triggered ephemeral worker, as shown in the Workers tab. */
export interface WorkerSnapshot {
  job?: string;
  model?: string;
  effort?: string;
  workerId: string;
  reqId: string;
  name: string;
  baseBranch: string;
  spawnedAt: number;
  ageMs: number;
  idleMs: number | null;        // null = PTY already gone
  tokensUsed: number;
  tokenCap: number | null;      // effective cap; null = unlimited (the default)
  releasing: boolean;
  status: 'releasing' | 'working';
}
/** A worker worktree preserved at teardown, awaiting integration + GC. */
export interface PreservedWorktreeSnapshot {
  workerId: string;
  wtPath: string;
  baseBranch: string;
  preservedAt: number;
}

/** Where a notice's click goes (main/notifier.ts AttentionTarget). */
export interface NotifyTarget { view: 'agent' | 'approval' | 'card' | 'inbox' | 'board' | 'fleet' | 'floor' | 'projects' | 'chat'; agentId?: string; taskId?: string }
/** One notice in the notifier's history (main/notifier.ts NoticeRecord). */
export interface NotifyRecord {
  id: string; at: number; kind: string; category: 'needsYou' | 'done' | 'problems' | 'limits' | 'info';
  title: string; body: string; target: NotifyTarget; read: boolean; inInbox: boolean; agentId?: string; name?: string; taskId?: string;
}

/** `window.cth`: one object, built from one part per area in ./api/. The parts
 *  are plain objects of methods; mergeApi throws at load if two of them define
 *  the same key, so a name added twice fails loudly instead of one silently winning. */
const api = mergeApi(
  { version: __APP_VERSION__ },
  ptyApi,
  systemApi,
  configApi,
  filesApi,
  gitApi,
  hiveApi,
  memoryApi,
  telemetryApi,
  controlApi,
  tasksApi,
  projectsApi,
  integrationsApi,
  chatApi,
  chatGroupsApi,
  meetingApi,
  prayerApi
);

contextBridge.exposeInMainWorld('cth', api);

export type CthApi = typeof api;
