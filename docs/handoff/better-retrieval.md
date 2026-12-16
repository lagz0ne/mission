# Handoff: better-retrieval

Written 2026-12-16 by lead f63e495 (generation 1). Repo: `dev/mission`, worktree branch `m-better-retrieval`.
Mission page: `docs/missions/better-retrieval.md` (merge first; the human's yes 2026-12-16 03:46 UTC).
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
  (src/mission, server/core). Shared-checkout text is unchanged: there a claim still refuses. Shipped 1da9a08,
  ec8b9d1 (who: a claim in another checkout is a notice, no "Ask it"), bfea77d (canonical paths); on main at 54d6da0.
  Codex cross-review failed twice (reconnecting, no verdict); a fresh subagent reviewed: one low finding, fixed.
- **The human, 2026-12-16 03:15 UTC: send new instructions directly to the current leads, do not wait for a
  compaction.** The no-ask rule went to all 14 live leads at 03:19 UTC (mission send).

- **The human, 2026-12-16 05:03 UTC (ask-lines): yes to the new output in docs/research/conflicts.md, section "New
  output", as rewritten by Fable (commits only, ranges from diff-tree, generated files silent), and the lead-rule line
  "Before you ship, run mission who and settle what it says conflicts."** This is the yes CLAUDE.md asks for.

- conflicts built (both cores, 0ff4b5c gitRun, 1050dac conflicts, c5588da rule line, then the review fixes).
  Bench: who 134-155 ms median (old 127-129), slowest 324 ms, live ledgers, rough. Not tested: a merge-tree failure
  alone (anything that breaks it breaks changedIn first). Left: merges start after changedIn (speed only), a custom
  conflict-marker-size attribute is not read. Codex cross-review kept reconnecting; a fresh subagent reviewed.

## In flight
`mission ledger mission/better-retrieval --verify`. Take the conflicts leg next.

## Next steps
1. After the human answers ask-lookback (docs/research/lookback.md): build lookback in both cores (under each conflict
   line with a mission; notes and legs whose text names the full path; 3 at most, 160 chars; first 5 conflicts), then
   the optional-claim rule line in the worktree rules (both texts.ts). Stamp, tests, tinker check in one offload run.
2. proof: 1 day on live leads needs the new bin installed; the install waits on Duke's yes (migrate-to-smith holds
   ask-install). Until then live leads run the old who.

## Waiting on the human
- ask-lookback: the lookback lines and the optional-claim rule in docs/research/lookback.md. Pick: yes, as written.

## Traps
- The no-ask.cut check (offload test run) takes over 90 s, so open timed out on it; that is not a failure.
- Live leads read the new rules only after the new mission bin is installed; until then the message is what they have.
- A message to an idle lead starts a turn: 14 sends cost 14 turns.
- The root tinker.graph has a files/lines count line that every root commit on main changes, and other leads do not
  refresh it: before each ship, rebase, run `offload --host vibea2 --pull tinker.graph -- bunx tinker graph --write`,
  commit it, push. Main moves fast (two retries on 12-16).
- work/perf 12-16: one offload run per round (tsc, lint, tests in one bash -c), at most 2 runs at a time.
- A server/core change needs `bun scripts/stamp.ts` (test/stamp.test.ts; tinker check does not run it).
- codex exec kept reconnecting on 12-16 (twice, 15+ min, no verdict). Fallback: a fresh subagent review.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/better-retrieval --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/better-retrieval`.

## How
- Ship from the worktree: `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.
- Tests and checks: `offload --host vibea2 -- bun test <files>`, `offload --host vibea2 -- bunx tinker check --no-tests`
  first, then the full `bunx tinker check`.
