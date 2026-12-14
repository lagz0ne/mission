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
- 7273a63 b-offline (offline page from the service worker, 502-504 too; reconnect bar, Retry now; a server check every
  30 s), build 2026.12.14-1316.
- 91fbd97 b-polish (a throw after ready kept; stop message; The brief by route match), build 2026.12.14-1358.
- c011c69 b-tool-shift (CLS 0.369 to 0; render per chunk about 28.6 to 4.1 ms; runs of steps never remount; markdown
  by blocks; scroll hold for Safari; gfm deps declared; row-menu admin test 45 s), build 2026.12.14-1448.
- e93591a b-polish2 (own words when a ready mission cannot open; check-sw 404 step), build 2026.12.14-1507.
- 46dc657 b-md-split, b-polish3 (the streamed split matches a whole parse; failWords tested), build 2026.12.14-1525.
Held: the CLI first-line commit 7d1da98 on branch worktree-agent-a0fe6acc980d04cf8 (the human chose app-only).
Worktree subagents running (each returns branch commits, unpushed):
Round 1 is done (leg r1). Round 2 (leg r2) started 15:29 with a green baseline: root bun test 551 pass, tsc ok,
app tinker check OK at 46dc657, no errors in the hosted log for 7 h. ask-r2 asks the human for the next bugs.
- b-leftovers (worktree-agent-a9349d6e45f649e71): tilde fence regex, CRLF fast path, a fence test, a check-sw comment.

## Next steps
1. When a subagent returns: rebase onto origin/main (graph conflicts: take main's, then regenerate), one offload run
   of `tinker check --write` plus the build (pull graph, effects and app/dist-new; pin --host vibea2, vibea flakes on
   browser hook timeouts; pin nothing else, see Traps), a fresh Fable cross-review, commit the graph, push, move app/dist to the old-dists folder,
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
- offload has 1 slot on each host; four runs at once wait in line. work/perf (12-14 13:13): pin --host vibea2 only
  for browser test files and the full check; plain tests, typecheck, lint and check-sw go unpinned. Tell subagents.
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
