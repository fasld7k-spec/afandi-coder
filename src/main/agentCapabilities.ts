/**
 * The main side of `hive:agentCapabilities`, read only: the workspace's
 * Skills & MCP tab (design/plan-2026-12-09.md Phase 6).
 *
 * For one agent, by id alone (the renderer never names a path):
 *  - MCP servers, grouped by where they are configured:
 *      app            the catalog grants (config.mcpDefaults + agentMcp), and
 *      app-custom     the agent file's own servers (config.agentCustomMcp),
 *                     each marked `active` when the settings file the agent was
 *                     started with (<agentDir>/settings.json) holds it;
 *      user / local   ~/.claude.json, user scope and projects[cwd];
 *      project        <cwd>/.mcp.json, with Claude Code's approval for it;
 *      codex-user     the agent's Codex home config.toml [mcp_servers]
 *                     (else ~/.codex/config.toml);
 *      codex-project  <cwd>/.codex/config.toml [mcp_servers].
 *  - Skills from listLocalSkills for the agent's folder, its own engine only,
 *    with the ones config.agentSkillsOff turned off for it marked.
 *  - Usage: how many times, and when last, each skill and server was called,
 *    counted from the agent's own transcript as the history service resolves
 *    it (historyService.resolve).
 *
 * NEVER A SECRET. A server row is built field by field: its name, its source,
 * the program it starts (never its arguments: `--api-key x` is an argument)
 * or, for a remote server, its host (never the path, query or user info).
 * `env`, `headers`, `env_vars` and every other key of a server's config are
 * never read into a row. The program is passed through `redact` too.
 *
 * THE SCAN IS BOUNDED AND INCREMENTAL. The first look reads at most the last
 * SCAN_WINDOW bytes of the transcript (a Codex rollout passes 100 MB), each
 * look reads at most CALL_CAP more, and the counts are kept per agent with the
 * byte offset reached, so the next look reads only what was appended. A new
 * file, or a file shorter than the offset (replaced), starts over.
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLinesForward } from './historyTail';
import { listLocalSkills, parseSkillFrontmatter, type LocalSkill } from './skills';
import { MCP_CATALOG } from '../shared/mcpCatalog';
import { customMcpKey, customMcpOf, hasOwnMcpRow, mcpEnabledFor, type AgentCustomMcpMap, type AgentMcpMap, type McpConsentMap } from '../shared/agentMcp';
import { skillsOffFor, skillsOffSupported } from '../shared/agentSkills';
import {
  mcpNameKey,
  type AgentCapabilities,
  type CapMcpServer,
  type CapMcpSource,
  type CapSkill,
  type CapTransport,
  type CapUsage,
  type CapUsageState
} from '../shared/agentCapabilities';
import type { HistoryProvider } from '../shared/history';
import type { AgentProvider } from '../shared/agentProvider';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The furthest back the first scan of a transcript starts. */
export const SCAN_WINDOW = 32 * 1024 * 1024;
/** The most one look reads. */
export const CALL_CAP = 32 * 1024 * 1024;
/** One read of the forward reader. */
const STEP = 4 * 1024 * 1024;
/** Distinct tools kept per server. */
const TOOLS_KEPT = 8;
/** Rows of the "used" list. */
const USED_MAX = 200;
/** Servers kept per source; a config with more is not one a person reads. */
const SERVERS_PER_SOURCE = 100;

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 :._@/+-]{0,79}$/;
const AGENT_ID = /^[A-Za-z0-9_.-]{1,128}$/;

