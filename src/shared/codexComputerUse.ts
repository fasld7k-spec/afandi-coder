/**
 * Codex computer use for ONE hive agent (owner's switch, config.agentComputerUse,
 * off by default).
 *
 * The Codex desktop app writes its computer-use wiring into the person's own
 * `~/.codex/config.toml`: the bundled marketplaces, the computer-use / browser /
 * chrome / app-tools plugins, and the `node_repl` MCP server that drives the
 * desktop. A hive Codex agent runs with its own CODEX_HOME, whose config.toml is a
 * copy with every plugin turned off (codexAgentConfig.ts), so it has none of it.
 *
 * For an agent that has the switch on, those sections are taken from the person's
 * file AS IT IS NOW (the app's version folder and the pipe name change with each
 * app update, so nothing here is hard coded) and put into the agent's own file
 * inside one marked block. The same headers are removed from the rest of the
 * agent's file first, so no table is defined twice. The person's file is only
 * read. `notify` (the app's turn-ended hook) and auth are never part of the block.
 *
 * Line based, like codexAgentConfig.ts: a TOML round trip would reformat the file.
 */

export const COMPUTER_USE_BEGIN = '# --- munder-hive: computer use (auto-generated from your Codex app config; do not edit) ---';
export const COMPUTER_USE_END = '# --- munder-hive: end computer use ---';

/** The plugins (by name before '@') the block turns on. The app's other plugins
 *  (documents, pdf, ...) stay off, as for every hive agent. */
export const COMPUTER_USE_PLUGINS: readonly string[] = ['computer-use', 'unified-computer-use', 'browser', 'chrome', 'codex-app-tools'];

/** A table or array-of-tables header line. */
const HEADER = /^\s*\[\[?\s*(.*?)\s*\]\]?\s*(#.*)?$/;

/** A dotted TOML key as its parts: `plugins."a@b"` -> ['plugins', 'a@b']. */
export function tomlKeyParts(key: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let i = 0;
  while (i < key.length) {
    const c = key[i];
    if (c === '"') {
      i++;
      while (i < key.length && key[i] !== '"') {
        if (key[i] === '\\' && i + 1 < key.length) { cur += key[i + 1]; i += 2; continue; }
        cur += key[i++];
      }
      i++;
    } else if (c === "'") {
      i++;
      while (i < key.length && key[i] !== "'") cur += key[i++];
      i++;
    } else if (c === '.') {
      parts.push(cur.trim());
      cur = '';
      i++;
    } else {
      cur += c;
      i++;
    }
  }
  parts.push(cur.trim());
  return parts;
}

/** Is this table one the block carries? */
export function isComputerUseTable(parts: string[]): boolean {
  if (parts[0] === 'marketplaces' && parts.length === 2) return true;
  if (parts[0] === 'plugins' && parts.length === 2) return COMPUTER_USE_PLUGINS.includes(parts[1].split('@')[0]);
  return parts[0] === 'mcp_servers' && parts[1] === 'node_repl';
}

interface Section { parts: string[]; lines: string[] }

/** The file as its top (before any table) and its tables, each with its lines. */
function sections(text: string): { top: string[]; tables: Section[] } {
  const top: string[] = [];
  const tables: Section[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = HEADER.exec(line);
    if (m && /^\s*\[/.test(line)) { tables.push({ parts: tomlKeyParts(m[1]), lines: [line] }); continue; }
    if (tables.length) tables[tables.length - 1].lines.push(line);
    else top.push(line);
  }
  return { top, tables };
}

/** The file with our block (if any) taken out. */
export function withoutComputerUse(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inBlock = false;
  for (const line of lines) {
    if (line === COMPUTER_USE_BEGIN) { inBlock = true; continue; }
    if (inBlock) { if (line === COMPUTER_USE_END) inBlock = false; continue; }
    out.push(line);
  }
  while (out.length > 1 && out[out.length - 1] === '' && out[out.length - 2] === '') out.pop();
  return out.join('\n');
}

export type ComputerUseResult =
  | { ok: true; text: string; tables: string[] }
  | { ok: false; text: string; why: 'no-node-repl' | 'no-plugin' };

/**
 * The agent's config with computer use from the person's live Codex config.
 * `nodeReplCodexHome`, when given, replaces CODEX_HOME in the node_repl env
 * (left as the person's by default: the plugin cache it reads lives there).
 * Not available (the Codex app's sections are missing): the agent's file comes
 * back without any block, and `why` says what was missing.
 */
export function withComputerUse(agentToml: string, ownerToml: string, opts: { nodeReplCodexHome?: string } = {}): ComputerUseResult {
  const base = withoutComputerUse(agentToml);
  const owner = sections(ownerToml);
  const picked = owner.tables.filter((t) => isComputerUseTable(t.parts));
  const hasRepl = picked.some((t) => t.parts[0] === 'mcp_servers' && t.parts.length === 2
    && t.lines.some((l) => /^\s*command\s*=/.test(l)));
  if (!hasRepl) return { ok: false, text: base, why: 'no-node-repl' };
  const hasPlugin = picked.some((t) => t.parts[0] === 'plugins' && /^(unified-)?computer-use$/.test(t.parts[1].split('@')[0]));
  if (!hasPlugin) return { ok: false, text: base, why: 'no-plugin' };

  const key = (p: string[]): string => JSON.stringify(p);
  const wanted = new Set(picked.map((t) => key(t.parts)));
  const mine = sections(base);
  const kept = [mine.top, ...mine.tables.filter((t) => !wanted.has(key(t.parts))).map((t) => t.lines)].flat();
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();

  const block: string[] = [COMPUTER_USE_BEGIN];
  for (const t of picked) {
    const lines = [...t.lines];
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    const isEnv = t.parts[0] === 'mcp_servers' && t.parts[2] === 'env' && t.parts.length === 3;
    for (const l of lines) {
      if (isEnv && opts.nodeReplCodexHome && /^\s*["']?CODEX_HOME["']?\s*=/.test(l)) {
        block.push(`CODEX_HOME = ${JSON.stringify(opts.nodeReplCodexHome)}`);
      } else block.push(l);
    }
    block.push('');
  }
  if (block[block.length - 1] === '') block.pop();
  block.push(COMPUTER_USE_END);
  return { ok: true, text: [...kept, '', ...block, ''].join('\n'), tables: picked.map((t) => t.parts.join('.')) };
}

/** The one line an agent with computer use gets in its first prompt. */
export const COMPUTER_USE_PROMPT_LINE = 'You have computer use (the Codex desktop app\'s computer-use and browser plugins, through node_repl): you can see the screen, move the mouse and type. Use it only for tasks that need the desktop or a GUI; do everything else with your normal tools.';

/** The agent ids in a stored list (config.agentComputerUse / agentChrome): strings only, no repeats. */
export function agentIdList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0)));
}

/** The list with one agent turned on or off. Pure; the caller writes it. */
export function withAgentInList(v: unknown, agentId: string, on: boolean): string[] {
  const list = agentIdList(v).filter((id) => id !== agentId);
  return on ? [...list, agentId] : list;
}
