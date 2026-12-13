/**
 * ACCOUNT COLOURS: agents that spend from the same provider account (one shared quota) wear one
 * colour, so the sidebar, the Employees table, the floor and the limits panel show at a glance
 * who draws on whose plan (owner ask, 9 Dec 2026).
 *
 * The account an agent spends from is THE limits resolver (shared/limitsText.ts limitAccountKey):
 * the config `limitAccounts` entry that lists the agent, else its engine's main sign in. The
 * colour is derived at render time, never written to roster.json (the agent's own `accent` stays):
 *  - an account's own `color` in config (`#RRGGBB`, `#RGB`, or a palette name such as "sky");
 *  - else the next free colour of ACCOUNT_PALETTE, in the order the accounts are configured,
 *    skipping colours another account names for itself;
 *  - an engine's main sign in with no config entry comes after the configured accounts, in
 *    LIMIT_ENGINES order, so the default accounts read clearly too.
 * An agent alone on its account still gets the account's colour.
 *
 * Pure: no fs, no electron, no DOM.
 */
import { limitAccountKey } from './limitsText';
import { LIMIT_ENGINES, type LimitEngine } from './usageLimits';
import { inferAgentProvider } from './agentProvider';

/** One colour of the palette: its name (what config may say), the design token (tokens.css,
 *  which also has the dark theme's shade) and the light theme's hex (the floor's Pixi colour). */
export interface AccountPaletteColor { name: string; token: string; hex: string }

/** From src/renderer/src/design/tokens.css. The first six are the accent family, ordered so
 *  neighbours (an engine's main account and its second one) never look alike; then four deeper
 *  tones for offices with more accounts. */
export const ACCOUNT_PALETTE: readonly AccountPaletteColor[] = [
  { name: 'sky', token: '--cth-sky', hex: '#4F9FAF' },
  { name: 'coral', token: '--cth-coral', hex: '#D96A62' },
  { name: 'mint', token: '--cth-mint', hex: '#5CA97A' },
  { name: 'lilac', token: '--cth-lilac', hex: '#9482D3' },
  { name: 'lemon', token: '--cth-lemon', hex: '#DCAB3C' },
  { name: 'peach', token: '--cth-peach', hex: '#D99168' },
  { name: 'blue', token: '--cth-status-waiting', hex: '#6D87D6' },
  { name: 'paprika', token: '--cth-paprika-700', hex: '#A4502F' },
  { name: 'forest', token: '--cth-mint-700', hex: '#2F7A4E' },
  { name: 'teal', token: '--cth-sky-700', hex: '#2F6E7C' }
];

/** An account as config gives it (shared/usageLimits.ts limitAccountsOf keeps `color`). */
export interface ColorAccount {
  id: string;
  engine: string;
  label?: string;
  agents?: string[];
  default?: boolean;
  color?: string;
}

/** One account's colour. `key` is the limits row key (`claude`, `claude#claude2`). */
export interface AccountSwatch {
  key: string;
  engine: string;
  /** The account's name in words: its config label, else its id, else the engine's name. */
  label: string;
  /** `#RRGGBB`, upper case. */
  hex: string;
  /** The design token when the colour is the palette's, so the DOM follows the dark theme. */
  token: string | null;
  /** Named in config `limitAccounts` (false: an engine's main sign in nobody configured). */
  configured: boolean;
}

const ENGINE_WORD: Readonly<Record<string, string>> = {
  claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', grok: 'Grok Build', opencode: 'OpenCode'
};

/** A config `color`: a palette name or a hex colour. Null for anything else (never guessed). */
export function parseAccountColor(raw: unknown): { hex: string; token: string | null } | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  const named = ACCOUNT_PALETTE.find((p) => p.name === s || p.token === s || p.token === `--cth-${s}`);
  if (named) return { hex: named.hex, token: named.token };
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const hex = `#${h.toUpperCase()}`;
  const same = ACCOUNT_PALETTE.find((p) => p.hex === hex);
  return { hex, token: same ? same.token : null };
}

const keyOf = (a: ColorAccount): string => (a.default ? a.engine : `${a.engine}#${a.id}`);

/** Every account's colour: the configured accounts in config order, then each engine's main sign
 *  in that no `default: true` entry names. One entry per limits row key. */
export function accountSwatches(accounts: readonly ColorAccount[]): AccountSwatch[] {
  const rows: Array<{ key: string; engine: string; label: string; color: ReturnType<typeof parseAccountColor>; configured: boolean }> = [];
  const seen = new Set<string>();
  for (const a of accounts) {
    const key = keyOf(a);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ key, engine: a.engine, label: a.label || a.id || ENGINE_WORD[a.engine] || a.engine, color: parseAccountColor(a.color), configured: true });
  }
  for (const e of LIMIT_ENGINES) {
    if (seen.has(e)) continue;
    seen.add(e);
    rows.push({ key: e, engine: e, label: ENGINE_WORD[e] ?? e, color: null, configured: false });
  }
  const claimed = new Set(rows.flatMap((r) => (r.color ? [r.color.hex] : [])));
  const free = ACCOUNT_PALETTE.filter((p) => !claimed.has(p.hex));
  const pool = free.length ? free : ACCOUNT_PALETTE;
  let next = 0;
  return rows.map((r) => {
    const c = r.color ?? (() => { const p = pool[next++ % pool.length]; return { hex: p.hex, token: p.token }; })();
    return { key: r.key, engine: r.engine, label: r.label, hex: c.hex, token: c.token, configured: r.configured };
  });
}

/** The limits engine an agent spends from, or null for an engine that keeps no limits here.
 *  Agy and Gemini are Antigravity; a `claude-account.cjs` launcher is Claude. */
export function accountEngineOf(provider: string | undefined, command?: string): LimitEngine | null {
  let p: string = provider === 'agy' || provider === 'gemini' ? 'antigravity' : inferAgentProvider(command, provider);
  if (p === 'custom' && /claude-account\.c?js\b/i.test(command ?? '')) p = 'claude';
  if (p === 'agy' || p === 'gemini') p = 'antigravity';
  return (LIMIT_ENGINES as readonly string[]).includes(p) ? (p as LimitEngine) : null;
}

/** The account (and its colour) an agent spends from; null for an engine with no limits here. */
export function agentAccountSwatch(
  agent: { id: string; provider?: string; command?: string },
  accounts: readonly ColorAccount[],
  swatches: readonly AccountSwatch[] = accountSwatches(accounts)
): AccountSwatch | null {
  const engine = accountEngineOf(agent.provider, agent.command);
  if (!engine) return null;
  const key = limitAccountKey(agent.id, engine, accounts);
  return swatches.find((s) => s.key === key) ?? null;
}

/** A swatch as CSS: its token (with the hex as fallback) so the dark theme gets its own shade. */
export function accountCss(s: Pick<AccountSwatch, 'hex' | 'token'>): string {
  return s.token ? `var(${s.token}, ${s.hex})` : s.hex;
}

/** A swatch as a Pixi colour number. */
export function accountHexNumber(s: Pick<AccountSwatch, 'hex'>): number {
  return parseInt(s.hex.slice(1), 16);
}