function toMs(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v : v * 1000;
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/* ---- usage from one transcript record ------------------------------------ */

export interface UsageHit {
  kind: 'skill' | 'mcp';
  name: string;
  tool?: string;
  at: number | null;
  /** Which record shape counted it. One call can be written twice in a Codex
   *  rollout (a function_call and an item event), so each shape is counted
   *  apart and a name's uses are the largest of them. */
  via: 'call' | 'item' | 'end';
}

const MCP_TOOL_RE = /^mcp__(.+?)__(.+)$/;

function mcpHit(toolName: string, at: number | null, via: UsageHit['via']): UsageHit | null {
  const m = MCP_TOOL_RE.exec(toolName);
  if (!m || !NAME_RE.test(m[1])) return null;
  return { kind: 'mcp', name: m[1], tool: m[2].slice(0, 80), at, via };
}

function skillHit(input: unknown, at: number | null): UsageHit | null {
  const a = isRec(input) ? input : {};
  // `skill` today; `command` in the first versions of the Skill tool.
  const raw = (str(a.skill) || str(a.command)).trim().replace(/^\//, '').split(/\s/)[0];
  if (!raw || !NAME_RE.test(raw)) return null;
  return { kind: 'skill', name: raw, at, via: 'call' };
}

/** Codex has no skill tool: it reads the skill's SKILL.md with a shell
 *  command, so a command naming `skills/<name>/SKILL.md` counts as a use. */
const CODEX_SKILL_RE = /skills[\\/]+([A-Za-z0-9][A-Za-z0-9._-]{0,63})[\\/]+SKILL\.md/;
function codexSkillHit(text: string, at: number | null, via: UsageHit['via']): UsageHit | null {
  const m = CODEX_SKILL_RE.exec(text);
  return m ? { kind: 'skill', name: m[1], at, via } : null;
}
function safeJson(v: unknown): string {
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v) ?? ''; } catch { return ''; }
}

/** The skill and MCP calls in one parsed transcript record. */
export function usageFromRecord(provider: HistoryProvider, rec: unknown): UsageHit[] {
  if (!isRec(rec)) return [];
  const out: UsageHit[] = [];
  if (provider === 'claude') {
    if (rec.type !== 'assistant') return out;
    const msg = isRec(rec.message) ? rec.message : null;
    if (!msg || !Array.isArray(msg.content)) return out;
    const at = toMs(rec.timestamp);
    for (const b of msg.content) {
      if (!isRec(b) || b.type !== 'tool_use') continue;
      const name = str(b.name);
      if (name === 'Skill') { const h = skillHit(b.input, at); if (h) out.push(h); continue; }
      const h = mcpHit(name, at, 'call');
      if (h) out.push(h);
    }
    return out;
  }
  if (provider === 'codex') {
    const p = isRec(rec.payload) ? rec.payload : null;
    if (!p) return out;
    const at = toMs(rec.timestamp);
    if (rec.type === 'response_item' && p.type === 'function_call') {
      const h = mcpHit(str(p.name), at, 'call');
      if (h) out.push(h);
      else { const sk = codexSkillHit(str(p.arguments), at, 'call'); if (sk) out.push(sk); }
    } else if (rec.type === 'response_item' && p.type === 'local_shell_call') {
      const sk = codexSkillHit(safeJson(p.action), at, 'call');
      if (sk) out.push(sk);
    } else if (rec.type === 'event_msg') {
      if (p.type === 'item_completed' && isRec(p.item) && p.item.type === 'CommandExecution') {
        const sk = codexSkillHit(safeJson(p.item.command) + ' ' + safeJson(p.item.parsed_cmd), at, 'item');
        if (sk) out.push(sk);
      } else if (p.type === 'item_completed' && isRec(p.item) && p.item.type === 'McpToolCall') {
        const server = str(p.item.server);
        if (NAME_RE.test(server)) out.push({ kind: 'mcp', name: server, tool: str(p.item.tool).slice(0, 80) || undefined, at, via: 'item' });
      } else if (p.type === 'mcp_tool_call_end' && isRec(p.invocation)) {
        const server = str(p.invocation.server);
        if (NAME_RE.test(server)) out.push({ kind: 'mcp', name: server, tool: str(p.invocation.tool).slice(0, 80) || undefined, at, via: 'end' });
      }
    }
    return out;
  }
  // antigravity
  if (rec.type === 'PLANNER_RESPONSE' && Array.isArray(rec.tool_calls)) {
    const at = toMs(rec.created_at);
    for (const tc of rec.tool_calls) {
      if (!isRec(tc)) continue;
      const h = mcpHit(str(tc.name), at, 'call');
      if (h) out.push(h);
    }
  }
  return out;
}

/** A cheap test before JSON.parse: most lines hold no tool call at all. */
function mayHold(provider: HistoryProvider, line: string): boolean {
  if (provider === 'claude') return line.includes('"tool_use"');
  if (provider === 'codex') return line.includes('mcp') || line.includes('Mcp') || line.includes('SKILL.md');
  return line.includes('tool_calls');
}

