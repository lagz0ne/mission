# Handoff: road-loop

Repo: this repo. Mission page: `docs/missions/road-loop.md`. Lead gen 1 (2026-12-02), the lead of mission/bin before.
Read `mission road mission/road-loop` and `mission ledger mission/road-loop --verify` first.

## Goal
One leg per fresh session: every fact the next session needs lives in the leg (its notes), not in the context.

## Done
- Nothing yet. Starts from the Tinker binary of mission/bin (`docs/handoff/bin.md`), installed as `mission`.

## Design (leg design, 2026-12-02)
Prior art, and what this mission takes from each:
- Ralph loop (G. Huntley, 2025): a new agent process with an empty context on every pass; state lives only in files
  (fix_plan.md, AGENT.md, git); "one thing per loop"; no compaction. Taken: one leg per session, state in the ledger.
- Anthropic, "Effective harnesses for long-running agents" (2025-11): each session starts fresh and reads a progress
  file, the feature list and git log; it works on one feature, then writes progress and commits. Taken: the leg card is
  the progress file of one leg; the done gate is the "write progress before you stop" step.
- Claude Code Stop hook (`decision: block` with a reason): the way to ask a lead for notes before it may stop.
Shapes:
- A note is a ledger line `{"t","by","kind":"note","leg","text"}`. It has no `stream`, so stream and road readers
  (and the bash CLI kept as the way back) pass over it. The writer must be the mission's lead (as open/log/close).
- Gate: `leg <leg> done` needs a note on that leg after the leg's last `now` line (any note, when it never was now).
  The refusal says what to run: `mission note <p/s> <leg> "..."`.
- Card (`mission leg show <p/s> <leg>`): the leg's text (the goal), state and since when, place on the road, the notes
  (newest kept when the card would pass 2k tokens: about 8000 characters), the streams on the leg with their check and
  last result.
- Restart: the Stop hook of a lead, after a turn in which one of its legs went done and the road has a leg to do,
  starts a sender apart (as telemetry does) that archives this lead and starts a fresh one, gen + 1, whose prompt is
  the rules, `mission road` and `mission leg show` of the now leg (or of the first next leg, to set now). Safety: at
  200k context inside one leg the hook blocks once with "write notes", then restarts the same way.

## In flight
See the road.

## Decisions of the human (a change needs a new yes here)
- 2026-12-02: the mission and its page (Done when 1-6). New commands `note` and `leg show`, and the gate on
  `leg ... done`, have the yes: they change the commands and output of the frozen bash CLI on purpose.
- Same rules as mission/bin: bench every change (median of 10), telemetry through the spool, golden cases, atomic
  commits, a cross-review before done.

## Waiting on the human
Nothing yet.

## Traps
- Hooks call `mission` with a 20 s timeout; keep read commands fast and quiet on stderr.
- Golden cases of the old commands come from the frozen bash; new commands have no bash, so their golden output is
  recorded from the binary and checked by hand.
