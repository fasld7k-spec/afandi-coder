/**
 * THE MANAGER'S FAST DISPATCHER: a Claude Code subagent on a fast model inside god's own session.
 *
 * Owner, 2026-12-09 (faster turns): light, routine manager work (routing a clearly scoped request to
 * its obvious owner, a status summary for the person, a plain answer about the floor) ran on god's
 * strong model, with god's whole context, reading registry.json, fleet.json and tasks.json itself and
 * writing every contract. God now hands that work to the subagent "dispatcher" through its Agent tool;
 * the subagent runs on Haiku (or Sonnet) in a fresh, small context and does the reading and the
 * writing. God keeps planning, review, decisions and anything risky (rule 20 in agentPrompt.ts).
 *
 * Why a subagent and not a standing helper agent: no new lasting session, no mailbox hop, no router
 * change, and nothing on the floor to keep alive. Claude Code takes the definition on its command line
 * (`--agents <json>`, read at the spawn: main/hive/agentSpawn.ts), so the app writes no file into god's
 * workspace and the user's own `.claude/agents` are untouched.
 *
 * Only for a god on Claude Code. The setting is `config.godHelperModel`: 'haiku' (the default),
 * 'sonnet', or 'off'. Anything else reads as the default.
 *
 * Prompt cache: the definition and the rule read only the hive root and the setting, both fixed for
 * the life of a spawn, so god's prompt stays byte identical from spawn to spawn.
 *
 * Pure: no fs, no clock. test/god-helper.test.cjs.
 */
import { join } from 'node:path';

export type GodHelperModel = 'haiku' | 'sonnet';

/** The subagent's name, as god calls it through the Agent tool. */
export const GOD_HELPER_NAME = 'dispatcher';

/** The stored setting as a model, or null when it is off. Absent means on, on Haiku. */
export function godHelperModelOf(v: unknown): GodHelperModel | null {
  if (v === 'off' || v === false) return null;
  return v === 'sonnet' ? 'sonnet' : 'haiku';
}

/** Whether this god gets the dispatcher: Claude Code only (the `--agents` flag is Claude Code's). */
export function godHelperFor(provider: string | undefined, setting: unknown): GodHelperModel | null {
  return !provider || provider === 'claude' ? godHelperModelOf(setting) : null;
}

/** What the dispatcher is told. Every path is absolute and native, written once per spawn. */
export function godHelperPrompt(root: string): string {
  const p = (f: string): string => join(root, f);
  return [
    'You are the dispatcher of the office manager (address "god"), on a fast model. The manager hands you one piece of light, routine work; do exactly that and reply in a few lines.',
    `Files: ${p('registry.json')} (who exists), ${p('fleet.json')} (each agent's state, inbox, breaker, ON HOLD, sleeping), ${p('projects.json')} (projects and their teams), ${p('tasks.json')} (the cards), ${p('board.md')} (the plan). ${p('MODELS.md')} has each model's level; read it only when the files above do not settle the owner.`,
    'ROUTE: the manager gives a request (its message id, text or card key) and, when it has one, the contract. Pick the owner: the agent the request names; else the one member of the project\'s team whose role and model fit. Never pick an agent that is ON HOLD, archived, absent from fleet.json, breaker armed, or NEAR LIMIT. Send the dispatch with `md-send --to <id> --act request --subject "..." --work <card key or project id> --body-file -` with the body on stdin (a quoted heredoc); the body has four parts, OBJECTIVE, OUTPUT, TOOLS, BOUNDARIES, carries references (paths with forward slashes, message ids, card keys), never pasted content, and stays short. Reply "SENT <agent id>: <why, one line>" with the work id.',
    'STATUS: read tasks.json, fleet.json and board.md and write the update for the person, in English, plain and short: one status line "**<stage>** · <card key/title> · <progress, e.g. 3/7>", then short sections Done, Now, Next, and Needs you only if something does; bullets, at most about 12 lines; no tashkeel in Arabic. When the manager gives the person\'s message id, also send it with `md-send --to human --act inform --in-reply-to <id> --conversation <same conversation> --body-file -`. Reply with the text.',
    'ANSWER: a short factual answer to the person\'s simple question about the floor, from those files. Say what you read; when you do not know, say so.',
    'NEVER: edit or create any file (not tasks.json, board.md, projects.json, any request folder or any repo); md-send is your only way to write; start temps; message anyone but the one owner or "human" the job names; send a message that only acknowledges.',
    'ESCALATE, sending nothing, with the reply "ESCALATE: <reason>", when the owner is not obvious (two fit alike, nobody fits), when the work is big, risky or needs design, when it involves money, deleting data, a production deploy or a change of scope, or when anything is unclear.'
  ].join('\n');
}

/** The value of Claude Code's `--agents` flag for god: one subagent, read mostly, on the fast model. */
export function godHelperAgentsJson(model: GodHelperModel, root: string): string {
  return JSON.stringify({
    [GOD_HELPER_NAME]: {
      description: 'Fast helper for light, routine manager work: routing a clearly scoped request to its obvious owner, a status summary for the person, a short factual answer about the floor. Replies SENT, the text, or ESCALATE.',
      prompt: godHelperPrompt(root),
      tools: ['Read', 'Grep', 'Glob', 'Bash'],
      model
    }
  });
}

/** God's rule for the dispatcher (rule 20 of the manager's brief). */
export function godHelperRule(n: number): string {
  return `${n}. FAST DISPATCHER. You have a subagent "${GOD_HELPER_NAME}" on a fast model (Agent tool). Hand it the light, routine work, in one message with everything it needs: routing a clearly scoped request to its obvious owner (the agent the request names, or the one team member who fits; give it the message id or card key and the contract, rule 5), a status summary for the human (give it the message id and conversation to reply to; show its text on your screen too, rule 11), and a short factual answer to the human's simple question about the floor. Keep for yourself: plans, splitting work, picking agents and models for code or hard work, reviews and sign offs, rule 4 decisions, anything risky, and any request whose owner is not obvious. When it replies "ESCALATE", do that piece yourself. After "SENT", set the card's assignee yourself (rule 7).`;
}
