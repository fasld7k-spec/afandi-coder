/**
 * `<hive>/projects.json` on disk, and starting a meeting (shared/projects.ts says what they are).
 * The renderer reaches these through IPC (ipc/hiveIpc.ts); god edits the same file directly.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HiveManager } from './hive';
import { ensureProjectFiles } from './projectBriefStore';
import { meetingDuration, meetingRequest, parseProjects, setProjectArchived, upsertProject, type Project } from '../shared/projects';

function file(root: string): string { return join(root, 'projects.json'); }

export function readProjects(hive: HiveManager): Project[] {
  const root = hive.root();
  if (!root) return [];
  try { return parseProjects(JSON.parse(readFileSync(file(root), 'utf8'))); } catch { return []; }
}

function writeProjects(root: string, list: Project[]): void {
  const tmp = `${file(root)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ projects: list }, null, 2), 'utf8');
  renameSync(tmp, file(root));
}

export function saveProject(hive: HiveManager, input: unknown): { ok: true; project: Project } | { ok: false; error: string } {
  const root = hive.root();
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  if (!input || typeof input !== 'object') return { ok: false, error: 'invalid project' };
  const r = input as Record<string, unknown>;
  const before = readProjects(hive);
  const res = upsertProject(before, {
    id: typeof r.id === 'string' ? r.id : undefined,
    name: typeof r.name === 'string' ? r.name : '',
    goal: typeof r.goal === 'string' ? r.goal : '',
    cwd: typeof r.cwd === 'string' ? r.cwd : '',
    members: Array.isArray(r.members) ? r.members.filter((m): m is string => typeof m === 'string') : [],
    color: typeof r.color === 'string' ? r.color : undefined,
    // Only the owner's project settings send it (shared/prFlow.ts); left out, the project keeps its own.
    ...(typeof r.allowPr === 'boolean' ? { allowPr: r.allowPr } : {}),
    // The test machine (shared/machines.ts): '' clears it; left out, the project keeps its own.
    ...(typeof r.machine === 'string' ? { machine: r.machine } : {}),
  }, new Date().toISOString());
  if ('error' in res) return { ok: false, error: res.error };
  writeProjects(root, res.list);
  const wasAllowed = before.find((p) => p.id === res.project.id)?.allowPr === true;
  if (wasAllowed !== (res.project.allowPr === true)) {
    try { hive.appendLog({ kind: 'project-allow-pr', project: res.project.id, on: res.project.allowPr === true }); } catch { /* best-effort */ }
  }
  // Plan 2026-12-09: the project's brief.md and decisions.md, seeded once from what the human typed.
  ensureProjectFiles(root, res.project);
  return { ok: true, project: res.project };
}

export function deleteProject(hive: HiveManager, id: unknown): { ok: boolean; error?: string } {
  const root = hive.root();
  if (!root || typeof id !== 'string') return { ok: false, error: 'invalid' };
  writeProjects(root, readProjects(hive).filter((p) => p.id !== id));
  return { ok: true };
}

/** Put a project away (archived) or bring it back. Its team, folder and minutes are untouched. */
export function archiveProject(hive: HiveManager, id: unknown, archived: unknown): { ok: true; project: Project } | { ok: false; error: string } {
  const root = hive.root();
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  if (typeof id !== 'string' || !id) return { ok: false, error: 'invalid' };
  const res = setProjectArchived(readProjects(hive), id, archived !== false, new Date().toISOString());
  if ('error' in res) return { ok: false, error: res.error };
  writeProjects(root, res.list);
  return { ok: true, project: res.project };
}

/** Send god the meeting request and say who should walk to the boardroom, and until when. */
export function startMeeting(hive: HiveManager, projectId: unknown, agenda: unknown, durationMs?: unknown):
  { ok: true; meeting: { projectId: string; name: string; members: string[]; until: number } } | { ok: false; error: string } {
  const root = hive.root();
  if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
  const p = readProjects(hive).find((x) => x.id === projectId);
  if (!p) return { ok: false, error: 'no such project' };
  const reg = hive.registry();
  const nameOf = (id: string) => reg.agents[id]?.name;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
  const dir = join(root, 'projects', p.id, 'meetings');
  try { mkdirSync(dir, { recursive: true }); } catch { /* god makes it if this fails */ }
  const { subject, body } = meetingRequest(p, typeof agenda === 'string' ? agenda.slice(0, 2000) : '', nameOf, join(dir, `${stamp}.md`));
  hive.send({ to: 'god', act: 'request', subject, body, work: p.id }, 'human');
  return { ok: true, meeting: { projectId: p.id, name: p.name, members: p.members.filter((m) => reg.agents[m]), until: Date.now() + meetingDuration(durationMs) } };
}
