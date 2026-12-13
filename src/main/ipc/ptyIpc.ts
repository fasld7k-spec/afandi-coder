/** IPC for agent terminals: spawn, write, resize, kill, submit, and the CLI setup and Codex folder cards (split out of main/index.ts). */
import { BrowserWindow, ipcMain, shell } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentSpawnOptions } from '../../core/spawnAgent';
import { allowCodexLayerFolders, withdrawCodexLayerFolder } from '../config';
import type { CodexWaitingFolder } from '../../shared/codexFolders';
import type { PtySubmitRequest, SubmitSource } from '../ptySubmit';
import { reasonFromRenderer } from '../../shared/worktreeFate';
import { isCompactionCommand, switchClearCommand } from '../../shared/providerAutomation';
import { wakeCarriesPersonMail } from '../founderTurn';
import { wakeIds } from '../../shared/hiveNudge';
import { GROUP_ID_RE } from '../../shared/chatLog';
import { noteFailure } from '../../core/failureLog';
import { handoffReason, typedKind } from '../../shared/switchClear';
import type { AgentProvider } from '../../shared/agentProvider';
import { setupCanStart, setupCanStartAnyway } from '../../shared/cliSetup';
import { loginLinkToOpen } from '../../shared/cliLogin';
import { pendingCliSetup, pendingInstallRelaunch, pendingCliMissing, runLoginStep, endCliSetup, sendCliMissing, agentRuns, endCodexHold, startAgentAfterSetup, codexFoldersAllowedThisRun, codexWaitingFolders, codexWaitingList, pendingCodexFolders, codexAllowedFolders, openManualSetup } from '../cliSetupFlow';
import { switchClear, codexSize, askedClear, askedCompact, clearHistory, saveLastSession } from '../contextRequests';
import { teardownPty } from '../workerTeardown';
import { liveWebContents } from '../windows';
import { spawnAgentCore } from '../agentStart';
import type { MainContext } from '../index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type PtyIpcDeps = Pick<MainContext, 'agentDemand' | 'endedAgents' | 'founderTurns' | 'hive' | 'hookServer' | 'launchEnvReady' | 'loginWatcher' | 'ptyManager' | 'ptySubmitter' | 'ptyToAgent' | 'roster' | 'terminalProbes' | 'wakeFiling'>;

