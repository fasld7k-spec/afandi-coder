/**
 * The window's half of "make another agent the manager" (owner, 2026-12-08).
 * Main changes the hive files and config (main/managerSwap.ts); this changes
 * the store rows, queues and the three terminals: X's ends, pty-god starts
 * fresh with X's name, look and engine, and the old manager gets a desk of
 * his own under his new id.
 *
 * Order matters: the old manager's terminal is stopped BEFORE main clears the
 * god seat's session, so none of his hooks writes it back.
 */
import { useStore, type Agent } from '@/store/store';
import { tokenizeCommand } from '@/store/config';
import { disposeTerminal } from '@/components/terminalPool';
import { showToast } from '@/components/toast';
import i18n from '@/i18n';
import { rebootGod } from '@/hooks/useHive';
import { inferAgentProvider } from '@shared/agentProvider';

const GOD_ID = 'god';
const GOD_PTY = `pty-${GOD_ID}`;
const FORMER_ROLE = 'Senior engineer';

const t = (key: string, vars?: Record<string, string>): string => String(vars ? i18n.t(key, vars) : i18n.t(key));

/** Offer the plain manager restart when a swap stopped half way. */
function failed(error: string): { ok: false; error: string } {
  showToast(t('makeManager.failed', { error }), {
    tone: 'bad', ms: 0, wrap: true,
    action: { label: t('makeManager.restartManager'), run: () => { void rebootGod({ fresh: false }); } }
  });
  return { ok: false, error };
}

export async function runManagerSwap(xId: string, opts: { resumeOld: boolean }): Promise<{ ok: boolean; error?: string }> {
  const st = useStore.getState();
  const x = st.agents.find((a) => a.id === xId);
  const god = st.agents.find((a) => a.id === GOD_ID);
  if (!x || !god) return failed('agent not found');
  // Never in the middle of a turn: its work would be cut off.
  if (x.status === 'working' || god.status === 'working') {
    showToast(t('makeManager.busy'), { tone: 'bad' });
    return { ok: false, error: 'busy' };
  }
  const oldGod: Agent = { ...god };

  // 1) Stop the old manager first (see the note at the top).
  await window.cth.killPty(GOD_PTY, 'restart').catch(() => undefined);

  // 2) Main: registry, folders, config, X's mail and open cards.
  const res = await window.cth.hiveMakeManager(xId, { model: x.model, command: x.command }).catch((e: unknown) => ({
    ok: false as const, error: e instanceof Error ? e.message : String(e)
  }));
  if (!res.ok || !('sId' in res) || !res.sId || !res.god || !res.former) {
    // Nothing changed on disk: bring the old manager back as he was.
    await rebootGod({ fresh: false });
    return failed(res.error ?? 'refused');
  }
  const sId = res.sId;

  // 3) X: its parked messages follow it to the seat, then its terminal and row go.
  for (const q of st.messageQueues[xId] ?? []) {
    useStore.getState().enqueueMessage(GOD_ID, q.text, { instruction: q.instruction, person: q.person });
  }
  if (x.ptyId) {
    await window.cth.killPty(x.ptyId, 'archive').catch(() => undefined);
    disposeTerminal(x.ptyId);
  }
  useStore.getState().archiveAgent(xId);

  // 4) The god seat: X's name, look and engine; then a fresh boot (which
  //    removes and re-adds the row, so the floor seats the new manager).
  useStore.getState().updateAgent(GOD_ID, {
    name: res.god.name,
    character: x.character,
    accent: x.accent,
    description: x.description,
    provider: res.god.provider,
    model: res.god.model,
    command: res.god.command
  });
  const booted = await rebootGod({ fresh: true });
  if (!booted) return failed(t('makeManager.bootFailed'));

  // 5) The old manager's own desk, on his old engine and command.
  const sPty = `pty-${sId}`;
  const command = (oldGod.command ?? '').trim();
  const provider = inferAgentProvider(command, res.former.provider);
  const [exe, ...args] = tokenizeCommand(command);
  const resumeSessionId = opts.resumeOld ? res.former.sessionId : undefined;
  const spawned = await window.cth.spawnPty({
    id: sPty,
    cwd: oldGod.cwd,
    command: exe,
    provider,
    args,
    cols: 100,
    rows: 30,
    resumeSessionId,
    hive: { id: sId, name: res.former.name, provider, cwd: oldGod.cwd, role: FORMER_ROLE }
  }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) } as { ok: boolean; error?: string; cwd?: string; seedPrompt?: string }));
  if (!spawned.ok) return failed(spawned.error ?? 'spawn failed');
  useStore.getState().addAgent({
    id: sId,
    name: res.former.name,
    character: oldGod.character,
    accent: oldGod.accent,
    description: FORMER_ROLE,
    project: oldGod.project,
    tmuxTarget: '',
    cwd: spawned.cwd || oldGod.cwd,
    status: 'idle',
    action: 'starting up',
    progress: 0,
    currentStation: 'desk',
    ptyId: sPty,
    command,
    provider,
    model: oldGod.model,
    seedPrompt: spawned.seedPrompt,
    recentTextTs: Date.now()
  }, { keepSelection: true });
  // A fresh start is told what changed; a resumed one reads it in handoff.md.
  if (!resumeSessionId) {
    useStore.getState().enqueueMessage(sId,
      `You are no longer the manager. ${res.god.name} is the manager now (address "god"). ` +
      `You are a ${FORMER_ROLE}: read your memory.md and handoff.md, take work from the manager, and never write board.md or spawn-requests.`);
  }

  showToast(t('makeManager.done', { name: res.god.name, old: res.former.name }), { tone: 'ok' });
  return { ok: true };
}
