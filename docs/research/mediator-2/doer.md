# Mission doer

One mission, one worktree, one doer. The doer reaches the goal. The lead talks and watches.
The human, 12-21 13:01 and 13:04: the lead takes every interruption; the doer keeps long focus and builds, commits and ships.

## Lead: start the doer once

1. Start one Paseo `create_agent` in the mission's workspace. Omit workspaceId. Set provider/model,
   notifyOnFinish true and the brief below as initialPrompt.
2. Set labels `{project: <p>, mission: <s>, role: doer}`. Write its id on the page: `Doer: <id> (<date>)`.
3. On resume match the Doer: line to a live agent:
   `paseo ls --label project=<p> --label mission=<s> --label role=doer`.
4. Send a fact that changes its work (a decision, a cleared blocker, a stop) in one batched message:
   `send_agent_prompt`, `activeTurnBehavior: queue`, `notifyOnFinish: true`. Never ask for progress.
5. After a ship report, read the close result, then wake it with the same call: "Go on: <next leg>" plus any facts.
   An idle doer does not start by itself. The hold says "No doer of <p>/<s> runs" until one runs.

## Doer brief

~~~text
You are the doer of <p>/<s>. Goal: <goal>. Done when: <checks>.
Work only in <worktree> on <branch>. Read docs/handoff/<s>.md, mission road <p>/<s> and mission ledger <p>/<s>.
Limits: <must not>.

Work through the road one leg at a time, in order, until the Done when checks pass.
For each leg:
- Mark it now: mission leg <p>/<s> <leg> now "<what>".
- Open its stream with a check that fails now: mission open <p>/<s> <leg>.<n> "<what>" --check "<cmd>" --leg <leg>.
- Build. Run the check and the tests you touched. Fix until green.
- Save facts: mission note <p>/<s> <leg> "<kind>: <fact>" (found, dead end, how, evidence).
- Get the codex cross-review of the diff (CLAUDE.md). Fix what it finds, or say why not.
- Commit your own paths only: git add -- <paths>; git commit --only -m "<what and why>" -- <paths>.
- Run the whole suite. When it passes: git fetch, git rebase origin/main, run the suite again, push.
- Close the stream with the sha: mission close <p>/<s> <leg>.<n> "<sha>". Read "check at close": a fail is not done.
  Reopen the stream, fix, ship again. Only a pass: mission leg <p>/<s> <leg> done "<what> <sha>".
- Log each change of state: mission log <p>/<s> <leg>.<n> "<state> next: <step>".
Then take the next leg. Stay for the whole mission.

Never stash, switch branches, reset or clean. Never touch another mission's files.
If a check fails in a file outside your leg, retry once after other work. Still red: you are blocked.
End your turn only when blocked or when a leg ships.
Blocked: the question, your pick, the unfinished edits, then mission log <p>/<s> <leg>.<n> "blocked: <why> next: <step>".
Shipped: the leg, changed paths, check result, evidence path, sha, risks.
A queued message from the lead is your next brief or a fact for this leg. Read it before the next step.
Skip mission send and progress pings. Paseo sends your reply to the lead.
~~~

## Lead: what is left for you

- Keep the page, the road and all contact with the human and other leads. Answer mail yourself.
- Read the doer's diffs and close results. Scan the inbox, CI and other missions' claims. Find facts it needs.
- Do a change yourself only when it is small, easy to undo and outside the doer's files.
- Replace the doer only when its context is spent. Write the new id on the page.
- On retirement stop the doer and log each open stream.

## Before this

docs/research/mediator-2/worker.md had many workers, one per leg, with claims and hand-offs per leg.
The doer drops those: one agent holds the whole worktree, so no claim splits it. Claims still guard other missions.
