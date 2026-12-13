/**
 * The workspace's Skills & MCP tab (design/plan-2026-12-09.md Phase 6): what
 * this agent has in its project, and what its own transcript shows it used.
 *
 * Read from `hive:agentCapabilities` (main/agentCapabilities.ts), which returns
 * names, sources and the program a server starts, never an argument, env
 * value, header or token. The switches are the existing per-agent settings
 * (config:setAgentMcp, config:setAgentSkillOff); both take effect the next
 * time the agent starts, which the tab says.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Ago } from './agentRow/Ago';
import { isSkillName } from '@shared/agentSkills';
import { CAP_MCP_SOURCES, type AgentCapabilities, type CapMcpServer, type CapMcpSource, type CapSkill, type CapUsage } from '@shared/agentCapabilities';

/** The counts follow the transcript while the tab is open; each look reads only what was appended. */
const REFRESH_MS = 20_000;

const sectionTitle: React.CSSProperties = {
  fontFamily: 'var(--cth-font-display)', fontSize: 9, lineHeight: '14px', letterSpacing: 0.4,
  color: 'var(--cth-ink-700)', textTransform: 'uppercase', margin: '4px 0 6px'
};
const groupTitle: React.CSSProperties = { fontSize: 11, color: 'var(--cth-ink-500)', margin: '8px 0 4px' };
const rowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', minWidth: 0,
  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
};
const muted: React.CSSProperties = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' };
const mono: React.CSSProperties = { fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

function Badge({ text, tone = 'quiet', title }: { text: string; tone?: 'quiet' | 'good' | 'warn'; title?: string }) {
  const bg = tone === 'good' ? 'var(--cth-mint-light)' : tone === 'warn' ? 'var(--cth-lemon-light)' : 'var(--cth-cream-200)';
  const edge = tone === 'good' ? 'var(--cth-mint)' : tone === 'warn' ? 'var(--cth-lemon)' : 'var(--cth-ink-300)';
  return (
    <span title={title} style={{
      fontSize: 10, fontFamily: 'var(--cth-font-display)', letterSpacing: 0.4, padding: '2px 6px', flexShrink: 0,
      textTransform: 'uppercase', color: 'var(--cth-ink-900)', background: bg, boxShadow: `inset 0 0 0 1px ${edge}`
    }}>{text}</span>
  );
}

function sourceLabel(t: TFunction, s: CapMcpSource): string {
  switch (s) {
    case 'app': return t('toolsTab.source.app', 'Given by this app');
    case 'app-custom': return t('toolsTab.source.appCustom', 'From the agent file');
    case 'user': return t('toolsTab.source.user', 'Your Claude Code, every project');
    case 'local': return t('toolsTab.source.local', 'Your Claude Code, this project only');
    case 'project': return t('toolsTab.source.project', 'This project (.mcp.json)');
    case 'codex-user': return t('toolsTab.source.codexUser', 'Codex config');
    case 'codex-project': return t('toolsTab.source.codexProject', 'This project (.codex/config.toml)');
  }
}

/** `known`: the whole transcript window was read, so a zero means not used.
 *  Otherwise a zero says nothing and nothing is shown. */
function UseCount({ uses, lastUsed, known = true }: { uses: number; lastUsed: number | null; known?: boolean }) {
  const { t } = useTranslation();
  if (!uses) return known ? <span style={{ ...muted, flexShrink: 0 }}>{t('toolsTab.notUsed', 'not used')}</span> : null;
  return (
    <span style={{ ...muted, flexShrink: 0, display: 'inline-flex', gap: 6 }}>
      <span>{t('toolsTab.uses', { n: uses, defaultValue: '×{{n}}' })}</span>
      {lastUsed ? <Ago ts={lastUsed} /> : null}
    </span>
  );
}

function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (next: boolean) => void; disabled?: boolean }) {
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, fontSize: 12, color: 'var(--cth-ink-700)', cursor: disabled ? 'default' : 'pointer' }}>
      <input type="checkbox" checked={on} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** The owner's per-agent desktop switches: Codex computer use, Claude in Chrome
 *  (config.agentComputerUse / agentChrome, shared/codexComputerUse.ts). Off by
 *  default; each applies at the agent's next start. */
