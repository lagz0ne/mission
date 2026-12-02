# m: bin

Lead: `mission status mission/bin`. Agreed by the human: 2026-12-02 ("do not care about the Paseo plugin; make a binary that replaces the current mission"). State: open.
The human, 2026-12-02: "switch from bash to the binary as fast as you can."

## Goal
One compiled `mission` binary replaces the bash `mission` CLI. Same commands, same output, same ledgers, much faster.
Leads and hooks call it as they call bash today. No Paseo plugin is needed.

## Done when
1. `bun build --compile` makes one file, `mission`, with no node_modules beside it.
2. It has every command of the bash CLI as it is now, the changes since 2026-12-01 included:
   `claim`, `free`, `who` (and `who @paseo-<id>`), the new `retire`, the new `rules` text, `road` and `road --all`.
3. Golden cases recorded from the current bash CLI pass on the binary. Real ledgers (read only) give the same
   `road`, `ledger`, `board`, `status`, `who` text as bash.
4. The bench script (median of 10, rough on a shared box) shows, with no plugin running: faster than bash on
   status and board (enough for the switch). After the switch: status and board at most 500 ms, road, ledger and
   who at most 50 ms.
5. Every read command (road, ledger, board, status, list, who, rules) of `mission-next` and bash, run on all live
   ledgers and missions (read only), shows 0 differences. (Was: one day beside bash; the human changed it 2026-12-02.)
6. A switch with a way back: the bash file is kept as `mission.bash`; one command goes back to it.
7. Before the switch (the human, 2026-12-02): the binary is written with Tinker (@tinkered/core 0.36.12, commands are
   operations in one scope, `tinker check` says OK); each change is benched (median of 10: cold, road, who, status,
   board) and a slower step has its reason in the ledger; telemetry goes to the Victoria stack through a local spool
   shipped in the background (at most 2 ms per command; one log line and one span per command; mission_cmd_total and
   mission_cmd_duration_ms by command and exit code; a count of the lines not shipped), with one VictoriaLogs and one
   VictoriaMetrics query that return them.

## Out
- The Paseo plugin, the agent tools, the socket and the tab. Leave their code. Change it only if the core needs it.
- `mission-health` and the hook scripts. They call `mission`, so they get the binary by the switch.
- New commands or new output. They wait until the switch is done.

## Ask first
- The switch of `~/.local/bin/mission` has the human's yes (2026-12-02) once the golden cases, the live compare
  of 5 and the way back of 6 pass. Then the lead switches and logs it.
- A new runtime dependency. (@tinkered/core has the human's yes, 2026-12-02.)
- Each place where the binary prints or does something other than bash (list them in the handoff file).

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test, a fixture or a commit
  message. The repo is public.
- Commit a real ledger. Fixtures are scrubbed copies.
- Write a live ledger, message a live lead or change `~/.claude/settings.json`. Change `~/.local/bin` only for
  `mission-next` and the switch.
- Change the bash `mission`. It is frozen from 2026-12-02: nobody changes it.