/* ---- the counts, kept per agent ------------------------------------------- */

const HEAD_BYTES = 256;

/** The first bytes of a file, as hex. */
function headOf(file: string): string {
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, b, 0, HEAD_BYTES, 0);
    return b.subarray(0, n).toString('hex');
  } finally { closeSync(fd); }
}

export interface Tally {
  kind: 'skill' | 'mcp';
  name: string;
  by: Record<UsageHit['via'], number>;
  lastUsed: number | null;
  tools: string[];
}

interface ScanState {
  file: string;
  /** The file's first bytes (hex): a file replaced at the same path starts over. */
  head: string;
  provider: HistoryProvider;
  offset: number;
  fromStart: boolean;
  tallies: Map<string, Tally>;
}

const tallyKey = (kind: string, name: string): string => `${kind}:${kind === 'mcp' ? mcpNameKey(name) : name.toLowerCase()}`;

export function usesOf(t: Pick<Tally, 'by'>): number {
  return Math.max(t.by.call, t.by.item, t.by.end);
}

export class UsageScanner {
  private states = new Map<string, ScanState>();

  constructor(private readonly limits: { window?: number; cap?: number; step?: number } = {}) {}

  /** Count what was appended since the last look. Never throws. */
  scan(agentId: string, provider: HistoryProvider, file: string): { tallies: Tally[]; complete: boolean; fromStart: boolean } | null {
    let size: number;
    let head: string;
    try { size = statSync(file).size; head = headOf(file); } catch { return null; }
    let st = this.states.get(agentId);
    // The head only grows while the file is short; any other change is a new file.
    const sameHead = st ? head.startsWith(st.head) : false;
    if (!st || st.file !== file || st.provider !== provider || size < st.offset || !sameHead) {
      const start = Math.max(0, size - (this.limits.window ?? SCAN_WINDOW));
      st = { file, head, provider, offset: start, fromStart: start === 0, tallies: new Map() };
      this.states.set(agentId, st);
    }
    const cap = this.limits.cap ?? CALL_CAP;
    const step = Math.max(1, Math.min(this.limits.step ?? STEP, cap));
    let read = 0;
    try {
      while (st.offset < size && read < cap) {
        // skipMax bounds the read past an oversized line, so one look stays near `cap`.
        const res = readLinesForward(file, st.offset, { budget: step, skipMax: step, chunk: Math.min(step, 64 * 1024) });
        read += Math.max(1, res.bytesRead);
        for (const l of res.lines) {
          if (!mayHold(provider, l.text)) continue;
          let rec: unknown;
          try { rec = JSON.parse(l.text); } catch { continue; }
          for (const h of usageFromRecord(provider, rec)) this.add(st, h);
        }
        if (res.end <= st.offset) break; // a line still being written
        st.offset = res.end;
      }
      st.head = head;
    } catch {
      return null;
    }
    return { tallies: [...st.tallies.values()], complete: st.offset >= size, fromStart: st.fromStart };
  }

  private add(st: ScanState, h: UsageHit): void {
    const key = tallyKey(h.kind, h.name);
    let t = st.tallies.get(key);
    if (!t) { t = { kind: h.kind, name: h.name, by: { call: 0, item: 0, end: 0 }, lastUsed: null, tools: [] }; st.tallies.set(key, t); }
    t.by[h.via] += 1;
    if (h.at !== null && (t.lastUsed === null || h.at > t.lastUsed)) t.lastUsed = h.at;
    if (h.tool && t.tools.length < TOOLS_KEPT && !t.tools.includes(h.tool)) t.tools.push(h.tool);
  }

  forget(agentId: string): void { this.states.delete(agentId); }
}

/* ---- server rows from config files ---------------------------------------- */

export interface RawServerRow {
  name: string;
  source: CapMcpSource;
  transport: CapTransport;
  command?: string;
  host?: string;
  enabled: boolean;
}

/** Only the host of a URL: no user info, path or query. */
function hostOf(url: unknown): string | undefined {
  if (typeof url !== 'string' || !url) return undefined;
  try { const h = new URL(url).host; return h ? h.slice(0, 120) : undefined; } catch { return undefined; }
}

