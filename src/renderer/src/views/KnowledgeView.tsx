import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import { isComposingKey } from '@shared/imeGuard';
import { PixelButton } from '@/components/PixelButton';
import { MemoryGraphPanel } from '@/components/MemoryGraphPanel';
import { SkillsTab } from '@/components/SkillsTab';
import { WorktreesPanel } from '@/components/WorktreesPanel';
import { GitTab } from '@/components/GitTab';
import { MemoryTab } from './parts/MemoryTab';

type KnowledgeTab = 'notes' | 'map' | 'skills' | 'worktrees' | 'repos';
const TABS: readonly KnowledgeTab[] = ['notes', 'map', 'skills', 'worktrees', 'repos'];

type SearchMode = 'meaning' | 'words';

type MemoryStatus = Awaited<ReturnType<Window['cth']['memoryStatus']>>;

interface ProjectRow { id: string; name: string; cwd?: string; members: string[] }

/** At most this many word hits are listed. */
const MAX_WORD_HITS = 30;

/**
 * The knowledge view (blueprint 3.8): what the team knows, in one place. A
 * start pane (320px) with one search box that searches by meaning (the memory
 * palace) or by words (the hive's files), and filters for one agent and one
 * project; tabs for the notes, the map, skills, worktrees and any registered
 * repository; and a 32px memory status line that leads to Settings › Memory.
 */
