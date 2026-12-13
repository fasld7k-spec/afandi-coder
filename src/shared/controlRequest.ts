/**
 * THE MANAGER'S CONTROL CHANNEL (design/plan-2026-12-09.md, Phase 3).
 *
 * The orchestrator writes one JSON file into the hive's control-requests/
 * folder, `<agent id>.json`, with {"action", "reason", "text"?}:
 *  - halt:    stop cleanly at the agent's next hook boundary (ControlRegistry.halt);
 *  - pause:   deny its tool calls until resumed (ControlRegistry.pause);
 *  - resume:  undo a halt or a pause (ControlRegistry.resume);
 *  - steer:   put `text` into its context at its next hook boundary (ControlRegistry.steer);
 *  - restart: kill its terminal and start it again, its session resumed when it can be
 *             (the window's own Restart, asked over `hive:restartAsked`).
 *  - handoff: move its card (`card`, default its doing cards) to agent `to`, the seamless way
 *             (main/autoRecover.ts): checkpoint, handoff copied, card reassigned, "X → Y because Z".
 *             The agent may be dead, asleep or out of plan; that is when it is needed.
 *  - pr:      open a pull request from the agent's branch for its done card `card` (main/prFlow.ts,
 *             shared/prFlow.ts): only in a project whose owner set allowPr, never the default branch,
 *             never a merge. The app then watches CI and review comments and mails the agent.
 * Main reads it on the clear/compact beat (main/contextRequests.ts), files it under
 * .done/ or .failed/ with an "error", and logs each one.
 *
 * REFUSED: the manager itself, an agent the floor does not know or a person
 * archived, a sleeping agent, a temp (restart), an agent with no terminal (all
 * but restart), a steer with no text, and a second restart within RESTART_GAP_MS.
 *
 * No electron import, no fs import. test/control-request.test.cjs.
 */

export const CONTROL_REQUESTS_DIR = 'control-requests';
export const CONTROL_ACTIONS = ['halt', 'pause', 'resume', 'steer', 'restart', 'handoff', 'pr'] as const;
export type ControlAction = typeof CONTROL_ACTIONS[number];

/** The largest request file read. */
export const CONTROL_REQUEST_MAX_BYTES = 64 * 1024;
/** The longest steer text kept. */
export const STEER_MAX_CHARS = 4000;
/** One accepted restart per agent in this long: a restart that does not help is not tried in a loop. */
export const RESTART_GAP_MS = 10 * 60_000;

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type ParsedControlRequest =
  | { ok: true; agent: string; action: ControlAction; reason: string; text: string; to?: string; card?: string }
  | { ok: false; error: string };

/** Read one request. The agent is its "agent" field, else the file's name. */
export function parseControlRequest(raw: unknown, fileName: string): ParsedControlRequest {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null) as { agent?: unknown; action?: unknown; reason?: unknown; text?: unknown; to?: unknown; card?: unknown } | null;
  if (!o) return { ok: false, error: 'The file is not a JSON object.' };
  const fromName = fileName.replace(/\.json$/i, '');
  const agent = typeof o.agent === 'string' && o.agent.trim() ? o.agent.trim() : fromName;
  if (!AGENT_ID.test(agent)) return { ok: false, error: 'Name the agent by its id in "agent".' };
  const action = typeof o.action === 'string' ? o.action.trim().toLowerCase() : '';
  if (!(CONTROL_ACTIONS as readonly string[]).includes(action)) return { ok: false, error: `"action" must be one of: ${CONTROL_ACTIONS.join(', ')}.` };
  const reason = typeof o.reason === 'string' ? o.reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  const text = typeof o.text === 'string' ? o.text.trim().slice(0, STEER_MAX_CHARS) : '';
  if (action === 'steer' && !text) return { ok: false, error: 'A steer needs its words in "text".' };
  if (action === 'handoff') {
    const to = typeof o.to === 'string' ? o.to.trim() : '';
    if (!AGENT_ID.test(to)) return { ok: false, error: 'A handoff names the agent that takes the work by its id in "to".' };
    if (to === agent) return { ok: false, error: '"to" must be another agent.' };
    const card = typeof o.card === 'string' ? o.card.trim().slice(0, 64) : '';
    return { ok: true, agent, action: 'handoff', reason, text, to, ...(card ? { card } : {}) };
  }
  if (action === 'pr') {
    const card = typeof o.card === 'string' ? o.card.trim().slice(0, 64) : '';
    if (!card) return { ok: false, error: 'A pr names the done card in "card".' };
    return { ok: true, agent, action: 'pr', reason, text: '', card };
  }
  return { ok: true, agent, action: action as ControlAction, reason, text };
}

/** What main knows of the agent when a request arrives. */
export interface ControlFacts {
  isGod: boolean;
  /** In the registry and not archived by a person (a crashed agent is known). */
  known: boolean;
  sleeping: boolean;
  /** A temp (spawn-requests/): one job, never restarted. */
  temp: boolean;
  /** It has a live terminal. */
  live: boolean;
  /** handoff only: the agent named in "to" may take work (known, not the manager, a temp, held or archived). */
  targetOk?: boolean;
}

export class ControlRequests {
  private restartedAt = new Map<string, number>();

  constructor(private now: () => number = Date.now) {}

  /** Why this request is refused, in words the orchestrator reads, or null. */
  refusal(agentId: string, action: ControlAction, f: ControlFacts): string | null {
    if (f.isGod) return 'You cannot control yourself through control-requests.';
    if (!f.known) return 'No agent on the floor has this id (or the human archived it).';
    // A PR needs no terminal: the work is committed on the agent's branch (main/prFlow.ts checks the rest).
    if (action === 'pr') return null;
    if (action === 'handoff') return f.targetOk === false ? 'The agent in "to" cannot take work (unknown, the manager, a temp, on hold or archived).' : null;
    if (f.sleeping) return 'This agent is sleeping; send it mail to wake it.';
    if (action === 'restart') {
      if (f.temp) return 'A temp is not restarted; start a new temp for the job.';
      const last = this.restartedAt.get(agentId);
      if (last !== undefined && this.now() - last < RESTART_GAP_MS) return 'This agent was restarted on your ask less than 10 minutes ago; ask the human.';
      return null;
    }
    if (!f.live) return 'This agent has no terminal open; restart it instead.';
    return null;
  }

  /** Accept a request. Call only when `refusal` answered null. */
  accept(agentId: string, action: ControlAction): void {
    if (action === 'restart') this.restartedAt.set(agentId, this.now());
  }
}
