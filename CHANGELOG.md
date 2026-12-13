# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- **Savings mode (وضع التوفير).** A switch in the top bar, beside the manager mode: Off,
  Savings or Super savings. Savings compacts earlier, batches the manager's report mail, slows
  the heartbeat, caps temps at 2 (1 per agent) and tells every agent to read and test only what
  it needs. Super savings also starts unnamed temps and lasting Claude agents (not the manager)
  on Sonnet instead of Opus. Under any manager mode but Normal, savings only cuts waste. It never
  writes another setting: Off is your settings exactly.

### 0.6.0: the engine catches up

- **The engine of 0.5.10.** Mail and wake, temps, compaction by size, a clear when an agent
  switches work, handoff, memory trim and the memory index, restart and resume, the circuit
  breaker and the token ledger, safe git and worktree admin, hooks over HTTP, the retention
  sweep, board hygiene, two floors, recovery of a crashed window, and Windows fixes.
- **Agents sleep.** An idle agent sleeps after the time set in Settings and shows a Sleeping
  card with a Wake button on its terminal.
- **Integrations.** Slack in every mode, inbound webhooks (GitHub, Linear, Telegram and your
  own), the tunnel, an integration broker every agent can use, and an inbound message handled
  by a temp.
- **Keys reach running agents.** A key or secret saved in Settings is available to an agent
  through `md-secret` at once, with no restart.
- **MCP servers per agent**, over the floor wide defaults, and a **token cap per agent** in the
  command center.
- **A top bar** with the version, auto mode, usage limits, theme, settings and focus.
- **Updates are a notice.** The app tells you when a newer release is out and links to its
  notes. Releases are source only from 0.6.0, so it no longer downloads or installs builds.
- **Node 20 or 22** to install (`.nvmrc`). Node 26 cannot run the native rebuild.

### Removed

- Downloading and installing updates inside the app. Releases carry the source code only.
- Freeflow dictation and the office theme picker. The floor keeps its default office.

### Added

- **Tasks show their id.** The one thing people actually refer to a card by — `bmt-12` — was not
  displayed anywhere: not on the kanban card, which printed only the title and the assignee, and not
  in the detail view behind it. It now leads the card above the title, and leads the detail view's
  fact row, in mono in the same muted ink as the assignee. Every id shows, including the synthetic
  `t-xxxx` fallbacks a card gets when it arrives without one.
- **Fable 5.1, GPT-6 Astra, and Gemini 3.7 Flash in the model pickers.** Claude Code gets
  `claude-fable-5-1`, Codex gets `gpt-6-astra`, and Antigravity gets Gemini 3.7 Flash at all three
  reasoning levels; Cursor gets its own build of the two it carries. Every id was read out of the
  CLI that will be invoked with it — `codex-rs/models-manager/models.json`, `agy models`,
  `cursor-agent models`, and the installed `claude` binary — rather than guessed from a name.
  **GPT-6 Astra needs Codex 0.153.1 or newer.** The slug landed in that release, so an older
  `codex` on your machine will reject it when the agent spawns; update Codex first. The catalog's
  version bounds cover the app, not the CLI it launches, so this is a prerequisite rather than
  something the picker can hide for you.
- **A new model no longer needs a release.** The pickers now read
  [`docs/model-catalog.json`](docs/model-catalog.json) on `main`, fetched at runtime and cached for
  six hours, so adding a model is one line in one file on GitHub rather than a build. The check runs
  at startup, not on a timer: an installed copy picks a new model up the next time it launches with
  a cached copy older than six hours, and an app left open does not change under you.
  The catalog compiled into the build stays the floor: it is what renders offline, on first
  launch, and whenever the remote copy is missing, unreadable, or announces a schema this build does
  not know. A provider present in the remote copy replaces that provider's list; a provider it does
  not mention keeps the built-in one, so a bad edit costs a list rather than a picker. The payload is
  data and never markup, and a model id is length-capped and stripped of control characters before it
  can reach a `--model` flag on a spawn command line. Same mechanism as the Settings hero card.
