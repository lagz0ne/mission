# Mission: road-loop

Goal: A lead keeps its session and stays fast. Every fact the next session or the next compaction needs lives in the
leg, not in the context. (The first goal, one leg per fresh session, was changed by the human on 2026-12-02: too
disruptive. See Done when 2, 4, 5.)

Why (the human, 2026-12-02): what a lead learns from images, binaries and tool output piles up in the context; most of
it has no value or is already in the road. Move what matters into the road item. Then a lead can restart with no
context and retrieve through the road item. The loop is doing the road: one leg per fresh session.
Today legs are thin: 996 legs, median text 81 chars.

State: done (2026-12-11). Done when 1-6 checked with the dw.1-dw.6 streams; the handoff says what each proof covers.

## Done when
1. `mission note <p/s> <leg> "<text>"` appends a note to a leg. A note holds a fact, a file path, a commit, or what an
   image or a binary shows.
2. `mission leg <p/s> <leg> done` prints one hint line when the leg has no note since it became `now`. It never refuses.
3. `mission leg show <p/s> <leg>` prints the leg card: goal, state, notes, streams, check. It takes 50 ms or less, and
   the card is 2k tokens or less.
4. Measured first, on 3-5 lead sessions: context per call, legs per compaction, what fills the context, files read
   again after a compaction, $ per call. The lead rules and the compaction change only where the numbers show a gain.
5. A compaction text that keeps the human's words, open decisions and dead ends, tried by hand first. Only if it helps:
   `mission compact` through a PreCompact hook (leads only), and `mission context <p/s>` if gaps remain.
6. Proof on one live mission for 1 day: $ per call, average context, and legs done compared with the 400k days.

## Out
- The reporter, the board layout, compaction settings of other agents.

## Rules (as for mission/bin)
- Build on the Tinker binary (`src/mission`, `cmds/mission.ts`); `tinker check` says OK.
- Bench every change (`scripts/bench.ts`, median of 10); a slower step has its reason in the ledger.
- Telemetry through the spool; golden cases; one small commit per change; a cross-review before a leg is done.
- New commands and the `leg done` hint have the human's yes (2026-12-02); each other change of output needs one.

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test, a fixture or a commit
  message. The repo is public.
- Commit a real ledger. Fixtures are scrubbed copies.
- Write a live ledger other than this mission's, message a live lead, or change `~/.claude/settings.json` without the
  human's yes.
