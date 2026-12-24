# Handoff: bin

Repo: this repo. Mission page: `docs/missions/bin.md`. Lead gen 1 (2026-12-02). The ledger `mission/bin` holds the
streams and the road; read `mission road mission/bin` and `mission ledger mission/bin --verify` first.

## Goal
One compiled `mission` binary replaces the bash `mission` CLI: same commands, same output, same ledgers, much faster.
No plugin. Written with Tinker, benched, with telemetry to the Victoria stack.

## Done
- Catch-up with the frozen bash (claim/free/who, retire, rules, road --all); golden re-recorded from it: 45 cases.
- The core on Tinker (@tinkered/core 0.45.0 since 12-13, the human's yes; built on 0.36.12): `src/mission/*` (each command and helper is an operation of the
  capsule `mission`), `cmds/mission.ts` (the seam), `cmds/host.ts` (disk, processes), `cmds/link.ts` (Paseo).
  `bunx tinker check`: OK (types, lint, rules, graph, tests, exits, effects). Golden through a real scope
  (`test/tinker/golden.test.ts`): 45/45. Full suite: 481/481 (offload, 12-13).
- Tinker 0.45.0 (12-13): no casts, no plain helpers (they live in resources: `claims.changes`, `lead.git`, `landed`,
  `ledger.smoke`, `askedAgo` and `wrapWords` in `text`). Closures inside a run that read names around them carry
  `// tinker-gap: G1` (`docs/tinker-gaps.md`, lagz0ne/tinkered#134): remove the markers when it is fixed.
  `tinker.json` tests run `test/worktree.test.ts` too: it reaches the worktree exits. Bench vs the 0.36.12 bin
  (median of 10): the same within noise, outputs equal.
- Telemetry: `src/telemetry/index.ts`, `cmds/spool.ts`. One spool line per command, a detached sender at most every
  30 s. Sinks in `~/.config/mission/config.json` ("telemetry": logs, metrics, traces URLs), never in the repo.
  `MISSION_TELEMETRY=off` turns it off for one call.
- Build: `bun run build` compiles `cmds/mission.ts` to `dist/mission` (machine code, Bun's `--aot`; `--bytecode` is the way back).
- Switch tool: `bun scripts/switch.ts to|back|which` (bash kept as `~/.local/bin/mission.bash`).

## Numbers (rough: a shared box; scripts/bench.ts --no-socket, median of 10 unless said)
- bash vs Tinker bin: status 8609 -> 164 ms (52x), board 9042 -> 193 (47x), road 43 -> 23, who 340 -> 105, cold 9 -> 18.
- pre-Tinker bin vs Tinker bin: cold 15 -> 19, road 22 -> 23, who 99 -> 112, status 159 -> 150, board 181 -> 181.
  cold +4: the scope start. who +13: claims read every agent record through ops. Both in the ledger.
- telemetry off vs on, one bin, median of 30: cold 15 -> 17, road 25 -> 25, who 101 -> 103, status 162 -> 173,
  board 190 -> 196. status and board vary by ~100 ms (the Paseo daemon), so their delta is in the noise.
- Live compare (`bun scripts/live-compare.ts --new dist/mission`, read only): 194 commands. Run 1: all the same.
  Run 2: `status` (no argument) differed on all 3 tries while leads worked (bash takes 7.5 s, context numbers move);
  run by hand twice after: the same.

- Speed leg (after the switch): who 85 -> 45 ms (bench, median of 10; bash 348), from a cache of the agent-record facts
  (`~/.cache/mission/agents.json`, keyed by stat). road 19-33, ledger 20, status 174, board 158 ms: every mark of
  Done when 4 is met. Live compare against `mission.bash` after it: 194 the same.

## Design choices
- Pure text helpers (jq order, padding, dates) are one resource `text` (a library, no spans); the jq order is its
  own resource `order`. Domain logic and IO are operations; the host, Paseo and the spool are slots the cmd fills.
- `tinker/plain` wants every named function to be an op; one exception in `tinker.json` (`plain.entries`): the span
  sink `export` of the telemetry tap, which Core calls.
- The plugin (`server/`) still runs the old `server/core`: two copies of the core until the plugin goes or moves to
  `src/mission`.
- The agent-record cache lives in `cfg.cacheDir` (`~/.cache/mission`, or MISSION_CACHE_DIR), never in the ledger folder.
  Deleting it is always safe. The bench and the live compare take `~/.local/bin/mission.bash` as bash once it exists.
- The test world dates its old ledger from the test clock (`NOW - 3 days`), so board reads file times in process.

## Not fixed (from the reviews; small, odd inputs)
- `free` of a name that starts with `-`; a null last line at retire; a corrupt ledger line (bash road says "no road",
  we fail with the JSON error, as the old core); the sed regex of the dir.
- A ledger that cannot be read (EACCES) reads as empty (old core: an error).
- `canon` of claims no longer resolves a relative project folder (all configured folders are absolute).
- Telemetry: a crash between the state write and the batch removal counts that batch twice; a line appended in the
  instant of the spool rename can be lost.
- The name of the human is in `CLAUDE.md` and in one golden case text (`test/claim-cases.ts`); changing the case
  needs a golden re-record.

## In flight
Nothing. Every leg of the road is done; the mission waits for the human to retire it.

## Decisions of the human (a change needs a new yes here)
- 2026-12-02: differences 1-5 in `docs/handoff/plugin.md` ("Differences"): yes, keep the new behavior (it stops on
  errors where bash goes on). 6 and 7 are plugin-only: out.
- 2026-12-02: switch as fast as you can. No day beside bash: a live compare of every read command (road, ledger,
  board, status, list, who, rules) on all live ledgers and missions, 0 differences. The switch has the yes when the
  golden cases, the live compare and a one-command way back (bash kept as `mission.bash`) pass; then the lead switches
  and logs it. Speed: faster than bash on status and board is enough; 500 ms / 50 ms after the switch.
- 2026-12-02: the bash `mission` is frozen. Nobody changes it.
- 2026-12-02: write the binary with lagz0ne/tinkered (@tinkered/core 0.36.12); commands are operations in one scope;
  `tinker check` must say OK. Bench each change (median of 10: cold, road, who, status, board); a step that makes a
  command slower needs a reason in the ledger. Telemetry to the Victoria stack (logs 9428, metrics 8428, traces 10428)
  through a local spool shipped in the background, at most 2 ms per command, one log line and one span per command,
  metrics mission_cmd_duration_ms and mission_cmd_total by command and exit code, and a count of the lines not
  shipped. The host comes from one line of a secrets file; the URLs live only in the config file. Tinker, the bench and
  the telemetry are part of done, before the switch.

## Waiting on the human
Nothing.

## Traps
- The real daemon opener (`cmds/mission.ts`, `host.daemon`) is under no test: the tests use a made-up Paseo. After a
  change there, run the bench: its "equal output" column shows a broken status or board (12-13: an async opener printed
  "mission: [object Promise]" with 481 tests green).
- Hooks call `mission` with a 20 s timeout. Keep each read command fast and quiet on stderr.
- One request to the Victoria host takes about 420 ms: never on the path of a command.
- VictoriaMetrics hides the last 30 s from an instant query (latency offset): wait before you check a new sample.
- A script outside the repo that imports `@tinkered/core` gets a second copy of Core; import it from this repo's
  node_modules.
