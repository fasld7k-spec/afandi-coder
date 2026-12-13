/** What happens when an agent's process exits: the PTY exit handler (split out of main/index.ts). */
import { inferAgentProvider, installInfoForProvider, providerPreset } from '../shared/agentProvider';
import { installerTail } from '../shared/cliMissing';
import { installEndStillWanted, loginCommandLine, offerSignInAfterExit, type CliSetupState } from '../shared/cliSetup';
import { freshAfterFailedResume, freshOrSignIn, resumeRefusal, withoutResume } from '../shared/resumeRetry';
import { pendingCliSetup, sendCliSetup, closeLoginModal, pendingInstallRelaunch, pendingCliMissing, runLoginStep, endCliSetup, sendCliMissing, agentRuns } from './cliSetupFlow';
import { reportTempEndedByItself, teardownPty } from './workerTeardown';
import { liveWebContents } from './windows';
import { spawnAgentCore, accountPtyExited } from './agentStart';
import type { MainContext } from './index';

/** What this module reads of index.ts's state (index.ts `mainContext`). */
type PtyExitDeps = Pick<MainContext, 'endedAgents' | 'hive' | 'launchEnvReady' | 'liveWorkers' | 'loginWatcher' | 'ptyManager' | 'ptyToAgent'>;

export function installPtyExitHandler(deps: PtyExitDeps): void {
  // A natural PTY exit must run the same teardown as an explicit kill — EXCEPT when
  // the PTY was the missing-CLI installer: a clean exit there means the engine CLI was
  // just installed, so auto restart-and-continue by re-running the SAME spawn into the
  // SAME pty/window (no user click). Provider-agnostic. Idempotent by construction: the
  // relaunch carries `noAutoInstall`, so the installer can never fire (let alone loop) a
  // second time — a binary that's somehow still missing just spawns and exits normally.
  deps.ptyManager.setExitHandler((id, exitCode, info) => {
    // A start that ended before its first API round trip frees its Claude account for the next start at once
    // (accountStartGate.ts). Before teardown, which drops the pty->agent mapping.
    try { accountPtyExited(deps.ptyToAgent.get(id) ?? id); } catch (e) { console.error('[pty] account gate:', e); }
    // Record an ABNORMAL death before teardown — teardownPty drops the
    // pty->agent mapping, so after it runs we can no longer say WHOSE process
    // died. Only abnormal exits are recorded (recordAgentExit returns early on a
    // clean one), so this adds no noise to a normal archive.
    try {
      const dyingAgent = deps.ptyToAgent.get(id);
      if (dyingAgent) {
        deps.hive.recordAgentExit(dyingAgent, {
          exitCode,
          signal: info?.signal,
          tail: info?.tail,
          command: info?.command
        });
      }
    } catch (e) { console.error('[pty] recordAgentExit failed:', e); }

    // Batch 2: the login step's own process ended. Exit 0 means the sign in
    // finished and Start may be pressed; anything else offers Sign in again.
    // Not an agent, so nothing below (archive, teardown, run ended) applies.
    const inSetup = pendingCliSetup.get(id);
    // Batch 4: the manual terminal's shell ended (the person typed exit). The
    // panel stays: they may still press Start, which is what they came for.
    if (inSetup && inSetup.state.phase === 'manual') return;
    if (inSetup && inSetup.state.phase === 'signin' && inSetup.state.login === 'running') {
      inSetup.state = { ...inSetup.state, login: exitCode === 0 ? 'done' : 'failed' };
      sendCliSetup(id, inSetup.owner, inSetup.state);
      deps.loginWatcher.forget(id);
      // The sign in modal must not outlive the login it came from: its link is
      // dead once the process is gone.
      closeLoginModal(id, inSetup.owner, exitCode === 0 ? 'success' : 'failure');
      return;
    }
    const pending = pendingInstallRelaunch.get(id);
    if (pending) {
      void (async (): Promise<void> => {
        // Activation funnel: did the auto-installer actually complete? A non-zero exit
        // is the Linux-installer-cannot-finish-unattended signal that used to be silent.
        const provider = pending.opts.provider ?? inferAgentProvider(pending.opts.command, undefined);
        // A zero exit is only half the proof: the binary must now resolve too (an
        // install into a prefix that is not on PATH, or a Windows installer whose
        // script cannot carry its exit code, both end at 0 with no CLI).
        // A native installer (kimi, grok) puts its binary in its own folder and
        // adds that to the rc files, which the PATH read at app start never saw:
        // look again from scratch before deciding (batch 4).
        // The fresh look is a login shell in the background (0.5.5, Plan G): wait
        // for its PATH here, so the check below sees what the installer added.
        if (exitCode === 0) { deps.ptyManager.forgetLookups(); await deps.launchEnvReady(); }
        // The person may have pressed Stop or Restart, or gone to manual setup,
        // during that wait. Each of those disarms the install: nothing starts.
        if (!installEndStillWanted({
          armed: pending,
          armedNow: pendingInstallRelaunch.get(id),
          guided: !!pending.opts.guidedSetup,
          setupPhase: pendingCliSetup.get(id)?.state.phase
        })) return;
        // Consumed here, so it can never loop installs.
        pendingInstallRelaunch.delete(id);
        if (exitCode === 0 && deps.ptyManager.isCommandAvailable(pending.bin)) {

          pendingCliMissing.delete(id); // the card's job is done (I2)
          if (!pending.opts.guidedSetup) {
            // Nobody pressed Install (a god dispatched worker, a voice hire), so
            // nobody is there to sign in or press start: re-arm the grid and start
            // the agent at once, as before batch 2.
            const wc = (pending.owner && !pending.owner.isDestroyed()) ? pending.owner : liveWebContents();
            try { wc?.send(`pty:relaunch:${id}`); } catch { /* window gone */ }
            void spawnAgentCore({ ...pending.opts, noAutoInstall: true }, pending.owner);
            return;
          }
          // Batch 2 (founder, 24 Sep 2026): no automatic start. The install output
          // stays on the grid, the provider's own login runs under it in this same
          // terminal, and the agent starts only when the person presses "Setup
          // complete, start agent". The old relaunch cleared the installer's output
          // the moment it ended, and a CLI that was not signed in then failed or,
          // in Copilot's silent print mode, showed nothing at all.
          const state: CliSetupState = { phase: 'signin', provider, label: installInfoForProvider(provider).label, loginCommand: loginCommandLine(pending.bin, provider) };
          pendingCliSetup.set(id, { opts: pending.opts, owner: pending.owner, state });
          sendCliSetup(id, pending.owner, state);
          runLoginStep(id);
          return; // an install PTY has no agent/worktree to tear down
        }
        // Non-zero exit = install failed. The installer's own last lines stay on the
        // grid, and the card comes back over them with Try again (I2): the spawn is
        // kept so the button re-runs the same install, nothing is typed by hand.

        endCliSetup(id);
        sendCliSetup(id, pending.owner, null);
        const paused = pendingCliMissing.get(id);
        if (paused) {
          paused.state = { ...paused.state, failed: { exitCode: exitCode || 1, tail: installerTail(info?.tail) } };
          sendCliMissing(id, pending.owner, paused.state);
        }
        return;
      })().catch((e) => console.error('[pty] install end failed:', e));
      return;
    }
    /* `agent_run_ended` (0.5.1, Ryan's spec). Read BEFORE teardownPty drops the
       pty->agent mapping, and only for an agent PTY: an installer PTY (above)
       never maps to an agent, so an install exit is agent_install_finished and
       not a run. From `info`, ONLY `signal` and `startedAt` are read. `tail` is
       raw terminal output, `command` a command line and `cwd` a path, and none
       of them may reach telemetry (TELEMETRY.md); the duration is a coarse
       bucket, never raw ms. `provider` is the registry's, the same value
       agent_spawned carried. */
    // 0.5.3 feature 18: tell the floor. Until now a death reached the renderer only
    // as a per terminal `pty:exit:<id>` event, which nothing hears unless that
    // agent's terminal has been opened, so a worker nobody was looking at died in
    // silence. AFTER the installer branch above (a relaunch is not a death) and
    // BEFORE teardownPty drops the pty to agent mapping. A deliberate kill never
    // reaches this handler, so everything sent here ended on its own.
    // Batch 2: was this an installed CLI that could not sign in? Read before the
    // teardown (which drops the mapping). Only for a person's agent: a god
    // dispatched worker has nobody to press Sign in, and the orchestrator has
    // its own restart. Nothing is restarted here; the panel waits for a person.
    const run = agentRuns.get(id);
    agentRuns.delete(id);
    let signInOffer: { line: string | null } | null = null;
    if (run && deps.ptyToAgent.has(id) && !run.opts.hive?.isGod && !deps.liveWorkers.has(id)) {
      const o = offerSignInAfterExit({ provider: run.provider, exitCode: exitCode ?? 0, signal: info?.signal, ranMs: Date.now() - run.startedAt, tail: info?.tail ?? '' });
      if (o.offer) signInOffer = { line: o.line };
    }
    // This run attached a resume and exited with a code within the
    // launch window, or on the CLI's own refusal line however long a popup held it
    // open (0.5.8 blocker, 8 Nov 2026), so it never resumed anything. Start the
    // SAME agent again with no resume rather than leave it dead or count it toward
    // the crash loop hold. Every engine (founder 12 Nov 2026: an OpenCode
    // agent looped on "Invalid session ID" at every Restart). Cannot loop: the
    // fresh spawn carries `resume: false` and an argv with no resume in it, and
    // the refused id is never offered to a restart again. A temp is left to its
    // own report: it never resumes, and its asker is told it ended.
    // Before the sign in panel, which any non zero exit in the first
    // minute is offered and a refused resume always is (RC2, the founder's Angela:
    // "Invalid session ID", exit 1 after 20 s and 12 s, left on the panel). The
    // panel stays first only for a named sign in failure (freshOrSignIn).
    const resumeFailed = !!run && deps.ptyToAgent.has(id) && !deps.liveWorkers.has(id)
      && freshAfterFailedResume({ resumed: run.resumed === true, exitCode, ranMs: Date.now() - run.startedAt, tail: info?.tail });
    const freshResume = freshOrSignIn({ resumeFailed, signIn: signInOffer, tail: info?.tail }) === 'fresh';
    if (freshResume) signInOffer = null;
    try {
      const goneAgent = deps.ptyToAgent.get(id);
      // printMode: a clean exit of a print mode run is "Finished its task".
      // A refused resume is not a death: the same agent starts again below, and
      // the floor is told that instead (`hive:agentStartedFresh`), never Crashed.
      if (goneAgent && !freshResume) {
        // A temp is torn down for good; only a person's agent waits on the floor for Restart.
        if (!deps.liveWorkers.has(id)) deps.endedAgents.set(goneAgent, { exitCode, signal: info?.signal, ...(run?.printMode ? { printMode: true } : {}), at: Date.now() });
        liveWebContents()?.send('hive:agentExited', { agentId: goneAgent, exitCode, signal: info?.signal, ...(run?.printMode ? { printMode: true } : {}) });
      }
    } catch { /* window torn down */ }
    // 0.5.6: a temp that ended by itself tells whoever is waiting on it. Before
    // the teardown, which drops its record; a throw here must not cost that.
    try {
      const endedTemp = deps.liveWorkers.get(id);
      if (endedTemp) reportTempEndedByItself(endedTemp, exitCode, info?.signal);
    } catch (e) { console.error('[worker] report of a temp that ended by itself failed:', e); }
    // The ONE caller where nobody chose this: the process ended on its own. A
    // run offered the sign in panel is about to start again in the same folder,
    // so its worktree is kept and still tracked, as for a revive.
    // Read before the teardown, which forgets both.
    const endedOnItsOwn = deps.liveWorkers.has(id) ? undefined : deps.ptyToAgent.get(id);
    if (signInOffer || freshResume) teardownPty(id, 'revive');
    else teardownPty(id, 'exit');
    // 0.5.8: a run that ended on its own soon after starting counts toward the
    // crash loop guard (src/shared/agentLive.ts). Not for a temp or a revive.
    if (!signInOffer && !freshResume && endedOnItsOwn && run && deps.hive.enabled()) {
      try { deps.hive.noteEndedOnItsOwn(endedOnItsOwn, Date.now() - run.startedAt); } catch (e) { console.error('[hive] quick exit count failed:', e); }
    }
    if (freshResume && run) {
      const refusal = resumeRefusal(info?.tail);
      console.warn(`[resume] ${id}: the ${run.provider} resume was refused (code ${exitCode ?? 'unknown'}${refusal ? `, ${refusal}` : ''}); starting a fresh session in the same folder`);
      const agentId = run.opts.hive?.id;
      if (agentId && run.resumedSession) {
        try { deps.hive.refuseSession(agentId, run.resumedSession); } catch (e) { console.error('[resume] could not mark the refused session:', e); }
      }
      const wc = (run.owner && !run.owner.isDestroyed()) ? run.owner : liveWebContents();
      // The terminal clears the refusal and says, in one quiet line, that it started fresh.
      try { wc?.send(`pty:relaunch:${id}`, { startedFresh: true }); } catch { /* window gone */ }
      if (agentId) { try { liveWebContents()?.send('hive:agentStartedFresh', { agentId }); } catch { /* window gone */ } }
      void spawnAgentCore({ ...run.opts, args: withoutResume(run.opts.args ?? [], providerPreset(run.provider)), resume: false, requireResume: false, resumeSessionId: undefined }, run.owner)
        .catch((e) => console.error('[resume] the fresh start after a refused resume failed:', e));
    }
    if (signInOffer && run) {
      const bin = run.opts.command.trim().split(/\s+/)[0] || run.opts.command;
      const state: CliSetupState = {
        phase: 'signin', provider: run.provider, label: installInfoForProvider(run.provider).label,
        loginCommand: loginCommandLine(bin, run.provider), cause: 'exit',
        ...(signInOffer.line ? { authLine: signInOffer.line } : {})
      };
      pendingCliSetup.set(id, { opts: run.opts, owner: run.owner, state });
      sendCliSetup(id, run.owner, state);
    }
  });
}
