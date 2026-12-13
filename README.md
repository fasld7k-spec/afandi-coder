<div align="center">


# Afandi Coder («أفندي كودر»)

**م.سيد أفندي** · [sayedafandy.com](https://sayedafandy.com/)

### Coolest app to use agents

Use the subscriptions you already pay for to run an office of AI agents on your own computer.<br>
Works with Claude, ChatGPT, Grok, Gemini and more. Free and open source.

<p>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-F4D35E.svg?style=flat-square&labelColor=6E1423"></a>
  <a href="./CHANGELOG.md"><img alt="Version: 0.6.0" src="https://img.shields.io/badge/version-0.6.0-F4D35E.svg?style=flat-square&labelColor=6E1423"></a>
  <img alt="Platform: macOS | Windows | Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-F4F1EA.svg?style=flat-square&labelColor=6E1423">
  <a href="./CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-F4D35E.svg?style=flat-square&labelColor=6E1423"></a>
</p>

</div>

<img src="./docs/screenshots/en/floor.png" alt="The office: the views on the left, the team at their desks, and the order line to the manager at the bottom" width="1240">

## What it is

Afandi Coder is a desktop app that runs a team of AI agents as an office you can watch. You hire
agents, give each one a role, a face and a model, and hand them work in plain words: research,
writing, analysis, planning, support, operations, and code too. They plan it, do it and report back.

- **Your subscriptions.** Each agent runs the real CLI you already use, signed in with your own plan.
  We do not sell model access.
- **Your computer.** Agents, memory and tasks are plain files in a folder you choose. Open them,
  back them up or delete them.
- **One person to talk to.** Michael, the orchestrator, takes your request and hands each piece to
  the right agent. Michael is the default name: rename him like any agent, and the whole app uses the new one.

**Afandi Coder** is made by م.سيد أفندي ([sayedafandy.com](https://sayedafandy.com/)) and is free and
open source under the MIT licence. Its data lives in `%APPDATA%\munder-difflin` on Windows. Releases ship as source code: you build
the app yourself (it takes a few minutes, see [Build from source](#build-from-source)).

## Engines

Twelve engines work side by side in one office, plus any command of your own. Each agent picks its
own, so one office can mix them.

<p>
  <a href="https://docs.claude.com/en/docs/claude-code"><kbd>Claude Code</kbd></a>
  <a href="https://github.com/openai/codex"><kbd>Codex</kbd></a>
  <a href="https://github.com/google-gemini/gemini-cli"><kbd>Gemini CLI</kbd></a>
  <a href="https://antigravity.google/docs/cli-overview"><kbd>Antigravity</kbd></a>
  <a href="https://x.ai/cli"><kbd>Grok</kbd></a>
  <a href="https://www.kimi.com/code"><kbd>Kimi Code</kbd></a>
  <a href="https://github.com/QwenLM/qwen-code"><kbd>Qwen</kbd></a>
  <a href="https://opencode.ai/docs"><kbd>OpenCode</kbd></a>
  <a href="https://github.com/charmbracelet/crush"><kbd>Crush</kbd></a>
  <a href="https://pi.dev/docs/latest"><kbd>Pi</kbd></a>
  <a href="https://docs.github.com/copilot/concepts/agents/about-copilot-cli"><kbd>GitHub Copilot</kbd></a>
  <a href="https://cursor.com/docs/cli/install"><kbd>Cursor</kbd></a>
  <kbd>+ any custom command</kbd>
</p>

API keys go in **Settings → Connections → Integrations**, and local models (Ollama, LM Studio, vLLM) in
**Settings → Engines & Models**. A missing CLI shows as a card in the agent's terminal: **Install** runs
the installer, you sign in inside the app, and the agent starts.

## How the office works

```
  you ──►  Michael (orchestrator)  ──► assigns · routes · asks you only when it matters
                    │
        ┌───────────┼───────────┐
        ▼           ▼           ▼
     agent A ◄──► agent B ◄──► agent C      each: a real CLI process + memory + mailbox
        └───────────┴───────────┘
   shared hive: memory · mailboxes · task board · event log   (plain files, local git)
```

1. **Every agent is a real terminal process** (`node-pty`, shown with xterm.js) with its own
   folder, memory and mailbox, and a character at a desk on the floor.
2. **Agents talk through the hive**, a local git repository of plain files. An agent writes to its
   `outbox/`, the app delivers to the recipient's `inbox/`, and only the app commits.
3. **Michael runs the floor.** He handles routine requests himself and puts anything that needs you
   (spend, deletions, a change of scope) in **Ask me**.
4. **Guard rails.** A circuit breaker watches every agent for loops, error storms and runaway spend,
   and you can set a token cap for each agent.

The full design is in [`HIVE.md`](./HIVE.md), [`SPEC.md`](./SPEC.md) and
[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

## Screenshots

The app speaks 11 languages, Arabic right to left included.

| | English | العربية | Español |
|---|---|---|---|
| **Office** | <img src="./docs/screenshots/en/floor.png" width="100%"> | <img src="./docs/screenshots/ar/floor.png" width="100%"> | <img src="./docs/screenshots/es/floor.png" width="100%"> |
| **Chat** | <img src="./docs/screenshots/en/chat.png" width="100%"> | <img src="./docs/screenshots/ar/chat.png" width="100%"> | <img src="./docs/screenshots/es/chat.png" width="100%"> |
| **Task board** | <img src="./docs/screenshots/en/board.png" width="100%"> | <img src="./docs/screenshots/ar/board.png" width="100%"> | <img src="./docs/screenshots/es/board.png" width="100%"> |
| **Team** | <img src="./docs/screenshots/en/fleet.png" width="100%"> | <img src="./docs/screenshots/ar/fleet.png" width="100%"> | <img src="./docs/screenshots/es/fleet.png" width="100%"> |

## What's in the box

| | |
|---|---|
| <img src="./docs/screenshots/en/board.png" alt="The task board: to do, in progress, blocked and done, each card with its owner" width="100%"> | <img src="./docs/screenshots/en/fleet.png" alt="The team: each employee's state, projects, engine and model, with a minus and plus preference" width="100%"> |
| **Task board.** Cards move through to do, in progress, blocked and done, each with its owner. Filter by project, agent or priority. | **Fleet.** Every employee's state, projects, engine and model, and a − / + preference the manager reads when he picks who does what. |

- **Keys and integrations.** Save a key once in Settings and give it to the agents that need it.
- **MCP servers and skills.** Add tools to an agent from the catalog or by hand.
- **Files, editor and git.** Browse and edit each agent's folder, and see its history.

## Build from source

You need:

- macOS 12+, Windows 10/11 or a modern Linux desktop
- **Node 22** (Node 20 works too; Node 26 cannot run the native rebuild). `nvm use` reads `.nvmrc`.
- A C/C++ toolchain for `node-pty`: `xcode-select --install` on macOS, Build Tools on Windows
- At least one engine CLI from the list above, signed in

```bash
nvm use
npm install        # rebuilds node-pty for Electron
npm run dev        # starts the app
```

The first run walks you through setup, then you land on the floor with Michael at his desk.

To make an app you can keep: `npm run dist` (current OS), or `dist:mac`, `dist:win`, `dist:linux`.
The result is not signed, so macOS may ask you to right click it and choose **Open**, and Windows may
ask you to choose **More info**, then **Run anyway**. Updates require a manual rebuild.

Other scripts: `npm run typecheck`, `npm run build`, `npm run preview`.

## Contributing

Start with [`CONTRIBUTING.md`](./CONTRIBUTING.md). Keep `npm run typecheck` green and build new UI
from the tokens in [`DESIGN.md`](./DESIGN.md).

## Telemetry

Product analytics are disabled in this build. Agent activity and token counts are collected locally for the dashboard. Configured model providers and integrations communicate with their own services. See [`TELEMETRY.md`](./TELEMETRY.md).

## License

© 2026 م.سيد أفندي · [sayedafandy.com](https://sayedafandy.com/)

The source code is [MIT](./LICENSE). Bundled pictures, fonts and sounds keep their own licences; see
[`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md). Office pictures by [LimeZu](https://limezu.itch.io/).

*Afandi Coder* is not affiliated with NBC's *The Office*.
