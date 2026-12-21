# Mission: mediator-2

Lead: paseo-64d5b05. Accepted: not yet (draft 2026-12-21).

## Mission
A lead on a long run works as a mediator by default: it plans, hands the build to workers, checks their proof,
and stays free to talk with the human and the other leads.

## Success
- `mission rules <p>/<s>` for a lead says the mediator way as the default, with no "if long-running" hedge:
  the lead hands each build leg to a worker, and does only small steps itself (test: `bun test test/session.test.ts`).
- The rules say what a hand-off holds: worker id, scope, check, on the ledger stream (`mission open ... --owner`
  or the log line). A lead after a compaction finds each live worker from the ledger alone (test in test/session.test.ts).
- The two cores (src/mission/texts.ts, server/core/texts.ts) print the same rules (golden tests pass).
- After go-live: over one day, leads with 3+ build legs hand at least half of the build legs to workers,
  measured by a script over the ledgers (owner on the stream is not the lead). Today's number is measured first.

- A mission can switch on demand: `mission mode <p>/<s> mediator|solo` writes a ledger line; `mission rules`
  then prints the mediator lines (or not). The switch outlives a compaction and a new lead (test in test/session.test.ts).

- Speed: a worker's report reaches the mediator lead without the mailbox window, and the lead is not woken
  by every small event (the human, 12-21 08:10: "the biggest catch is the speed"). Measured before and after.
- Workers share the mission's one worktree (the human, 12-21 08:45: many worktrees hurt speed). Files are claimed per leg;
  `mission who` shows which leg and worker holds a file; a claimed file blocks another leg of the same mission.

- The loop: once a mission has its goal, the lead runs leg after leg on its own, like /goal or /loop, until the
  goal's checks pass or the human retires it (the human, 12-21 08:14). It stops early only when an ask blocks every leg left.

## Not in
- A new command to start a worker. The lead uses the tool its harness gives (sub-agent or Paseo agent).
  Back when the day count shows leads cannot start workers.
- The mailbox (mission-mediator, done). The reporter's rules.

## Must not
- Change the live tools in `~/.local/bin` or `~/.claude/settings.json`. Go-live waits on the human.
- Break old ledgers: a stream with no owner still reads.

## Verify
- `bun test` and the golden tests pass; `mission rules` from this worktree shows the new lines.
- The day count script prints before and after numbers on this page.

## Open question for the human
- Human 2026-12-21 08:03: "normal mission can also be turned to mediator based on demand".
- Which missions start as mediator? Pick: a mission starts as mediator when the human says long run
  (`mission new ... --long`) or its road grows to 3+ build legs; the rest start solo; any one switches with `mission mode`.
  Reason: short missions stay fast, long ones get workers. The other: every mission starts as mediator.