export function KnowledgeView() {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const god = agents.find((a) => a.isGod);
  const resolvedGodName = useResolvedGodName();
  const godName = god?.name ?? resolvedGodName;

  const [tab, setTab] = useState<KnowledgeTab>('notes');
  const [agentFilter, setAgentFilter] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [repos, setRepos] = useState<string[]>([]);
  const [status, setStatus] = useState<MemoryStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(window.cth.projectsList())
      .catch(() => [])
      .then((list) => { if (!cancelled && Array.isArray(list)) setProjects(list); });
    void Promise.resolve(window.cth.getConfig())
      .then((c) => { if (!cancelled) setRepos(Array.isArray(c?.registeredRepos) ? c.registeredRepos : []); })
      .catch(() => { /* no repos to list */ });
    const readStatus = () => {
      void Promise.resolve(window.cth.memoryStatus())
        .then((s) => { if (!cancelled) setStatus(s); })
        .catch(() => { /* the line says nothing new */ });
    };
    readStatus();
    // Memory can be turned on in Settings while this view is open.
    const timer = setInterval(readStatus, 15_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  const project = projects.find((p) => p.id === projectFilter);
  // A project narrows the people to its team.
  const pickable = useMemo(
    () => (project ? agents.filter((a) => project.members.includes(a.id)) : agents),
    [agents, project]
  );
  useEffect(() => {
    if (agentFilter && !pickable.some((a) => a.id === agentFilter)) setAgentFilter('');
  }, [agentFilter, pickable]);

  const filteredAgent = agents.find((a) => a.id === agentFilter);

  // Every repository the app knows: registered ones and project folders.
  const repoList = useMemo(() => {
    const out: string[] = [];
    const add = (p: string | undefined) => { if (p && !out.includes(p)) out.push(p); };
    if (project) add(project.cwd);
    else {
      for (const r of repos) add(r);
      for (const p of projects) add(p.cwd);
    }
    return out;
  }, [repos, projects, project]);

  const semanticOk = !!status?.available && !!status?.enabled;

  return (
    <div style={S.root}>
      <div style={S.body}>
        <SearchPane
          agents={pickable}
          projects={projects}
          agentFilter={agentFilter}
          setAgentFilter={setAgentFilter}
          projectFilter={projectFilter}
          setProjectFilter={setProjectFilter}
          projectMembers={project?.members}
          semanticOk={semanticOk}
          statusKnown={status !== null}
        />
        <div style={S.main}>
          <div role="tablist" aria-label={t('shell.views.knowledge')} className="mc-tabs" style={S.tabs}>
            {TABS.map((k) => (
              <button
                key={k}
                id={`knowledge-tab-${k}`}
                type="button"
                role="tab"
                aria-selected={tab === k}
                aria-controls={`knowledge-panel-${k}`}
                className="mc-tab"
                onClick={() => setTab(k)}
              >
                {t(`knowledge.tabs.${k}`)}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id={`knowledge-panel-${tab}`}
            aria-labelledby={`knowledge-tab-${tab}`}
            style={S.panel}
          >
            {tab === 'notes' && (
              <MemoryTab
                {...(god ? { godId: god.id } : {})}
                {...(agentFilter ? { who: agentFilter } : {})}
                onWho={setAgentFilter}
              />
            )}
            {tab === 'map' && (god
              ? (
                <div style={S.mapSplit}>
                  <div style={S.mapGraph}>
                    <MemoryGraphPanel godId={god.id} onJumpToMemory={(id) => setAgentFilter(id)} />
                  </div>
                  <MapNotes agentId={agentFilter} name={filteredAgent?.name} />
                </div>
              )
              : <p style={S.note}>{t('shell.knowledge.noGod', { godName })}</p>)}
            {tab === 'skills' && (
              <div style={S.scroll}>
                <SkillsTab agentCwd={filteredAgent?.cwd ?? god?.cwd} />
              </div>
            )}
            {tab === 'worktrees' && (
              <div style={S.scrollPad}>
                <WorktreesPanel />
              </div>
            )}
            {tab === 'repos' && <ReposTab repos={repoList} />}
          </div>
        </div>
      </div>
      <MemoryStatusLine status={status} />
    </div>
  );
}

/* ---- the start pane: one search, two ways, two filters ------------------- */

interface WordHit { source: string; excerpt: string }

function SearchPane({
  agents, projects, agentFilter, setAgentFilter, projectFilter, setProjectFilter, projectMembers, semanticOk, statusKnown
}: {
  agents: ReadonlyArray<{ id: string; name: string }>;
  projects: readonly ProjectRow[];
  agentFilter: string;
  setAgentFilter: (id: string) => void;
  projectFilter: string;
  setProjectFilter: (id: string) => void;
  projectMembers?: readonly string[];
  semanticOk: boolean;
  statusKnown: boolean;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<SearchMode>('meaning');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [meaningOut, setMeaningOut] = useState<string | null>(null);
  const [wordHits, setWordHits] = useState<WordHit[] | null>(null);

  // With memory off or not set up, searching by meaning cannot answer: start on words.
  useEffect(() => {
    if (statusKnown && !semanticOk) setMode('words');
  }, [statusKnown, semanticOk]);

  const run = async () => {
    const q = query.trim();
    if (!q || busy) return;
    setBusy(true);
    try {
      if (mode === 'meaning') {
        setWordHits(null);
        // The palace keeps one wing per agent: the agent filter is that wing.
        const res = await window.cth.searchMemory(q, agentFilter || undefined);
        setMeaningOut(res.ok
          ? (res.output || t('commandCenter.searchNoMatch'))
          : t('commandCenter.dispatchFailed', { error: res.error ?? '?' }));
      } else {
        setMeaningOut(null);
        const res = await window.cth.textSearch(q);
        setWordHits(res.ok ? res.results : []);
      }
    } catch (e) {
      setMeaningOut(t('commandCenter.dispatchFailed', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  // Word hits carry the file they came from; the filters keep the ones whose
  // path names the agent (or anyone on the project's team, or the project).
  const hits = useMemo(() => {
    if (!wordHits) return null;
    const needles = agentFilter
      ? [agentFilter]
      : projectFilter ? [projectFilter, ...(projectMembers ?? [])] : [];
    const list = needles.length === 0
      ? wordHits
      : wordHits.filter((h) => needles.some((n) => h.source.includes(n)));
    return list.slice(0, MAX_WORD_HITS);
  }, [wordHits, agentFilter, projectFilter, projectMembers]);

  return (
    <aside aria-label={t('knowledge.searchPane')} style={S.pane}>
      <h2 style={S.title}>{t('shell.views.knowledge')}</h2>
      <div style={S.searchRow}>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter') void run(); }}
          placeholder={t('knowledge.searchPlaceholder')}
          aria-label={t('knowledge.searchPlaceholder')}
          dir="auto"
          style={S.input}
        />
        <PixelButton variant="primary" size="sm" onClick={() => { void run(); }} disabled={busy || !query.trim()}>
          {busy ? t('knowledge.searching') : t('common.search')}
        </PixelButton>
      </div>
      <div role="radiogroup" aria-label={t('knowledge.modeLabel')} style={S.modes}>
        {(['meaning', 'words'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            style={mode === m ? S.modeOn : S.mode}
            onClick={() => setMode(m)}
          >
            {t(`knowledge.mode.${m}`)}
          </button>
        ))}
      </div>
      <p style={S.explain}>
        {mode === 'meaning' && statusKnown && !semanticOk ? t('knowledge.explain.meaningOff') : t(`knowledge.explain.${mode}`)}
      </p>

      <label style={S.field}>
        <span style={S.fieldLabel}>{t('knowledge.filter.agent')}</span>
        <select value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)} style={S.select}>
          <option value="">{t('knowledge.filter.allAgents')}</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label style={S.field}>
        <span style={S.fieldLabel}>{t('knowledge.filter.project')}</span>
        <select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} style={S.select}>
          <option value="">{t('knowledge.filter.allProjects')}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>

      <div style={S.results} aria-live="polite">
        {meaningOut !== null && <pre style={S.pre} dir="auto">{meaningOut}</pre>}
        {hits !== null && hits.length === 0 && <p style={S.muted}>{t('commandCenter.nothingMatched')}</p>}
        {hits !== null && hits.length > 0 && (
          <>
            <p style={S.muted}>{t('knowledge.hits', { count: hits.length })}</p>
            <ul style={S.hitList}>
              {hits.map((h, i) => (
                <li key={`${h.source}:${i}`} style={S.hit}>
                  <div style={S.hitSource} dir="ltr"><bdi>{h.source}</bdi></div>
                  <div style={S.hitText} dir="auto">{h.excerpt}</div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </aside>
  );
}

/* ---- the map's side notes ------------------------------------------------ */

function MapNotes({ agentId, name }: { agentId: string; name?: string }) {
  const { t } = useTranslation();
  const [mem, setMem] = useState<string | null>(null);
  useEffect(() => {
    if (!agentId) { setMem(null); return; }
    let cancelled = false;
    setMem(null);
    window.cth.hiveMemory(agentId)
      .then((text) => { if (!cancelled) setMem(text ?? ''); })
      .catch(() => { if (!cancelled) setMem(''); });
    return () => { cancelled = true; };
  }, [agentId]);

  return (
    <aside aria-label={t('knowledge.map.notesAria')} style={S.mapNotes}>
      {!agentId
        ? <p style={S.muted}>{t('knowledge.map.pick')}</p>
        : (
          <>
            <h3 style={S.sideTitle}>{t('knowledge.map.notesOf', { name: name ?? agentId })}</h3>
            {mem === null
              ? <p style={S.muted}>{t('knowledge.loading')}</p>
              : <pre style={S.pre} dir="auto">{mem || t('commandCenter.noMemory')}</pre>}
          </>
        )}
    </aside>
  );
}

/* ---- repositories -------------------------------------------------------- */

function ReposTab({ repos }: { repos: readonly string[] }) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState('');
  const cwd = repos.includes(picked) ? picked : repos[0] ?? '';
  if (repos.length === 0) return <p style={S.note}>{t('knowledge.repos.none')}</p>;
  return (
    <div style={S.reposWrap}>
      <label style={S.repoBar}>
        <span style={S.fieldLabel}>{t('knowledge.repos.label')}</span>
        <select value={cwd} onChange={(e) => setPicked(e.target.value)} style={S.select} dir="ltr">
          {repos.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </label>
      <div style={S.repoBody}>
        {/* Keyed by folder: each repository starts with fresh state. */}
        <GitTab key={cwd} cwd={cwd} />
      </div>
    </div>
  );
}

/* ---- the memory status line (32px) --------------------------------------- */

function MemoryStatusLine({ status }: { status: MemoryStatus | null }) {
  const { t } = useTranslation();
  const openOverlay = useStore((s) => s.openOverlay);
  const state: { dot: string; label: string } = !status
    ? { dot: 'var(--mc-text-3)', label: t('knowledge.loading') }
    : !status.available
      ? { dot: 'var(--mc-p0)', label: t('memoryPanel.notSetUp') }
      : !status.enabled
        ? { dot: 'var(--mc-text-3)', label: t('common.off') }
        : status.initialized
          ? { dot: 'var(--mc-status-done)', label: t('memoryPanel.onReady') }
          : { dot: 'var(--mc-p1)', label: t('memoryPanel.onGettingReady') };
  const model = status?.available && status.enabled
    ? t(status.model === 'embeddinggemma' ? 'memoryPanel.modelMultilingual' : 'memoryPanel.modelFast')
    : null;
  return (
    <div role="status" style={S.statusLine}>
      <span style={{ ...S.statusDot, background: state.dot }} aria-hidden="true" />
      <span style={S.statusLabel}>{t('knowledge.status.label')}</span>
      <span>{state.label}</span>
      {model && <span style={S.statusModel}>· {model}</span>}
      <button
        type="button"
        style={S.link}
        onClick={() => { openOverlay('settings', { section: 'Memory & Maintenance' }); }}
      >
        {t('knowledge.status.settings')}
      </button>
    </div>
  );
}

/* ---- styles: tokens only, logical properties ----------------------------- */

const modeBase: CSSProperties = {
  flex: 1,
  font: 'inherit',
  fontSize: 'var(--mc-fs-caption)',
  lineHeight: 'var(--mc-lh-caption)',
  paddingBlock: 4,
  paddingInline: 8,
  border: 0,
  cursor: 'pointer',
  borderRadius: 'var(--mc-radius-1)',
  background: 'transparent',
  color: 'var(--mc-text-2)'
};

const S: Record<string, CSSProperties> = {
  root: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--mc-bg-stage)', color: 'var(--mc-text-1)' },
  body: { flex: 1, minHeight: 0, display: 'flex' },
  pane: {
    flex: '0 0 320px', width: 320, minHeight: 0, overflowY: 'auto', boxSizing: 'border-box',
    display: 'flex', flexDirection: 'column', gap: 10, padding: 16,
    borderInlineEnd: '1px solid var(--mc-divider)', background: 'var(--mc-bg-sheet)'
  },
  title: {
    margin: 0, fontFamily: 'var(--mc-font-head)', fontSize: 'var(--mc-fs-view)',
    lineHeight: 'var(--mc-lh-view)', fontWeight: 600
  },
  searchRow: { display: 'flex', gap: 6, alignItems: 'center' },
  input: {
    flex: 1, minWidth: 0, height: 30, boxSizing: 'border-box', paddingInline: 8, font: 'inherit',
    fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-1)', background: 'var(--mc-bg-stage)',
    border: 0, borderRadius: 'var(--mc-radius-1)', boxShadow: 'inset 0 0 0 1px var(--mc-divider)', textAlign: 'start'
  },
  modes: {
    display: 'flex', gap: 2, padding: 2, borderRadius: 'var(--mc-radius-1)',
    background: 'var(--mc-bg-stage)', boxShadow: 'inset 0 0 0 1px var(--mc-divider)'
  },
  mode: modeBase,
  modeOn: { ...modeBase, background: 'var(--mc-bg-sheet)', color: 'var(--mc-text-1)', boxShadow: 'var(--mc-elev-1)' },
  explain: { margin: 0, fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)', color: 'var(--mc-text-3)' },
  field: { display: 'flex', flexDirection: 'column', gap: 4 },
  fieldLabel: { fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-2)' },
  select: {
    font: 'inherit', fontSize: 'var(--mc-fs-small)', minWidth: 0, maxWidth: '100%', height: 28,
    paddingInline: 6, color: 'var(--mc-text-1)', background: 'var(--mc-bg-stage)', border: 0,
    borderRadius: 'var(--mc-radius-1)', boxShadow: 'inset 0 0 0 1px var(--mc-divider)'
  },
  results: { display: 'flex', flexDirection: 'column', gap: 6, minHeight: 0 },
  muted: { margin: 0, fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)', color: 'var(--mc-text-3)' },
  pre: {
    margin: 0, padding: 8, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-caption)', lineHeight: 'var(--mc-lh-caption)',
    background: 'var(--mc-bg-stage)', borderRadius: 'var(--mc-radius-1)', boxShadow: 'inset 0 0 0 1px var(--mc-divider)',
    textAlign: 'start'
  },
  hitList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 },
  hit: { paddingBlock: 4, borderBlockEnd: '1px solid var(--mc-divider)' },
  hitSource: {
    fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)',
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'start'
  },
  hitText: { fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', textAlign: 'start' },
  main: { flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' },
  tabs: { flex: 'none' },
  panel: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' },
  scroll: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' },
  scrollPad: { flex: 1, minHeight: 0, overflow: 'auto', padding: 16 },
  note: { margin: 0, padding: 16, color: 'var(--mc-text-3)', fontSize: 'var(--mc-fs-small)', lineHeight: 'var(--mc-lh-small)' },
  mapSplit: { flex: 1, minHeight: 0, display: 'flex' },
  mapGraph: { flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  mapNotes: {
    flex: '0 0 300px', width: 300, minHeight: 0, overflowY: 'auto', boxSizing: 'border-box', padding: 12,
    display: 'flex', flexDirection: 'column', gap: 8,
    borderInlineStart: '1px solid var(--mc-divider)', background: 'var(--mc-bg-sheet)'
  },
  sideTitle: {
    margin: 0, fontFamily: 'var(--mc-font-head)', fontSize: 'var(--mc-fs-section)',
    lineHeight: 'var(--mc-lh-section)', fontWeight: 600
  },
  reposWrap: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' },
  repoBar: {
    display: 'flex', alignItems: 'center', gap: 8, paddingBlock: 8, paddingInline: 12,
    borderBlockEnd: '1px solid var(--mc-divider)'
  },
  repoBody: { flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' },
  statusLine: {
    flex: 'none', height: 32, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 8,
    paddingInline: 16, borderBlockStart: '1px solid var(--mc-divider)', background: 'var(--mc-bg-sheet)',
    fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-2)'
  },
  statusDot: { width: 8, height: 8, borderRadius: 'var(--mc-radius-pill)', flex: 'none' },
  statusLabel: { color: 'var(--mc-text-1)', fontWeight: 600 },
  statusModel: { color: 'var(--mc-text-3)' },
  link: {
    marginInlineStart: 'auto', font: 'inherit', fontSize: 'var(--mc-fs-caption)', padding: 0, border: 0,
    background: 'transparent', color: 'var(--mc-text-1)', textDecoration: 'underline', cursor: 'pointer'
  }
};