export function registerPtyIpc(deps: PtyIpcDeps): void {
  // ─── IPC: pty lifecycle ─────────────────────────────────────────────────────
  ipcMain.handle('pty:spawn', async (evt, opts: AgentSpawnOptions) => {
    if (!opts || typeof opts.id !== 'string' || typeof opts.cwd !== 'string' || typeof opts.command !== 'string') {
      return { ok: false, error: 'invalid SpawnOptions' };
    }
    // Record the spawning window as the PTY's owner so its output routes ONLY back
    // to that floor, then run the shared spawn core.
    const owner = BrowserWindow.fromWebContents(evt.sender)?.webContents ?? null;
    return spawnAgentCore(opts, owner);
  });
  /** I2: the card's one button. Install and Try again run the rung the card
   *  named, in this terminal; Check again (manual rung, or a CLI installed by
   *  hand meanwhile) re-probes PATH. Both are the same spawn again with
   *  `installNow`: a binary that is there now starts normally into the same pty
   *  (the grid is cleared first, like the relaunch after an install), a binary
   *  still missing runs its installer, and the manual rung just draws the card
   *  again. Only a spawn that stopped at the card can be resumed this way. */
  /** I2 part 2: the sign in modal's buttons. The link opened is the one main
   *  read from the CLI, never a string the renderer sends; a pasted code goes
   *  into the pty followed by Enter, as the person would have typed it;
   *  dismiss closes this ask for good. */
  ipcMain.handle('pty:loginAct', async (_evt, payload: unknown) => {
    const p = (payload ?? {}) as { id?: unknown; action?: unknown; text?: unknown };
    if (typeof p.id !== 'string') return { ok: false, error: 'invalid id' };
    const prompt = deps.loginWatcher.current(p.id);
    if (p.action === 'dismiss') { deps.loginWatcher.dismiss(p.id); return { ok: true }; }
    if (!prompt) return { ok: false, error: 'no-prompt' };
    if (p.action === 'open-link') {
      // Only a link this provider's own recipe read, on that provider's sign in
      // host: a terminal carries model and tool output too, and the app vouches
      // for nothing it did not recognise (the modal shows such a link as text).
      // A CLI on this computer: its localhost callback is its own. What opens is the parsed address.
      const href = loginLinkToOpen(prompt.provider, prompt.url, { local: true });
      if (!prompt.trusted || prompt.recipe !== 'provider' || href === null) return { ok: false, error: 'link-not-vouched' };
      await shell.openExternal(href);
      return { ok: true };
    }
    if (p.action === 'paste') {
      if (typeof p.text !== 'string' || !p.text.trim()) return { ok: false, error: 'text required' };
      // One line, no control characters: a code, never a script.
      const code = p.text.replace(/[\u0000-\u001f\u007f]/g, '').trim();
      return deps.ptyManager.write(p.id, code + '\r');
    }
    return { ok: false, error: 'unknown action' };
  });
  ipcMain.handle('pty:installCli', async (_evt, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    const paused = pendingCliMissing.get(id);
    if (!paused) return { ok: false, error: 'nothing-to-install' };
    const bin = paused.opts.command.trim().split(/\s+/)[0] || paused.opts.command;
    await deps.launchEnvReady();
    if (deps.ptyManager.isCommandAvailable(bin)) {
      // Installed by hand since the card was drawn: start it, no installer.
      pendingCliMissing.delete(id);
      const wc = (paused.owner && !paused.owner.isDestroyed()) ? paused.owner : liveWebContents();
      try { wc?.send(`pty:relaunch:${id}`); } catch { /* window gone */ }
      return spawnAgentCore({ ...paused.opts, noAutoInstall: true }, paused.owner);
    }
    if (paused.state.rung === 'manual') {
      sendCliMissing(id, paused.owner, paused.state);
      return { ok: true, cwd: paused.opts.cwd, cliMissing: paused.state };
    }
    return spawnAgentCore({ ...paused.opts, installNow: true, guidedSetup: true }, paused.owner);
  });
  // F3 (0.5.3, founder 24 Sep 2026): the card's push reaches only a terminal
  // that is already listening. A pty that stopped at the card BEFORE its
  // terminal existed (an agent respawned at app start, a screen opened later)
  // left a silent blank grid, so the pool asks once at acquire.
  ipcMain.handle('pty:cliMissingState', (_evt, id: unknown) => {
    if (typeof id !== 'string') return null;
    return pendingCliMissing.get(id)?.state ?? null;
  });
  /** Batch 2: the setup phase for a terminal opened after it began (same reason
   *  as pty:cliMissingState). */
  ipcMain.handle('pty:cliSetupState', (_evt, id: unknown) => {
    if (typeof id !== 'string') return null;
    return pendingCliSetup.get(id)?.state ?? null;
  });
  /** Batch 2: "Setup complete, start agent". The login terminal (and the install
   *  output above it) is discarded: the login is killed if it is still running,
   *  the renderer wipes the grid, and the agent starts fresh into the same pty.
   *  Refused while the installer still runs: there is nothing to start yet. */
  ipcMain.handle('pty:cliSetupStart', async (_evt, id: unknown, opts?: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    const setup = pendingCliSetup.get(id);
    if (!setup) return { ok: false, error: 'nothing-to-start' };
    if (setup.state.phase === 'installing') return { ok: false, error: 'still-installing' };
    const anyway = opts === 'anyway';
    if (!setupCanStart(setup.state) && !(anyway && setupCanStartAnyway(setup.state))) return { ok: false, error: 'not-signed-in' };
    return startAgentAfterSetup(id);
  });
  /** The person allows the folders a held Codex start named. The OK
   *  is kept (config codexLayerOptIns, and this run's memory) and the agent
   *  starts. Only the folders main found are recorded, never a path from the
   *  renderer. A config that cannot be written (R2) keeps the OK until a restart. */
  ipcMain.handle('codex:allowFolder', async (_evt, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    const held = endCodexHold(id);
    if (!held) return { ok: false, error: 'nothing-to-start' };
    for (const f of held.folders) { codexFoldersAllowedThisRun.add(f); codexWaitingFolders.delete(f); }
    allowCodexLayerFolders(held.folders);
    deps.hive.appendLog({ kind: 'codex-folders-allowed', agent: held.opts.hive?.id ?? null, folders: held.folders });
    return spawnAgentCore(held.opts, held.owner);
  });
  /** Settings, Codex folders: the folders a start with
   *  no card waits on, each with what the card would show. */
  ipcMain.handle('codex:waitingFolders', (): CodexWaitingFolder[] => codexWaitingList());
  /** Allow one waiting folder, recorded like an Allow. Only a folder on the
   *  waiting list, by exact match: never another path from the window. It starts
   *  nothing; whoever asked starts the agent again. */
  ipcMain.handle('codex:allowWaitingFolder', (_evt, folder: unknown) => {
    if (typeof folder !== 'string' || !codexWaitingList().some((w) => w.folder === folder)) return { ok: false, error: 'not-waiting' };
    codexWaitingFolders.delete(folder);
    codexFoldersAllowedThisRun.add(folder);
    allowCodexLayerFolders([folder]);
    deps.hive.appendLog({ kind: 'codex-folders-allowed', agent: null, folders: [folder], via: 'settings' });
    return { ok: true };
  });
  /** The held card for a terminal opened after the start was held
   *  (same reason as pty:cliMissingState). Null when nothing is held. */
  ipcMain.handle('codex:heldFolders', (_evt, id: unknown) => {
    if (typeof id !== 'string') return null;
    return pendingCodexFolders.get(id)?.state ?? null;
  });
  /** Settings, Engines & Models: the folders allowed so far, and a
   *  withdraw that applies from each agent's next start. */
  ipcMain.handle('codex:allowedFolders', (): string[] => codexAllowedFolders());
  ipcMain.handle('codex:withdrawFolder', (_evt, folder: unknown): string[] => {
    if (typeof folder === 'string') {
      const before = codexAllowedFolders();
      codexFoldersAllowedThisRun.delete(folder);
      withdrawCodexLayerFolder(folder);
      if (before.includes(folder)) deps.hive.appendLog({ kind: 'codex-folder-withdrawn', folder });
    }
    return codexAllowedFolders();
  });
  /** Batch 4: "Set up manually", from the failed install card or the sign in
   *  panel. */
  ipcMain.handle('pty:cliSetupManual', (_evt, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    return openManualSetup(id);
  });
  /** Batch 2: "Sign in again" after a login that did not finish. */
  ipcMain.handle('pty:cliSetupLogin', (_evt, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    const setup = pendingCliSetup.get(id);
    if (!setup || setup.state.phase !== 'signin' || setup.state.login === 'running' || !setup.state.loginCommand) return { ok: false, error: 'nothing-to-run' };
    runLoginStep(id);
    return { ok: true };
  });
  ipcMain.handle('pty:sleepScreen', (_evt, id: unknown) => {
    if (typeof id !== 'string' || deps.ptyManager.info(id)) return '';
    const snap = deps.roster.read();
    const card = [...(snap?.agents ?? []), ...(snap?.restorable ?? [])].find((r) =>
      !!r && typeof r === 'object' && ((r as { ptyId?: string }).ptyId === id || (r as { id?: string }).id === id)) as { id: string } | undefined;
    const root = deps.hive.root();
    if (!root || !card || !deps.hive.registry().agents[card.id]?.sleeping) return '';
    try { return readFileSync(join(root, 'agents', card.id, 'sleep-screen.ansi'), 'utf8').slice(-256_000); } catch { return ''; }
  });
  ipcMain.handle('pty:write', async (_evt, id: string, data: string, wake = true) => {
    if (typeof id !== 'string' || typeof data !== 'string') return { ok: false, error: 'invalid args' };
    // I2 part 2: a line the person submits to the CLI means they are at its
    // prompt, past any sign in; the watcher stops reading this pty (unless its
    // ask is still open: they may be typing the code in the terminal).
    if (/[\r\n]/.test(data)) deps.loginWatcher.pastLogin(id);
    const agentId = deps.ptyToAgent.get(id) ?? Object.values(deps.hive.registry().agents).find((a) => a.id === id)?.id
      ?? (deps.roster.read()?.agents as Array<{ id: string; ptyId?: string }> | undefined)?.find((a) => a.ptyId === id)?.id;
    if (agentId && data && wake) { await deps.agentDemand.wake(agentId); deps.agentDemand.touch(agentId); }
    return deps.ptyManager.write(id, data);
  });
  ipcMain.handle('pty:resize', (_evt, id: string, cols: number, rows: number) => {
    if (typeof id !== 'string' || typeof cols !== 'number' || typeof rows !== 'number') return { ok: false, error: 'invalid args' };
    return deps.ptyManager.resize(id, cols, rows);
  });
  ipcMain.handle('pty:redraw', (_evt, id: string) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    return deps.ptyManager.redraw(id);
  });
  ipcMain.handle('pty:kill', (_evt, id: string, why?: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
    // ONE channel carries a person's Stop, a Restart, the automatic revive after
    // sleep and the theme switch, and it used to give all of them one reason. The
    // renderer now says which. It can only make the teardown SAFER: anything it
    // sends that is not a known safer reason is a person (reasonFromRenderer).
    const reason = reasonFromRenderer(why);
    // Kill the process, then run the shared lifecycle teardown (archive the agent,
    // remove its isolated worktree, drop the maps). teardownPty is idempotent, so
    // node-pty firing onExit once the child actually dies is a harmless no-op.
    const res = deps.ptyManager.kill(id);
    teardownPty(id, reason);
    // A Stop or Restart during install or sign in ends that setup too; a later
    // spawn under this id starts from the card again if the CLI is still missing.
    pendingInstallRelaunch.delete(id);
    endCliSetup(id);
    agentRuns.delete(id);
    endCodexHold(id);
    return res;
  });
  ipcMain.handle('pty:list', () => deps.ptyManager.list());
  /** How each agent that ended on its own in this run ended, for a window
   *  that reloaded. One with a live terminal again is left out. */
  ipcMain.handle('hive:endedAgents', () => {
    const live = new Set(deps.ptyToAgent.values());
    return [...deps.endedAgents].filter(([agentId]) => !live.has(agentId)).map(([agentId, e]) => ({ agentId, ...e }));
  });
  ipcMain.on('terminal:probe:reply', (_evt, msg: { id?: unknown } | undefined) => deps.terminalProbes.reply(msg?.id, msg));
  /** The sources a window may submit under (ptySubmit.ts SubmitSource). */
  const SUBMIT_SOURCES: ReadonlySet<string> = new Set<SubmitSource>(['queue', 'seed', 'god-boot', 'nudge', 'remote-control']);
  ipcMain.handle('pty:submit', async (_evt, req: unknown) => {
    const r = (req ?? {}) as Record<string, unknown>;
    if (typeof r.ptyId !== 'string' || typeof r.text !== 'string' || typeof r.provider !== 'string'
        || typeof r.source !== 'string' || !SUBMIT_SOURCES.has(r.source)) return { ok: false, error: 'invalid args' };
    try {
      const demandId = deps.ptyToAgent.get(r.ptyId) ?? (typeof r.agentId === 'string' ? r.agentId : undefined);
      if (demandId && r.source !== 'seed') { await deps.agentDemand.wake(demandId); deps.agentDemand.touch(demandId); }
      // Noted before the submit, which waits for the prompt it is matched to.
      const typedBy = deps.ptyToAgent.get(r.ptyId) ?? (typeof r.agentId === 'string' ? r.agentId : undefined);
      // Who typed it, for the chat view's «who gave the work»: the submitter notes it as it types (chatRecorder.ts).
      let chatWho: Pick<PtySubmitRequest, 'person' | 'mail' | 'groupId' | 'sendId'> = {};
      if (typedBy && r.pressOnly !== true) {
        const inbox = deps.hive.inbox(typedBy);
        const person = r.person === true || wakeCarriesPersonMail(r.text, inbox);
        deps.founderTurns.noteTyped(typedBy, r.text, person, Date.now());
        // A person's queued send: its id, and its chat group when it went to one, for the chat view's reply tags.
        const send = r.person === true && typeof r.sendId === 'string' && r.sendId
          ? { sendId: r.sendId, ...(typeof r.groupId === 'string' && GROUP_ID_RE.test(r.groupId) ? { groupId: r.groupId } : {}) }
          : {};
        chatWho = { person, ...send };
        // A wake's mail is the inbox mail it names. The chat's part, so it never stops the send.
        try {
          const named = wakeIds(r.text);
          const ids = new Set([...named.filed, ...named.yours]);
          chatWho = { ...chatWho, mail: inbox.filter((m) => ids.has(m.id)).map((m) => ({ from: m.from, subject: m.subject })) };
        } catch (e) { noteFailure('chat.mail', e); }
      }
      const result = await deps.ptySubmitter.submit({
        ptyId: r.ptyId,
        // The id its hooks arrive under, which proof is looked up by.
        agentId: deps.ptyToAgent.get(r.ptyId) ?? (typeof r.agentId === 'string' ? r.agentId : undefined),
        provider: r.provider as AgentProvider,
        text: r.text,
        source: r.source as SubmitSource,
        settleMs: typeof r.settleMs === 'number' && r.settleMs >= 0 ? Math.min(r.settleMs, 10_000) : undefined,
        pressOnly: r.pressOnly === true,
        idle: r.idle !== false,
        ...(typeof r.ref === 'string' && r.ref ? { ref: r.ref } : {}),
        ...chatWho
      });
      // 0.5.6: a typed wake's mail is filed when the turn it started ends.
      deps.wakeFiling.noteTyped(deps.ptyToAgent.get(r.ptyId) ?? (typeof r.agentId === 'string' ? r.agentId : undefined), r.text, result, r.pressOnly === true);
      // And the clear on a switch of work is told what it was: a hand off
      // request, the clear, or a wake (shared/switchClear.ts).
      switchClear.noteTyped(
        deps.ptyToAgent.get(r.ptyId) ?? (typeof r.agentId === 'string' ? r.agentId : undefined),
        typedKind(r.text, switchClearCommand(r.provider as AgentProvider)), result.outcome, r.pressOnly === true
      );
      // A Codex file too large is done once its clear went in: one line in the
      // log, and that file is never cleared again (shared/codexSizeClear.ts).
      const rotatedAgent = deps.ptyToAgent.get(r.ptyId) ?? (typeof r.agentId === 'string' ? r.agentId : undefined);
      const rotatedBytes = codexSize.noteTyped(
        rotatedAgent, typedKind(r.text, switchClearCommand(r.provider as AgentProvider)), result.outcome, r.pressOnly === true
      );
      if (rotatedAgent && rotatedBytes !== null) {
        try { deps.hive.appendLog({ kind: 'codex-session-rotated', agentId: rotatedAgent, bytes: rotatedBytes }); } catch { /* hive not bootstrapped yet */ }
      }
      // A clear the orchestrator asked for is done once its clear went in, and
      // every clear the app asked a hand off for keeps what the agent knew in its
      // last-session.md (shared/askedClear.ts, shared/lastSession.ts).
      const typed = typedKind(r.text, switchClearCommand(r.provider as AgentProvider));
      if (askedClear.noteTyped(rotatedAgent, typed, result.outcome, r.pressOnly === true)) {
        try { deps.hive.appendLog({ kind: 'clear-request-done', agentId: rotatedAgent }); } catch { /* hive not bootstrapped yet */ }
      }
      // A compact an agent asked for is done once any compact went in.
      if (askedCompact.noteTyped(rotatedAgent, typeof r.text === 'string' && isCompactionCommand(r.text), result.outcome, r.pressOnly === true)) {
        try { deps.hive.appendLog({ kind: 'compact-request-done', agentId: rotatedAgent }); } catch { /* hive not bootstrapped yet */ }
      }
      const save = clearHistory.noteTyped(rotatedAgent, typed, result.outcome, r.pressOnly === true, () => {
        const reason = typeof r.text === 'string' ? handoffReason(r.text) : null;
        return reason && rotatedAgent
          ? { reason, work: switchClear.state(rotatedAgent)?.onWork, transcriptPath: deps.hookServer.transcriptPath(rotatedAgent) }
          : null;
      });
      if (rotatedAgent && save) void saveLastSession(rotatedAgent, save);
      return { ok: true, result };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  /** The cross on a queued row: a send main already has for it is never typed or pressed from now on
   *  (PtySubmitter.withdraw). Takes the queued message's id only. */
  ipcMain.handle('pty:withdraw', (_evt, ref: unknown) => (typeof ref === 'string' && ref ? deps.ptySubmitter.withdraw(ref) : false));
}
