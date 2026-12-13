/**
 * Writes `<hive>/MODELS.md`, the guide god reads when it picks a model (shared/modelGuide.ts says what
 * is in it): every model an agent on the floor runs, and every model of an engine installed here.
 * It runs a little after launch and then every ten minutes, and writes only when the text changed, so
 * a new agent or a newly installed engine appears in it with nothing else to do.
 *
 * It also keeps each floor model's level (written or estimated) for fleet.json and the roster, and
 * carries the owner's liking per model (config.modelPreference, shared/modelPreference.ts); a + / −
 * press in the Fleet view rewrites the file at once through refreshModelGuide.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HiveManager } from './hive';
import type { AgentProvider } from '../shared/agentProvider';
import type { EngineModelsAnswer } from '../core/engineModels';
import { rosterModels } from '../core/fleet';
import { modelProfile } from './modelProfiles';
import { guideLevel, renderModelGuide, type GuideLevel, type GuideModel } from '../shared/modelGuide';
import { agentPrefOf, modelPrefOf as prefIn, sanitizeModelPreference } from '../shared/modelPreference';
import { readConfig } from './config';
import { readModelNotes, readModelRecords, setModelRecordLines } from './modelRecordStore';
import { recordLine, ROSTER_KINDS } from '../shared/modelRecord';
import { readModelCosts, setModelCosts } from './modelCostStore';
import { costLine, type EstimateAgent } from '../shared/modelEstimate';
import { modelTraits } from '../shared/modelTraits';

const EVERY_MS = 10 * 60_000;
const FIRST_MS = 20_000;
const RETRY_MS = 30_000;

/** provider|model → its level, for fleet.json (fleet.ts reads it through levelOf). */
const levels = new Map<string, GuideLevel>();
export function guideLevelOf(provider: string | undefined, model: string | null | undefined): GuideLevel | undefined {
  return model ? levels.get(`${provider ?? 'claude'}|${model}`) : undefined;
}

/** The owner's liking for one model, −3..+3, 0 when none (fleet.json reads it through prefOf). */
export function modelPrefOf(provider: string | undefined, model: string | null | undefined, agentId?: string): number {
  try { return agentPrefOf(sanitizeModelPreference(readConfig().modelPreference), agentId, provider ?? 'claude', model); } catch { return 0; }
}

/** False while no floor is open or its agents are not loaded yet (the caller tries again soon). */
async function build(hive: HiveManager, engines: () => Promise<EngineModelsAnswer>): Promise<boolean> {
  const root = hive.root();
  if (!root) return false;
  const reg = hive.registry();
  if (!Object.keys(reg.agents ?? {}).length) return false;
  const out: GuideModel[] = [];
  for (const [id, m] of rosterModels(root)) {
    const a = reg.agents[id];
    if (!a || !m.model) continue;
    const provider = (m.provider ?? a.provider ?? 'claude') as AgentProvider;
    out.push({ provider, model: m.model, agents: [a.name ?? id], profile: await modelProfile(provider, m.model).catch(() => null) });
  }
  let answer: EngineModelsAnswer | null = null;
  try { answer = await engines(); } catch { answer = null; }
  for (const e of answer?.engines ?? []) {
    if (!e.installed || e.signedIn === 'signed-out') continue;
    for (const m of e.models) {
      if (!m.id) continue;
      out.push({ provider: e.provider, model: m.id, label: m.label, agents: [], profile: await modelProfile(e.provider, m.id).catch(() => null) });
    }
  }
  levels.clear();
  for (const m of out) if (m.model) levels.set(`${m.provider}|${m.model}`, guideLevel(m.model, m.profile));
  let prefs: ReturnType<typeof sanitizeModelPreference>;
  try { prefs = sanitizeModelPreference(readConfig().modelPreference); } catch { prefs = undefined; }
  for (const m of out) m.pref = prefIn(prefs, m.provider, m.model);
  // Strong / weak notes (the owner's overrides on top) and the record learned from real work.
  const notes = readModelNotes(root);
  const roster = rosterModels(root);
  const modelOfAgent = (agentId: string): string | undefined => {
    const m = roster.get(agentId);
    if (!m?.model) return undefined;
    return `${m.provider ?? reg.agents[agentId]?.provider ?? 'claude'}|${m.model}`;
  };
  const roleOfAgent = (agentId: string): string | undefined => reg.agents[agentId]?.role;
  const recs = readModelRecords(root, modelOfAgent, Date.now(), roleOfAgent);
  // MODELS.md lists every kind; the roster row, on every manager turn, only the top two.
  const lines = new Map<string, string>();
  const rosterLines = new Map<string, string>();
  for (const [k, r] of recs) {
    const t = recordLine(r);
    if (t) lines.set(k, t);
    const s = recordLine(r, ROSTER_KINDS);
    if (s) rosterLines.set(k, s);
  }
  setModelRecordLines(rosterLines);
  // G4: cost per turn and turns per finished card, for MODELS.md and md-estimate. The manager's own turns
  // route work and are left out.
  const costs = await readModelCosts(root, modelOfAgent, (agentId) => !!reg.agents[agentId]?.isGod);
  const floor: EstimateAgent[] = [];
  for (const id of roster.keys()) {
    const key = reg.agents[id] ? modelOfAgent(id) : undefined;
    if (key) floor.push({ id, name: reg.agents[id]?.name, key });
  }
  setModelCosts(costs, floor);
  for (const m of out) {
    m.traits = modelTraits(m.model, notes);
    m.record = m.model ? lines.get(`${m.provider}|${m.model}`) ?? null : null;
    m.cost = m.model ? costLine(costs.models.get(`${m.provider}|${m.model}`)) : null;
  }
  const text = renderModelGuide(out);
  const path = join(root, 'MODELS.md');
  let old = '';
  try { old = readFileSync(path, 'utf8'); } catch { old = ''; }
  if (old !== text) writeFileSync(path, text, 'utf8');
  return true;
}

let timer: ReturnType<typeof setInterval> | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let runNow: (() => void) | null = null;
/** Start (or restart) the guide's beat. Until the floor is open with its agents loaded (the person
 *  may sit on the config picker), it tries again every RETRY_MS. Never throws. */
export function startModelGuide(hive: HiveManager, engines: () => Promise<EngineModelsAnswer>): void {
  const run = () => {
    if (retry) { clearTimeout(retry); retry = null; }
    void build(hive, engines)
      .then((ready) => { if (!ready) retry = setTimeout(run, RETRY_MS); })
      .catch((e) => console.error('[model guide]', e));
  };
  if (timer) clearInterval(timer);
  runNow = run;
  setTimeout(run, FIRST_MS);
  timer = setInterval(run, EVERY_MS);
}

/** Rewrite MODELS.md now (after a + / − in the Fleet view), not at the next beat. Before
 *  startModelGuide it does nothing; the first beat picks the change up. Never throws. */
export function refreshModelGuide(): void {
  try { runNow?.(); } catch (e) { console.error('[model guide]', e); }
}
