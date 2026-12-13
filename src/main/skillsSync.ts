/**
 * SKILLS FOR EVERY ENGINE, on disk (shared/agentSkills.ts says which engine reads which folder).
 *
 * At each agent's start:
 *  - an agent whose engine reads ~/.agents/skills (Codex, Gemini, Antigravity, Qwen) gets every
 *    skill of ~/.claude/skills that folder lacks, as a directory junction (a symlink off Windows),
 *    so a skill installed for Claude Code reaches them too. Only names missing there are linked:
 *    nothing in either folder is ever deleted, moved, overwritten or written into. Each link made
 *    is logged.
 *  - `<hive>/SKILLS.md` is rewritten when its text changed: every skill of both folders, for the
 *    engines with no skills folder of their own (they are told to read it).
 *
 * Never throws: a skill that cannot be read or linked is left out and the agent still starts.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { parseSkillFrontmatter } from './skills';
import {
  isSkillName, mergeSkillLists, renderSkillsIndex, skillsReach, skillsToMirror, SKILLS_INDEX_FILE,
  type IndexedSkill
} from '../shared/agentSkills';
import type { AgentProvider } from '../shared/agentProvider';

/** A SKILL.md bigger than this is listed by its folder name only. */
const MAX_SKILL_MD_BYTES = 256 * 1024;

export function claudeSkillsDir(home = homedir()): string { return join(home, '.claude', 'skills'); }
export function agentsSkillsDir(home = homedir()): string { return join(home, '.agents', 'skills'); }

/** Every folder of `dir` holding a SKILL.md (a junction or link to one counts), with its name and
 *  description. Folders whose name no rule can carry are skipped. */
export function readSkillRoot(dir: string, source: IndexedSkill['source']): IndexedSkill[] {
  const out: IndexedSkill[] = [];
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const folder of names) {
    if (folder.startsWith('.') || !isSkillName(folder)) continue;
    const skillMd = join(dir, folder, 'SKILL.md');
    try {
      const st = statSync(skillMd);
      if (!st.isFile()) continue;
      const fm = st.size <= MAX_SKILL_MD_BYTES ? parseSkillFrontmatter(readFileSync(skillMd, 'utf8')) : {};
      out.push({ folder, name: fm.name?.trim() || folder, description: fm.description ?? '', skillMd, source });
    } catch { /* not a skill, or unreadable: left out */ }
  }
  return out;
}

/** Names present in `dir` in any form (readdir lists a broken link too), so a name the owner has
 *  there is never touched. */
function entriesOf(dir: string): string[] {
  try { return readdirSync(dir); } catch { return []; }
}

function samePlace(a: string, b: string): boolean {
  try { return realpathSync(a).toLowerCase() === realpathSync(b).toLowerCase(); } catch { return false; }
}

export interface MirrorResult { linked: string[]; failed: Array<{ name: string; error: string }> }

/**
 * Link into `to` every skill folder of `from` that `to` has no entry for. Creates `to` when it is
 * missing. Never deletes, renames or writes into an existing entry; a name that appears between
 * the listing and the link makes symlinkSync fail with EEXIST, which is only logged.
 */
export function mirrorSkills(from: string, to: string, platform: NodeJS.Platform = process.platform): MirrorResult {
  const res: MirrorResult = { linked: [], failed: [] };
  const source = readSkillRoot(from, 'claude').map((s) => s.folder);
  if (!source.length) return res;
  if (existsSync(to) && samePlace(from, to)) return res; // one folder under two names: nothing to do
  try { mkdirSync(to, { recursive: true }); } catch (e) { res.failed.push({ name: '*', error: String((e as Error)?.message ?? e) }); return res; }
  for (const name of skillsToMirror(source, entriesOf(to))) {
    const dst = join(to, name);
    try {
      lstatSync(dst);
      continue; // appeared since the listing: the owner's, left alone
    } catch { /* absent: link it */ }
    try {
      // A junction needs no admin right or developer mode on Windows and is read through like a folder.
      symlinkSync(join(from, name), dst, platform === 'win32' ? 'junction' : 'dir');
      res.linked.push(name);
    } catch (e) {
      res.failed.push({ name, error: String((e as Error)?.message ?? e) });
    }
  }
  return res;
}

export interface EngineSkillsDeps {
  /** The hive root, where SKILLS.md goes. */
  root: string;
  home?: string;
  platform?: NodeJS.Platform;
  log?: (event: Record<string, unknown>) => void;
  /** Link into ~/.agents/skills. Default: only inside the app (Electron), so a test run under plain
   *  Node never writes into the real home. */
  mirror?: boolean;
}

/** provider → the `extra` its last preparation counted, for the brief (agentPrompt.ts). */
const lastExtra = new Map<string, number>();
export function lastSkillsExtra(provider: AgentProvider | undefined): number { return lastExtra.get(provider ?? 'claude') ?? 0; }

export interface EngineSkillsResult {
  indexPath: string;
  /** Skills in the index that this engine's own folders do not hold. */
  extra: number;
  mirror?: MirrorResult;
}

/** Make the skills reachable for an agent on `provider` (see the file comment). Never throws. */
export function prepareEngineSkills(provider: AgentProvider | undefined, deps: EngineSkillsDeps): EngineSkillsResult {
  const home = deps.home ?? homedir();
  const indexPath = join(deps.root, SKILLS_INDEX_FILE);
  const out: EngineSkillsResult = { indexPath, extra: 0 };
  try {
    const reach = skillsReach(provider);
    const claudeDir = claudeSkillsDir(home);
    const agentsDir = agentsSkillsDir(home);
    if (reach === 'agents' && (deps.mirror ?? !!process.versions.electron)) {
      const m = mirrorSkills(claudeDir, agentsDir, deps.platform);
      out.mirror = m;
      if (m.linked.length || m.failed.length) {
        deps.log?.({ kind: 'skills-linked', provider: provider ?? 'claude', from: claudeDir, to: agentsDir, linked: m.linked, failed: m.failed.slice(0, 20) });
        if (m.linked.length) console.log(`[skills] linked ${m.linked.length} skill(s) into ${agentsDir}: ${m.linked.join(', ')}`);
        for (const f of m.failed) console.warn(`[skills] could not link ${f.name} into ${agentsDir}: ${f.error}`);
      }
    }
    const claude = readSkillRoot(claudeDir, 'claude');
    const agents = readSkillRoot(agentsDir, 'agents');
    const all = mergeSkillLists(claude, agents);
    // What this engine's own folders already show; the index covers the rest.
    // Claude Code reads only its own folder; OpenCode reads both; the ~/.agents engines read theirs
    // (a link that failed above stays outside it, so the index carries it).
    const ownList = (provider ?? 'claude') === 'claude' ? claude : reach === 'claude' ? [...claude, ...agents] : reach === 'agents' ? agents : [];
    const own = new Set(ownList.map((s) => s.folder.toLowerCase()));
    out.extra = all.filter((s) => !own.has(s.folder.toLowerCase())).length;
    lastExtra.set(provider ?? 'claude', out.extra);
    const text = renderSkillsIndex(all);
    let old = '';
    try { old = readFileSync(indexPath, 'utf8'); } catch { old = ''; }
    if (old !== text) writeFileSync(indexPath, text, 'utf8');
  } catch (e) {
    console.error('[skills] prepareEngineSkills failed:', e);
  }
  return out;
}