function DesktopSection({ agentId, agentName, provider, busy, run }: {
  agentId: string; agentName: string; provider: string; busy: boolean;
  run: (key: string, act: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [cfg, setCfg] = useState<{ cu: boolean; chrome: boolean } | null>(null);
  const [cuStatus, setCuStatus] = useState<{ available: boolean; why?: string } | null>(null);
  const isCodex = provider === 'codex';
  const isClaude = provider === 'claude';
  const read = useCallback(async () => {
    try {
      const c = await window.cth.getConfig();
      setCfg({ cu: (c.agentComputerUse ?? []).includes(agentId), chrome: (c.agentChrome ?? []).includes(agentId) });
    } catch { setCfg(null); }
  }, [agentId]);
  useEffect(() => { void read(); }, [read]);
  useEffect(() => {
    if (!isCodex) return;
    window.cth.codexComputerUseStatus().then(setCuStatus, () => setCuStatus(null));
  }, [isCodex]);
  if ((!isCodex && !isClaude) || !cfg) return null;
  const set = (kind: 'computerUse' | 'chrome', on: boolean) =>
    void run(`desktop:${kind}`, async () => { await window.cth.setAgentDesktop(agentId, kind, on); await read(); });
  const warn: React.CSSProperties = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-coral)' };
  return (
    <section data-agent-desktop>
      <div style={sectionTitle}>{t('toolsTab.desktop.title', 'Desktop')}</div>
      {isCodex && (
        <div style={rowStyle} data-desktop="computerUse">
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1, gap: 2 }}>
            <span style={{ fontSize: 12, color: 'var(--cth-ink-900)' }}>{t('toolsTab.desktop.computerUse', 'Computer use')}</span>
            <span style={warn}>{t('toolsTab.desktop.computerUseWarn', { name: agentName, defaultValue: '{{name}} can move the mouse, type and see your screen. The Codex desktop app must be open.' })}</span>
            {cuStatus && !cuStatus.available && (
              <span style={muted} data-computer-use-unavailable>{t('toolsTab.desktop.computerUseMissing', 'The Codex desktop app\'s computer use was not found on this computer. Install the Codex app and turn computer use on there first.')}</span>
            )}
          </div>
          {cfg.cu && <Badge text={t('common.on')} tone="warn" />}
          <Switch on={cfg.cu} disabled={busy} label={t('toolsTab.desktop.computerUse', 'Computer use')} onChange={(v) => set('computerUse', v)} />
        </div>
      )}
      {isClaude && (
        <div style={rowStyle} data-desktop="chrome">
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1, gap: 2 }}>
            <span style={{ fontSize: 12, color: 'var(--cth-ink-900)' }}>{t('toolsTab.desktop.chrome', 'Chrome control')}</span>
            <span style={warn}>{t('toolsTab.desktop.chromeWarn', { name: agentName, defaultValue: '{{name}} can open, read and click in your Chrome, signed in as you. Needs the Claude in Chrome extension.' })}</span>
          </div>
          {cfg.chrome && <Badge text={t('common.on')} tone="warn" />}
          <Switch on={cfg.chrome} disabled={busy} label={t('toolsTab.desktop.chrome', 'Chrome control')} onChange={(v) => set('chrome', v)} />
        </div>
      )}
    </section>
  );
}

