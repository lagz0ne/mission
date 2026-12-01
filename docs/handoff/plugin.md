# Handoff: plugin

Written 2026-12-01 by paseo-4aac1d7. Repo: this repo. Mission page: `docs/missions/plugin.md`.
Leads so far: none before paseo-4aac1d7.

## Goal
Turn the bash mission tools into a Paseo plugin in this repo: same commands, same output, much faster, with a UI tab.
A new machine needs `paseo plugin install <git url>` and one config file.

## Done
- Mission page agreed by the human 2026-12-01. bin-data = A: the bin asks the running plugin over a local socket;
  `@getpaseo/client` is the fallback.
- The core (`server/core/`): all 19 commands, the same text as the bash CLI. 44 golden cases (`test/golden/`), recorded
  from the bash CLI on a made-up world (`test/world.ts`) with a made-up Paseo (`test/fake-paseo.ts`, `test/paseo-shim.ts`).
- The bin (`bin/mission`, `bin/mission.ts`, `bin/run.ts`) and the connection to the daemon (`server/daemon-port.ts`).
  On the real daemon, status, list, doctor and board print what bash prints (`bun run live:compare`, read only).
- The plugin (`index.server.ts`, `server/plugin.ts`, `server/tools.ts`): one agent tool for each command. It is
  installed on the first machine from the git URL under the test id `mission-test`; its log shows no error.
- The socket (`server/socket.ts`): the running plugin gives the bin its Paseo data, and runs for it each command that
  only reads (road, status, board, list, rules, doctor without --fix, ledger without --verify). A check and each
  write stay in the bin. Both ends compare a mark of the core code (`server/stamp.ts`); when the marks differ, or no
  plugin answers, or the plugin is busy or silent, the bin runs the command itself.
- The bench (`scripts/bench.ts`), run on the real daemon, median of 10, a shared box so rough: status 8211 to 53 ms
  (156x), board 9281 to 62 ms (151x), doctor 540 to 49 ms (11x), road 36 to 33 ms (1.1x). Road is under 5x: see
  "Waiting on the human".
- The lead hooks. As plugin hooks (`server/lead-hooks.ts`): the rules of a lead in its system prompt at each open of
  its session, and the road nudge after a turn, as one message, for the leads of each provider. As Claude Code hooks
  (`bin/mission-hook guard | session-start`): the lead guard and the ledger after a compaction, which Paseo has no
  hook for. `mission-hook stop` is the road nudge the old way, inside the turn; the setup does not put it in, so a
  lead is not told twice. 58 cases recorded from the three bash hooks (`test/golden-hooks.json`) pass.
- The setup (`bin/mission-setup`): launchers for `mission` and `mission-hook` in a folder on the PATH, and the two
  hooks merged into the settings of Claude Code after a copy of the file. Proved on a copy of the real settings file;
  the real file and `~/.local/bin` were not touched.
- The tab (`index.client.tsx`, `client/panel.tsx`, `server/view.ts`, `shared/contracts.ts`): a workspace panel
  "Mission" with the board of the project of the workspace and the road of the mission you pick. One RPC
  (`mission.view`) gives it the text that `mission board` and `mission road` print; it reads again each 10 s. Seen in
  the real Paseo web app (see "Traps" for how), with clicks on the chips.
- The README: 5 steps, the config file filled in, what runs where. `test/readme.test.ts` keeps it true.
- Six cross-reviews by a fresh Opus agent (codex has no login). All points fixed, except those under "Differences".

## In flight
In the ledger: `mission ledger mission/plugin --verify`. Streams `core`, `paseo`, `bin`, `tools`, `socket`, `hooks`,
`tab` and `readme` are done in code; they close when the human has answered leg `codex` (who reviews).

## Next steps
1. Legs in road order: `mission road mission/plugin`. All legs are done in code; what is left waits on the human.
2. Leg `proof`, the half that is done (2026-12-01, on a second daemon with a home of its own, see "Traps"; nothing
   live was touched): a fresh Paseo home takes the plugin from the git URL; `mission-setup` on a new Claude config
   folder; `doctor`, `status`, `list`, `board`, `road`; `new` (workspace, lead on the cheapest model, labels,
   prompt); `send`; `retire`; the Mission tab with a live lead on the board.
