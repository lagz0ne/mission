# Handoff: road-loop

Repo: this repo. Mission page: `docs/missions/road-loop.md`. Lead gen 1 (2026-12-02), the lead of mission/bin before.
Read `mission road mission/road-loop` and `mission ledger mission/road-loop --verify` first.

## Goal
One leg per fresh session: every fact the next session needs lives in the leg (its notes), not in the context.

## Done
- Nothing yet. Starts from the Tinker binary of mission/bin (`docs/handoff/bin.md`), installed as `mission`.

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
