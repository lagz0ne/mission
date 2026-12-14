# Handoff: bugee

Written 2026-12-14 by paseo-6f70285. Repo: this repo. Mission page: `docs/missions/bugee.md`.
Leads so far: paseo-6f70285 (generation 1). Do not resume it.

## Goal
Kill Mission's bugs round after round: a failing test first, a fix by a subagent in its own worktree, the lead's
check and a cross-review, one commit per bug. The human picks the order and says what is a bug.

## Done
- Mission page agreed by the human 2026-12-14 ("yes to all asks"), committed c54546b.
- b-worktree: the mission config now lists worktrees.mission (backup .bak-2026-12-14-bugee beside it); live leads move on their next start.
- Baseline 2026-12-14: root bun test 486 pass, root tsc ok.

## In flight
In the ledger: `mission ledger mission/bugee --verify`. Round 1 (leg r1). Shipped and live:
- c935950 b-create (dialog shuts and opens the mission), build 2026.12.14-0812.
- 558f4a2 b-recents, b-switch-anim, build 2026.12.14-0856.
- 0b427c2 b-detail, b-ask-chat, b-long-entry, b-row-admin, build 2026.12.14-0905.
- 6ed5551 b-subagents (data, card under the Agent call, count), build 2026.12.14-0911.
- 807de2e b-create-menu (the dialog shows each real step, opens the mission when ready), build 2026.12.14-0955.
- efcd2af b-detail-follow, build 2026.12.14-1000.
- cb61d41 b-subagents-ui (one-line card and composer list, side panel with the live timeline), build 2026.12.14-1241.
Held: the CLI first-line commit 7d1da98 on branch worktree-agent-a0fe6acc980d04cf8 (the human chose app-only).
Worktree subagents running (each returns branch commits, unpushed):
- b-offline (worktree-agent-addd0af40fab9aedf): offline.html, a reconnect bar, a service-worker probe; second
  review round (a look loop on wait Infinity, the shell kept from any navigation, a 502 with no offline page).
- b-tool-shift: the stutter and layout shift as a tool call grows (steps fold remount, rescans, markdown reparse,
  scroll anchor); it rebases onto cb61d41.
Next leg: b-polish (low review nits from round 1).

## Next steps
1. When a subagent returns: rebase onto origin/main (graph conflicts: take main's, then regenerate), one offload run
   of `tinker check --write` plus the build (pull graph, effects and app/dist-new; pin --host vibea2, vibea flakes on
   browser hook timeouts), a fresh Fable cross-review, commit the graph, push, move app/dist to the old-dists folder,
   rename dist-new to dist, restart, read the build stamp.
2. Next round: run the baseline again and read the hosted app's log.

## Waiting on the human
- none (09:15). ask-create-line answered: wait until the mission is ready, show the steps (b-create-menu).
- Small picks taken, the human may overrule: recents only while the menu is folded; the foot says works, waits,
  starts or has an error; a failed menu command shows a line at the menu's foot, not a toast.

## Traps
- codex has no login here: cross-review with a fresh Fable agent.
- mission/app's lead is live and claims most of `app/src` and `app/package.json`; the shared checkout holds its
  uncommitted lines. Never `git add -A`; commit only bugee's own paths.
- Full checks (root tests, tsc, tinker check, browser tests) go through offload, never straight on the box.
- offload installs only the root bun.lock: app commands need `cd app && bun install --frozen-lockfile && ...`.
- work/perf (12-14): subagents run only single test files through offload; the lead runs the full check once per
  change. Building from the shared checkout would ship other leads' uncommitted lines: build in a clean worktree.
- The shared checkout's main may not fast-forward when another lead has uncommitted lines in a file you change:
  push from the worktree (`git push origin <sha>:main`) and tell that lead.
- A stream's check is set at open; `mission log --check` refused a check that passes now. Write checks that run fast at
  close (offload browser checks time out in its line).
- A dist built before another lead's push rolls back their change: rebuild after every rebase before you deploy.
- offload has 1 slot on each host; four runs at once wait in line. Do not pin --host for tests: vibea2-only runs queue while vibea sits free.
- A test that races a timer (setTimeout 400 ms vs the next key) can miss an exit under offload load and fail the
  exits stage: answer on a gate the test opens instead (slash.test.tsx, cb61d41).
- The hosted app's log is mostly `core.span` lines: filter them out before you look for errors.

## How
- Baseline: `offload -- bun test`, `offload -- bunx tsc --noEmit`,
  `offload -- bash -c "cd app && bun run check:plain"` (run with run_in_background).
- Hosted app log: `journalctl --user -u mission-app --since -48h`, drop `core.span` lines.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/bugee --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/bugee` and `mission who`.
