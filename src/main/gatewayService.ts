/**
 * The office gateway's service (designs 2026-12-11-office-gateway-design.md and
 * 2026-12-12-gateway-any-employee-design.md): what the `/gateway/*` routes (integrationBroker.ts) do. Who a session
 * may ask (the team), why a request is refused, the request mail from the sender `gateway`, follow-ups, cancel. The
 * store (gatewayStore.ts) keeps the requests; replies reach it through the router's intercept.
 *
 * The team is the roster: every live employee with a registry row, and every roster card that has none yet (never
 * started here), shown asleep. Paid employees are offered and marked paid (owner, 2026-12-12). Not offered, and
 * refused: archived or stopped agents, the prep assistant, the secretary (it edits no files), temps, agents the owner
 * holds 1:1, agents whose delivery is paused (the owner's own choices) and registry agents no longer on the floor (mail
 * could not wake them). The employee works in the asker's folder; an engine that cannot write outside its own folder
 * as the app starts it, or one not checked, is told to answer with the code in the mail (`edits`). The asker's folder
 * must be a real project folder: never the office's own folders, one holding them, the user's home or a drive root.
 * No electron import.
 */
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, parse, relative, resolve } from 'node:path';
import { isLive } from '../shared/agentLive';
import { CLAUDE_LAUNCHER_LOGINS, cardEngine, claudeAccountOf } from '../shared/claudeLauncher';
import { localDemandAllowed } from '../shared/localDemand';
import { isTempAgentId } from '../shared/tempAgent';
import type { GatewayAnswer, GatewayRoutes } from './integrationBroker';
import { GATEWAY_ID, GATEWAY_LIMITS, isFinalStatus, type GatewayRequest, type GatewayStore } from './gatewayStore';
import type { HiveManager } from './hive';
import type { RegistryAgent } from './hive/types';

/** Paid: the employee spends a saved paid API key. `unknown`: a BYOK engine not started yet this run. */
export type Paid = boolean | 'unknown';
/** `folder`: it can edit the asker's folder. `mail-only`: its engine cannot write outside its own folder as the app
 *  starts it, so it answers with the code in the mail. */
export type Edits = 'folder' | 'mail-only';

export interface TeamRow {
  id: string;
  name: string;
  role?: string;
  engine: string;
  isManager: boolean;
  state: 'idle' | 'working' | 'asleep';
  paid: Paid;
  edits: Edits;
}

/** What main reads of a roster card (roster.json, the renderer's store.ts `Agent`). */
export interface RosterCard {
  id: string;
  name?: string;
  description?: string;
  provider?: string;
  command?: string;
  role?: string;
  archived?: boolean;
  retiredOn?: string;
  neverStarted?: boolean;
  isGod?: boolean;
  isAssistant?: boolean;
  isSecretary?: boolean;
  onHold?: boolean;
}
type RosterSnap = { agents?: unknown; restorable?: unknown } | null | undefined;

export interface GatewayServiceDeps {
  hive: Pick<HiveManager, 'registry' | 'send'>;
  store: GatewayStore;
  token: () => string;
  on: () => boolean;
  /** roster.json (RosterStore.read): the cards of employees who never started here have no registry row. */
  roster?: () => RosterSnap;
  /** The saved paid keys an agent was started with this run; the module's own record when left out. */
  paidKeyState?: (agentId: string) => PaidKeyState;
  /** The owner's "wider access" switch (config.agentFullAccess): Codex and Antigravity may write anywhere. */
  fullAccess?: () => boolean;
  deliveryPaused: (agentId: string) => boolean;
  /** The office's own folders (the hive root, harnessHome, the app's userData): a request whose cwd is inside one, or
   *  holds one, is refused. */
  officeRoots: () => string[];
  /** The user's home folder, refused as a cwd; os.homedir() when left out. */
  homeDir?: () => string;
  /** The platform the employees run on; process.platform when left out (tests). */
  platform?: NodeJS.Platform;
}

type Registry = { godId?: string | null; agents: Record<string, RegistryAgent> };
type OfferDeps = Pick<GatewayServiceDeps, 'roster' | 'paidKeyState' | 'fullAccess' | 'deliveryPaused' | 'platform'>;
/** One employee: its registry row, its roster card (from the floor or the restorable list), or both. */
type Member = { row?: RegistryAgent; card?: RosterCard };

