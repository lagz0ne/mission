# Mission: road-loop

Goal: A lead works one leg per fresh session. Every fact the next session needs lives in the leg, not in the context.

Why (the human, 2026-12-02): what a lead learns from images, binaries and tool output piles up in the context; most of
it has no value or is already in the road. Move what matters into the road item. Then a lead can restart with no
context and retrieve through the road item. The loop is doing the road: one leg per fresh session.
Today legs are thin: 996 legs, median text 81 chars.

## Done when
1. `mission note <p/s> <leg> "<text>"` appends a note to a leg. A note holds a fact, a file path, a commit, or what an
   image or a binary shows.
2. `mission leg <p/s> <leg> done` refuses when the leg has no note since it became `now`.
3. `mission leg show <p/s> <leg>` prints the leg card: goal, state, notes, streams, check. It takes 50 ms or less, and
   the card is 2k tokens or less.
4. A Stop hook ends the session after a leg goes `done`. Paseo starts a fresh lead with only: rules + `mission road`
   + `mission leg show <now leg>`.
5. Safety stop: when the context reaches 200k inside one leg, the hook asks the lead to write notes, then restarts it
   the same way.
6. Proof on one live mission for 1 day: $ per call, average context, and legs done compared with the 400k days.

## Out
- The reporter, the board layout, compaction settings of other agents.

## Rules (as for mission/bin)
- Build on the Tinker binary (`src/mission`, `cmds/mission.ts`); `tinker check` says OK.
- Bench every change (`scripts/bench.ts`, median of 10); a slower step has its reason in the ledger.
- Telemetry through the spool; golden cases; one small commit per change; a cross-review before a leg is done.
- New commands and the new `leg done` gate have the human's yes (2026-12-02); each other change of output needs one.

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test, a fixture or a commit
  message. The repo is public.
- Commit a real ledger. Fixtures are scrubbed copies.
- Write a live ledger other than this mission's, message a live lead, or change `~/.claude/settings.json` without the
  human's yes.
