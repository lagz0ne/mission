# Mission: mediator-2

Lead: paseo-64d5b05. Accepted: 2026-12-21 08:55, the human: "Yes to all three: prompt-next.md and worker.md as agreed, --leg on claim/free/who, and the Stop hook loop now."
Mode: mediator (2026-12-21).
Doer: 1a0340b5 (2026-12-21). The human, 13:01: one main doer for focus work; the lead talks and takes every interruption.
The human, 13:04: no hand-offs or shared files inside a mission; the lead does mostly read-only, small recoverable work;
the doer makes the mission meet its goal (builds, commits, ships). Text: docs/research/mediator-2/doer-rules.md.

## Mission
A lead on a long run works as a mediator by default: it plans, hands the build to workers, checks their proof,
and stays free to talk with the human and the other leads.

## Done when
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
- The goal-loop hold for Codex leads (no Stop hook there; the plugin would send it). Back when a Codex lead runs a long mission.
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

## Done (shipped to main)
- Lead rules + first message: mediator mode, goal loop, claims per leg (e9c8ed7e, f4a3d2d4, tests 0215cd3c 2268d503). Rules 7,853 -> ~6,416 chars.
- mission claim|free --leg, who shows leg and worker (1f3a4898, 5a76825a).
- Goal-loop hold in the Stop hook (55507bf0, 5787e28b); setup always installs it (8b5b22e2); hold-only where the plugin loads.
- scripts/delegation.ts baseline: 12-14..12-21, 4 of 503 build legs had a worker (1%) (95db1ead, 1ad41273).
- Test-world lock: token + guard, stale lock expires (82a8900c).
- Codex cross-review, 3 rounds: 16 findings fixed (dist/mediator-2/review*.md on the box). Full suite 1282 pass.
- far: --leg through the far shim, MCP tools and runner (567dd0f6); live at home 12:38.
- speed: the hold held WAITING: jobs ends (15 of 18 holds, +37 s each; smith turn median 83 -> 208 s). Now it trusts
  WAITING: jobs|workers (336d8bec, stamp cb9bed94). scripts/turn-times.ts measures turns per lead per hour (69ea9ab6).

## Next steps
1. Live since 2026-12-21 10:33 (bin 273a0153, release -> src-273a0153, Stop hook --hold-only, skill says Done when).
   Way back: sh dist/mediator-2/goback.sh (in the mediator-2 worktree's dist, not in git).
2. At a quiet time: restart the mission daemon, so running leads' MCP tools get the new code (it stops every lead).
3. live-3 done 13:05 (the human's yes): bin + release cb9bed94; the hold trusts WAITING: jobs. Way back: goback-3.sh.
   live-4 done 13:56: bin + release d9a4ba81 (doer rules round 3, far-hold code). Way back: goback-4.sh.
   far-install done 13:57 (the human's yes): controller restarted (systemctl --user stop its unit; mission daemon start),
   mission-setup --host vibea (settings backup on vibea). vibea2 runs no leads: install there when it does.
   tell done 13:58: transition prompt (docs/research/mediator-2/transition.md) to 10 leads, delivery by 14:13.
4. far-hold: design in docs/research/mediator-2/far-hold.md (worker far-hold.1), then build; tell the human what
   changes on vibea and vibea2 before installing. 5. doer: rules, hook and who for one doer per mission (docs/research/mediator-2/doer-rules.md), queued to the doer.
   tell: each live lead runs mission rules <key> (after live-3).
6. After a week: bun scripts/delegation.ts --since 2026-12-21T10:33:00Z and compare with the 1% baseline.

## Follow-ups (not blockers)
- Long-run "next round" message is binary-only; the plugin core prints no leg review (split older than this mission).
- A handoff page with no State: line: retire prints "has no State line".
- The goal-loop hold does not reach Codex leads (no Stop hook). Not in.
- Recall wording lost "the human reads it cold" and the list of what to show; one line brings it back.

## Traps
- mission on PATH is the live tool (no --leg until golive): test this worktree with bun cmds/mission.ts. A live "claim --leg" claims "--leg" as a path.
- Codex workers in mode auto ask for each Paseo MCP call: use auto-review.
- File-mode tests need umask 022. Tests share /tmp/mission-golden: run the full suite only when no worker runs.
