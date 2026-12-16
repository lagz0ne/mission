# Handoff: command-batched-mission

Written 2026-12-16 by paseo-1ffae9d. Repo: `mission` (main checkout). Mission page: `docs/missions/command-batched-mission.md`.
Leads so far: paseo-1ffae9d. Do not resume it.

## Goal
Say what the human's 12-15 advice ("don't spam tool calls; batch the work in one resumable bash script") is worth.
The human's word, 12-16: one round on mission/app ships, then retire.

## Done
- Early look, 5 leads that got the advice (12-15 05:48 UTC): new-new, app, design-from-app, codex-backend,
  zero-issues. They took it up (.sh scripts written in 24 h: 0 -> 13-44). Model calls per finished item: mixed
  (2 better, 2 worse, 1 flat). Commands per model call did not rise. Notes on leg `early`.
- Round 1, mission/app ships since 12-13 (95 from the ledger):
  - inline ships before the advice (n=66): median 7-10 min, 6-9 model calls, 37-57 tool calls.
  - ship.sh ships (n=5, 12-15 06:13-16:46): median 25 min, 10 model calls, 30 tool calls; 2 failed once and
    resumed with FROM=, none was rerun from the start.
  - after the app lead's session moved to its worktree (12-15 16:47): 6 ships, all inline again, 0 with ship.sh.
  - the 52-min ship before the advice (profiles.one, 28f8c7b) had 3 full checks rerun from the start.
- Verdict: the advice cut tool calls per ship and made a failed ship resume instead of rerun. It did not cut model
  calls or wall time (offload queue waits dominate), and it did not survive a new session: ship.sh lives in a
  work dir, not in the repo. Notes on legs `r1-*`.

## In flight
In the ledger: `mission ledger mission/command-batched-mission --verify`. Nothing open; the mission is retired.

## Next steps
1. None. If the human wants the advice to stick: the ship script goes into the repo (mission/app's call).
2. A new round would reuse the method in the notes of `r1-collect` (how:), not new metrics.

## Waiting on the human
- none (retire: `mission retire mission/command-batched-mission`)

## Traps
- Model calls: count assistant messages whose model is not `<synthetic>`; Code Mode's inner calls are
  `<synthetic>`/isVirtual lines and inflate the per-session counts in the signals file.
- The old app lead's transcript is 550 MB: stream it with a time filter, under `ionice -c3 nice -n19`.
- Leads started after 12-15 read the advice from the shared memory: no clean control group.
- Ledger closes without "live" are ships too; filter on a leading sha.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/command-batched-mission --verify`.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission leg show mission/command-batched-mission r1-measure` for the numbers.
