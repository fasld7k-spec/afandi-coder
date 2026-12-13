/**
 * WHAT THE INTEGRATIONS LIST SAYS OF EACH SERVICE: services the agents use.
 *
 * One GitHub: one row, one credential. A token from before keeps working, under
 * the same row. Pure.
 */
import { isGithubToken, servesGithub } from '@shared/githubToken';

export type HubTab = 'apps' | 'providers' | 'keys';

/** The order of the list. A service not named here comes after these and before the blank form. */
const LIST_ORDER: readonly string[] = ['github', 'linear', 'jira', 'monday', 'notion', 'confluence', 'stripe', 'sentry', 'hubspot', 'razorpay'];

/** Apps that work first, the blank form last of those, and Coming soon after them. Keeps its own order inside each part. */
export function workingFirst<T extends { key: string; soon?: boolean }>(rows: readonly T[]): T[] {
  const rank = (r: T): number => {
    if (r.soon) return LIST_ORDER.length + 2;
    const id = r.key.split(':').pop() ?? '';
    if (id === 'my-api') return LIST_ORDER.length + 1;
    const at = LIST_ORDER.indexOf(id);
    return at < 0 ? LIST_ORDER.length : at;
  };
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
}

/** What a token alone cannot reach a service without, so it stays beside the token and out of the fold: an address still to fill in, and a user name. */
export function connectNeeds(d: { baseUrl: string; authType: string; authUser: string }): { baseUrl: boolean; user: boolean } {
  return { baseUrl: !d.baseUrl.trim() || d.baseUrl.includes('your-domain'), user: d.authType === 'basic' && !d.authUser.trim() };
}

/** The services whose secret is not a plain token: their own word for it, and how it is written, stay beside the field. */
const OWN_TOKEN_WORD: ReadonlySet<string> = new Set(['jira', 'confluence', 'razorpay']);
export const keepsTokenWord = (templateId: string | undefined): boolean => !!templateId && OWN_TOKEN_WORD.has(templateId);

type GitHubish = Parameters<typeof servesGithub>[0];

/** The records behind the one GitHub row. One for another host is a connection of its own. */
export function githubRecords<T extends GitHubish>(records: readonly T[]): { api: T | null; git: T | null } {
  const served = records.filter(servesGithub);
  return { api: served.find(isGithubToken) ?? null, git: served.find((r) => !isGithubToken(r)) ?? null };
}
