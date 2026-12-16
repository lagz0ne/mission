# Handoff: better-retrieval

Written 2026-12-16 06:55 UTC by lead f63e495 (generation 1), parked for the move of Mission's home to smith.
Repo: `dev/mission` on vibea, worktree branch `m-better-retrieval`. Mission page: `docs/missions/better-retrieval.md`
(merge first; the human's yes 12-16 03:46). Leads so far: f63e495. Do not resume it.

## Goal
Merge first: git shows real clashes between live branches, so leads stop telling each other which files they touch.
Look back into the other mission's record only on a conflict. A general search (find, linked Q&A) is cut unless the
proof day shows questions remain.

## Done (all on origin/main; the human's yes for each output change, written here as CLAUDE.md asks)
- measure (rough): 589 lead-to-lead messages; 337 name a file or a commit, about 26 ask.
- no-ask (the human 03:07): worktree rules, claim, who and the MCP claim tool no longer say agree first. 54d6da0.
  The rule went to all 14 live leads by message at 03:19 (the human 03:15: send new instructions directly).
- conflicts (the human's yes 05:03 to the lines in docs/research/conflicts.md, Fable's version): who and claim name
  real conflicts by git merge-tree in memory, at the caller's own lines; rule line "Before you ship, run mission who
  and settle what it says conflicts." 0ff4b5c..633f81c, reviewed by a fresh subagent, fixes in. Bench: who 134-155 ms
  median (old 127-129), slowest 324 ms, rough.
- lookback and claims (the human's yes 06:28 to docs/research/lookback.md): under each conflict with a mission, its
  notes and legs that name the file (3 at most, first 5 conflicts); in a worktree a claim is optional. 6ebce8e.

## In flight
`mission ledger mission/better-retrieval --verify`. No stream open.

## Next steps
1. Cross-review the lookback diff (git diff 633f81c..6ebce8e -- src server cmds test); codex if it connects, else a
   fresh subagent. Fix in one round.
2. Root tinker.graph: refresh after a rebase (see Traps). If the commit after 6ebce8e did not land, do it first.
3. proof leg: 1 day on live leads (messages by kind vs the 589; conflicts caught before a rebase). It needs the new bin
   installed for live leads; the install waits on Duke's yes (migrate-to-smith held ask-install). Until then live
   leads run the old who.

## Waiting on the human
- none on this road (proof waits on the install, which is another mission's ask).

## Traps
- tinker check on origin/main stops at rules on two findings that are not ours: cmds/mission.ts:138 tinker/plain
  (906b8c6, make-mission-works-cross-hosts, told) and test/host-list.test.ts:69 tinker/floating. Until they are fixed
  a full check cannot say OK; run the tests and read the rules lines for your own files.
- The root tinker.graph has a files/lines count line every root commit changes: after each rebase run
  `offload --host vibea2 --pull tinker.graph -- bunx tinker graph --write`, commit, push. Main moves fast.
- A server/core change needs `bun scripts/stamp.ts` (test/stamp.test.ts fails otherwise; tinker check does not
  run it). Two leads reported it on 12-16 when I missed it.
- work/perf 12-16: one offload run per round (tests and checks in one bash -c), at most 2 runs at a time.
- A ledger check that runs offload times out at close (queue wait). Prove with a kept offload log read by the check.
- This worktree has no node_modules: tests run only through offload.
- codex exec kept reconnecting on 12-16 (three times, no verdict). Fallback: a fresh subagent review.
- Tinker rules: no `as` casts, no plain helper functions (use an operation, a resource entry, or a closure in run).

## Schedules and heartbeats
- none.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/better-retrieval --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short` in the worktree on vibea.
4. `mission road mission/better-retrieval`.

## How
- Ship from the worktree: `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.
- Checks: `offload --host vibea2 -- bash -c 'bun test <files> && bunx tinker check --write'` (pull tinker.graph
  and tinker.effects with --pull).
