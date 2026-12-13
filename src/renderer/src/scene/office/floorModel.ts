/**
 * The office floor's words, without Pixi or React: the lines avatars say (cheers, errand thoughts,
 * the boss walking by) and the text in an agent's thought cloud. Moved out of OfficeFloor.tsx on
 * 9 Dec 2026 (plan part 2.3) so they can be read and tested on their own.
 */
import type { TFunction } from 'i18next';
import { floorActionWord } from '@shared/floorActionWord';
import type { Agent } from '@/store/store';
import type { ErrandKind } from './themeRegistry';

/** Only a busy stretch at least this long earns a cheer on finishing. Short
 *  turns (an inbox nudge, a heartbeat reply) end quietly — otherwise idle
 *  agents "celebrate" every few minutes over nothing, and the "done!" bubble
 *  reads like real work completed when none did. */
export const CHEER_MIN_BUSY_MS = 60_000;

/** What an avatar mutters per errand, picked at random. i18n keys into
 *  `office.errand.*`. */
export const ERRAND_THOUGHTS: Record<ErrandKind, readonly string[]> = {
  water:     ['office.errand.water.0', 'office.errand.water.1', 'office.errand.water.2'],
  window:    ['office.errand.window.0', 'office.errand.window.1', 'office.errand.window.2'],
  dispenser: ['office.errand.dispenser.0', 'office.errand.dispenser.1', 'office.errand.dispenser.2'],
  fridge:    ['office.errand.fridge.0', 'office.errand.fridge.1', 'office.errand.fridge.2'],
  shelf:     ['office.errand.shelf.0', 'office.errand.shelf.1', 'office.errand.shelf.2'],
  bin:       ['office.errand.bin.0', 'office.errand.bin.1', 'office.errand.bin.2'],
  smoke:     ['office.errand.smoke.0', 'office.errand.smoke.1', 'office.errand.smoke.2', 'office.errand.smoke.3']
};

/** What workers blurt out when the boss walks by — performative excellence.
 *  `{{done}}` interpolates that worker's REAL done-task count. */
export const SUCK_UP_KEYS = [
  'office.suckUp.0',
  'office.suckUp.1',
  'office.suckUp.2',
  'office.suckUp.3',
  'office.suckUp.4',
  'office.suckUp.5',
  'office.suckUp.6'
] as const;

/** What they actually say once he's out of earshot. */
export const GOSSIP_KEYS = [
  'office.gossip.0',
  'office.gossip.1',
  'office.gossip.2',
  'office.gossip.3',
  'office.gossip.4',
  'office.gossip.5',
  'office.gossip.6'
] as const;

/** Lines an avatar throws over its shoulder right after finishing a task. */
export const CHEER_KEYS = [
  'office.cheer.0',
  'office.cheer.1',
  'office.cheer.2',
  'office.cheer.3',
  'office.cheer.4',
  'office.cheer.5',
  'office.cheer.6'
] as const;

/** What the agent is doing right now, for the thought cloud. Prefer the live
 *  `action` (e.g. "edit App.tsx", "bash npm test"), fall back to the prompt we
 *  gave it, then to a caller-supplied generic. Returns '' for the working state
 *  with nothing concrete yet — the bubble renders an animated "…" for that. */
export function liveActivity(agent: Agent, fallback: string, t: TFunction): string {
  const action = (agent.action || '').trim();
  const word = floorActionWord(action);
  if (word) return t(word.key, word.vars);
  if (action) return action;
  return firstWords(agent.lastPrompt) || fallback;
}

/** First few words of the last user prompt, for the desk card. */
export function firstWords(prompt: string | undefined, maxWords = 6, maxChars = 42): string {
  if (!prompt) return '';
  const words = prompt.trim().split(/\s+/);
  let out = words.slice(0, maxWords).join(' ');
  const truncatedWords = words.length > maxWords;
  if (out.length > maxChars) out = out.slice(0, maxChars).trimEnd();
  else if (truncatedWords) out += '…';
  return out;
}