export { claudeAccountOf };

const TITLE_MAX = 120;

/** The saved paid API keys each agent was last started with in this run (spawnAgent's notePaidKey). */
const paidKeys = new Map<string, string[]>();
export function notePaidKey(agentId: string, backends: string[]): void {
  paidKeys.set(agentId, [...backends]);
}
export type PaidKeyState = 'paid' | 'free' | 'unknown';
export function paidKeyState(agentId: string): PaidKeyState {
  const b = paidKeys.get(agentId);
  return b === undefined ? 'unknown' : b.length ? 'paid' : 'free';
}
/** The engines the app hands saved API keys to at start (spawnAgent's BYOK block). Claude and Codex use their
 *  own sign-in. */
const BYOK_ENGINES: ReadonlySet<string> = new Set(['opencode', 'crush', 'pi', 'qwen']);

/** Does this employee spend a paid key? A Claude launcher account without a login of its own (not in
 *  CLAUDE_LAUNCHER_LOGINS, the set meetingHealth.ts asks: account 3 signs in with the API key); a BYOK engine is paid
 *  when this run started it on a saved key, and cannot be told before it starts. Everything else uses its own sign-in. */
export function paidOf(engine: string, command: string | undefined, state: PaidKeyState): Paid {
  const account = claudeAccountOf(command);
  if (account !== null) return !CLAUDE_LAUNCHER_LOGINS.has(account);
  if (!BYOK_ENGINES.has(engine)) return false;
  return state === 'unknown' ? 'unknown' : state === 'paid';
}

/**
 * Can this engine, as the app starts it, write the asker's folder (outside its own)? From the start code:
 * - claude: `--permission-mode bypassPermissions`; `additionalDirectories` only skips prompts. On Windows the OS
 *   sandbox (Bash only) does not exist: yes. Elsewhere its Bash writes only `sandbox.filesystem.allowWrite`
 *   (hive/hookSettings.ts): no, unless wider access, which leaves the sandbox out.
 * - codex: `-a never -s workspace-write`, writable roots = its own cwd, its hive folder and the hive root
 *   (hive/agentSpawn.ts, engineHooks.ts turns the Windows sandbox on). No, unless wider access
 *   (`-s danger-full-access`) or its own line says danger-full-access or the full bypass.
 * - antigravity: its workspace is its cwd; wider access adds every drive as --add-dir. No, unless wider access.
 * - gemini, qwen: their file tools refuse paths outside the workspace directories, and the app never passes
 *   --include-directories. No.
 * - opencode: `--auto` approves every permission not denied, external_directory included. Yes.
 * - crush (`--yolo`, unsandboxed), pi (its extension allows every tool): yes.
 * - every other engine (cursor, copilot, grok, kimi, custom) is not checked: mail-only.
 */
export function editsOf(engine: string, command: string | undefined, fullAccess: boolean, platform: NodeJS.Platform = process.platform): Edits {
  if (engine === 'claude') return platform === 'win32' || fullAccess ? 'folder' : 'mail-only';
  if (engine === 'opencode' || engine === 'crush' || engine === 'pi') return 'folder';
  if (engine === 'antigravity') return fullAccess ? 'folder' : 'mail-only';
  if (engine === 'codex') {
    const own = /(^|\s)(--dangerously-bypass-approvals-and-sandbox|(-s|--sandbox)(\s+|=)danger-full-access)(\s|$)/.test(command ?? '');
    return fullAccess || own ? 'folder' : 'mail-only';
  }
  return 'mail-only';
}

function cardsOf(snap: RosterSnap): RosterCard[] {
  const out: RosterCard[] = [];
  for (const list of [snap?.agents, snap?.restorable]) {
    if (!Array.isArray(list)) continue;
    for (const c of list) if (c && typeof c === 'object' && typeof (c as { id?: unknown }).id === 'string') out.push(c as RosterCard);
  }
  return out;
}

/** Every employee: registry rows with their card, then cards with no registry row. */
function membersOf(reg: Registry, deps: OfferDeps): { members: Map<string, Member>; cards: RosterCard[] } {
  let cards: RosterCard[] = [];
  try { cards = cardsOf(deps.roster?.()); } catch { cards = []; }
  const byId = new Map<string, RosterCard>();
  for (const c of cards) if (!byId.has(c.id)) byId.set(c.id, c);
  const out = new Map<string, Member>();
  for (const [id, row] of Object.entries(reg.agents)) if (row) out.set(id, { row, card: byId.get(id) });
  for (const [id, card] of byId) if (!out.has(id)) out.set(id, { card });
  return { members: out, cards };
}

