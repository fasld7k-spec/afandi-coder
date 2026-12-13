/**
 * The app's side of automatic recovery (main/autoRecover.ts): every dep read from what main already
 * keeps. Split out of index.ts so index.ts only builds it, hands it to LimitWatch (onHit) and runs its
 * beat. Nothing here is read until the first call.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AutoRecover, BEAT_MS } from './autoRecover';
import { readConfig } from './config';
import { getStatus } from './git';
import { guideLevelOf, modelPrefOf } from './modelGuide';
import { readRecentMail } from './modelRecordStore';
import { ptyForAgent } from './floorBeats';
import { liveWebContents } from './windows';
import { controlRequestsDir } from './contextRequests';
import { handoffPathOf } from '../core/lastSessionSave';
import { agentPlanLeft } from '../shared/limitHit';
import { limitAccountsOf } from '../shared/usageLimits';
import { inferAgentProvider } from '../shared/agentProvider';
import type { MainContext } from './index';
import type { RecoverAgent, RecoverCard } from '../shared/recovery';

type Deps = Pick<MainContext, 'control' | 'endedAgents' | 'hive' | 'limitWatch' | 'ptyManager' | 'ptySubmitter' | 'roster' | 'workerWake'>;

/** Mail read for failed reviews: the last 3 days. */
const REVIEW_MAIL_MS = 3 * 24 * 60 * 60_000;
/** The last mail an agent sent on a card: the last day. */
const LAST_MAIL_MS = 24 * 60 * 60_000;

