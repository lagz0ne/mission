# m: plugin

Lead: `mission status mission/plugin`. Agreed by the human: 2026-12-01. State: open.

## Goal
A person installs the mission tools on a new machine with `paseo plugin install <git url>` and one config file. Leads
get the same commands with the same output, much faster than the bash CLI, and a tab that shows the board and each road.

## Done when
1. The plugin installs on the first machine from this repo under the test id `mission-test`, beside the live tools.
   `paseo plugin logs mission-test` shows no errors.
2. Agent tools cover every command of the bash CLI, with the same output.
3. A thin `mission` bin uses the same core over `@getpaseo/client` (one daemon connection for each call). Golden tests
   compare its output with the bash CLI on scrubbed copies of real ledgers.
4. A UI tab shows the board and the road of each mission.
5. The lead hooks (road nudge, ledger at start, lead guard) run as plugin lifecycle hooks where Paseo allows. The rest ship
   as Claude hooks, with an installer that backs up and merges settings.
6. A bench script (median of 10 runs) shows status, road, board and doctor at least 5x faster than bash.
7. README: set up a new machine in 5 steps or fewer, with the config file shown filled in.

## Out
- The switch of the first machine to the plugin. It waits for the human's yes.
- A change to a command name, to the output or to the rules text a lead gets. Each needs the human's yes in the handoff file.
- New features (new commands, new report parts). When the switch is done.

## Ask first
- A new runtime dependency beside `@getpaseo/client`.
- Any step that touches a live lead, a live ledger, `~/.local/bin` or `~/.claude/settings.json`.

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test, a fixture or a commit
  message. The repo is public.
- Commit a real ledger. Fixtures are scrubbed copies: ids, names, paths and texts replaced, the shape kept.
- Under the test id: write a live ledger, message a live lead, or add a tool or a prompt to a live lead's session.

## Design (what the reading and the first measurements give)
- **One core, two shells.** The core is plain functions: ledger lines in, text out, the same text as bash. It reaches
  Paseo through one small port (list agents and workspaces, create, send, tag, archive). The plugin and the bin
  both give it a `@getpaseo/client` connection (the API a plugin gets from Paseo has no schedules, no label change and
  no receipt for a message), opened only when a command needs Paseo.
- **One config file** (`~/.config/mission/config.json`; a plugin cannot learn its own id, so there is not one for each
  id): projects and their folders, ledger folder, lead model, mode, thinking, context window, check timeouts. No machine
  fact in the repo. While the test id is in use the file names only a sandbox project and a ledger folder of its own,
  so the test install cannot reach a live lead.
- **Agent tools** are attached in `agent.open.before`, one tool for each command (`mission_road`, `mission_open`, ...),
  only for agents of a project in the config file.
- **Hooks.** Road nudge (the Stop hook of today: it only blocks, once, a WAITING report with no road):
  `agent.turn.after` reads the last turn and sends the same nudge once (Paseo cannot block a turn, so "block once"
  becomes "one follow-up message"; it then works for every provider). No compaction count and no age limit is ported:
  a lead keeps one session for its whole mission, and nothing starts a new lead by itself. At the open of a lead's
  session, `agent.open.before` puts its rules into its system prompt. The road and the open streams are not put
  there: a system prompt stays as it is for the whole session, and they change. Paseo has no hook for a compaction,
  `agent.create.before` does not get the labels of the new agent, and no hook sees `paseo agent update`. So the
  ledger after a compaction and the lead guard are Claude hooks (`bin/mission-hook`); `bin/mission-setup` puts them
  into the settings. The Stop hook is not put there: with it and the plugin both, a lead would be told twice.
- **UI.** A workspace panel (a tab beside agents and files) with the board, and the road of the mission you pick. It
  reads the core through one plugin RPC (`mission.view`) and shows the text the commands print, so the tab, the
  command line and a report of a lead never differ. The project is that of the folder of the workspace; chips pick
  another project (or all) and the mission. It reads again each 10 seconds.

## Speed: what is measured (10 runs, medians, a loaded shared box, so rough)
| | bash now | 5x means |
|---|---|---|
| road | 98-107 ms | 21 ms |
| doctor | 562-636 ms | 127 ms |
| status | about 8.6 s (3 runs) | 1.7 s |
| board | about 9.3 s (3 runs) | 1.9 s |

A bare process start: bun 6 ms, node 48 ms. So the bin runs on bun (node works, but road is then about 2x).
The import of `@getpaseo/client`: 220-260 ms on bun, about 400 ms on node; one file from a bundler is not faster.
Connect: about 30 ms. The two list calls: about 25 ms.
So road, status and board reach 5x with the bin as written. **Doctor does not**: the client import alone takes 2x the time doctor may take.

Measured at the end, with `scripts/bench.ts` (median of 10, the bin asks the running plugin, the same loaded box):
| | bash | new | faster |
|---|---|---|---|
| status | 8211 ms | 53 ms | 156x |
| board | 9281 ms | 62 ms | 151x |
| doctor | 540 ms | 49 ms | 11x |
| road | 36 ms | 33 ms | 1.1x |

Road was measured too slow at the start (98-107 ms, through a shell wrapper). It is a read of one file, and takes
bash 36 ms. An empty bun script alone starts in 5 ms, so no bin on bun or node gets to 7 ms. Inside the plugin, as
an agent tool, road takes about 1 ms. The human decides (leg `bench`).

## Decided: bin-data = A (the human, 2026-12-01)
Where does the bin get its Paseo data?
- **A (chosen)**: from the running plugin over a local socket (user only), with the `@getpaseo/client` connection as the
  fallback when the plugin is not running. All four commands reach 5x (doctor: about 60 ms). Cost: 1 more leg,
  about 150 lines, one more part that can fail (the fallback covers it). Checks of a stream still run in the bin.
- **B (not chosen)**: `@getpaseo/client` only, as Done when 3 says. Doctor is about 2x (about 300 ms). Done when 6 then counts
  doctor as an agent tool only (in the plugin process it is about 50 ms).

## Proof
- Golden tests: for each command, the bash CLI and the new core run on the same scrubbed ledgers, with the same fixed
  clock and the same recorded Paseo answers. The outputs must be equal, byte for byte.
- A sandbox project with one throwaway lead on the cheapest model proves start, send, adopt, retire, the tools and the
  hooks end to end under the test id. It costs a few short turns.
- The installer runs on a copy of a settings file in the tests, never on the live one.
- The bench script is in the repo. Bash and new runs alternate, so load hits both alike.
- The tab: a test draws the panel with the real view behind it, and a screenshot from the real web app of Paseo,
  taken with a headless browser on a second daemon with a home of its own (the handoff file says how).
- Each leg: the checks pass, then codex reviews the diff.

## Plan (the road)
`core` (config, ledger, road, checks, cards, golden tests) -> `paseo` (status, board, list, doctor, start, send,
retire) -> `bin` -> `tools` (plugin, installs as `mission-test`) -> `socket` (bin-data A) -> `hooks` -> `tab` -> `bench` -> `readme` ->
`proof` (install from the git URL, sandbox lead, handoff).

## Files
Everything in this repo. Nothing outside it, except the test config file and the test install of the plugin.

## Now
The road is in the ledger: `mission road mission/plugin`. All legs are done in code. Legs `codex`, `inject`, `diffs`,
`bench` and `proof` wait on the human.
