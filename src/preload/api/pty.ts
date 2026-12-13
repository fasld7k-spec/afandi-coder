import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AgentProvider } from '../../shared/agentProvider';
import type { LoginEvent } from '../../shared/cliLogin';
import type { CliMissingState } from '../../shared/cliMissing';
import type { CliSetupState } from '../../shared/cliSetup';
import type { CodexHeldState, CodexWaitingFolder } from '../../shared/codexFolders';
import type { SubmitResult } from '../../shared/providerAutomation';
import type { PtyExit, SpawnPtyOptions } from '../index';

/** Agent terminals: spawn, write, resize, kill, their events, and the CLI install / sign in cards. Part of `window.cth` (see ../index.ts). */
export const ptyApi = {
  // ─── PTY ─────────────────────────────────────────────────────────────────
  /** `cwd` in the result is the TILDE-EXPANDED absolute path main actually spawned
   *  into — the renderer stores that, not the raw `~/…` the user typed. */
  /** `cliMissing` (I2, 0.5.3): the engine binary is not installed, nothing was
   *  spawned, and the terminal draws the card; the agent still exists. */
  /** `codexFolders`: a hive Codex start held, nothing spawned,
   *  until the person allows these project `.codex` folders (codexAllowFolder). */
  spawnPty: (opts: SpawnPtyOptions): Promise<{ ok: boolean; error?: string; cwd?: string; worktreePath?: string; resumeNotFound?: boolean; resumed?: boolean; seedPrompt?: string; cliMissing?: CliMissingState; codexFolders?: string[] }> =>
    ipcRenderer.invoke('pty:spawn', opts),
  /** Allow the folders this pty's held Codex start named, and start
   *  it. The result is the spawn's. */
  codexAllowFolder: (id: string): Promise<{ ok: boolean; error?: string; cwd?: string; worktreePath?: string; resumeNotFound?: boolean; resumed?: boolean; seedPrompt?: string; cliMissing?: CliMissingState; codexFolders?: string[] }> =>
    ipcRenderer.invoke('codex:allowFolder', id),
  /** This pty's Codex start is held for these folders (the card over
   *  the terminal), or null once it is allowed, stopped or no longer needed. */
  onCodexHeld: (id: string, cb: (state: CodexHeldState | null) => void): (() => void) => {
    const channel = `pty:codex-folders:${id}`;
    const listener = (_e: IpcRendererEvent, state: CodexHeldState | null) => cb(state);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  /** The held card for a terminal opened after the push above. */
  codexHeldFolders: (id: string): Promise<CodexHeldState | null> =>
    ipcRenderer.invoke('codex:heldFolders', id),
  /** Settings, Engines & Models: the Codex folders allowed so far. */
  codexAllowedFolders: (): Promise<string[]> => ipcRenderer.invoke('codex:allowedFolders'),
  /** Withdraw one folder's OK (from each agent's next start); resolves to the list left. */
  codexWithdrawFolder: (folder: string): Promise<string[]> => ipcRenderer.invoke('codex:withdrawFolder', folder),
  /** Folders a start with no card (a temp, a voice hire) waits on,
   *  each with its OK key and what the card would show. */
  codexWaitingFolders: (): Promise<CodexWaitingFolder[]> => ipcRenderer.invoke('codex:waitingFolders'),
  /** Allow one waiting folder by its `folder` key; anything not on the list is
   *  'not-waiting'. Starts nothing: whoever asked starts the agent again. */
  codexAllowWaitingFolder: (folder: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('codex:allowWaitingFolder', folder),
  /** The card's button: run the install the card named in this terminal, or
   *  check again for a CLI installed by hand. The pty restarts alone. */
  installCli: (id: string): Promise<{ ok: boolean; error?: string; cliMissing?: CliMissingState }> =>
    ipcRenderer.invoke('pty:installCli', id),
  sleepScreen: (id: string): Promise<string> => ipcRenderer.invoke('pty:sleepScreen', id),
  writePty: (id: string, data: string, wake = true): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:write', id, data, wake),
  resizePty: (id: string, cols: number, rows: number): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:resize', id, cols, rows),
  redrawPty: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:redraw', id),
  /** `why` tells main who is ending it (0.5.3). Leave it out for a person
   *  stopping the agent. 'restart' and 'revive' keep the agent's worktree, since
   *  it is about to be started in it again; 'sweep' is a bulk teardown;
   *  'archive' is a person archiving the agent, which asks git so a work folder with
   *  uncommitted changes is kept. Main treats anything else as a person, so this
   *  can only make a kill safer. */
  killPty: (id: string, why?: 'restart' | 'revive' | 'sweep' | 'archive'): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:kill', id, why),
  listPtys: (): Promise<Array<{
    id: string;
    cwd: string;
    command: string;
    pid: number;
    lastOutputAt: number;
    hasOutput: boolean;
    /** The process grid (autosend, 0.5.5). */
    cols?: number;
    rows?: number;
  }>> =>
    ipcRenderer.invoke('pty:list'),
  /** Type a message into an agent's terminal and submit it, through main's
   *  one serial submitter per terminal (autosend, 0.5.5). `ok: false` means the
   *  terminal is gone, never became ready, or a write failed. */
  submitToPty: (req: {
    ptyId: string;
    agentId?: string;
    provider: AgentProvider;
    text: string;
    source: 'queue' | 'seed' | 'god-boot' | 'remote-control';
    settleMs?: number;
    pressOnly?: boolean;
    idle?: boolean;
    /** A person's words (QueuedMessage.person), for main/founderTurn.ts. */
    person?: boolean;
    /** The queued message's id, which the cross on its row withdraws. */
    ref?: string;
    /** A person's queued send: its id (the queued id), for the chat view. */
    sendId?: string;
    /** That send's chat group (`GR-XXXX`), when it went to one. */
    groupId?: string;
  }): Promise<{ ok: boolean; error?: string; result?: SubmitResult; sent?: true }> =>
    ipcRenderer.invoke('pty:submit', req),
  /** The cross on a queued row: main never types or presses a send it already has for that message. */
  withdrawPtySubmit: (ref: string): Promise<boolean> => ipcRenderer.invoke('pty:withdraw', ref),
  /** Main asks about one terminal while it submits: its screen (only when the
   *  terminal's grid equals the process grid `cols` by `rows`) and whether a
   *  person's draft or menu holds it. The answer goes back with the same id. */
  onTerminalProbe: (cb: (req: { ptyId: string; cols: number; rows: number }) => { lines: string[] | null; safe: boolean; pooled: boolean }): (() => void) => {
    const listener = (_e: IpcRendererEvent, req: { id: number; ptyId: string; cols: number; rows: number }) => {
      let out: { lines: string[] | null; safe: boolean; pooled: boolean } | null = null;
      try { out = cb(req); } catch { out = null; }
      ipcRenderer.send('terminal:probe:reply', { id: req.id, ...(out ?? { lines: null, safe: false, pooled: true }) });
    };
    ipcRenderer.on('terminal:probe', listener);
    return () => ipcRenderer.removeListener('terminal:probe', listener);
  },
  /** Main typed the first byte of a submit into this terminal: the send has left the queue's wait. */
  onPtyBegan: (cb: (ptyId: string) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, v: { ptyId?: unknown } | undefined) => { if (typeof v?.ptyId === 'string') cb(v.ptyId); };
    ipcRenderer.on('pty:began', listener);
    return () => ipcRenderer.removeListener('pty:began', listener);
  },
  /** This window went off screen or came back (floor pause, 0.5.5): main sends
   *  it on minimize, restore, hide, show and focus, to this window only. */
  onWindowVisibility: (cb: (v: { hidden: boolean }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, v: { hidden: boolean }) => cb(v);
    ipcRenderer.on('window:visibility', listener);
    return () => ipcRenderer.removeListener('window:visibility', listener);
  },
  /** The first read of this window's visibility. Subscribe first, then ask. */
  getWindowVisibility: (): Promise<{ hidden: boolean }> => ipcRenderer.invoke('window:getVisibility'),
  /** The last lines of one terminal for voice Michael (0.5.2). `rows` is what
   *  the renderer's terminal drew for this pty, or empty to let main read the
   *  pty's raw tail; main redacts and scrubs before answering. */
  voiceTerminal: (ptyId: string, rows: string[], lines?: number): Promise<{ ok: boolean; lines: string[]; source: 'screen' | 'stream' | 'none' }> =>
    ipcRenderer.invoke('voice:terminal', ptyId, rows, lines),
  /** Resolve a Claude session id to the cwd it originally ran in (Add Agent
   *  resume auto-fill), or null if the id is invalid/unknown. */
  resolveSessionCwd: (sessionId: string): Promise<string | null> =>
    ipcRenderer.invoke('session:resolveCwd', sessionId),
  onPtyData: (id: string, cb: (data: string) => void): (() => void) => {
    const channel = `pty:data:${id}`;
    const listener = (_e: IpcRendererEvent, data: string) => cb(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  onPtyExit: (id: string, cb: (info: PtyExit) => void): (() => void) => {
    const channel = `pty:exit:${id}`;
    const listener = (_e: IpcRendererEvent, info: PtyExit) => cb(info);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  /** Fires when an agent is auto restart-and-continued into this SAME pty after a
   *  first-time engine-CLI install. The terminal should re-arm in place (clear the
   *  "process exited" line + re-enable input) so the relaunched CLI paints clean.
   *  `startedFresh`: the CLI refused its resume and the agent starts again with
   *  no session (shared/resumeRetry.ts). */
  onPtyRelaunch: (id: string, cb: (info?: { startedFresh?: boolean }) => void): (() => void) => {
    const channel = `pty:relaunch:${id}`;
    const listener = (_e: IpcRendererEvent, info?: { startedFresh?: boolean }) => cb(info?.startedFresh === true ? { startedFresh: true } : undefined);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  /** I2 part 2: the CLI in this pty printed its sign in prompt (a link, a
   *  code, a paste back, a key), or the sign in ended. */
  onPtyLogin: (id: string, cb: (e: LoginEvent) => void): (() => void) => {
    const channel = `pty:login:${id}`;
    const listener = (_e: IpcRendererEvent, e: LoginEvent) => cb(e);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  /** The modal's buttons. open-link opens the link MAIN read from the CLI,
   *  never one the renderer hands over; paste writes a code into the pty;
   *  dismiss closes the modal for this ask. */
  loginAct: (id: string, action: 'open-link' | 'paste' | 'dismiss', text?: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:loginAct', { id, action, text }),
  /** I2: this pty's engine CLI is not installed (or its install just failed);
   *  the terminal draws the card instead of a dead prompt. */
  onPtyCliMissing: (id: string, cb: (state: CliMissingState) => void): (() => void) => {
    const channel = `pty:cli-missing:${id}`;
    const listener = (_e: IpcRendererEvent, state: CliMissingState) => cb(state);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  /** F3: the push above misses a terminal that was not listening yet (an agent
   *  respawned at app start, a screen opened later). The pool asks once at
   *  acquire whether this pty is paused at the card. */
  cliMissingState: (id: string): Promise<CliMissingState | null> =>
    ipcRenderer.invoke('pty:cliMissingState', id),
  /** Batch 2: installing, or signing in after the install. Null when setup is
   *  over (the agent started, the install failed back to the card). */
  onPtyCliSetup: (id: string, cb: (state: CliSetupState | null) => void): (() => void) => {
    const channel = `pty:cli-setup:${id}`;
    const listener = (_e: IpcRendererEvent, state: CliSetupState | null) => cb(state);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  cliSetupState: (id: string): Promise<CliSetupState | null> =>
    ipcRenderer.invoke('pty:cliSetupState', id),
  /** "Setup complete, start agent": discards the login terminal and starts
   *  the agent fresh into the same pty. */
  cliSetupStart: (id: string, mode?: 'anyway'): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:cliSetupStart', id, mode),
  /** "Sign in again" after a login that did not finish. */
  cliSetupLogin: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:cliSetupLogin', id),
  /** Batch 4: "Set up manually": a terminal with the agent's own environment
   *  and the provider's command in it (pty:cliSetupManual). */
  cliSetupManual: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:cliSetupManual', id),
};