export function AgentToolsTab({ agentId, agentName }: { agentId: string; agentName: string }) {
  const { t } = useTranslation();
  const [data, setData] = useState<AgentCapabilities | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try { setData(await window.cth.agentCapabilities(agentId)); } catch { setData({ ok: false, reason: 'no-agent' }); }
  }, [agentId]);

  useEffect(() => {
    setData(null);
    void load();
    const timer = setInterval(() => { void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  useEffect(() => () => { if (noteTimer.current) clearTimeout(noteTimer.current); }, []);

  const say = (text: string) => {
    setNote(text);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(''), 4000);
  };

  const run = async (key: string, act: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await act();
      say(t('toolsTab.nextStart', { name: agentName, defaultValue: 'Saved. It applies the next time {{name}} starts.' }));
      await load();
    } catch {
      say(t('toolsTab.couldNotSave', 'Could not save that change.'));
    } finally { setBusy(null); }
  };

  const setMcp = (s: CapMcpServer, enabled: boolean | null) => {
    if (!s.catalogId) return;
    void run(`mcp:${s.catalogId}`, () => window.cth.setAgentMcp(agentId, s.catalogId!, enabled));
  };
  const setSkill = (s: CapSkill, on: boolean) => {
    void run(`skill:${s.folder}`, () => window.cth.setAgentSkillOff(agentId, s.folder, !on));
  };

  const groups = useMemo(() => {
    if (!data || !data.ok) return [];
    return CAP_MCP_SOURCES
      .map((source) => ({ source, rows: data.mcp.filter((m) => m.source === source) }))
      .filter((g) => g.rows.length > 0);
  }, [data]);

  if (!data) return <div style={{ padding: 16, ...muted }}>{t('toolsTab.loading', 'Reading…')}</div>;
  if (!data.ok) return <div style={{ padding: 16, ...muted }}>{t('toolsTab.unavailable', 'Nothing to show for this agent.')}</div>;

  const countsKnown = data.usage.scanned && data.usage.complete;
  const usedSkills = data.used.filter((u) => u.kind === 'skill');
  const usedMcp = data.used.filter((u) => u.kind === 'mcp');

  const usageNote = (() => {
    const u = data.usage;
    if (!u.scanned) {
      return u.reason === 'unsupported-provider'
        ? t('toolsTab.usage.unsupported', 'This engine keeps no transcript the app can read, so use is not counted.')
        : t('toolsTab.usage.none', 'No transcript for this session yet.');
    }
    if (!u.complete) return t('toolsTab.usage.partial', 'Still counting a long transcript; the numbers grow as it is read.');
    if (!u.fromStart) return t('toolsTab.usage.recent', 'Counted from the recent part of a long session.');
    return t('toolsTab.usage.session', 'Counted from the current session.');
  })();

  const usedRow = (u: CapUsage) => (
    <div key={`${u.kind}:${u.name}`} style={rowStyle}>
      <Badge text={u.kind === 'skill' ? t('toolsTab.kind.skill', 'skill') : t('toolsTab.kind.mcp', 'mcp')} />
      <span style={{ fontSize: 12, color: 'var(--cth-ink-900)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{u.name}</span>
      {u.tools && u.tools.length > 0 && <span style={{ ...mono, flex: 1, minWidth: 0 }} title={u.tools.join(', ')}>{u.tools.join(', ')}</span>}
      <span style={{ flex: u.tools && u.tools.length ? 0 : 1 }} />
      <UseCount uses={u.uses} lastUsed={u.lastUsed} />
    </div>
  );

  const mcpRow = (s: CapMcpServer) => {
    const where = s.command ?? s.host ?? '';
    return (
      <div key={`${s.source}:${s.name}`} style={rowStyle} data-mcp={s.name}>
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
          <span style={{ fontSize: 12, color: 'var(--cth-ink-900)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {s.label ? `${s.label} ` : ''}<code style={mono}>{s.name}</code>
          </span>
          {where && <span style={mono} title={where}>{s.transport !== 'stdio' && s.transport !== 'unknown' ? `${s.transport} · ` : ''}{where}</span>}
        </div>
        {s.tier && s.tier !== 'safe-readonly' && <Badge text={s.tier === 'secret' ? t('toolsTab.tier.secret', 'needs a key') : t('toolsTab.tier.write', 'can write')} tone="warn" />}
        {s.active !== undefined && s.active && <Badge text={t('toolsTab.running', 'in this run')} tone="good" title={t('toolsTab.runningHint', 'In the settings the agent was started with')} />}
        {s.active !== undefined && s.active !== s.enabled && <Badge text={t('toolsTab.changesNext', 'changes next start')} tone="warn" />}
        {s.approval === 'unset' && <Badge text={t('toolsTab.approval.unset', 'not approved')} tone="warn" title={t('toolsTab.approval.hint', 'Claude Code asks before it starts a project server')} />}
        {s.approval === 'denied' && <Badge text={t('toolsTab.approval.denied', 'refused')} />}
        {s.catalogId === undefined && s.active === undefined && !s.enabled && s.approval === undefined && <Badge text={t('common.off')} />}
        <UseCount uses={s.uses} lastUsed={s.lastUsed} known={countsKnown} />
        {s.catalogId && data.mcpToggle && (
          <>
            <Switch on={s.enabled} disabled={busy !== null} label={t('toolsTab.toggleMcp', { name: s.label ?? s.name, defaultValue: 'Give {{name}} to this agent' })} onChange={(v) => setMcp(s, v)} />
            {s.ownRow && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setMcp(s, null)}
                title={t('toolsTab.followFloorHint', 'Use the default every agent has')}
                style={{ fontSize: 11, background: 'none', border: 'none', padding: 0, color: 'var(--cth-ink-500)', textDecoration: 'underline', cursor: 'pointer', flexShrink: 0 }}
              >{t('toolsTab.followFloor', 'default')}</button>
            )}
          </>
        )}
      </div>
    );
  };

  const skillRow = (s: CapSkill) => {
    const canToggle = data.skillsToggle && isSkillName(s.folder);
    return (
      <div key={`${s.scope}:${s.folder}`} style={{ ...rowStyle, opacity: s.off ? 0.6 : 1 }} data-skill={s.folder}>
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
          <span style={{ fontSize: 12, color: 'var(--cth-ink-900)' }}>{s.name}</span>
          {s.description && <span style={{ ...muted, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={s.description}>{s.description}</span>}
        </div>
        <Badge text={s.scope === 'project' ? t('toolsTab.scope.project', 'project') : s.scope === 'bundled' ? t('toolsTab.scope.bundled', 'app') : t('toolsTab.scope.user', 'yours')} />
        {s.off && <Badge text={t('toolsTab.skillOff', 'off for this agent')} />}
        <UseCount uses={s.uses} lastUsed={s.lastUsed} known={countsKnown} />
        {canToggle && (
          <Switch on={!s.off} disabled={busy !== null} label={t('toolsTab.toggleSkill', { name: s.name, defaultValue: 'Let this agent use {{name}}' })} onChange={(v) => setSkill(s, v)} />
        )}
      </div>
    );
  };

  // App catalog servers the agent neither gets nor ran are folded away: the
  // list is what this agent has, the rest is one click further.
  const appRest = (rows: CapMcpServer[]) => rows.filter((r) => r.source === 'app' && !r.enabled && !r.active && !r.uses);
  const list = { display: 'flex', flexDirection: 'column' as const, gap: 4 };

  return (
    <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 14, background: 'var(--cth-paper-200)', minHeight: '100%' }} data-agent-tools>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <span style={muted}>
          {data.folder
            ? t('toolsTab.intro', { name: agentName, folder: data.folder, defaultValue: 'What {{name}} has in {{folder}}, and what it used. Switches apply the next time it starts.' })
            : t('toolsTab.introNoFolder', { name: agentName, defaultValue: 'What {{name}} has, and what it used. Switches apply the next time it starts.' })}
        </span>
        <button type="button" onClick={() => { void load(); }} style={{ fontSize: 11, background: 'none', border: 'none', padding: 0, color: 'var(--cth-ink-700)', textDecoration: 'underline', cursor: 'pointer' }}>
          {t('toolsTab.refresh', 'Refresh')}
        </button>
        {note && <span role="status" style={{ fontSize: 12, color: 'var(--cth-ink-900)' }}>{note}</span>}
      </div>

      <DesktopSection agentId={agentId} agentName={agentName} provider={data.provider} busy={busy !== null} run={run} />

      <section>
        <div style={sectionTitle}>{t('toolsTab.used', 'Used')}</div>
        <div style={{ ...muted, marginBottom: 6 }}>{usageNote}</div>
        {data.used.length === 0 ? (
          data.usage.scanned && <div style={muted}>{t('toolsTab.usedNone', 'No skill or MCP tool used yet.')}</div>
        ) : (
          <div style={list}>
            {usedSkills.map(usedRow)}
            {usedMcp.map(usedRow)}
          </div>
        )}
      </section>

      <section>
        <div style={sectionTitle}>{t('toolsTab.available', 'Available in this project')}</div>
        <div style={groupTitle}>{t('toolsTab.mcpServers', 'MCP servers')}</div>
        {groups.length === 0 && <div style={muted}>{t('toolsTab.noMcp', 'No MCP server for this agent.')}</div>}
        {groups.map((g) => {
          const rest = new Set(appRest(g.rows));
          const shown = g.rows.filter((r) => !rest.has(r));
          return (
            <div key={g.source} style={{ marginBottom: 8 }}>
              <div style={{ ...groupTitle, marginTop: 4 }}>{sourceLabel(t, g.source)}</div>
              <div style={list}>
                {shown.map(mcpRow)}
                {shown.length === 0 && <div style={muted}>{t('toolsTab.noneOn', 'None on for this agent.')}</div>}
              </div>
              {rest.size > 0 && (
                <details style={{ marginTop: 4 }}>
                  <summary style={{ ...muted, cursor: 'pointer' }}>{t('toolsTab.moreApp', { n: rest.size, defaultValue: 'More servers this app can give ({{n}})' })}</summary>
                  <div style={{ ...list, marginTop: 4 }}>{[...rest].map(mcpRow)}</div>
                </details>
              )}
            </div>
          );
        })}

        <div style={groupTitle}>{t('toolsTab.skills', 'Skills')}</div>
        {data.skills.length === 0 ? (
          <div style={muted}>{t('toolsTab.noSkills', 'No skill installed for this engine.')}</div>
        ) : (
          <div style={list}>{data.skills.map(skillRow)}</div>
        )}
        {!data.skillsToggle && data.skills.length > 0 && (
          <div style={{ ...muted, marginTop: 6 }}>{t('toolsTab.skillsNoToggle', 'Skills can be turned off per agent for Claude Code agents only.')}</div>
        )}
      </section>
    </div>
  );
}
