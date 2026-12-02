# Handoff: bin

Written 2026-12-02 by the human's helper (not a lead). Repo: this repo. Mission page: `docs/missions/bin.md`.
Leads so far: none. The mission `mission/plugin` (lead paseo-4aac1d7, archived) built the core this mission starts from.

## Goal
One compiled `mission` binary replaces the bash `mission` CLI: same commands, same output, much faster. No plugin.

## Done
- From `mission/plugin` (read `docs/handoff/plugin.md`): the core `server/core/` (19 commands, same text as bash),
  `bin/mission.ts`, 44 golden cases in `test/golden/`, the bench `scripts/bench.ts`.
- Its speed came from the plugin socket: status 8211 to 53 ms, board 9281 to 62 ms. With no plugin, the binary must
  get the Paseo data itself. How fast that is: unknown. Measure it first.

## In flight
Nothing in the ledger yet.

## Next steps
1. Commit `docs/missions/bin.md` and this file. Write the road from the mission page.
2. Measure: `bin/mission.ts status` and `board` with no plugin, on the real daemon, read only (bench script).
   Find where the time goes: the daemon connection, the reads of agent records, or the core.
3. Catch up with the bash CLI. Diff the live `mission` against the copy the core was ported from (2026-12-01 08:20).
   The new parts: `claim|free|who`, `retire` (parks streams, frees claims, lists uncommitted files),
   the `rules` text, `road` (2026-12-02: whole ask text, ✔☺ marks, last 3 done legs, `--all`). Record new golden cases.
4. Build with `bun build --compile`. Run it as `mission-next` beside bash.

## Decisions of the human (a change needs a new yes here)
- 2026-12-02: differences 1-5 in `docs/handoff/plugin.md` ("Differences"): yes, keep the new behavior (it stops on
  errors where bash goes on). 6 and 7 are plugin-only: out.
- 2026-12-02: switch as fast as you can. No day beside bash: a live compare of every read command (road, ledger,
  board, status, list, who, rules) on all live ledgers and missions, 0 differences. The switch has the yes when the
  golden cases, the live compare and a one-command way back (bash kept as `mission.bash`) pass; then the lead switches
  and logs it. Speed: faster than bash on status and board is enough; 500 ms / 50 ms after the switch.
- 2026-12-02: the bash `mission` is frozen. Nobody changes it.

## Waiting on the human
Nothing.

## Traps
- `mission/plugin` notes: the bash CLI calls `paseo` many times; each call starts node, so status takes seconds.
- Hooks call `mission` with a 20 s timeout. Keep each read command fast and quiet on stderr.