function godIdOf(reg: Registry): string {
  if (reg.godId && reg.agents[reg.godId]) return reg.godId;
  const found = Object.keys(reg.agents).find((id) => reg.agents[id]?.isGod);
  return found ?? reg.godId ?? 'god';
}

/** `god` and `manager` name the manager; anything else is an agent id. */
function resolveTarget(reg: Registry, to: string): string {
  const t = to.trim();
  return t === 'god' || t === 'manager' ? godIdOf(reg) : t;
}

/** The engine as the employee's start resolves it (main/index.ts agentDemand start): its card's command with the
 *  registry row's provider, else the card's, as the explicit one; the Claude launcher is claude. */
function engineOf(m: Member): string {
  return cardEngine(m.card?.command, m.row?.provider ?? m.card?.provider);
}

/** Why this employee is not offered, or null when it is. */
function whyNot(id: string, m: Member | undefined, deps: OfferDeps, godId: string, cards: RosterCard[]): string | null {
  if (!m || (!m.row && !m.card)) return `There is no one called "${id}" in the office.`;
  const { row, card } = m;
  const name = row?.name || card?.name || id;
  if (row && !isLive(row)) return `${name} is ${row.archived ? 'archived' : 'stopped'} and cannot take requests.`;
  if (!row && (card?.archived || card?.retiredOn)) return `${name} is archived and cannot take requests.`;
  if (row?.isAssistant || card?.isAssistant) return `${name} is the send-only prep assistant; ask the manager or an employee.`;
  if (row?.isSecretary || card?.isSecretary) return `${name} is the office secretary, who edits no files; ask the manager or an employee.`;
  if (row?.role === 'temp' || card?.role === 'temp' || isTempAgentId(id)) return `${name} is a temp; ask the manager or an employee.`;
  if (row?.onHold || (!row && card?.onHold)) return `The owner has ${name} 1:1 (held); ask someone else.`;
  // A registry agent mail cannot wake (localDemand.ts): no longer on the floor, archived or retired there.
  if (row && id !== godId && !row.isGod && !localDemandAllowed(id, row, { agents: cards, restorable: [] }, godId)) {
    return `${name} is not on the current team, so a request could not wake them; ask someone else.`;
  }
  if (deps.deliveryPaused(id)) return `${name}'s deliveries are paused by the owner; ask someone else.`;
  return null;
}

export function gatewayTeam(reg: Registry, deps: OfferDeps): TeamRow[] {
  const godId = godIdOf(reg);
  const fullAccess = deps.fullAccess?.() === true;
  const paidState = deps.paidKeyState ?? paidKeyState;
  const rows: TeamRow[] = [];
  const { members, cards } = membersOf(reg, deps);
  for (const [id, m] of members) {
    if (whyNot(id, m, deps, godId, cards) !== null) continue;
    const { row, card } = m;
    const engine = engineOf(m);
    const role = row?.role || card?.description || undefined;
    rows.push({
      id,
      name: row?.name || card?.name || id,
      ...(role ? { role } : {}),
      engine,
      isManager: id === godId || row?.isGod === true || (!row && card?.isGod === true),
      state: !row || row.sleeping ? 'asleep' : row.status === 'working' ? 'working' : 'idle',
      paid: paidOf(engine, card?.command, paidState(id)),
      edits: editsOf(engine, card?.command, fullAccess, deps.platform)
    });
  }
  return rows.sort((x, y) => (x.isManager === y.isManager ? x.name.localeCompare(y.name) : x.isManager ? -1 : 1));
}

export function askRefusal(reg: Registry, to: string, deps: OfferDeps): string | null {
  const id = resolveTarget(reg, to);
  const { members, cards } = membersOf(reg, deps);
  return whyNot(id, members.get(id), deps, godIdOf(reg), cards);
}

/** How the target edits: from the team row the caller saw. */
function editsFor(reg: Registry, id: string, deps: OfferDeps): Edits {
  const m = membersOf(reg, deps).members.get(id);
  return m ? editsOf(engineOf(m), m.card?.command, deps.fullAccess?.() === true, deps.platform) : 'mail-only';
}