3. Leg `proof`, the half that waits: the rules in the system prompt of a lead, an agent tool called by a lead, the
   road nudge after a real turn, the guard hook in a real session. Each needs an answer of the model. The first turn
   of the throwaway lead failed with "weekly limit". When a Claude login works on the second daemon: start it, set
   `daemon.mcp.injectIntoAgents` there, `mission new sandbox/<slug> "<a goal that asks for mission_road, for the
   first line of its rules, and for a WAITING line with no road>"`, then read `paseo logs <id>` for the tool call,
   the quoted rule and the one message of the nudge.
4. `mission-health` is not ported yet.

## Waiting on the human
- Leg `codex`: codex is not logged in on the first machine, so no cross-review by a second model family.
- Leg `inject`: no agent on the first machine gets a plugin tool. Paseo sends agent tools only when its setting
  `daemon.mcp.injectIntoAgents` is on; the default is off. With it on, each agent also gets Paseo's own 43 tools
  (`create_agent`, `kill_agent`, `update_agent` ...), which pass by the lead guard unless they are switched off for
  the provider (`agents.providers.<id>.paseoTools.disabledTools`).
- Leg `proof`: the half of the proof that needs a model answer (see "Next steps"). The Claude login in the lead's own
  environment hit its weekly limit; the working one is in the config of the live daemon, which the lead does not
  read without a yes.
- Leg `diffs`: the differences below.
- Leg `bench`: road is 1.1x, not 5x. Bash road reads one file in about 36 ms and asks Paseo nothing. An empty bun
  script alone starts in 5 ms, and the bin needs about 30 ms (start, load, one talk with the plugin). Inside the
  plugin, as an agent tool, road takes about 1 ms. A lean client could reach about 20 ms; only a native client
  (a compiled binary) could reach 5x.

## Differences from the bash tools (each needs the human's yes; none has it yet)
1. A missing argument. Bash prints its own inner text (`<file>: line N: 1: give ...`). The new tools print `mission: give ...`.
2. A project with no ledger folder. Bash lets a `find: ... No such file or directory` line through. The new tools print nothing.
3. start, new or reporter for a mission with two workspaces that carry its key. Bash prints the error, goes on, puts
   the key on a third workspace found by name and starts the lead. The new tools stop after the error (exit 1).
4. A live lead with no workspace id. In bash the jq of `taken` fails, so the mission counts as free and a second lead
   starts. The new tools say "has a lead" and stop.
5. Paseo cannot be read (the daemon is down). Bash start and new go on and start a lead, and adopt changes the labels
   before it stops. The new tools stop at the first read that fails.
6. The road nudge is one message after the turn, where the Stop hook of the bash tools holds the turn back: Paseo
   cannot hold a turn. So the human sees the turn end, and then the lead goes on. The words are the same.
   `mission-hook stop` still does it the old way for a lead on Claude; with it and the plugin both, a lead that does
   not mend its report is told twice, so the setup leaves it out.
7. New, not in bash: a lead gets its rules in its system prompt when its session opens. The text is that of `mission rules`.
Kept as in bash, on purpose: retire sets `role=retired` before the archive of a running lead fails; a lead with a
missing label shifts the columns of status (`alpha/?`); `--verify` doubles a backslash; the example names in texts;
the log of the road nudge stays `~/.cache/lead-budget/road-nudge.log`.

## Decisions of the human (a change needs a new yes here)
- 2026-12-01: the repo is public (MIT). Nothing personal or machine-specific in any commit. Golden ledgers are scrubbed.
- 2026-12-01: page yes; bin-data A.
- 2026-12-01: leads do not take over from each other. A lead keeps one session for its whole mission; Paseo compacts
  it. No budget, no handoff at a count of compactions or an age, no new lead by itself. The generation only counts
  leads when the human starts a parked mission again. The Stop hook is the road nudge: it blocks, once, a WAITING
  report with no road, and nothing else.

## Traps
- The bash tools are read only, and are not in this repo (they hold machine facts). Tests use recorded outputs.
  A new golden case: add it to `test/cases.ts` or `test/paseo-cases.ts`, then `bun scripts/golden-record.ts "<name>"`.
  A new hook case: `test/hook-cases.ts`, then `bun scripts/golden-record-hooks.ts`.
