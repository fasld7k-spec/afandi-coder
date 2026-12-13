# snap-screens: screenshots of Mission Control

`tools/snap-screens.cjs` starts the built app (`out/`) on a throwaway demo hive and saves PNGs
of the Mission Control shell for design review (redesign 2026-12, phase 6).

```sh
npm run build                          # once: the script runs out/main/index.js
npm run snap -- ./snaps                # or: node tools/snap-screens.cjs ./snaps
npm run snap -- ./snaps --views floor,palette --langs ar --themes dark --size 1920x1080
```

## What it makes

For every view and every language and theme, `<outDir>/<view>-<lang>-<theme>.png`:

| view       | how it gets there                                                          |
|------------|----------------------------------------------------------------------------|
| floor, board, inbox, projects, fleet, journal, machines | `cth.nav` in localStorage (`{view}`), then a reload |
| palette    | the floor, then Ctrl+K (a CDP key event; a synthetic `keydown` on `window` if no dialog appeared) |
| settings   | the floor, then `window.dispatchEvent(new CustomEvent('cth:open-settings'))`, App's one door into Settings |

The default is 9 views x ar/en x light/dark = 36 files. `manifest.json` in the same folder lists
each shot, how an overlay was opened, its size in bytes, and any error. Exit code 1 when the
app never came up or no shot worked.

Language and theme are the renderer's own localStorage keys (`cth.language`, `cth.theme`), set
over CDP on the page's origin before each reload, so every shot boots the way a person's window
would. `prefers-color-scheme` is emulated to match. Whatever opens by itself at boot (the
morning brief, a release note) is closed with two Escape presses before the capture.

## The run is sealed off

- **Temp user data**: `MD_USER_DATA=<tmp>/userData` (honoured by dev builds only; `electron .`
  from the repo is not packaged). Its own single instance lock, so it runs next to a real app.
- **Demo hive** in `<tmp>/home`: `hive/registry.json` (3 agents, no god), `hive/tasks.json`
  (4 cards: doing, blocked with one open question for the person with two options, todo with an
  Arabic title, done), `hive/projects.json` (1 project with all 3 agents), `hive/log.jsonl`,
  and `roster.json`. The config sets `onboardingComplete`, `openLastHiveOnLaunch` (no picker),
  `layout: 'mission'`, memory, notifications and reflection off.
- **No agent process is started.** `MD_NO_GOD=1` and `--no-god` keep the orchestrator off. The
  roster agents carry no `ptyId`, which `reconcileWithLivePtys` keeps as synthetic agents: they
  are seated and the demo loop animates them, and the automatic restore has nothing to start.
- The electron tree is killed (`taskkill /T /F` on Windows) and the temp folder deleted at the
  end. `--keep` leaves it and prints its path.

## Options

`--views`, `--langs`, `--themes` (comma lists), `--size WxH` (CSS px, default 1440x900),
`--scale` (device scale factor), `--settle ms` (wait after each load, default 3500),
`--timeout ms` (first window, default 120000), `--port` (default 9333), `--digits latin|arabic`
(written as `config.digits`), `--headless`, `--offscreen`, `--keep`, `--verbose` (the app's
own output on the console; otherwise the last lines are printed only on failure).

## Headless (Windows Server over SSH, no signed-in desktop)

Not yet run on srv; these are the expected behaviours and the switches the script has for them.
Record real results here after the first run.

- **Window on a desktop nobody sees.** A process started from `sshd` lives in a non-interactive
  session: Chromium can still create the window, but occlusion detection and background
  throttling may stop it painting. The script always passes `--disable-renderer-backgrounding`,
  `--disable-backgrounding-occluded-windows`, `--disable-background-timer-throttling` and
  `--disable-features=CalculateNativeWinOcclusion`, emulates focus, and captures with
  `Page.captureScreenshot` (`fromSurface`), which asks the compositor for a frame. A capture
  under 2 KB is reported as blank, and a capture that never answers times out after 45 s; both
  land in `manifest.json` and the run carries on.
- **No GPU.** `--headless` adds `--disable-gpu --disable-gpu-compositing
  --enable-unsafe-swiftshader --no-sandbox` and writes `graphicsMode: 'cpu'` to the config, so
  the PixiJS floor runs on SwiftShader. If the floor still comes out empty, the office's own
  WebGL recovery has given up on that host: the other views are plain DOM and are unaffected.
- **The floor pauses when its window is not on screen** (windows.ts visibility tracking). In a
  session nobody sees, the floor may show its first frame rather than moving avatars. That is
  fine for layout review.
- **`--offscreen` (experimental).** Writes a `--require` hook passed through `NODE_OPTIONS` that
  wraps `require('electron')` so every `BrowserWindow` is made with
  `webPreferences.offscreen: true` (software paint into a bitmap, no OS window at all). The app's
  own window code is not changed. It depends on the dev electron binary honouring `NODE_OPTIONS`
  and on Electron letting `BrowserWindow` be subclassed; when the hook took effect the app's
  output (`--verbose`) shows `[snap] offscreen hook active`. Offscreen windows render WebGL in
  software, so the floor is slow but should draw.
- **DPAPI / keychain.** `safeStorage` is unavailable without a signed-in user. The demo stores no
  secrets, so this only shows as a warning in the app's output.
- If none of this gives usable pictures on a test server, run it on a desktop with a GPU, or on
  srv from a scheduled task set to "run only when the user is logged on" in the Administrator's
  RDP session.

## Requirements

- `out/` built (`npm run build`).
- `node_modules/electron` (the app's own) and either `node_modules/ws` (already present as a
  transitive dependency) or Node 22+ for the global `WebSocket`. No new dependency.
- Port 9333 free (`--port` to change). Remote debugging is refused by packaged builds
  (`packagedRoads.ts`), which is why this drives `electron <repo>` and not an installer.
