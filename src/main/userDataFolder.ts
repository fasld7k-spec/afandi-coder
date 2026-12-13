/**
 * WHERE THE OWNER'S DATA STAYS (rename to Afandi Coder, 2026-12-09).
 *
 * Electron names its per user data folder after the app: `productName` in the
 * app's package.json when it has one, else `name`. The packaged package.json
 * carries only `"name": "munder-difflin"`, so every install so far keeps
 * config.json, the stores, the logs and the floor records in
 * `%APPDATA%\munder-difflin` (macOS `~/Library/Application Support/munder-difflin`).
 *
 * The app is now shown as "Afandi Coder". If a later change ever adds a
 * productName to package.json, or renames the package, Electron would quietly
 * open an empty folder and the owner would see a fresh install. So the folder
 * is pinned by name here, once, before anything reads the config. No electron
 * import, so the tests load it as plain node.
 */
import { join } from 'node:path';

/** The data folder's name. Never change it: it holds the owner's data. */
export const USER_DATA_DIR_NAME = 'munder-difflin';

/** `<appData>/munder-difflin`, the folder every install has used. */
export function pinnedUserDataPath(appData: string): string {
  return join(appData, USER_DATA_DIR_NAME);
}

/**
 * Whether to pin. A run started with Chromium's own `--user-data-dir` keeps
 * what it asked for; the dev MD_USER_DATA switch and a floor's `--floor-data`
 * move the folder later in index.ts, after this pin, so they still win.
 */
export function shouldPinUserData(hasUserDataDirSwitch: boolean): boolean {
  return !hasUserDataDirSwitch;
}