- A change in `server/core/` needs `bun scripts/stamp.ts`; a test fails when the mark is old.
- The test install: the one config file (`~/.config/mission/config.json`) names only a sandbox project while the id is
  `mission-test`. Never run `doctor --fix`, `send`, `retire` or `adopt` against a live lead from it.
  Update it with `paseo plugin update mission-test --yes`; it loads in about 8 s.
- Paseo keeps an installed plugin in `<paseo home>/plugins/<id>/<some id>/checkout`, and `<some id>` is new after
  each update. A link to `bin/mission` breaks; the launchers of `mission-setup` look for the folder at each call.
- Paseo bundles only `index.server.ts`, `index.client.tsx` and the folders `client/`, `server/`, `shared/`, and runs
  the bundle from memory: the plugin cannot learn its own folder or its own id. A git install has no `node_modules`:
  the `build` step in `paseo-plugin.json` runs `npm install` for `@getpaseo/client`.
- In the plugin process: no `import.meta.url`, the working folder is the home folder, the environment has only
  `PASEO_HOME`. The bundle is 10 MB (the client checks each message of the daemon), so the connection loads at the
  first call that needs Paseo.
- A new Paseo home has plugins switched off as a whole: an installed plugin shows "disabled" (and "enabled: yes")
  until `paseo daemon config set pluginsEnabled true`. With it set first, an install runs at once.
- To see the tab with no person at the app: run a second daemon with a home of its own
  (`PASEO_HOME=<dir> PASEO_LISTEN=127.0.0.1:<port> PASEO_RELAY_ENABLED=false PASEO_WEB_UI_ENABLED=true
  MISSION_CONFIG=<file> paseo daemon run --home <dir>`), talk to it with `paseo --host 127.0.0.1:<port> ...`,
  install the plugin there, make a workspace (`paseo workspace create --isolation local --path <folder>`), and open
  `http://127.0.0.1:<port>/` with a headless browser: the workspace, then "Mission" in the list of new tabs. The
  live daemon serves no web app and its settings are not ours to change. The second daemon starts a download of a
  speech model into its home; delete the home after.
- For a lead on the second daemon, start that daemon with `env -i` and only what it needs (PATH, the login of the
  provider, a `HOME` and a `CLAUDE_CONFIG_DIR` of its own): else its sessions get the environment of the session
  that started it, the Claude hooks of the machine, and the log of the road nudge lands in the real home.
  `claudeHome` in the config file of the mission tools names that Claude folder, for the context numbers.
- The panel test draws the panel with `react-test-renderer` (dev only) and `mock.module` for `react-native` and
  `@getpaseo/plugin/client`. In bun a mocked module is mocked for every test file of the run: no other test may
  import those two.
- `agent.open.before` waits: Paseo opens no agent until it returns. It must never throw.
- `agent.create.before` does not get the labels of the new agent, and no hook sees `paseo agent update`: the lead
  guard cannot be a plugin hook. Paseo has no hook for a compaction, and `agent.turn.after` cannot hold a turn back.
- The road nudge is sent with `activeTurnBehavior: "steer"`: a message with no source agent cannot wait in line, and
  without "steer" it would cut off a turn that the human started in the meantime.
- A command that the plugin runs for the bin shares one thread with the agent tools: status and board hold it for
  some ten ms. The plugin runs 4 at one time; one more runs in the bin.
- The guard of the bash tools is live on the first machine: a shell command with the text `paseo run` and
  `role=lead` in it is denied, also inside a test command line. Put such text in a file.
- Time a command inside one process (`spawnSync` + `hrtime`). A shell wrapper adds about 90 ms to each run.
- The import of `@getpaseo/client` costs about 260 ms on bun and 400 ms on node. One bundled file is not faster.
- On bun, `process.stdin` as a stream costs about 15 ms; `Bun.stdin.text()` costs 1. The guard hook uses the second.
- The box is shared and loaded: speed numbers are rough. The bench takes turns between bash and new. Status and board
  show the context size of running leads, which moves between two calls: unequal pairs there are not a fault.
- The sort order of `list` follows `sort` in an en_US.UTF-8 locale by rules found with tests (`collate` in
  `server/core/jq.ts`); 2 of 1500 sets of made-up words with signs inside still differ.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/plugin --verify`. A FAIL or DO line is your first job.
3. Run `git pull --rebase`, `git log --oneline -10` and `git status --short`.
4. Run `bun test` and `bunx tsc --noEmit`.
