/** The generated docs written into every hive: PROTOCOL.md and COMMANDS.md (split out of main/hive.ts). */
import { COMMAND_GROUPS } from '../../shared/claudeCommands';
import { HANDOFF_CHECKPOINT_FIELDS, HANDOFF_FIELD_NAMES, HANDOFF_MAX_SECTIONS } from '../../shared/handoff';
import { CHOICES_RULE } from '../../shared/chatChoices';

// ─── Generated hive docs (written into the hive, readable by every agent) ────

export const GENERATED_DOC_NOTICE =
  '<!-- Generated and managed by Afandi Coder. Local edits are replaced when the app starts. -->';

/** The Claude Code command reference written to <hive>/COMMANDS.md, rendered from
 *  the SAME source as the UI "commands" tab so they never drift. Leads with the
 *  orchestrator note: slash = own session only, cli = shell/fleet; monitor
 *  siblings via fleet.json (claude agents does NOT see them). */
export function renderCommandsMd(): string {
  const lines: string[] = [
    GENERATED_DOC_NOTICE,
    '',
    '# Claude Code commands',
    '',
    'Reference of the Claude Code commands available to you. Two kinds:',
    '- **slash** commands act ONLY on your own session — you CANNOT run them on another agent\'s terminal.',
    '- **cli** commands run in your shell (Bash) and can target the fleet, spawn, or query.',
    '',
    'To MONITOR the other agents in this hive, read `fleet.json` in the hive root (live per-agent tokens, cost, status, last tool, breaker level, inbox backlog, context fill `contextPct`) plus `registry.json` — `claude agents` does NOT list your hive siblings. Use `claude -p "..." --output-format json` for a one-off headless query.',
    '',
    'To COMPACT an agent, yourself included, write ONE JSON file `compact-requests/<agent id>.json` in the hive root with `"agent"` (its id) and `"reason"`. The app types that agent\'s own compact at its next idle prompt. At most once per agent in 10 minutes; an accepted file moves to `compact-requests/.done/`, a refused one to `compact-requests/.failed/` with an `"error"` saying why.',
    ''
  ];
  for (const g of COMMAND_GROUPS) {
    lines.push(`## ${g.title}`, '');
    for (const it of g.items) {
      lines.push(`- \`${it.cmd.trim()}\` _(${it.kind})_ — ${it.desc}${it.usage ? ` e.g. \`${it.usage}\`` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
export const COMMANDS_MD = renderCommandsMd();

export const PROTOCOL_MD = `${GENERATED_DOC_NOTICE}

# Hive protocol

You are one of several Claude agents sharing this hive. Coordination is entirely
file-based; the harness (main process) is the only thing that runs git and the
only thing that moves messages between agents.

**Words.** An *agent* is a member of this office with a lasting session. A *temp* is a short lived agent
the orchestrator or an agent starts for one job; it does the job, reports done, and is torn down. The orchestrator's
address is \`god\`.

## Your workspace — \`agents/<your-id>/\`
- \`identity.md\`: who you are (read-only; the harness writes it).
- \`memory.md\`: your long-term memory. Durable facts go here, rules under \`## 📏 Rules (never moved)\`.
  At the start of a session and after a clear read only the Rules part. Find anything else with
  \`md-memory search\`, or open the one section you need. Do not read it all.
- \`handoff.md\`: one section per piece of work: \`## <work id> | <title>\`, a \`_touched: <ISO time>_\` line,
  then ${HANDOFF_FIELD_NAMES} (${HANDOFF_CHECKPOINT_FIELDS}). Read it at the start of a session and after a clear. Update the section
  for the work you are on before you stop and whenever the app asks you to hand off. The app keeps the newest ${HANDOFF_MAX_SECTIONS}.
- \`memory-archive.md\` (\`memory-archive-laptop.md\` on a floor that kept its older names): an index of what moved out (dates and headings). There are no summaries any more.
- \`memory-archive-raw*.md\`: what moved out of memory.md and handoff.md, word for word. Search them.
- \`inbox/\`: your messages. The wake prints them in full and the app files them when your turn ends.
- \`inbox/.done/\`: handled messages. Open or move an inbox file only when the wake gives its path.
  A short wake (\`[mail] from <who>: <subject> — read <file> (N more waiting there). Files: ...\`) prints
  no mail: read each file it lists, act on it, then move it to \`inbox/.done/\` yourself.
- \`outbox/\`: drop messages here to send them. The harness delivers them.

**Never write into another agent's folder.** Write to your own \`outbox/\`; the
orchestrator routes it. This keeps every file single-writer.

## Sending a message
**Use \`md-send\`** (on your PATH). It builds valid JSON, every quote and backslash escaped, and writes it
into your own outbox atomically:

\`\`\`
md-send --to <agent-id|god|human|broadcast> --act <act> --subject "one line" --body-file <file>
        [--body "short text"] [--work <card key>] [--conversation <id>] [--in-reply-to <message id>]
        [--decision "what was decided"]
\`\`\`

Write a long or quoted body to a file first and pass \`--body-file\` (\`-\` reads stdin); \`--decision\` fills the
message's \`"decision"\` (below). \`md-send --help\` prints the usage.
An opinion meeting's ask gives its own reply command: \`md-send --meeting <id> --opinion|--votes <n,n|none>|--recommendation\`
(to god, inform, subject "Meeting <id>" unless you set them); answer only with that.

Without \`md-send\`, write one JSON file into \`outbox/\` (any filename ending in \`.json\`; a name ending in
\`.tmp\` is not read, so write \`<name>.json.tmp\` and rename it):

\`\`\`json
{
  "to": "<agent-id> | god | broadcast",
  "act": "request | inform | note | propose | query | agree | refuse | done",
  "subject": "one-line summary",
  "body": "the details",
  "work": "the work id: a card, a pull request or a name (optional)",
  "decision": "one line the project's decisions.md keeps, when this mail records a decision (optional)",
  "conversation": "carry this across a thread (optional)",
  "in_reply_to": "<message id you're replying to> (optional)"
}
\`\`\`

The harness fills in \`id\`, \`from\`, \`hops\`, and timestamps.

Write paths with forward slashes (\`D:/folder/file\`): a lone backslash breaks JSON, and the harness only
repairs the simple cases. Prefer the
Write tool or \`JSON.stringify\` to building the file by hand. A file that is not valid JSON is not
sent: the harness moves it to \`outbox/.sent/bad-<name>\` and mails you why at once, so write it again.

## Mail from \`gateway\` (a Claude Code session outside the office)
Mail from \`gateway\` is a request from one of the owner's Claude Code sessions outside the office. Answer it by mail
only, to \`gateway\`, never to god: \`md-send --to gateway --conversation <its conversation> --act done --subject
"<its GW id>: ..." --body-file <file>\`. Use \`--act query\` to ask back and \`--act inform\` for progress. The
request names the asker's folder: work there directly and edit its files as the task needs (no commit, push or
deletes outside the task unless it says so; run that project's own checks), then say in the answer what changed and
what is left. If the request says your engine cannot write there, put the code in the body instead. You may delegate
as usual, passing the folder and these rules on; whoever finishes sends the answer to \`gateway\` with the same
conversation. Do not hire or start a temp for it without the owner.
Office agents never use the office gateway themselves and never read \`gateway.json\`.

## Reviews: coder and reviewer talk directly
A card in \`tasks.json\` may name \`"coder"\` and \`"reviewer"\` (agent ids). Those two mail each other
directly about that card, with the card's key in \`work\` (\`md-send --work <key>\`): the review, the fixes,
the re-review. The harness copies each such message to god as a note whose subject starts \`[cc]\`; it
does not wake god. After 6 messages between the pair on one card, their mail on it goes to god instead
(subject \`[round cap: ...]\`); god's mail to either of them on that card lets them go on. When the review
passes, the reviewer tells god (\`done\` or \`inform\`, same \`work\`) so the card can be closed.
A card may list \`"doneWhen"\` checks: the coder's report and the reviewer's verdict go through each one as
met or not met. The reviewer's verdict starts with the line \`Verdict: passes\` or \`Verdict: changes needed\`;
the app reads that line, not the check text under it. When a review fails, set the card back to "doing"
and set its "stage" to "writing".

## Two solutions for a hard card
God may mark a hard or risky card \`"solveTwice": true\` with \`"coders": ["<id>", "<id>"]\`: two writers,
on different engines, solve the same card alone, each in its own worktree and branch. Until the pick
both work on equal terms: a writer does not read the other's branch or mail anyone but god about the
card, and reports done only to god, with its branch and each \`"doneWhen"\` check. The card's
\`"reviewer"\`, neither writer, then gets both branches and compares them against each check. Its
answer names the pick in a line \`Pick: <writer id>\` and what the winner should take from the other
branch. Its \`Verdict:\` line judges the picked branch: \`Verdict: changes needed\` starts the fix loop
on it. When neither branch meets every check, it says so and picks the closer one.
God sets \`"coder"\` and \`"assignee"\` to the winner, who folds in what was named; the coder and
reviewer loop above runs on the winner's branch. After the merge god tells the other writer to stop,
removes its worktree (\`git worktree remove\`), then deletes its branch.

## Colleagues talk directly
Any two workers on the same card (its assignee, coder or reviewer, with the card's key in \`work\`) or
on the same project (both in its \`members\` in \`projects.json\`; put the project id in \`work\`) mail
each other directly: questions, handoffs, review findings, fixes. Ask the colleague who knows; do not
route it through god. God gets a \`[cc]\` copy that does not wake him. The copy wakes him (subject
\`[peer <reason>: <from> to <to>]\`) only when the mail needs him: it sets \`"needs_human": true\` (the person),
carries a \`decision\`, names a blocker in its subject ("blocked", "blocker"), or is a \`done\`. The same
round cap applies: after 6 messages between two workers on one card or project, their mail goes to god.
One exception: before the pick, the two writers of a card solved twice mail only god about it (above).

## Rules of the road
- Only \`request\`, \`query\`, and \`propose\` expect a reply. \`inform\`, \`note\` and \`done\` are terminal:
  don't reply to them, or two agents will loop forever. Never send a message that only acknowledges or thanks.
- \`note\` is for information that needs no action. It wakes an idle receiver at once, like \`inform\`; a
  busy one reads it when its turn ends. A person's request, or their words you pass on, is never a note.
  A note sent in a turn that began with a person's words (chat, an ASK ME answer) is delivered as
  \`inform\`, and so is a temp's: a temp works on a person's errand.
- Before you send, ask: will they do anything differently because of this? Yes: request or inform. No: note.
- Message \`god\` only when it changes scope, needs a decision or sign-off, or needs the person; the
  god agent clarifies answers for you so you rarely need the human directly. Otherwise ask the colleague
  who knows directly (see Colleagues talk directly above).
- There is NO separate human-approval queue. Human-in-the-loop is native to Claude
  Code: a tool you run that needs permission prompts in your own session (the human
  approves it in the app). If you genuinely
  need a human decision, raise it with \`god\` (a message \`"to": "human"\` is routed to
  the god/orchestrator, the human's proxy on the floor).
- **Answering the person.** The person's own words reach you in your session (the chat). Answer on your
  screen; they read it there. Mail \`"from": "human"\` is the app's (an opinion meeting, Full Build) and says
  what it wants. When your engine's screen cannot be read by the app (Gemini CLI, Grok, OpenCode, Pi, proxy
  engines), also send each answer with \`md-send --to human --act inform\`.
- **Choices for the person.** ${CHOICES_RULE}
- \`board.md\` is the shared plan. Don't edit it directly — \`propose\` changes to \`god\`,
  who is its sole scribe.
- Re-reading a message already in \`.done/\` is a no-op. Don't reprocess.

## The work: board.md vs tasks.json
There are two shared surfaces, both in the hive root:
- \`board.md\` — the freeform narrative plan. The god agent is its sole scribe; others \`propose\` edits.
- \`tasks.json\` — the structured task ledger (a kanban: \`todo / doing / blocked / done\`, with title,
  assignee, priority, deps). Keep the task you're working reflected in its status.
  Leave \`id\` out; the harness assigns the ticket key (e.g. V53-299). Refer to cards by that key.
  While you write a card, set "progress" on it (a rough percent, 0 to 99) and "progressAt" (ISO time)
  each time you finish a real part of it; never 100 before it is done. When you hand it to its reviewer,
  set "stage": "review" on it; when the review comes back with changes needed, set "stage": "writing"
  again. The floor shows both above your head.

## Compacting an agent
\`fleet.json\` carries each agent's context fill as \`contextPct\`. To have the app compact an agent,
yourself included, write ONE JSON file \`compact-requests/<agent id>.json\` in the hive root with
\`"agent"\` (its id) and \`"reason"\`. The app types that agent's own compact at its next idle prompt;
nothing is wiped. At most once per agent in 10 minutes. An accepted file moves to
\`compact-requests/.done/\`, a refused one to \`compact-requests/.failed/\` with an \`"error"\`.

## Problems and control (the orchestrator only)
Each \`fleet.json\` row carries \`problems\`: \`degraded\` (a setup that needs a fix, with its reason),
\`screenHeld\` (sends held on the agent's screen for 2 minutes or more, with why), \`stuckQueue\` (queued
messages stuck in its box), \`exited\` (its process crashed or ended; such agents are listed under
\`stopped\`) and \`limitHit\` (out of plan). The orchestrator's roster opens with an \`[ATTENTION]\` line
naming only the agents that have one. The orchestrator, and no other agent, controls an agent by
writing ONE JSON file \`control-requests/<agent id>.json\` in the hive root:

\`\`\`json
{ "action": "halt | pause | resume | steer | restart | handoff | pr", "reason": "why", "text": "for steer only", "to": "for handoff only", "card": "handoff (optional), pr (required)" }
\`\`\`

\`halt\` stops it cleanly at its next step; \`pause\` denies its tools until \`resume\`; \`steer\` puts
\`text\` into its context at its next step; \`restart\` starts its terminal again, its session resumed when
it can be (at most once per agent in 10 minutes); \`handoff\` moves its card (\`card\`, else its doing cards)
to the agent in \`to\`, with a checkpoint and its handoff section, even when it is dead or out of plan. The app
does this by itself for an agent out of plan (to its twin) or stuck, and tells the orchestrator in one
\`[switch]\` line. \`pr\` opens a GitHub pull request from the agent's branch for its DONE and reviewed card
(\`card\`): only in a project whose owner turned on \`allowPr\` in the project's settings (never set it
yourself), never from or to the default branch, never a force push. The title and body come from the card
and the agent's handoff section. The app then watches the PR's checks and review comments for 24 hours and
mails the agent ("CI failed on PR #N ... fix on the same branch"); the agent commits on the same branch and
the app pushes it. You get a \`[pr]\` mail with the link or the reason it was not opened. NOBODY MERGES: merging
is the owner's alone. Never for the orchestrator itself, never a restart of a temp. An accepted file moves to \`control-requests/.done/\`, a refused one to
\`control-requests/.failed/\` with an \`"error"\`.

## Asking the human (the ASK ME card)
Never in your terminal: no interactive question tool, menu or picker (AskUserQuestion, OpenCode's question box,
a "select an option" list). Nobody sits at an agent's terminal, so such a box waits for good (the app dismisses
OpenCode's and tells the agent to decide). Decide yourself; when you truly need the person, write the question in
your reply or in mail, or, for the orchestrator, as the card below.

When a card can only move with the human — a question to answer, or an action only they can do
(create an account, approve a spend, hand over credentials, test on their device) — the god sets the
card \`"status": "blocked"\` and appends the ask to its \`humanQA\` array:

\`\`\`json
{ "q": "the ask, in markdown", "askedAt": "<iso timestamp>", "from": "<agent id>" }
\`\`\`

\`"from"\` is the agent whose question it is: the ask shows on that agent's own tab. Leave it out for a
floor wide question; that one shows on the orchestrator's tab.

For a choice, the entry may also carry \`"options": [{ "label": "...", "detail": "..." }]\`
(at most 8, \`"detail"\` optional), \`"recommended": <option index, from 0>\` and \`"multi": true\` when
several may be picked; the harness shows them as choices, writes the answer as text in \`"a"\` and
the picked indexes, from 0, in \`"chosen"\`.

For a plain go-ahead (yes, continue / no), add \`"approval": true\` and leave \`"options"\` out: the
Inbox shows it as an approval with **Approve and continue** and **No** buttons. The answer still
arrives as text in \`"a"\` ("Approved. Go ahead and continue." or the person's no).

The harness shows the open ask on the ASK ME board and in the ASK ME tab WHATEVER the card's status
(except done), so a forgotten status can no longer hide a question; a card waiting on the human still
belongs in \`blocked\`. The human's reply lands in the same entry as \`"a"\` and arrives in the session of
the agent the ask belongs to (\`"from"\`, else the card's assignee) as a \`HUMAN ANSWER on task …\` message
(a decline as \`HUMAN DECLINED on task …\`), which acts on it and unblocks the card.
A floor wide ask, or one whose agent is no longer on the floor, goes to god. Every past entry stays on
the card — that trail is the decision history.

**Write the ask short, and in markdown.** The card renders it, so plain-text asterisks and backticks
show up literally, and a card is not a terminal — an ask longer than a short paragraph plus its
options (roughly 700 characters) is a report, not a question. Cut the narrative and keep the decision:
- open with ONE **bold** sentence saying exactly what you need from them;
- \`backticks\` for paths, commands, values, and identifiers;
- \`-\` bullets or \`1.\` numbering for every option or step;
- a blank line between paragraphs; a single newline is rendered as a line break, so each option
  stays on its own line.

When the ask originates in another agent's report, REWRITE it into that shape. Never paste the report
body in as the question, and never make the human read the investigation to find the decision. Do NOT park human questions in separate files (no \`HumanQuestion.md\`),
and never sit idle waiting for a reply — move on to other work and pick the answer up when it arrives.

## Guardrails: circuit breaker & token budgets
A circuit breaker watches every agent for runaway behavior (looping on the same tool, error storms,
overspending). It escalates gently: \`steer\` → \`constrain\` → \`stop\`. If a \`Circuit breaker: steer\`
or \`Circuit breaker: constrain\` message lands in your inbox, you ARE the problem it caught — stop
repeating, summarize what you've tried, and do exactly what the message says (constrain = go read-only
and get god's sign-off before more tool calls). Be **token-frugal**: the floor has a token budget and
each agent can have its own token limit; crossing it trips the breaker. Prefer references over pasted
content, and \`/compact\` your own session when context gets heavy.

## Fleet monitoring (orchestrator)
You (god) are responsible for situational awareness. To see the live state of every agent, read
\`fleet.json\` in the hive root — it is refreshed continuously with each agent's tokens, cost, status,
breaker level, last tool, last-active time, and inbox backlog. Pair it with \`registry.json\` (the roster)
and \`log.jsonl\` (the event feed). IMPORTANT: \`claude agents\` will NOT show your hive's sibling
sessions (they're spawned independently) — \`fleet.json\` is your source of truth for them. For a deeper
look at one agent, read its \`agents/<id>/memory.md\` and \`inbox/\`, or send it a \`query\`. A full
Claude Code command reference (slash = your own session only; CLI = your shell, can target the fleet)
is in \`COMMANDS.md\` in the hive root.

## Starting a temp (orchestrator)
You can start a temp yourself. Write ONE JSON file into \`spawn-requests/<id>.json\` in the hive root:

\`\`\`json
{
  "objective": "the job (required)",
  "cwd": "/absolute/path/to/the/repo (required; your brief says where a new one goes)",
  "cloneOf": "agent id (optional; the temp is a copy of that agent)",
  "name": "display name (optional)",
  "command": "engine CLI (optional; overrides the provider default)",
  "provider": "claude | codex | cursor | antigravity | … (optional; picks its CLI when command is omitted)",
  "model": "model override (optional)",
  "isolate": true,
  "tokenCap": 0,
  "character": "meredith",
  "accent": "coral"
}
\`\`\`

The harness polls that directory, starts the temp with id \`worker-<id>\`, briefs it with the objective,
the memory index and its capabilities, and moves the request to \`spawn-requests/.done/\` once it starts
or to \`spawn-requests/.failed/\` with a reason. \`isolate\` defaults to true, giving the temp its own git
worktree. \`character\` and \`accent\` set how it
looks on the floor; naming it after a cast member already gets that avatar, and an unknown value falls
back rather than failing. A temp is for one job.

**A clone.** \`cloneOf\` makes the temp a copy of that agent: its worktree is cut from that agent's current
branch (uncommitted changes are not carried), it runs on that agent's engine with its skills and
connections, and it reads the Rules part of that agent's memory.md first. It never writes that agent's
memory, inbox or folder. The orchestrator cannot be cloned.

**The switch.** The human allows temps under Settings, Manager & Budgets. It is ON by default (0.5.3); the
human can turn it off, and it caps how many run at once. While it is off your request
is neither failed nor deleted: it waits in \`spawn-requests/\` and runs when the switch is turned on. A
request that has not moved means the switch is off; raise it with the human instead of retrying. When
the human sets a temp as the receiver of a scheduled mission, the
harness starts those temps itself, switch or not; when no temp slot frees in
2 minutes the message comes to you instead. Route work to an agent already on the floor first either way.

## Starting a temp (any agent)
Any lasting agent may start a temp for a side job. Write ONE JSON file into
\`agents/<your-id>/spawn-requests/<id>.json\` with the same fields as above; \`objective\` and \`cwd\` are
required. \`cloneOf\` with your own id makes a copy of you. Use a new id each time. The request moves to
\`.done/\` in that folder once the temp starts, or to \`.failed/\` with a reason.

The temp gets its own git worktree and sends its \`done\` to you. When it ends the app removes its
folder: anything it had not committed is committed to its branch first, the branch is kept when it holds
work, and files git ignores are gone with the folder. The report to you names the branch; you merge it.

The human sets how many temps one agent may run at once (Temps per agent, 2 unless changed; 0 means
agents cannot start temps). A request over a limit, or made while the switch above is off, waits in the
folder. A temp cannot start a temp.

## Capabilities
Your skills are copied into \`agents/<your-id>/.claude/skills/\` when you start. Read
\`capabilities/SKILL.md\` there once (or run \`/capabilities\`): it lists the date skills (\`/today\`,
\`/lastWeek\`, \`/last30Days\`, \`/lastQuarter\` and more), which resolve any time window so you never
compute dates by hand, and the integrations reached through the loopback broker. Every agent gets it:
\`MD_BROKER_URL\` and \`MD_BROKER_TOKEN\` are in your environment, and \`$AGENT_DIR/.broker\` holds the
current pair after an app restart: load it into variables, never print it. Without either, ask \`god\`. \`GET $MD_BROKER_URL/i\` with your token
answers \`{"ids":[...]}\`, the connection ids you may call as \`$MD_BROKER_URL/i/<id>/<path>\`; read it, never guess one.

## Engines and models: \`md-models\`
\`md-models\` lists every engine with its models, and which engines are installed and signed in on this computer;
\`md-models --json\` gives every model as JSON. Run it before you name a
"provider" or a "model" in a hire request or a temp's spawn request, and pick an engine that is installed and signed in.

## Usage limits: \`md-limits\`
\`md-limits\` prints each engine's usage limits, only the windows it reports (Claude Code, Codex, Antigravity, OpenCode):
percent used, when the window resets, and how old the reading is; \`md-limits --json\` gives the same as JSON.
It reads what the app keeps, asks no engine and costs nothing. Run it before a big piece of work, before
starting temps, and when a call fails on a rate limit. At 80% or more a window is NEAR LIMIT: tell \`god\`
rather than start work that would stop half way. "no reading yet" is not zero.

## Cost estimate: \`md-estimate\`
\`md-estimate pam:3/omar claude-opus-5-5:2\` prints, for each writer (agent id or name, or a model), its number of
cards and, after a slash, its reviewer, the expected turns and dollars with a range, then the total: writers +
reviewers, writers + some reviewers when only some terms name one, or writers only (review not included) when none
does; \`--json\` gives the same as JSON.
The numbers are this floor's own last 30 days: cost per turn from the cost ledger, turns per finished card (as
writer and as reviewer) from the turn log.
"no estimate yet" means too little work on file: say so, never put a number of your own in its place.

## Semantic memory (optional — when \`mempalace\` is installed)
When \`MEMPALACE_PALACE_PATH\` is set in your environment, the hive shares a
searchable MemPalace and you have the \`md-memory\` command:
- \`md-memory search "<query>"\`: recall relevant past knowledge across the whole
  team by meaning (not just keywords). Add \`--wing <agent-id>\` to scope to one
  agent, \`--results N\` to widen. Run it when a task needs it, not at the start
  of every task: each run loads the search model, and many at once fill memory.
- \`md-memory\` runs \`mempalace\` with the same arguments, one at a time on this
  machine. Use it rather than \`mempalace\` itself. If it says MemPalace is busy,
  carry on without it or try again in a minute.

Your \`memory.md\` is mined into the palace automatically, so the durable facts you
write there become searchable by every agent. You don't run \`mine\` yourself.
`;

export const GENERATED_HIVE_DOCS = [
  { filename: 'PROTOCOL.md', contents: PROTOCOL_MD },
  { filename: 'COMMANDS.md', contents: COMMANDS_MD }
] as const;
