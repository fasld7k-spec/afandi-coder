/**
 * WINDOWS STARTS NO COMMAND LINE LONGER THAN 32,767 CHARACTERS (CreateProcess, the terminating
 * null included). node-pty creates the pseudo console first and only then calls CreateProcess, so
 * an over-long start throws "Cannot create process, error code: 206", leaves a headless conhost
 * behind, and tells the window nothing it can act on. 9 Dec 2026: the manager's --append-system-prompt
 * grew to ~32,000 characters and his start line to ~35,800, so he stopped starting at all.
 *
 * The line is measured the way node-pty builds it (its own argsToCommandLine), before the spawn.
 * No electron import, so the tests load it as plain node.
 */

/** CreateProcess's lpCommandLine limit, in characters, the terminating null included. */
export const WINDOWS_COMMAND_LINE_MAX = 32767;

type ArgsToCommandLine = (file: string, args: string[] | string) => string;

let joinLine: ArgsToCommandLine | null | undefined;
function nodePtyJoin(): ArgsToCommandLine | null {
  if (joinLine === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      joinLine = (require('node-pty/lib/windowsPtyAgent') as { argsToCommandLine?: ArgsToCommandLine }).argsToCommandLine ?? null;
    } catch { joinLine = null; }
  }
  return joinLine;
}

/** The command line node-pty would hand CreateProcess; null when it cannot be measured. */
export function windowsCommandLine(file: string, args: string[] | string): string | null {
  const join = nodePtyJoin();
  if (!join) return null;
  try { return join(file, args); } catch { return null; }
}

/** Why Windows would refuse this start, or null when it fits (or cannot be measured). */
export function windowsCommandLineRefusal(file: string, args: string[] | string): string | null {
  const line = windowsCommandLine(file, args);
  if (line === null || line.length < WINDOWS_COMMAND_LINE_MAX) return null;
  return `the start command is ${line.length} characters long and Windows starts nothing longer than ${WINDOWS_COMMAND_LINE_MAX - 1}; shorten the agent's prompt or arguments`;
}
