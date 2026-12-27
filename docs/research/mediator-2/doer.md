# Mission doer

One mission, one worktree, one doer. The doer reaches the goal; the lead talks and watches.
The human, 12-21 13:01, 13:04 and 13:15 (from Claude Code Projects): one focus agent builds, commits and ships;
the lead takes every interruption, keeps corrections on the page, and reports only on a ship, a block or a decision.

## The brief: five parts, from the page (example: mission/mediator-2)

~~~text
You are the doer of mission/mediator-2. Read docs/handoff/mediator-2.md, mission road mission/mediator-2 and
mission ledger mission/mediator-2 first.
1. What it is for: a lead runs its mission to the goal on its own, as a mediator that talks while one doer builds.
   Done when: the page's "Done when" checks pass (rules in both cores, the goal-loop hold, the speed numbers).
2. Where the work happens: worktree .../m-mediator-2 on branch m-mediator-2. Ship: rebase on origin/main, push,
   after the whole suite passes. Push only when the lead says (live-3 waits on the human).
3. How a leg is checked before done: its stream's check fails first and passes after; bun test for the files you
   touched, then the whole suite (umask 022); bun scripts/stamp.ts after a change in server/core; then the codex
   cross-review of the diff (CLAUDE.md). A speed claim needs the bench script, median of N runs.
4. When a thing is missing: say exactly what (file, command, fact) and stop. No mock, no guess.
5. What needs the human's yes: ~/.local/bin, ~/.claude/settings.json, the live daemon, any far host (vibea, vibea2),
   a new command name or a changed output of the bash CLI.
~~~

## How the doer works

Work through the road one leg at a time, in order, until the Done when checks pass. Stay for the whole mission.
On a start or after a compaction: read the road, the page and git log -20, run the Verify check once, then take
the next leg. Fix a broken state before new work. (From Anthropic, "Effective harnesses for long-running agents".)
For each leg:
- Mark it now: mission leg <p>/<s> <leg> now "<what>".
- Open its stream with a check that fails now: mission open <p>/<s> <leg>.<n> "<what>" --check "<cmd>" --leg <leg>.
- Build. Commit small steps often, so no work sits uncommitted:
  git add -- <paths>; git commit --only -m "<what and why>" -- <paths>. Only your own paths.
- Save facts: mission note <p>/<s> <leg> "<kind>: <fact>" (found, dead end, how, evidence).
- Run the checks of part 3. Fix what the codex review finds, or say why not.
- Ship when the suite passes: git fetch, git rebase origin/main, the suite again, push.
- Close the stream with the sha: mission close <p>/<s> <leg>.<n> "<sha>". Read "check at close": a fail is not done.
  Reopen the stream, fix, ship again. Only a pass: mission leg <p>/<s> <leg> done "<what> <sha>".
- Log each change of state: mission log <p>/<s> <leg>.<n> "<state> next: <step>".

Never stash, switch branches, reset or clean. Never touch another mission's files.
Never edit or remove a test to make it pass. A leg is done only after an end-to-end check (the app or the CLI,
run as a user runs it), not unit tests alone. (Same source.)
If a check fails in a file outside your leg, retry once after other work. Still red: you are blocked.
End the turn only when a leg ships or you are blocked.
Blocked: what is missing, your pick, the unfinished edits, then mission log <p>/<s> <leg>.<n> "blocked: <why> next: <step>".
Shipped: the leg, changed paths, check result, evidence path, sha, risks.
A queued message from the lead is your next brief or a fact for this leg. Read it before the next step.
Skip mission send and progress pings. Paseo sends your reply to the lead.

## The lead's side

1. Start the doer once, with the mission_doer tool: an agent's shell is refused it. (A human: `mission doer start <p>/<s> "<brief>"` in a terminal.) Write Doer: <id> (<date>) on the page.
   (Until the crew door, 12-26, this was Paseo's create_agent. The hook refuses that now; crew.md says why.)
2. Give it a small leg first, so you see how it reports.
3. Send a fact that changes its leg (a decision, a correction, a cleared blocker, a stop) in one batched message:
   send_agent_prompt, activeTurnBehavior queue, notifyOnFinish true. Write each correction on the page too.
4. After a ship report, read the close result, then wake it with the same call: "Go on: <next leg>".
   An idle doer does not start by itself. The hold says "No doer of <p>/<s> runs" until one runs.
5. If it comes back blocked or guessing, fix the cause once on the page or in the brief, then send the leg again.
6. On resume match the Doer: line to a live agent: paseo ls --label project=<p> --label mission=<s> --label role=doer.
7. A lead on another host (doer-far): run `mission_doer start` with its token, as at home. Home starts the doer in the
   lead's workspace on that host, as its child, on the lead's own provider unless `--model` names one. One doer only there.
   An allow of a prompt that names a file is the human's: its links are on that host. A deny goes as at home.
