# Lookback: cross-review (12-16)

The diff: 633f81c..6ebce8e (lookback and the optional claim). codex exec did not finish (it kept reconnecting), so a
fresh subagent did the review instead. It found 4 problems, all fixed in one round:

1. A path that is part of a longer one counted as a hit: `src/x.ts` matched `src/x.tsx`, `lib/src/x.ts` and
   `src/x.ts.bak`. Now only the full path counts. A ":" or "." right after it still counts.
2. A ledger with a line that is not JSON printed "no note or leg names <file>". Now it prints
   `<mission> (lead …, live): its ledger cannot be read.` A missing ledger still prints "no note or leg names".
3. When two paths given to `claim` or `who` covered the same conflict, its lookback printed twice and took two of
   the 5 slots. Now each conflict gets one lookback.
4. Tests were missing for claim's lookback, the limit of 5 and an unreadable ledger. They are in
   test/conflicts.test.ts now, for both cores.

A second review of the fixes found no problems. One thing to know: `./src/x.ts` does not count as the path.
Run on vibea2: 113 tests pass in 5 files (conflicts, stamp, controller, host-list, worktree). tinker check --no-tests
passed tsc, lint, rules and graph.

verdict: ok (4 findings fixed)