/**
 * The request mail: the caller's text, then who asked and how to work and answer. With a folder, the employee works
 * there directly (owner, 2026-12-12); a mail-only engine sends the code in the mail instead. With no folder, the
 * answer is the mail.
 */
export function requestBody(text: string, req: Pick<GatewayRequest, 'id' | 'session' | 'cwd'>, edits: Edits = 'folder'): string {
  const who = [req.session ? `«${req.session}»` : '', req.cwd ? `folder «${req.cwd}»` : ''].filter(Boolean).join(', ');
  const answer = `md-send --to gateway --conversation gw-${req.id} --act done --subject "${req.id}: ..." --body-file <file>`;
  const work = !req.cwd
    ? ['The session named no folder: answer in the mail itself (put code in the body).']
    : edits === 'mail-only'
      ? [
          `The asker's project is «${req.cwd}». Your engine cannot write outside its own folder, so do not try to edit it:`,
          'answer in the mail itself with the code (whole files or diffs, each with its path in that folder); the asking session applies it.'
        ]
      : [
          `Work directly in the asker's folder «${req.cwd}» and edit its files as the task needs.`,
          'Do not commit, push, or delete anything outside the task unless the request says so. Run that project\'s own checks if it has them (tests, linters, build).',
          'Your answer says what changed (the files) and what is left.',
          'If you hand any of it on, pass this folder and these rules with it.'
        ];
  return [
    text,
    '',
    '---',
    `This request came from a Claude Code session outside the office${who ? ` (${who})` : ''}, through the office gateway, request ${req.id}.`,
    ...work,
    `Answer it with: ${answer}`,
    'For a question back, use --act query; for progress, --act inform.',
    'Do not hire or start a temp for it without the owner\'s OK.'
  ].join('\n');
}

const err = (status: number, error: string): GatewayAnswer => ({ status, body: { error } });

function textOf(body: unknown): string | null {
  const t = (body as { text?: unknown } | null)?.text;
  return typeof t === 'string' ? t : null;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function inside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
}

/** A path as given (resolved) and as the disk has it (links and junctions followed), when they differ. */
function spellings(p: string): string[] {
  const out = [resolve(p)];
  try { const real = realpathSync.native(p); if (!out.includes(real)) out.push(real); } catch { /* not on disk: as given */ }
  return out;
}

/**
 * Why the asker's folder is refused, or null. An employee is told to edit there (requestBody), so it must be a real
 * project folder: an absolute path to an existing directory that is not inside the office's own folders (`roots`:
 * the hive root, harnessHome, the app's data folder) and does not hold any of them (harnessHome above the hive holds
 * roster.json and is the manager's folder; a parent of it holds both), and is not the user's home or a drive root.
 */
export function folderRefusal(cwd: string, roots: readonly string[], home: string): { status: number; error: string } | null {
  if (!isAbsolute(cwd)) return { status: 400, error: `The folder «${cwd}» is not an absolute path; ask from the project's folder.` };
  let dir = false;
  try { dir = statSync(cwd).isDirectory(); } catch { dir = false; }
  if (!dir) return { status: 400, error: `The folder «${cwd}» does not exist or is not a folder; ask from the project's folder.` };
  const here = spellings(cwd);
  if (here.some((p) => parse(p).root === p || resolve(p, '..') === p)) {
    return { status: 403, error: `Requests from a drive root («${cwd}») are refused: an employee would edit there. Ask from the project's folder.` };
  }
  if (home && spellings(home).some((h) => here.some((p) => inside(p, h) && inside(h, p)))) {
    return { status: 403, error: `Requests from the home folder («${cwd}») are refused: an employee would edit there. Ask from the project's folder.` };
  }
  for (const root of roots) {
    if (!root) continue;
    const office = spellings(root);
    if (here.some((p) => office.some((o) => inside(p, o)))) {
      return { status: 403, error: 'Requests from inside the office folder are refused: office agents do not use the gateway.' };
    }
    if (here.some((p) => office.some((o) => inside(o, p)))) {
      return { status: 403, error: `The folder «${cwd}» holds the office's own folders, which an employee must not edit; ask from the project's folder.` };
    }
  }
  return null;
}

/** The record as the caller sees it: no message ids. */
function view(req: GatewayRequest): Omit<GatewayRequest, 'msgIds'> {
  const { msgIds: _ids, ...rest } = req;
  return rest;
}

