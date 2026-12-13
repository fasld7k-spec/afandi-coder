import { roleForHiveSpawn } from '@shared/agentRole';
import { restartCommandLine } from '@shared/agentRestart';
import { useStore, type Agent } from '@/store/store';
import { type AgentProvider, buildSpawnCommand, inferAgentProvider, providerPreset, tokenizeCommand } from '@/store/config';
import { acquireTerminal, disposeTerminal, resetTerminal } from './terminalPool';

export interface RestartAgentOptions {
  resume?: boolean;
  provider?: AgentProvider;
  /** Resume if we can, start fresh if we can't, instead of refusing.
   *  "Restart & Continue" wants the hard failure — continuing is the entire
   *  point, so silently starting a blank session would be worse than an
   *  error. A model change wants the soft one: the user asked to change
   *  model, and an agent with no recorded session still has to get one. */
  resumeOptional?: boolean;
  /** The exact line to run, from the agent's command box. Unset runs the
   *  agent's own saved line with the model set (restartCommandLine), or the
   *  line the picks give when there is none or the engine changes. */
  command?: string;
}

/**
 * Restart an agent's PTY in place (moved out of CommandCenterPanel so every
 * surface, the mission workspace's ⋯ Restart included, runs the same steps).
 * `resume:true` reattaches its prior conversation (`--resume <sessionId>`,
 * resolved in the main process from the hive registry by agent id): this is
 * "Restart & Continue", a clean re-draw of the TUI in a fresh process WITHOUT
 * losing the thread. With `resume` unset it is a model change that starts a
 * fresh session. Throws on failure; the caller shows the error.
 */
