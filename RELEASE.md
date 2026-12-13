<!-- RELEASE RUNNER: releases are source only from 0.6.0. Pushing a v* tag creates the GitHub Release from this file with no files attached; GitHub adds the source archive. Nothing is built, signed or notarized. This comment is not rendered in the published notes. -->
# Afandi Coder v0.6.0

**A local hive of Claude Code, Antigravity, Codex, Gemini, Cursor, Grok & Copilot agents that run themselves.**
Messaging, routing, and remembering, coordinated by your clone, Michael, who you talk to. Local-first and open source.

---

## What's new in 0.6.0

**The engine catches up.** The agents' engine gets a year's worth of work: agents that sleep and
wake, keys that reach a running agent, MCP servers chosen per agent, a token cap per agent, and
integrations for Slack, webhooks and the tunnel.

- **The new engine.** Mail and wake, temps, compaction by size, a clear when an agent switches
  work, handoff, memory trim and the memory index, restart and resume, the circuit breaker and
  the token ledger, safe git and worktree admin, hooks over HTTP, the retention sweep, board
  hygiene, two floors, recovery of a crashed window, and Windows fixes.
- **Agents sleep.** An idle agent sleeps after the time set in Settings and shows a Sleeping card
  with a Wake button on its terminal.
- **Integrations.** Slack in every mode, inbound webhooks (GitHub, Linear, Telegram and your own),
  the tunnel, an integration broker every agent can use, and an inbound message handled by a temp.
- **Keys reach running agents.** A key or secret saved in Settings is available to an agent
  through `md-secret` at once, with no restart.
- **MCP servers per agent**, over the floor wide defaults, and a **token cap per agent** in the
  command center.
- **A top bar** with the version, auto mode, usage limits, theme, settings and focus.

### Releases are source only

From 0.6.0 on, a release carries the source code and its notes, and no installers. Build the app
on your own machine with the steps in the README. The app checks for a newer release
and tells you when one is out, with a link to its notes. It no longer downloads or installs
anything.

### Removed

- Downloading and installing updates inside the app (see above).
- Freeflow dictation and the office theme picker. The floor keeps its default office.

<!-- drop -->
<div class="drop">
  <p class="eyebrow">Afandi Coder 0.6.0</p>
  <h1>The engine catches up.</h1>
  <p class="lede">Agents that sleep and wake, keys that reach a running agent, MCP servers per
  agent and a token cap per agent. Releases are source only from now on.</p>
  <ul class="features">
    <li>
      <h2>Agents sleep</h2>
      <p>An idle agent sleeps after the time you set in Settings. Wake it from its terminal.</p>
    </li>
    <li>
      <h2>Keys reach running agents</h2>
      <p>A key saved in Settings is ready for an agent at once, with no restart.</p>
    </li>
    <li>
      <h2>Integrations</h2>
      <p>Slack in every mode, inbound webhooks, the tunnel and a broker every agent can use.</p>
    </li>
    <li>
      <h2>Build it yourself</h2>
      <p>Releases now carry the source code and no installers. The app tells you when a new
      version is out and links to its notes.</p>
    </li>
  </ul>
</div>
<!-- /drop -->
