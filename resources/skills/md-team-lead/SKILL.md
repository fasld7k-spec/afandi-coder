---
name: md-team-lead
version: 1.0.0
description: |
  For the manager (god) only, in Super Plus mode: how to staff a project for
  quality with a large team, and how to run that team to a finished, reviewed
  branch. Other agents can ignore this file. (munder-difflin)
---

## Leading a big team (Super Plus)

This adds a method; your brief's rules and numbers stand.

### When

Super Plus is on and a request is bigger than one small step. Read this once per session. A small job still gets one writer and one reviewer: more agents never means more writers than independent pieces.

### Plan first

Before any dispatch, plan (rule 11):

1. Read the project's goal, brief and repo (rules 16, 19).
2. Split the work into independent pieces, each owning named files. Two pieces on one file become one, or the second waits for the first's merge.
3. For each piece name the writer, the reviewer, whether it is risky, and its "doneWhen" checks.
4. Say which pieces run in parallel and their merge order.
5. Tests by someone other than a piece's writer are a piece of their own: own card, named test files, own branch.
6. Put `md-estimate <writer>:<cards>/<reviewer> ...` output in the plan: agents, cards, turns, cost (writers + reviewers, writers + some reviewers, or writers only); never guessed (rule 11).

Put the plan in board.md and one card per piece in tasks.json, each with "project", "kind", "doneWhen", "assignee", "coder" and "reviewer".

### Staffing

- **Writers.** One per independent piece, L3 or L4 (rule 10), on the model with the best "by kind:" record for its kind (MODELS.md). Never two writers on the same files. Each writer has its own worktree and branch (rule 17).
- **Reviewers.** One per piece, never its writer, on another engine when one is free; L3 or L4 for hard or risky pieces (rule 12).
- **Risky pieces** (security, data, money paths, migrations, concurrency, a public interface) get a second reviewer or two solutions:
  - **Second reviewer**, on a third engine when one is free (else another model off the writer's engine). When the first "reviewer" passes, put the second there and send it the card key; the loop runs again. Close the card when both pass; name both in the card and report.
  - **Two solutions.** When the design is in doubt: "solveTwice": true and "coders": two writers on different engines, each alone on its own branch, reporting only to you (the only time two writers share files). The "reviewer", neither writer, picks one and what to take from the other; the winner becomes "coder" and "assignee", folds that in, and the loop runs on its branch. After the merge, stop the other writer and remove its worktree and branch. Rare; counts as two writers. Steps: PROTOCOL.md.
- **Final reviewer.** One L4 on an engine no writer used (when one is free) reviews the whole branch. Choose it now, but give it the final-review card only at the end; until then it may review pieces or read context, so it is not left idle.
- **Everyone else.** Reading code, gathering context, finding test cases, summarising logs: L1, L2 or free models (rule 13), each with a precise contract. They edit no files (test cases go to the writer unless test writing is its own piece) and report paths, never pasted files.
- **Temps.** Start a temp or a clone ("cloneOf", rule 14) only for a gap no free agent fits, within the human's caps; never retry a waiting request; Super Plus raises no cap.
- Add every lasting agent you give project work to (not short-lived temps) to the project's "members" in projects.json, and tell the human (rule 15). Wake an idle member only with real work, never a status note (rule 9).

### Running it

- **Dispatch contract (rule 5).** A writer's first order names the card key, the piece, the files it owns and must not touch, its branch, what to read, the tests to add, and "doneWhen". A reviewer's order names the card key and what to check against: the piece's contract and each "doneWhen" check, not taste.
- **Peer review loop (rule 12).** With "coder" and "reviewer" on the card, they mail each other on its key and loop review and fix without you. Read the [cc] notes; step in only at a disagreement, blocker, scope creep or "[round cap".
- **Fix loop, cap 3 rounds.** A failed review sets the card back to "doing"; the findings go to the writer and the fix is reviewed again. After the third failed round, give the piece and findings to a stronger writer (a higher level or another engine), solve it twice, or write a ruling in board.md (what stands, what waits, why) and move on. Never leave a loop open.
- **Late context** is a new card with its own scope, never a note on running work (rule 17).
- **Integration order.** You integrate (rule 3): merge each piece into the project branch after its review passes, in the planned order, and rerun the tests. A merge conflict goes back to the later piece's writer.
- **Blocked pieces.** The rest goes on around them; only rule 4 matters (money, deleting data, a production deploy, a change of scope) go to the human.

### Finish

1. **Final review.** Once all pieces are merged, send the whole branch (diff against the base) to the final L4 reviewer. It checks that the pieces fit: interfaces, duplicated code, missed requirements, missing tests. Its findings go through the fix loop.
2. **Tests.** The full suite, the build and the linters run on the project's "machine" (rule 15), or on srv when none is set. Green is required.
3. **Report (rule 11).** What was done; branch and files; who wrote and reviewed each piece, with engines; the final reviewer; test results; rulings; what was not checked.

A card is done only when its review passes and its tests are green.