/** The program a server starts, never its arguments. A command written as one
 *  string with its arguments (`npx -y pkg --key x`) keeps only the first word. */
function programOf(command: unknown, redact?: (s: string) => string): string | undefined {
  if (typeof command !== 'string') return undefined;
  const t = command.trim();
  if (!t) return undefined;
  const first = /^"([^"]+)"/.exec(t)?.[1] ?? winProgram(t) ?? t.split(/\s+/)[0];
  const capped = first.slice(0, 200);
  return redact ? redact(capped) : capped;
}

/** An unquoted Windows path with a space in it (`C:\Program Files\x.exe --k v`):
 *  up to the first program extension that ends a word, nothing after it. */
function winProgram(t: string): string | undefined {
  return /^[A-Za-z]:[\\/][^"\r\n]*?\.(?:exe|cmd|bat|ps1)(?=\s|$)/i.exec(t)?.[0];
}

/** One row from one server's config object, read field by field. */
export function serverRow(name: string, raw: unknown, source: CapMcpSource, redact?: (s: string) => string): RawServerRow | null {
  if (!NAME_RE.test(name) || name === '__proto__') return null;
  const o = isRec(raw) ? raw : {};
  const type = str(o.type).toLowerCase();
  const url = o.url ?? o.serverUrl;
  let transport: CapTransport = 'unknown';
  if (type === 'sse') transport = 'sse';
  else if (type === 'http' || type === 'streamable-http' || (typeof url === 'string' && !o.command)) transport = 'http';
  else if (type === 'stdio' || typeof o.command === 'string') transport = 'stdio';
  const row: RawServerRow = { name, source, transport, enabled: o.disabled !== true && o.enabled !== false };
  if (transport === 'stdio') { const c = programOf(o.command, redact); if (c) row.command = c; }
  else if (transport === 'http' || transport === 'sse') { const h = hostOf(url); if (h) row.host = h; }
  return row;
}

function rowsOf(map: unknown, source: CapMcpSource, redact?: (s: string) => string): RawServerRow[] {
  if (!isRec(map)) return [];
  const out: RawServerRow[] = [];
  for (const [name, raw] of Object.entries(map)) {
    if (out.length >= SERVERS_PER_SOURCE) break;
    const r = serverRow(name, raw, source, redact);
    if (r) out.push(r);
  }
  return out;
}

/** A folder as ~/.claude.json keys it: both slash forms occur, and Windows
 *  paths compare without case. */
export function normFolder(p: string): string {
  let s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:/.test(s) || process.platform === 'win32') s = s.toLowerCase();
  return s;
}

/** The user and local scope servers in a parsed ~/.claude.json, and the
 *  approvals it holds for the folder's .mcp.json. */
export function claudeJsonServers(json: unknown, cwd: string, redact?: (s: string) => string): {
  rows: RawServerRow[];
  approved: Set<string>;
  denied: Set<string>;
  allProject: boolean;
} {
  const j = isRec(json) ? json : {};
  const rows = rowsOf(j.mcpServers, 'user', redact);
  const approved = new Set<string>();
  const denied = new Set<string>();
  let allProject = false;
  const projects = isRec(j.projects) ? j.projects : {};
  const want = cwd ? normFolder(cwd) : '';
  for (const [key, proj] of Object.entries(projects)) {
    if (!want || normFolder(key) !== want || !isRec(proj)) continue;
    rows.push(...rowsOf(proj.mcpServers, 'local', redact));
    const names = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    for (const n of names(proj.enabledMcpjsonServers)) approved.add(n);
    for (const n of names(proj.disabledMcpjsonServers)) denied.add(n);
    if (proj.enableAllProjectMcpServers === true) allProject = true;
  }
  return { rows, approved, denied, allProject };
}

/** The [mcp_servers] of a Codex config.toml: each `[mcp_servers.<name>]`
 *  table, or an inline `<name> = { … }` under `[mcp_servers]`. Only `command`,
 *  `url` and `enabled` are read; `env`, `env_vars`, `http_headers`,
 *  `bearer_token*` and the rest never are. Not a TOML parser: a line form it
 *  does not know is skipped. */
