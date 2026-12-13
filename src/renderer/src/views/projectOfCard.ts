import { projectForTask, type Project } from '@shared/projects';

/**
 * WHICH PROJECT A CARD IS ON, for every view (Board, Projects, Fleet), so one
 * project shows the same cards wherever it is looked at (blueprint 3.6: project
 * is one concept).
 *
 * It is shared/projects' projectForTask, fed the same way everywhere: the
 * card's own `project` / `work` field when it has one, its own folder or else
 * its assignee's folder, and its assignee. Undefined means no project (the
 * General pile); there is no guessing from the title.
 *
 * `projects` is the whole projects.json list, archived ones included (a card
 * that names an archived project stays on it; the folder and team rules skip
 * archived projects by themselves).
 */

/** What projectForTask reads of a project. The rail's cached projects fit too. */
export interface CardProject {
  id: string;
  members: readonly string[];
  cwd?: string;
  archived?: boolean;
}

export interface CardLike {
  id: string;
  assignee?: string;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

export function projectOfCard(
  task: CardLike,
  projects: readonly CardProject[],
  cwdOf: (agentId: string) => string | undefined,
): string | undefined {
  const raw = task as unknown as Record<string, unknown>;
  const assignee = str(task.assignee);
  return projectForTask(
    {
      id: task.id,
      assignee,
      cwd: str(raw.cwd) ?? (assignee ? str(cwdOf(assignee)) : undefined),
      work: str(raw.work),
      project: str(raw.project) ?? str(raw.projectId),
    },
    // projectForTask reads only id, members (includes), cwd and archived.
    projects as unknown as readonly Project[],
  );
}

/** An agent-id -> folder lookup over the live agents and the ones that can be restored. */
export function agentCwdLookup(
  ...lists: ReadonlyArray<ReadonlyArray<{ id: string; cwd?: string }>>
): (agentId: string) => string | undefined {
  const m = new Map<string, string>();
  for (const list of lists) for (const a of list) if (a.cwd && !m.has(a.id)) m.set(a.id, a.cwd);
  return (id) => m.get(id);
}
