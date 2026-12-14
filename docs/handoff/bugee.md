# Handoff: bugee

Written 2026-12-14 by paseo-6f70285. Repo: this repo. Mission page: `docs/missions/bugee.md`.
Leads so far: paseo-6f70285 (generation 1). Do not resume it.

## Goal
Kill Mission's bugs round after round: a failing test first, a fix by a subagent in its own worktree, the lead's
check and a cross-review, one commit per bug. The human picks the order and says what is a bug.

## Done
- Mission page written (not yet agreed; leg `ask-page`).

## In flight
In the ledger: `mission ledger mission/bugee --verify`. Take `page` first: nothing is fixed before the human's yes.

## Next steps
1. Get the human's yes on the page; then write "Agreed by the human, <date>" in it and commit page + this file.
2. Read the baseline logs (leg `intake`), make one `b-<slug>` leg under `r1` for each real failure.
3. For each bug: `mission who <files>`; a live owner gets `mission send`; else start a worktree subagent.

## Waiting on the human
- `ask-page`: yes to the page as written (my pick).

## Traps
- codex has no login here: cross-review with a fresh Fable agent.
- mission/app's lead is live and claims most of `app/src` and `app/package.json`; the shared checkout holds its
  uncommitted lines. Never `git add -A`; commit only bugee's own paths.
- Full checks (root tests, tsc, tinker check, browser tests) go through offload, never straight on the box.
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