export async function restartAgent(a: Agent, model: string | undefined, opts: RestartAgentOptions = {}): Promise<void> {
  if (!a.ptyId) return;
  const updateAgent = useStore.getState().updateAgent;
  const cfg = await window.cth.getConfig();
  // Respawn on the same CLI this agent already runs on (inferred from its
  // command if not explicitly tagged) so an Antigravity/Codex worker stays
  // on its own binary. tokenizeCommand keeps quoted model labels one arg.
  // opts.provider overrides the inferred provider — used when changing GOD's engine.
  const previousProvider = inferAgentProvider(a.command, a.provider);
  const provider = opts.provider ?? previousProvider;
  let resume = opts.resume === true && provider === previousProvider;
  if (opts.resume && !resume && !opts.resumeOptional) {
    throw new Error('Cannot resume a session through a different provider.');
  }
  let resumeSessionId: string | undefined;
  if (resume) {
    // A precondition miss is fatal for an explicit "continue", and merely
    // means "start fresh" for an opportunistic one (see resumeOptional).
    const giveUpOnResume = (reason: string) => {
      if (!opts.resumeOptional) throw new Error(reason);
      resume = false;
      resumeSessionId = undefined;
    };
    const registry = await window.cth.hiveRegistry();
    resumeSessionId = registry.agents[a.id]?.sessionId;
    if (!resumeSessionId) {
      giveUpOnResume('No recorded session ID; current process was left running.');
    } else if (provider === 'claude' && !(await window.cth.resolveSessionCwd(resumeSessionId))) {
      giveUpOnResume('Session transcript not found; current process was left running.');
    }
  }
  // Capture the live grid before replacing anything. Restart & Continue
  // recreates only this agent's xterm; model changes retain the old
  // in-place reset behavior.
  const oldEntry = acquireTerminal(a.ptyId);
  let cols = oldEntry.term.cols || 100;
  let rows = oldEntry.term.rows || 30;
  try {
    oldEntry.fit.fit();
    cols = oldEntry.term.cols;
    rows = oldEntry.term.rows;
  } catch { /* host not sized yet */ }

  // 'restart': the person chose to restart, not to discard. Main keeps the
  // worktree and keeps tracking it, and the agent comes back IN it.
  const killed = await window.cth.killPty(a.ptyId, 'restart');
  // A pty that is ALREADY gone is the state this kill was trying to reach, so
  // it is not a failure. This is the single most common way to arrive at
  // "Restart & Continue": the session died on its own — a crash, or Ctrl-C
  // twice — main dropped it from the session map, and kill then answers
  // `no pty: <id>`. Treating that as fatal aborted before the respawn and
  // turned the one situation the button exists for into a dead end.
  if (!killed.ok && !/^no pty:/.test(killed.error ?? '')) {
    throw new Error(killed.error ?? 'Could not stop the current process.');
  }
  // 0.5.3 bug 22, the agent restart half. The resume path used to throw
  // this agent's terminal away HERE, before the spawn below that can still
  // fail (a refused resume throws after it too). Every one of those throws
  // then left a fresh blank xterm in the pool with the scrollback gone for
  // good (node-pty keeps none) and the label stuck on "recreating
  // terminal…": a pane that ignores the mouse because there is nothing on
  // it. The replacement is now created only once spawnPty has accepted it.
  // Ported from public PR #575 by TTAWDTT.
  if (!resume) {
    resetTerminal(a.ptyId);
  }
  // The box, not a rebuild from the picks: a rebuild threw a hand edit away
  // (founder, 24 Sep). Stored BEFORE the spawn, so an app restart starts on
  // the same line even if this one fails half way. With no box, the agent's own
  // line with the model set (shared/agentRestart.ts): a rebuild lost a wrapper
  // and started bare `agy` instead of Hoda 2's agy2.ps1 (meeting MT-C5DK).
  const command = opts.command ?? restartCommandLine(a.command, previousProvider, provider, model, buildSpawnCommand(cfg, model, provider));
  if (opts.command) updateAgent(a.id, { command: command.trim(), model });
  const [exe, ...args] = tokenizeCommand(command.trim());
  const hive = {
    id: a.id,
    name: a.name,
    cwd: a.cwd,
    provider,
    isGod: a.isGod,
    isAssistant: a.isAssistant,
    // Only when set: main keeps a registry flag the spawn does not carry (agentSpawn.ensureAgent).
    ...(a.isSecretary ? { isSecretary: true } : {}),
    role: roleForHiveSpawn(a)
  };
  const res = await window.cth.spawnPty({
    id: a.ptyId,
    cwd: a.worktreePath ?? a.cwd,
    command: exe,
    args,
    provider,
    cols,
    rows,
    hive,
    resume,
    resumeSessionId,
    // "Restart & Continue" wants the hard failure (see resumeOptional). A
    // model change must NOT ask for one: the checks above can only see the
    // registry's session id, and whether a session can really be reopened is
    // known in the main process — a Codex rollout has to be in some agent's
    // CODEX_HOME (spawnAgent). With requireResume the main process refused the
    // spawn outright, and the old process had already been killed, so a model
    // change on a Codex agent whose rollout had moved left the agent with NO
    // process at all. Without it the main process starts a fresh session, which
    // is what "resume if you can" asked for.
    requireResume: resume && opts.resumeOptional !== true
  });
  if (!res.ok) throw new Error(res.error ?? 'Restart failed.');
  const continued = resume && res.resumed === true;
  if (resume && !continued && opts.resumeOptional !== true) {
    throw new Error('Resume was refused; no replacement session was accepted.');
  }
  if (resume) {
    // The replacement is accepted, so NOW the old terminal can go. A blank
    // xterm can retain corrupt renderer/DOM/subscription state even after
    // its PTY is healthy, which is why the resume path replaces it at all.
    // The spawn answer beat the CLI's first frame, so no startup output is
    // missed, and the remount's attach asks the pty for a redraw for
    // anything it raced. Bump the key so React remounts only this agent's
    // terminal card.
    disposeTerminal(a.ptyId);
    acquireTerminal(a.ptyId);
    updateAgent(a.id, {
      terminalGeneration: (a.terminalGeneration ?? 0) + 1,
      status: 'idle',
      // An optional resume that came back fresh still owns this pty id, so
      // its terminal is remounted the same way; only the word changes.
      action: continued ? 'recreating terminal…' : 'starting a fresh session…'
    });
  }
  if (res.ok) {
    // Record the model even on a resume. A same-provider model change now
    // RESUMES the session (that is the point — you keep the conversation and
    // just swap the model), so "resume ⇒ the model is unchanged" stopped
    // being true. Skipping the patch left the live process on the new model
    // while the selector and the persisted agent kept the old one, and the
    // next restore relaunched the old command. `command` is the saved line with
    // the selected model set (above), so on a genuine no-change restart this is a no-op.
    // A successful respawn means the old process's exit no longer describes
    // this agent. Clear it here: agents that never send hook events (e.g. an
    // engine running under another Windows user) would otherwise keep a
    // stale "stopped · exit N" label forever.
    const patch = resume
      ? {
          command: command.trim(),
          provider,
          model,
          exit: undefined,
          status: 'idle' as const,
          action: continued ? 'continuing…' : 'started a fresh session'
        }
      : {
          command: command.trim(),
          provider,
          model,
          exit: undefined,
          status: 'idle' as const,
          action: provider === previousProvider ? 'restarting…' : `switching to ${providerPreset(provider).label}…`
        };
    updateAgent(a.id, patch);
  }
}
