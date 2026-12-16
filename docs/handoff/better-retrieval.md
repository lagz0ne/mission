# Handoff: better-retrieval

Written 2026-12-16 by lead f63e495 (generation 1). Repo: `dev/mission`, worktree branch `m-better-retrieval`.
Mission page: `docs/missions/better-retrieval.md` (merge-first; waits on the human's yes, leg page).
Leads so far: f63e495. Do not resume it.

## Goal
Merge first: git shows real clashes between live branches early, so leads stop telling each other which files they
touch, and file locks are no longer needed. Look back into the other mission's record only on a conflict.

## Done
- measure (rough): 589 lead-to-lead messages in 13 lead transcript folders; 337 name a file or a commit, about 26 ask.
  Raw list (private texts) in /tmp/opencode/sends.txt, not in the repo.
- **The human, 2026-12-16 03:07 UTC: "cut the recommended / encouraged to check with other missions about files
  firstly".** This is the human's yes to change these outputs (CLAUDE.md: an output change needs it):
  worktree lead rules (claim line and the "A file that another live mission claims or changes" line), the claim and
  who notices (no "Agree on the approach: mission send ..."), the MCP claim tool text. Both cores
  (src/mission, server/core). Shared-checkout text is unchanged: there a claim still refuses. Stream no-ask.cut.
- **The human, 2026-12-16 03:15 UTC: send new instructions directly to the current leads, do not wait for a
  compaction.** The no-ask rule went to all 14 live leads at 03:19 UTC (mission send).

## In flight
`mission ledger mission/better-retrieval --verify`. Take no-ask.cut first: tests, commit, ship.

## Next steps
1. no-ask.cut: tests and tinker precheck on vibea2, commit, rebase, ship; close with the sha.
2. After the page's yes: conflicts (merge-tree in who), lookback, claims optional in a worktree, proof.
3. find and linked Q&A are cut; a new page only if proof shows questions remain.

## Waiting on the human
- page: the merge-first mission page, yes? Pick: yes.

## Traps
- The no-ask.cut check (offload test run) takes over 90 s, so open timed out on it; that is not a failure.
- Live leads read the new rules only after the new mission bin is installed; until then the message is what they have.
- A message to an idle lead starts a turn: 14 sends cost 14 turns.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/better-retrieval --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/better-retrieval`.

## How
- Ship from the worktree: `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.
- Tests and checks: `offload --host vibea2 -- bun test <files>`, `offload --host vibea2 -- bunx tinker check --no-tests`
  first, then the full `bunx tinker check`.