export function createAutoRecover(main: Deps): AutoRecover {
  const fleetRows = (): RecoverAgent[] => {
    const root = main.hive.root();
    if (!root) return [];
    try {
      const snap = JSON.parse(readFileSync(join(root, 'fleet.json'), 'utf8')) as { agents?: RecoverAgent[] };
      return Array.isArray(snap.agents) ? snap.agents.filter((a) => a && typeof a.id === 'string') : [];
    } catch { return []; }
  };
  const agents = (): RecoverAgent[] => {
    const reg = main.hive.registry();
    const rows = new Map(fleetRows().map((r) => [r.id, r]));
    return Object.entries(reg.agents ?? {}).map(([id, a]) => {
      const r = rows.get(id);
      return {
        id, name: a.name || r?.name, provider: a.provider ?? r?.provider, model: r?.model ?? null,
        isGod: id === reg.godId || !!a.isGod, isAssistant: !!a.isAssistant, isSecretary: !!a.isSecretary, onHold: !!a.onHold,
        sleeping: !!a.sleeping, archived: !!a.archived, stopped: !!a.stopped, role: a.role
      };
    });
  };
  const handoffPath = (id: string): string | null => {
    const inbox = main.hive.inboxPath(id);
    return inbox ? handoffPathOf(inbox) : null;
  };
  const readText = (p: string | null): string | null => {
    if (!p) return null;
    try { return readFileSync(p, 'utf8'); } catch { return null; }
  };
  return new AutoRecover({
    config: () => readConfig() as { autoRecover?: unknown },
    agents,
    cards: () => {
      const v = main.hive.tasks() as { tasks?: unknown } | null;
      return Array.isArray(v?.tasks) ? (v!.tasks.filter((c) => !!c && typeof c === 'object' && typeof (c as RecoverCard).id === 'string') as RecoverCard[]) : [];
    },
    patchTasks: (patches) => main.hive.patchTasks(patches),
    send: (msg) => { main.hive.send(msg, 'system'); },
    log: (event) => main.hive.appendLog(event),
    controlDir: () => controlRequestsDir() ?? 'control-requests',
    candidate: (a) => ({
      id: a.id, name: a.name || a.id, provider: a.provider, model: a.model,
      level: guideLevelOf(a.provider, a.model)?.level ?? null,
      left: agentPlanLeft(main.limitWatch.lastSnapshot(), { id: a.id, provider: a.provider, model: a.model }, limitAccountsOf(readConfig().limitAccounts), Date.now()),
      pref: modelPrefOf(a.provider, a.model, a.id)
    }),
    limitHit: (id) => main.limitWatch.limitHitFor(id),
    live: (id) => !!ptyForAgent(id),
    exited: (id) => (ptyForAgent(id) ? null : main.endedAgents.get(id) ?? null),
    lastOutputAt: (id) => { const pty = ptyForAgent(id); return pty ? main.ptyManager.lastOutputAt(pty) ?? 0 : 0; },
    lastHookAt: (id) => main.workerWake.turnHookAt(id),
    heldByControl: (id) => {
      const c = main.control.snapshot(id);
      return c.paused || c.halted || main.workerWake.waitsOnPerson(id) || !!main.ptySubmitter.screenHeldFor(id);
    },
    canRestart: () => !!liveWebContents(),
    type: (id, text, escapeFirst) => {
      const ptyId = ptyForAgent(id);
      if (!ptyId) return false;
      const provider = inferAgentProvider(undefined, main.hive.registry().agents[id]?.provider);
      const go = (): void => { void main.ptySubmitter.submit({ ptyId, agentId: id, provider, text, source: 'nudge', idle: !escapeFirst }).catch(() => undefined); };
      if (!escapeFirst) { go(); return true; }
      // Esc stops the step that hung; the re-prompt goes in once the CLI is back at its prompt.
      if (!main.ptyManager.write(ptyId, '\x1b').ok) return false;
      const t = setTimeout(go, 1_500);
      t.unref?.();
      return true;
    },
    restart: (id, fresh, reason) => {
      const wc = liveWebContents();
      if (!wc) return false;
      try { wc.send('hive:restartAsked', { agentId: id, reason, fresh }); return true; } catch { return false; }
    },
    steer: (id, text) => main.control.steer(id, text),
    handoffPath,
    readHandoff: (id) => readText(handoffPath(id)),
    writeHandoff: (id, text) => { const p = handoffPath(id); if (p) writeFileSync(p, text); },
    handoffWrittenAt: (id) => { const p = handoffPath(id); try { return p ? statSync(p).mtimeMs : 0; } catch { return 0; } },
    workdirOf: (id) => {
      const card = (main.roster.read()?.agents ?? []).find((r) => !!r && typeof r === 'object' && (r as { id?: string }).id === id) as { worktreePath?: string; cwd?: string } | undefined;
      if (card?.worktreePath && existsSync(card.worktreePath)) return card.worktreePath;
      return main.hive.registry().agents[id]?.cwd || card?.cwd || null;
    },
    changedFiles: async (dir) => {
      const st = await getStatus(dir);
      if ('error' in st) return [];
      return [...new Set([...st.staged.map((e) => e.path), ...st.unstaged.map((e) => e.path), ...st.untracked])];
    },
    lastMailFrom: (id, cardId) => {
      const root = main.hive.root();
      if (!root) return null;
      const mine = readRecentMail(root, Date.now() - LAST_MAIL_MS).filter((m) => m.from === id)
        .sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''));
      return mine.find((m) => (m.work ?? '').toLowerCase() === cardId.toLowerCase()) ?? mine[0] ?? null;
    },
    recentMail: () => { const root = main.hive.root(); return root ? readRecentMail(root, Date.now() - REVIEW_MAIL_MS) : []; },
    modelOf: (id) => {
      const a = agents().find((x) => x.id === id);
      return a?.model ? `${a.provider ?? 'claude'}|${a.model}` : null;
    }
  });
}

/** The beat: every BEAT_MS while the hive is on. Returns the stop. */
export function startAutoRecoverBeat(main: Pick<MainContext, 'hive'>, recover: AutoRecover): () => void {
  const t = setInterval(() => {
    if (!main.hive.enabled()) return;
    try { recover.beat(); } catch (e) { console.error('[auto-recover beat]', e); }
  }, BEAT_MS);
  t.unref?.();
  return () => clearInterval(t);
}