export function parseCodexMcpToml(text: string, source: CapMcpSource, redact?: (s: string) => string): RawServerRow[] {
  const out = new Map<string, { command?: string; url?: string; enabled: boolean }>();
  let current: string | null = null;
  let inRoot = false;
  const unq = (s: string): string => s.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  const strVal = (body: string, key: string): string | undefined => {
    const m = new RegExp(`(?:^|[\\s,{])${key}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)')`).exec(body);
    if (!m) return undefined;
    return m[1] !== undefined ? m[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"') : m[2];
  };
  const enabledOf = (body: string): boolean | undefined => {
    const m = /(?:^|[\s,{])enabled\s*=\s*(true|false)/.exec(body);
    return m ? m[1] === 'true' : undefined;
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      inRoot = /^\[\s*mcp_servers\s*\]/.test(line);
      const m = /^\[\s*mcp_servers\.("[^"]+"|'[^']+'|[A-Za-z0-9_-]+)\s*\]\s*(#.*)?$/.exec(line);
      current = m ? unq(m[1]) : null;
      if (current && !out.has(current) && out.size < SERVERS_PER_SOURCE) out.set(current, { enabled: true });
      continue;
    }
    if (current && out.has(current)) {
      const row = out.get(current)!;
      if (/^command\s*=/.test(line)) row.command = strVal(line, 'command') ?? row.command;
      else if (/^url\s*=/.test(line)) row.url = strVal(line, 'url') ?? row.url;
      else if (/^enabled\s*=/.test(line)) row.enabled = enabledOf(line) ?? row.enabled;
      continue;
    }
    if (inRoot) {
      const m = /^("[^"]+"|'[^']+'|[A-Za-z0-9_-]+)\s*=\s*\{(.*)\}\s*(#.*)?$/.exec(line);
      if (m && out.size < SERVERS_PER_SOURCE) {
        // Nested tables (`env = { command = "x" }`) are taken out first, so a
        // key inside one is never read as the server's own.
        let inner = m[2];
        for (let i = 0; i < 8 && /\{[^{}]*\}/.test(inner); i++) inner = inner.replace(/\{[^{}]*\}/g, '""');
        const body = `{${inner}`;
        out.set(unq(m[1]), { command: strVal(body, 'command'), url: strVal(body, 'url'), enabled: enabledOf(body) ?? true });
      }
    }
  }
  const rows: RawServerRow[] = [];
  for (const [name, v] of out) {
    const r = serverRow(name, { command: v.command, url: v.url, enabled: v.enabled }, source, redact);
    if (r) rows.push(r);
  }
  return rows;
}

/* ---- the service ----------------------------------------------------------- */

export interface CapabilityConfig {
  mcpDefaults?: McpConsentMap;
  agentMcp?: AgentMcpMap;
  agentCustomMcp?: AgentCustomMcpMap;
  agentSkillsOff?: unknown;
  /** Browser for everyone (shared/agentMcp.ts BROWSER_MCP_ID). */
  agentsGetBrowser?: boolean;
}

export interface CapabilityDeps {
  agent(agentId: string): { provider?: string; cwd?: string } | null;
  /** The agent's hive folder (its settings.json), or null with no hive. */
  agentDir(agentId: string): string | null;
  config(): CapabilityConfig;
  /** historyService.resolve. */
  transcript(agentId: string): { provider: HistoryProvider; file: string } | { reason: 'no-agent' | 'unsupported-provider' | 'no-transcript' };
  codexHomeFor(agentId: string): string | null;
  bundledSkillsDir(): string | null;
  /** Defaults to os.homedir(). */
  home?(): string;
  redact?(text: string): string;
}

/** The SKILL.md folders directly under `dir` (no provider yet). */
function scanSkillFolders(dir: string, scope: LocalSkill['scope']): Omit<LocalSkill, 'provider'>[] {
  const out: Omit<LocalSkill, 'provider'>[] = [];
  try {
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith('.') || out.length >= 200) continue;
      const md = path.join(dir, entry, 'SKILL.md');
      try {
        if (!existsSync(md)) continue;
        const fm = parseSkillFrontmatter(readFileSync(md, 'utf8'));
        out.push({ id: `${scope}:${entry}`, name: fm.name || entry, description: fm.description || '', scope, path: path.join(dir, entry) });
      } catch { /* one unreadable skill must not hide the rest */ }
    }
  } catch { /* unreadable folder: nothing */ }
  return out;
}

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

