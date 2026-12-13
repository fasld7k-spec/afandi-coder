/**
 * THE PROJECT BRIEF AND ITS DECISION LOG (plan 2026-12-09: facts that arrived late).
 *
 * A project's facts used to reach its agents as follow-up mail: the live URL 90 s after the
 * dispatch (read by busy agents minutes later), "B2B first" as a separate inform, "not a git repo"
 * found late. About a fifth of a project's mail. Now each project keeps two files in the hive:
 *
 *   <hive>/projects/<id>/brief.md      goal, audience, repo, live URL, working copy and branch,
 *                                      constraints. The manager keeps it current, before dispatching.
 *   <hive>/projects/<id>/decisions.md  append only: `- <ISO time> | <who> | <decision>`. The app
 *                                      appends a mail's "decision" field and the manager's DECISION lines.
 *
 * The app puts the brief (capped) and the last few decisions into the per-turn context of each agent
 * working on that project, only when it changed since that agent's session last saw it
 * (core/hookServer.ts), so the cached prompt prefix never moves.
 *
 * Pure: no fs. main/projectBriefStore.ts reads and writes; test/project-brief.test.cjs.
 */

import { utf8Bytes } from './memoryShape';

export const BRIEF_FILE = 'brief.md';
export const DECISIONS_FILE = 'decisions.md';
/** The brief is cut to this many bytes in an agent's context. */
export const BRIEF_CONTEXT_MAX_BYTES = 1536;
/** How many of the newest decisions ride with it. */
export const BRIEF_CONTEXT_DECISIONS = 5;
/** The longest decision the app keeps, in characters. */
export const DECISION_MAX = 400;
/** What an unfilled line of a seeded brief holds; such lines are left out of the context. */
export const NOT_SET = '_not set_';

/** A decision as the app keeps it: one line, trimmed, at most DECISION_MAX characters; '' when unusable. */
export function cleanDecision(v: unknown): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const one = v.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return one.length > DECISION_MAX ? `${one.slice(0, DECISION_MAX - 1).trimEnd()}…` : one;
}

/** The decisions a message body states on its own lines: `DECISION: <text>` (any case, an optional
 *  leading `-`, `*` or `**`). The manager writes them in his mail; each becomes one decisions.md line. */
export function decisionLinesOf(body: unknown): string[] {
  if (typeof body !== 'string' || !/decision/i.test(body)) return [];
  const out: string[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const m = /^\s*(?:[-*]\s*)?(?:\*\*)?DECISION(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.+)$/i.exec(raw);
    const d = m ? cleanDecision(m[1].replace(/\*\*\s*$/, '')) : '';
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

/** One decisions.md line. `who` is an agent id or name; the time is ISO. */
export function decisionLine(isoTime: string, who: string, decision: string): string {
  const w = cleanDecision(who).replace(/\|/g, '/') || 'unknown';
  return `- ${isoTime} | ${w} | ${cleanDecision(decision)}`;
}

/** The head of a new decisions.md. */
export function decisionsSeed(projectName: string): string {
  return `# Decisions: ${cleanDecision(projectName)}\n\n_Append only, newest last: \`- <ISO time> | <who> | <decision>\`._\n\n`;
}

/** The newest `n` decision lines, oldest first, word for word. */
export function lastDecisions(text: string, n = BRIEF_CONTEXT_DECISIONS): string[] {
  const lines = text.split(/\r?\n/).filter((l) => /^- \S/.test(l));
  return n > 0 ? lines.slice(-n) : [];
}

/** A new brief.md from what projects.json knows; the manager fills in the rest. */
export function briefSeed(p: { id: string; name: string; goal?: string; cwd?: string }): string {
  const v = (s: string | undefined): string => (s && s.trim() ? s.trim().replace(/\s+/g, ' ') : NOT_SET);
  return [
    `# Brief: ${p.name} (${p.id})`,
    '',
    '_The manager keeps this current. Every agent on the project gets it with its next turn when it changes._',
    '',
    `- Goal: ${v(p.goal)}`,
    `- Audience: ${NOT_SET}`,
    `- Repo path: ${v(p.cwd)}`,
    `- Live URL: ${NOT_SET}`,
    `- Git: ${NOT_SET}`,
    `- Constraints: ${NOT_SET}`,
    '',
  ].join('\n');
}

/** Cut `text` to at most `max` UTF-8 bytes on a character boundary, marking the cut. */
function capBytes(text: string, max: number): string {
  if (utf8Bytes(text) <= max) return text;
  const mark = '\n[brief cut; read the whole file]';
  let out = '';
  let used = utf8Bytes(mark);
  for (const ch of text) {
    const b = utf8Bytes(ch);
    if (used + b > max) break;
    out += ch;
    used += b;
  }
  return `${out.trimEnd()}${mark}`;
}

/** The brief as an agent gets it: the italic help line and unfilled lines left out, capped. */
export function briefForContext(brief: string, max = BRIEF_CONTEXT_MAX_BYTES): string {
  const lines = brief.replace(/\r\n/g, '\n').split('\n')
    .filter((l) => !l.includes(NOT_SET) && !/^_.*_$/.test(l.trim()));
  return capBytes(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), max);
}

/**
 * The block an agent gets in its turn context. Null when there is nothing to say (no brief text and no
 * decisions). `briefPath` and `decisionsPath` are absolute, so the agent can open the whole files.
 */
export function briefContextBlock(input: {
  projectId: string;
  projectName: string;
  brief: string;
  decisions: string;
  briefPath: string;
  decisionsPath: string;
  /** Where its tests, builds and renders run (shared/machines.ts machineBriefLine); '' or absent: not said. */
  machine?: string;
}): string | null {
  const brief = briefForContext(input.brief);
  const decisions = lastDecisions(input.decisions);
  const machine = (input.machine ?? '').trim();
  if (!brief && !decisions.length && !machine) return null;
  return [
    `<project-brief project="${input.projectId}">`,
    `Project "${input.projectName}": the facts below replace any older ones in your context. Full brief: ${input.briefPath}; all decisions: ${input.decisionsPath}.`,
    ...(brief ? [brief] : []),
    ...(machine ? [machine] : []),
    ...(decisions.length ? ['Latest decisions:', ...decisions] : []),
    '</project-brief>',
  ].join('\n');
}

/** A short stable signature of a block, so the hook server can tell a change without keeping the text. */
export function briefSignature(block: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < block.length; i++) { h ^= block.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${block.length}:${(h >>> 0).toString(36)}`;
}

/**
 * Which project an agent is working on now, or undefined. In order: its open cards (todo, doing,
 * blocked; the most recently touched one first) placed by `projectOf`; else the one project whose
 * team it is on (`fallback`). Done and archived cards do not count.
 */
export function agentProjectFromCards(
  agentId: string,
  cards: ReadonlyArray<Record<string, unknown>>,
  projectOf: (card: Record<string, unknown>) => string | undefined,
  fallback: () => string | undefined,
): string | undefined {
  const stampOf = (c: Record<string, unknown>): number => {
    for (const k of ['updatedAt', 'startedAt', 'createdAt']) {
      const v = c[k];
      const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
      if (Number.isFinite(ms)) return ms;
    }
    return 0;
  };
  const open = cards.filter((c) => c && c.assignee === agentId
    && (c.status === 'todo' || c.status === 'doing' || c.status === 'blocked') && c.archived !== true);
  open.sort((a, b) => (b.status === 'doing' ? 1 : 0) - (a.status === 'doing' ? 1 : 0) || stampOf(b) - stampOf(a));
  for (const c of open) {
    const p = projectOf(c);
    if (p) return p;
  }
  return fallback();
}