export function createGatewayRoutes(deps: GatewayServiceDeps): GatewayRoutes {
  const { store, hive } = deps;
  return {
    token: () => deps.token(),
    on: () => deps.on(),

    team: () => ({ status: 200, body: { team: gatewayTeam(hive.registry(), deps) } }),

    ask: (body) => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return err(400, 'The request must be a JSON object with "to" and "text".');
      const b = body as Record<string, unknown>;
      const text = textOf(b);
      if (text === null || !text.trim()) return err(400, 'The request text is empty.');
      if (Buffer.byteLength(text, 'utf8') > GATEWAY_LIMITS.maxTextBytes) return err(413, 'The request text is larger than 64 KB.');
      const reg = hive.registry();
      const toRaw = str(b.to) ?? 'god';
      const refusal = askRefusal(reg, toRaw, deps);
      if (refusal) return err(403, refusal);
      const cwd = str(b.cwd);
      // No folder: the answer is the mail (requestBody). A folder named must be one an employee may edit.
      if (cwd) {
        let home = '';
        try { home = deps.homeDir ? deps.homeDir() : homedir(); } catch { home = ''; }
        const refused = folderRefusal(cwd, deps.officeRoots(), home);
        if (refused) return err(refused.status, refused.error);
      }
      // The store keeps the agent's own id (its hooks are keyed by it); the caller hears `god` for the manager.
      const to = resolveTarget(reg, toRaw);
      const shown = to === godIdOf(reg) ? 'god' : to;
      const title = (str(b.title) ?? text.trim().split(/\r?\n/)[0].trim()).slice(0, TITLE_MAX);
      const made = store.create({ to, title, session: str(b.session), cwd, work: str(b.work) });
      if ('error' in made) return err(429, `There are already ${GATEWAY_LIMITS.maxOpen} open requests; wait for one or cancel it.`);
      const msg = hive.send({
        to,
        act: 'request',
        subject: `[Claude Code ${made.id}] ${title}`,
        body: requestBody(text, made, editsFor(reg, to, deps)),
        conversation: `gw-${made.id}`,
        requires_reply: true,
        ...(str(b.work) ? { work: str(b.work) } : {})
      }, GATEWAY_ID);
      store.noteSent(made.id, msg.id);
      return { status: 200, body: { id: made.id, delivered: true, to: shown } };
    },

    get: async (id, waitS) => {
      store.sweep();
      const req = store.get(id);
      if (!req) return err(404, `No request ${id}.`);
      if (waitS > 0 && !isFinalStatus(req.status)) await store.waitForChange(id, req.rev, waitS * 1000);
      const now = store.get(id);
      return now ? { status: 200, body: view(now) } : err(404, `No request ${id}.`);
    },

    reply: (id, body) => {
      const req = store.get(id);
      if (!req) return err(404, `No request ${id}.`);
      const text = textOf(body);
      if (text === null || !text.trim()) return err(400, 'The follow-up text is empty.');
      if (Buffer.byteLength(text, 'utf8') > GATEWAY_LIMITS.maxTextBytes) return err(413, 'The follow-up text is larger than 64 KB.');
      const reg = hive.registry();
      const refusal = askRefusal(reg, req.to, deps);
      if (refusal) return err(403, refusal);
      store.reopen(id);
      const lastReply = store.lastReplyMsgId(id);
      const msg = hive.send({
        to: req.to,
        act: 'request',
        subject: `[Claude Code ${id}] ${req.title}`,
        body: requestBody(text, req, editsFor(reg, req.to, deps)),
        conversation: `gw-${id}`,
        in_reply_to: lastReply ?? req.msgIds[req.msgIds.length - 1] ?? null,
        requires_reply: true,
        ...(req.work ? { work: req.work } : {})
      }, GATEWAY_ID);
      store.noteSent(id, msg.id);
      return { status: 200, body: { id, delivered: true, to: req.to } };
    },

    cancel: (id) => (store.cancel(id) ? { status: 200, body: { id, status: 'cancelled' } } : err(404, `No request ${id}.`)),

    // Replies that matched no request are shown too, so an answer sent without its id is not lost to the caller.
    list: (limit) => ({ status: 200, body: { asks: store.list(limit), unmatched: store.unmatched().slice(-10) } })
  };
}