export class CapabilityService {
  readonly scanner: UsageScanner;
  private jsonCache = new Map<string, { stamp: string; value: unknown }>();

  constructor(private readonly deps: CapabilityDeps, scanner?: UsageScanner) {
    this.scanner = scanner ?? new UsageScanner();
  }

  /** A JSON file read again only when its size or time changed (~/.claude.json is hundreds of KB). */
  private cachedJson(file: string): unknown {
    let stamp: string;
    try { const s = statSync(file); stamp = `${s.size}:${s.mtimeMs}`; } catch { this.jsonCache.delete(file); return null; }
    const hit = this.jsonCache.get(file);
    if (hit && hit.stamp === stamp) return hit.value;
    const value = readJson(file);
    this.jsonCache.set(file, { stamp, value });
    return value;
  }

  private text(file: string): string {
    try { return existsSync(file) ? readFileSync(file, 'utf8') : ''; } catch { return ''; }
  }

  get(agentId: unknown): AgentCapabilities {
    if (typeof agentId !== 'string' || !AGENT_ID.test(agentId)) return { ok: false, reason: 'no-agent' };
    const a = this.deps.agent(agentId);
    if (!a) return { ok: false, reason: 'no-agent' };
    const provider = a.provider || 'claude';
    const cwd = a.cwd && path.isAbsolute(a.cwd) ? a.cwd : '';
    const redact = this.deps.redact;
    const cfg = this.deps.config() ?? {};
    const home = this.deps.home?.() ?? os.homedir();
    const isClaude = provider === 'claude';

    // ── MCP ──
    const mcp: CapMcpServer[] = [];
    const blank = { uses: 0, lastUsed: null as number | null };
    if (isClaude) {
      const dir = this.deps.agentDir(agentId);
      const settings = dir ? readJson(path.join(dir, 'settings.json')) : null;
      const live = new Set(isRec(settings) && isRec(settings.mcpServers) ? Object.keys(settings.mcpServers) : []);
      for (const e of MCP_CATALOG) {
        mcp.push({
          name: `munder-${e.id}`, source: 'app', transport: 'stdio', command: e.spec.command,
          catalogId: e.id, label: e.label, tier: e.tier,
          enabled: mcpEnabledFor(e, cfg.mcpDefaults, cfg.agentMcp, agentId, { agentsGetBrowser: cfg.agentsGetBrowser === true }),
          ownRow: hasOwnMcpRow(cfg.agentMcp, agentId, e.id),
          active: live.has(`munder-${e.id}`), ...blank
        });
      }
      for (const s of customMcpOf(cfg.agentCustomMcp, agentId)) {
        const key = customMcpKey(s.name);
        const program = programOf(s.command, redact);
        mcp.push({ name: key, source: 'app-custom', transport: 'stdio', ...(program ? { command: program } : {}), label: s.name, enabled: s.enabled === true, active: live.has(key), ...blank });
      }
      const cfgDir = process.env.CLAUDE_CONFIG_DIR;
      const claudeJson = this.cachedJson(cfgDir ? path.join(cfgDir, '.claude.json') : path.join(home, '.claude.json'));
      const cj = claudeJsonServers(claudeJson, cwd, redact);
      for (const r of cj.rows) mcp.push({ ...r, ...blank });
      if (cwd) {
        const projectJson = readJson(path.join(cwd, '.mcp.json'));
        for (const r of rowsOf(isRec(projectJson) ? projectJson.mcpServers : null, 'project', redact)) {
          const approval = cj.denied.has(r.name) ? 'denied' : (cj.allProject || cj.approved.has(r.name)) ? 'approved' : 'unset';
          mcp.push({ ...r, enabled: r.enabled && approval === 'approved', approval, ...blank });
        }
      }
    } else if (provider === 'codex') {
      const codexHome = this.deps.codexHomeFor(agentId);
      const own = codexHome ? path.join(codexHome, 'config.toml') : '';
      const userToml = own && existsSync(own) ? own : path.join(home, '.codex', 'config.toml');
      for (const r of parseCodexMcpToml(this.text(userToml), 'codex-user', redact)) mcp.push({ ...r, ...blank });
      if (cwd) for (const r of parseCodexMcpToml(this.text(path.join(cwd, '.codex', 'config.toml')), 'codex-project', redact)) mcp.push({ ...r, ...blank });
    }

    // ── skills ──
    const engine = provider === 'codex' || provider === 'opencode' ? provider : isClaude ? 'claude' : null;
    let local: LocalSkill[] = [];
    if (engine) {
      try { local = listLocalSkills({ cwds: cwd ? [cwd] : [], bundledDir: isClaude ? this.deps.bundledSkillsDir() : null }); } catch { local = []; }
    }
    // Codex reads SKILL.md folders from ~/.agents/skills, its home's skills and
    // the repository's .agents/skills (listLocalSkills reports its plugins only).
    if (provider === 'codex') {
      const codexHome = this.deps.codexHomeFor(agentId) ?? path.join(home, '.codex');
      const seen = new Set(local.map((s) => `${s.provider}:${s.name.toLowerCase()}`));
      const dirs: Array<[string, LocalSkill['scope']]> = [
        ...(cwd ? [[path.join(cwd, '.agents', 'skills'), 'project'] as [string, LocalSkill['scope']]] : []),
        [path.join(home, '.agents', 'skills'), 'user'],
        [path.join(codexHome, 'skills'), 'user']
      ];
      for (const [dir, scope] of dirs) {
        for (const sk of scanSkillFolders(dir, scope)) {
          const key = `codex:${sk.name.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          local.push({ ...sk, provider: 'codex' });
        }
      }
    }
    const offFolders = new Set(skillsOffFor(cfg.agentSkillsOff, agentId));
    const clean = (v: string): string => (redact ? redact(v) : v);
    const skills: CapSkill[] = local
      .filter((s) => s.provider === engine)
      .map((s) => {
        const folder = path.basename(s.path);
        return { name: s.name, folder, scope: s.scope, description: clean(s.description.slice(0, 300)), off: offFolders.has(folder), uses: 0, lastUsed: null };
      })
      .sort((x, y) => x.name.localeCompare(y.name));

    // ── usage ──
    let usage: CapUsageState;
    const used: CapUsage[] = [];
    const t = this.deps.transcript(agentId);
    if ('reason' in t) usage = { scanned: false, reason: t.reason };
    else {
      const res = this.scanner.scan(agentId, t.provider, t.file);
      if (!res) usage = { scanned: false, reason: 'unreadable' };
      else {
        usage = { scanned: true, provider: t.provider, complete: res.complete, fromStart: res.fromStart };
        const byMcp = new Map<string, CapMcpServer[]>();
        for (const m of mcp) {
          const k = mcpNameKey(m.name);
          byMcp.set(k, [...(byMcp.get(k) ?? []), m]);
        }
        for (const tally of res.tallies) {
          const uses = usesOf(tally);
          if (!uses) continue;
          if (tally.kind === 'mcp') {
            for (const m of byMcp.get(mcpNameKey(tally.name)) ?? []) { m.uses = uses; m.lastUsed = tally.lastUsed; }
          } else {
            const want = tally.name.toLowerCase();
            const bare = want.includes(':') ? want.slice(want.lastIndexOf(':') + 1) : want;
            for (const s of skills) {
              const n = s.name.toLowerCase();
              const f = s.folder.toLowerCase();
              if (n === want || f === want || (bare !== want && (n === bare || f === bare))) { s.uses = uses; s.lastUsed = tally.lastUsed; }
            }
          }
          used.push({ kind: tally.kind, name: clean(tally.name), uses, lastUsed: tally.lastUsed, ...(tally.tools.length ? { tools: tally.tools.map(clean) } : {}) });
        }
        used.sort((x, y) => (y.lastUsed ?? 0) - (x.lastUsed ?? 0) || y.uses - x.uses || x.name.localeCompare(y.name));
        used.splice(USED_MAX);
      }
    }

    return {
      ok: true,
      provider,
      folder: cwd ? path.basename(cwd) : '',
      mcpToggle: isClaude,
      skillsToggle: skillsOffSupported(provider as AgentProvider),
      mcp,
      skills,
      used,
      usage
    };
  }

  forget(agentId: string): void { this.scanner.forget(agentId); }
}
