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
In the ledger: `mission ledger mission/bugee --verify`. Round 1 (leg r1). Shipped: b-create c935950 (live 2026.12.14-0812;
dialog shuts and opens the mission). Its CLI first-line commit 7d1da98 is held on branch worktree-agent-a0fe6acc980d04cf8
(ask-create-line). Worktree subagents, each returns branch commits, unpushed:
- aca5a566: b-recents, b-switch-anim. Rebased onto main; fixing the cross-review (keepRecent skipped on hover-then-click).
- a2dc952d: b-detail, b-ask-chat, b-long-entry, b-row-admin. Fixing the cross-review (ask bar re-ask, row-menu retire).
  Not rebased: mission/app is landing a lead-lost fix in mission-chat.tsx, row-menu.tsx, life.tsx, asks-screen.tsx,
  lifecycle.test.tsx (freed to it 08:15); rebase onto that, keep its closed-filter change, tell mission/app when
  b-detail ships (it then fixes docs/handoff/app.md:122,387).
- a2581c6c: b-subagents (data plus the card under its Agent call; not chat-screen.tsx or mission-chat.tsx).
hq-ejz closed (unit waits for the bridge; 143 is success).

## Next steps
1. When a subagent returns: rebase onto main (tinker.graph: merge, then regenerate), one full app check through offload
   with --write (pull graph and effects back), a fresh Fable cross-review, commit, push, build in the clean worktree
   (pull app/dist-new), move app/dist to the old-dists folder, rename dist-new to dist, restart, check the build stamp.
2. Close each b-*.fix stream; its check needs the install and no --host (b-create.fix timed out in the offload line).
3. b-subagents-ui: the list over the composer, after a2dc952d ships.
4. Next round: run the baseline again and read the hosted app's log.

## Waiting on the human
- ask-create-line (asked 08:14): a just-made mission on the menu before its lead writes. Pick A (app-only).
- Small picks taken, the human may overrule: recents only while the menu is folded; a lead's foot says works/waits.

## Traps
- codex has no login here: cross-review with a fresh Fable agent.
- mission/app's lead is live and claims most of `app/src` and `app/package.json`; the shared checkout holds its
  uncommitted lines. Never `git add -A`; commit only bugee's own paths.
- Full checks (root tests, tsc, tinker check, browser tests) go through offload, never straight on the box.
- offload installs only the root bun.lock: app commands need `cd app && bun install --frozen-lockfile && ...`.
- work/perf (12-14): subagents run only single test files through offload; the lead runs the full check once per
  change. Building from the shared checkout would ship other leads' uncommitted lines: build in a clean worktree.
- offload has 1 slot on each host; four runs at once wait in line. Do not pin --host for tests: vibea2-only runs queue while vibea sits free.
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
