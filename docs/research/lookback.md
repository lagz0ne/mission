# Lookback and claims (design, 2026-12-16)

For mission better-retrieval, legs lookback and claims (Done when 2 and 3). Not built yet. Needs the human's yes to the
lines below (CLAUDE.md: a change of output).

## Lookback: the record of the other mission, only on a conflict
When `who` or `claim` prints a conflict with another mission (not with origin/main), it prints under it what that
mission's record says about the file: its notes and legs whose text names the file's full path, newest first, at most
3, each cut to 160 characters. Nothing prints without a conflict, so a lead reads the record only when git shows a
clash (the human, 12-16: "the lookback might be needed, but not before that").

Measured (12-16, all 56 ledgers): 601 of 3135 notes (19%) and 354 of 4267 legs (8%) name a file path.

Size: at most 3 lines a conflict, and lookback for at most 5 conflicts a run: under 1k tokens.

## New output (needs the human's yes)
Under a conflict line with a mission, indented 2:
- `  gamma/two (lead 1e55d35, live), 12-16 04:48 note on conflicts: found: src/x.ts takes the new ... `
- `  gamma/two (lead 1e55d35, live), 12-16 03:10 leg b-ident: cmds/mcp.ts change, runner(argv, signal, env)`
- with no hit: `  gamma/two (lead 1e55d35, live): no note or leg names src/x.ts.`
- after 5 conflicts: `  (lookback for the first 5 conflicts only)`

## Claims in a worktree: optional, intent only
In a worktree the claim locks nothing today, and `who` now shows real conflicts. The worktree lead rule changes from
"Claim the files and folders your mission changes, before you change them:" to:
- `A claim is optional here: it only says what you plan to change. mission who shows where git would really conflict:`
In a shared checkout nothing changes: a claim still refuses. Command names stay; old ledgers with claim lines still read.
