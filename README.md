# mission

Mission-based development, as a Paseo client. A mission is one piece of work. One agent, its lead, holds it: it
plans, delegates, reviews, accepts and reports. Only registered Mission doers build, validate and fix the work. Mission gives the human and the leads three things:

- a **ledger** for each mission: an append-only JSONL file of streams (one line of work each), with a check for each
  stream that the tool runs itself;
- a **road**: the legs of the mission from the start to the end; each report to the human starts with it;
- a **board**: all live missions of a project on one screen, with what waits on the human.

Mission is a client of Paseo, beside Paseo's own app and `paseo` command line: it talks to a Paseo daemon for agents,
workspaces and their chats, and keeps the ledgers itself. It comes in two parts:

- **the `mission` command line**: one compiled file. Leads and hooks call it; the human starts and retires missions
  with it. Its commands, their output and the ledger files are those of the old bash tools, and old ledgers still read.
- **the Mission app** (`app/`): the board, each mission's road and ledger, what waits on you, and the agents' chats.
  It starts from missions, not from chats; Paseo is its backend.

By default the daemon is one you install and run yourself. Mission can also run its own and reach other machines
daemon to daemon through it: see "Mission's own daemon" below.

## Set up a new machine

You need a running Paseo daemon (tested with 0.21), git, bash with `timeout` (the checks of a stream run through them),
and Bun 1.5.0 (https://bun.sh) to build: the build refuses another one. The hooks run on bun too, on any version. With Mission's own daemon (below) you need no Paseo, but Node 22.16
or later and npm.

1. **Build the command line and add the lead hooks**, from a checkout of this repo that stays where it is.
   ```sh
   bun install --frozen-lockfile
   bun run build                          # dist/mission, one file (--bytecode: the older kind of build)
   bun bin/mission-setup.ts               # --dry-run only says what it would do
   cp dist/mission ~/.local/bin/mission   # the compiled command line in place of the launcher
   ```
   The setup writes two launchers into `~/.local/bin` (which must be on your PATH), `mission` and `mission-hook`,
   and puts the hooks of Claude Code into `~/.claude/settings.json` after it made a copy of that file: the guard (a
   lead is made only by `mission start`, `new` or `adopt`, a doer only by `mission doer start`), the ledger after a
   compaction, and the Stop hook. It does the same in the folder of each other Claude account that your Paseo config
   names (`CLAUDE_CONFIG_DIR`). After you add an account, run it again: `mission doctor` names an account that has no hooks.
   A hook you take out stays out. Use `--hooks-again` to restore it. Setup and undo need `flock`.
   `bun bin/mission-setup.ts --undo` restores only the last run that changed settings. If you added a second
   account later, the first keeps its hooks. To remove Mission hooks from all listed accounts, run
   `bun bin/mission-setup.ts --remove --no-launchers --no-skill`. For a linked machine use
   `bun bin/mission-setup.ts --host <name> --remove`. To recover older settings exactly, compare the
   dated copies beside each file and restore the earliest applicable one, keeping any edits made since.
   The hooks run `mission-hook` from the checkout with bun. It also writes a small `mission` skill, a pointer to the mission
   tools and `mission rules`, into `~/.agents/skills/mission` and `~/.claude/skills/mission`, with a manifest of
   what it wrote: it changes and takes out (`--remove`) only its own files, and leaves a skill you changed or one of
   another tool. `--no-skill` leaves the skill folders alone. The `cp` puts the compiled file in place of the `mission` launcher.
   On a machine that still has the bash tools, `bun scripts/switch.ts to` does that step and keeps the bash file
   as the way back. Run the setup again later with `--no-launchers`: it does not write over a `mission` that is not
   its own launcher, and says so with exit 1.
2. **Write the one config file**, `~/.config/mission/config.json`. Only `projects` is needed; the other lines show
   the defaults.
   ```json
   {
     "projects": {
       "shop": "~/dev/shop",
       "docs": "~/dev/docs"
     },
     "ledgerDir": "~/.local/share/mission",
     "paseoHome": "~/.paseo",
     "lead": "claude/claude-opus-5-6",
     "mode": "auto",
     "thinking": "high",
     "ctxMax": 400000,
     "checkTimeout": 30,
     "checkTimeoutRun": 90
   }
   ```
   A project is a name and the folder of its repo. Missions live in these folders (or in a git worktree of one).

   With more than one account, `"rotation": { "accounts": ["claude", "claude-b"], "switchAt": 95 }` moves a lead or a doer
   off an account that is out, after its turn. An account is out when a window is `switchAt` percent full, when a turn stopped
   on its usage limit (until the reset; only the account's own sentence at the start of the error counts, not one that a tool
   or another service says; the limit of one model is told apart, below), and **since 12-25 also when a turn failed because its login was refused** (the plan
   ended, the organization is not allowed, a 401 or 403 of the login). Such an agent did nothing before; now it moves when
   another account has room. If none has, it waits, the controller's log says so once, and it is told to go on once when a turn
   or a heartbeat is answered on that account again. No time and no reset ends a refused login, and no usage reading ends one of
   Claude; for Codex, see below. While it is refused, a small background chat asks the account each hour (each few minutes in the first quarter of an hour), so an
   agent may wait up to about an hour after a new sign-in. After a week the log says once who still waits, and the account is
   asked once a day. One message of yours to any agent on that account ends the wait sooner. With no agent of yours on it, or
   when the log says that nothing asks it (its harness has no cheap model in `"probe"`): sign in, start any chat on that
   account in Paseo and send it one message. Its answer ends the wait. An agent that is refused again is
   told to go on once an hour at most, and three times in all; then it waits for a message of yours. Codex's own sentences of a
   missing or refused login count the same way. Nothing asks Codex by itself, so there a usage reading with a used percent ends
   the refusal too, 30 minutes after it. Refused again with no answered turn in between: only after 24 hours.

   To an account of the other kind (from Claude to Codex or back) a lead moves only when something shows that the account
   works: a usage reading with a used percent of a window that still runs, or a heartbeat or a turn answered there in the last day and
   not refused since. If nothing does, the next account in `fallback` is tried; with none the lead stays and the controller's log
   says why, once. A new lead's start goes by the same rule (it knows the heartbeats, not the turns) and says why itself.

   An account can stop giving a usage reading, as when no agent is open on it. A window that its last reading showed at
   `switchAt` or more then counts as full until its own reset. A newer reading always counts, one with room too; a window
   whose reading gave no reset time is not kept. When that is why a lead stays, the controller's log says it once.

   A limit of one model ("You've reached your Fable limit for this week") holds only for agents on that model. They move to
   another account, or wait and are told to go on after the reset; agents on other models stay and notice nothing. No new agent
   of Mission starts on that model there before the reset. A model's weekly window in Paseo's usage reading counts the same way.

   When a usage limit ends, a doer or a reviewer whose turn it stopped is told once to go on, also when Paseo closed it after an
   idle hour. A doer needs a leg that it still works on. A reviewer needs a leg that waited for a check then and waits still.
   One that ended its turn, was stopped, lost its leg or belongs to a parked mission is left alone. A reviewer is never moved.
   While a doer waits for an end that its error states, its lead gets one recovery message after that end, for all its legs. Before it
   the lead hears once of work it can act on alone: work that came back ready for a check, or a blocker or question that the doer left as a note.
   A new leg line of the lead answers both. A note of the lead answers a blocker only, and not when it writes down words of the human. An end more than 5 hours after the stop is told once at the stop, with the end.

   OpenCode Go's limit ("resets in 4d 14h") counts from the stop of the turn. Its text leaves out what is smaller than its last unit, so
   Mission adds one of that unit. A doer on a provider for doers only (`"doerOnly"`) goes on once after that end too, and is never moved.
   When all of the time in the text does not read, Mission guesses no end and does nothing.

   A project's chat and a doer start as the lead does unless the config gives them words of their own: `"reporter"`
   (`<provider>/<model>`) and `"reporterMode"` for a new project chat (its effort is `"reporterThinking"`), and `"doer"`
   (`<provider>/<model>`), `"doerThinking"` and `"doerMode"` for a new doer. Without them the chat takes the lead's model and
   mode, and the doer the lead's model and effort and the first mode of `"doerModes"`. `MISSION_LEAD`, `MISSION_MODE` and
   `MISSION_THINKING` go before the lead's words only. A value given with the command goes first, and what runs already is
   not changed. A `"doerMode"` that is not in `"doerModes"` is not used, and the start says so. The words are for the kind of
   account that they were written for: when a rotation, a `--model` or the lead's account on a linked host puts the start on
   the other kind, it goes by the lead's words as before, and says so; a fallback keeps its own defaults. The app edits these
   words when the running controller names them in its state file (`roleDefaults`). A `"reporterThinking"` that you write in the
   file, or `MISSION_REPORTER_THINKING`, goes before the effort of the account's profile on the daemon, where the model
   offers it; without it the profile's effort goes first. A lead's `"thinking"` yields to the profile's.

   Every start of a lead, a project chat, a doer and a reviewer is checked once, just before Paseo is asked, against what was
   asked for (the command, the environment, the config) and what the daemon that runs it says. It is refused when that daemon
   does not list the login or the model; when the login is not the one asked for and what it is built on or its models do not
   read; when its mode gives more rights than the one asked for (Codex with `auto` or no mode runs on its own config's
   sandbox, so it counts as full access unless `--mode` or `MISSION_MODE` asked for it); or when a reviewer would change kind.
   What does not read is not proved: a login whose kind does not read may be Codex, and on a linked host a reviewer that the
   command did not name needs its kind to read on both daemons. The refusal says what was asked for, what would have run,
   why, and the next step (after a read that failed: try again in a minute). A login and model you name yourself start as
   before when the daemon's lists do not read. A lead that `MISSION_LEAD` names changes to no other kind: it waits.

   What a mission's reviewer runs on (`mission doer start <mission> "<brief>" --reviewer`) is
   `"reviewer": { "model": "<provider>/<model>", "effort": "<effort>", "mode": "<mode>" }`. There is no default: without that word the start
   asks for `--model`.
3. **Check.** The doctor and the status must run (there is no mission yet). The doctor checks the dependencies first:
   each one missing (a tool, the config file, a project folder, the daemon) is one `MISSING` line with its fix, and it
   exits 2.
   ```sh
   mission doctor
   mission status
   ```
4. **Start the first mission.** Write `docs/handoff/<slug>.md` in the repo of the project (what the lead does first
   and why), then:
   ```sh
   mission start shop/<slug>
   ```
   Or, with no handoff file: `mission new shop/<slug> "<what the mission is>"`.
5. **The app** (optional): `app/README.md` says how to run it and its checks (its own `bun install` in `app/`, and
   three telemetry variables). Set `APP_LEDGER_DIR` to your
   `ledgerDir` to see your missions; unset, it shows the made-up ones of the tests.

## What runs where

| Part | Where | What it does |
|---|---|---|
| `mission <command>` | `dist/mission`, built from `cmds/` and `src/mission/` | Every command. It reads the ledgers and the config itself, and the agent records in the Paseo home (`paseoHome`, or `PASEO_HOME`), so it runs on the daemon's machine as its user; a command that needs agents or schedules opens one connection to the Paseo daemon, as the `paseo` command line does. |
| `mission move <project/slug> --part lead --to <profile> --check [--json]` | Read only | Checks another account of the same tool on the lead’s current machine. Missing or old readings block the move. A `checkId` reserves nothing. The move itself checks again. |
| `mission move … --check-id <id>`, and `--status <request>` | Only a person | Saves the move that was reviewed; the controller (`server/move-keeper.ts`) waits for rest, checks again and switches the account once. `--status` says how it stands (`docs/research/move-account.md`). |
| the Mission app | `app/`: a server and a web page (a PWA) | The board, the road and ledger of each mission, the asks, and the agents' chats. It reads the ledgers itself; its server talks to the Paseo daemon for the agents and their chats, reads and writes. |
| `mission rules [<project>/<slug>] --roles --json` | Home only | Prints one JSON object with version 1, the command commit and all four prompts in order. Manager and lead get system prompts. Doer and reviewer get first messages. Omit the key for placeholders. A failure prints one error line and exits 1. For a build from a Git archive, set `MISSION_BUILD_SHA` to the full archived commit when building. |
| rules of a lead | `mission start`, `new` | A lead gets its rules in its first prompt (on Mission's own daemon: as its system prompt, see below); after a compaction the hook gives them again. `mission adopt` gives none: the lead runs `mission rules`. |
| lead guard | Claude Code (`mission-hook guard`; a lead in a private home: `.claude/mission-guard.cjs`, which Mission writes there) | `paseo run` or `paseo agent update` with `role=lead` is refused. A lead, a doer or a reviewer starts another agent only through `mission doer start`: Paseo's `create_agent` and `paseo run` are refused, but for a chat for the human (label `for=human`, no mission labels). |
| ledger after a compaction | Claude Code (`mission-hook session-start`; a lead in a private home: `.claude/mission-compact.cjs`, which Mission writes there) | A lead gets its road, its open streams and its rules again. |
| road nudge | none yet | The plugin sent one message to a lead whose `WAITING` report had no road; the client has no such hook yet. |
| Paseo daemon | installed beside Mission, or Mission's own (`mission daemon`) | Agents, workspaces, chats, other machines (its hosts). |

## Mission's own daemon

Mission can run a Paseo daemon of its own (`docs/research/embed.md`), so it needs no Paseo installed beside it. It is
not the default yet: without the config word below, the command line and the app talk to the daemon you run yourself,
as above. `mission daemon` starts it as a child process in a home of its own, with a socket in that home, no web UI,
and Paseo's skill sync off. A home `mission daemon` did not make, or Paseo's own `~/.paseo`, is refused.

When `paseoHome` (the config word, not `PASEO_HOME`) has a `config.json`, each start with Mission's daemon down carries it over, so the
two daemons are on par: everything in it (providers and their logins, plugins, Paseo's own tools in each agent, the relay,
cors and app address the Paseo app uses ...). The plugins' settings go along too, where Mission's home has none. Mission keeps its own version, socket, host
names, password (none: its clients reach it on its socket with no token; one set on Mission's daemon stays), web UI (off), skill
sync (off), log and worktrees (two daemons would share their folder and ports). Agents, chats, hosts and plugin data are not copied. A plugin that
the live Paseo installed runs from a copy in Mission's home (`carried-plugins`), so an update there removes nothing here: the new version
comes with the next start with the daemon down. Any other plugin runs from where the live config names it. Change these on the live daemon: the next start writes them into Mission's config (it
holds logins, so only you can read it), after the pinned server has read it: one it would refuse (a live Paseo of
another version) is not written, and the start says which keys. The accounts (`agents.providers`) have two sides: one that
you added, retired or changed in Mission's app stays so, and what changes on the live daemon still comes. When a start cannot
tell which is which, it drops none and names them. The plugins' settings have two sides too: a file that you made or changed in
Mission's app stays, and a live change comes only where this home still has what a start copied. A start while it runs writes nothing of the config and says when it changed:
stop, then start. With the relay on, pair the Paseo app with Mission's daemon once. `bun scripts/parity.ts` shows the two side by side: each setting
(a text or a list only by its hash) and each provider. With no such file, the config is Mission's own (no relay), and
your edits to it stay; when that file goes, the next start puts Mission's own back, with the
accounts that were added there and the plugins' settings that were made or changed there.

1. **Install the server**, pinned to the version of the client the command line is built with. It needs Node 22.16
   or later (Paseo's floor).
   ```sh
   npm install --prefix ~/.local/share/mission-daemon/server @getpaseo/server@0.22.3
   ```
2. **Point Mission at it** in the config file. Only `"daemon": "own"` is needed; the other lines show the defaults
   (`"self"` has none: give the installed path of the command line, so a lead's MCP server outlives a new build).
   ```json
   {
     "daemon": "own",
     "daemonHome": "~/.local/share/mission-daemon/home",
     "daemonServer": "~/.local/share/mission-daemon/server",
     "daemonNode": "node",
     "daemonUnit": "mission-daemon",
     "self": "~/.local/bin/mission"
   }
   ```
   `MISSION_DAEMON=own` does the same for one run. `daemonHome` then takes the place of `paseoHome` (unless
   `PASEO_HOME` is set). With `XDG_DATA_HOME` set, the defaults are under it: keep the `daemonServer` line then.
   On Linux, start runs the daemon in a systemd scope of its own (`systemd-run --user`, a new scope each start, in the
   slice `<daemonUnit>.slice`), so a stop or restart of the unit you started it from (a lead's shell inside
   `paseo.service`, say) does not end it; `systemctl --user status mission-daemon.slice` shows it. `"daemonUnit": ""`
   (or `MISSION_DAEMON_UNIT=` for one run) starts it without one, as before; set it so on a Linux with no user systemd.
3. **Start it**, and check it. A first start makes Paseo's database and can take a minute or two on a slow disk.
   ```sh
   mission daemon start
   mission daemon status   # exit 0 running, 3 not running, 150 starting, 4 error
   mission doctor
   ```
   `mission daemon stop` stops it (`--force` when it does not stop by itself). Start also starts the controller
   (`mission lead-mcp`: the tools for leads on other hosts and the links to those hosts) in the daemon's slice; stop
   ends it first, and status shows it on a line of its own. The app's server reads `daemon`
   and `daemonHome` too (`app/README.md`); restart it after you change them.

**A linked host.** To run Mission's daemon on another machine and keep the one controller at home, set
`"linkedHost": true` in that machine's config file. Then `mission daemon start`, `stop` and `status` act on the daemon
only, and `mission lead-mcp` refuses there. Start copies nothing from a Paseo beside it: a config that is there stays as
it is (relay, plugins and their settings, the accounts set from home), and a new one is Mission's own with the relay on, so the machine can
be paired. The shell's `CLAUDE_CODE_OAUTH_TOKEN` never reaches the daemon; other logins do unless `daemonDropEnv` names
them. `scripts/linked-host.sh` installs, updates, checks and takes back such a daemon. Where the daemon runs in a
container whose start script watches it, `WORKER=` in the script's settings names that start script: the change is then
made at the container's next start. An install that is killed in the middle goes on by itself, or goes back; after a
reboot too, where the user's systemd starts at boot (`loginctl enable-linger`). With no systemd, run `resume` then.

On Mission's daemon a lead started by `mission start` or `new` gets its rules as its system prompt, and the
`mission mcp` server in its session (tools road, leg, open, log, close, note, pin, rules, send, doer, verdict, term, terms). A
harness Paseo drives with no system prompt (the ACP ones) still gets the rules in its first prompt. `mission adopt`
gives neither yet: the lead runs `mission rules`. Other machines are hosts of Mission's daemon, as Paseo's hosts
are (`scripts/hosts-smoke.ts` shows it). `mission start <mission> --host <label>` starts its lead on one, by its Paseo
label; the config names only the project's clone there: `"hosts": { "<label>": { "projects": { "<project>": "<its path
there>" } } }`, and `"port"` when 47100, the leads' port, is taken there. The controller keeps a link to each host
that has a clone (`mission daemon status` lists them). `mission ready <project>` says whether each of them, and this one, has
what a lead needs there; what the project itself needs, by names only, is in `mission-needs.json` at the top of its repo. A tool there has its lowest
version (`"1.5"`, `""` for any) or one version (`"=1.5.0"`; `"=1.5"` for each 1.5.x). It also says which accounts a lead and the project chat can run
on, and whether Mission's hooks are in their settings; a missing hook stops no start.

A machine can get a project's values and keys in memory, by a fill (container/README.md, "Values and keys from home"). Its entry then has one
word more: `"hosts": { "<label>": { …, "fill": "<the host with the folder>" } }`. On that other host `~/.local/bin/mission-send` is a file of
the human's that starts `container/send` with its folder, in one line: `exec <the scripts>/send <the folder>`, or that by `sudo` as another user.
`mission fill <project> --host <label>` sends what both the project's list and the human's table have, and takes away what one of them has no
more; `--check` only says how each name stands, `--forget` takes all away until the next fill. The list says `env` and `secrets` (names of
values) and `keys` (the services whose key the container's gate adds, as `api.example.com`). A field that is not known, or is null, stops a fill. Nothing fills by itself: a new start of the container
has none, and `mission ready`, `start`, `new` and `migrate` then say so. Such a machine is for the one project that the table names, also with `--anyway`.

## Speed

`bun scripts/bench.ts <project>/<slug>` runs the bash tools and these in turn and prints the medians. On the first
machine (10 runs, a loaded shared box, so rough): status 8.2 s to 53 ms, board 9.3 s to 62 ms, doctor 540 ms to 49 ms,
road 36 ms to 33 ms.

## Work on it

```sh
bun install --frozen-lockfile
(cd app && bun install)   # typecheck reads the app's packages too
bun test             # golden tests against recorded output of the bash tools, on a made-up world
bun run typecheck
bun run tinker graph --write   # refresh tinker.graph
bun run tinker check --no-tests
bun run tla          # model checks the shipped code (tla/); docs/tla.md says what they check and what they leave out
bun run check        # typecheck, tests and TLA
bun run build        # dist/mission
```

Use `bun run tinker` for the repository's graph and checks. The package script, stamp, typecheck, tests and build check
the Bun release in `package.json` and direct dependency versions in `bun.lock`. The build and check folders must resolve
those packages to the root install and `mission-core` to this checkout's `src/mission`. Calling the Tinker binary directly
skips that check. Commit or stash changes, including untracked files, before building from a checkout. For a source archive
without Git metadata, set `MISSION_BUILD_SHA` to the full commit id and run `bun scripts/build.ts --out <file>`.

A model in `tla/` imports the shipped code, moves it through every order of steps inside its bounds, and holds it to its
rules. Each rule has a bug in `tla/breaks.ts` that it must catch. `bun run tla --witness` prints a call for each exit of the
ops in `tla/app/witness/`, and the exits no test reads yet. A run of all models takes some minutes and most of the cores.

`bun scripts/sandbox.ts` runs the steps of "Set up a new machine" and "Mission's own daemon" in a clean container (podman,
or `CONTAINER=docker`; `test/sandbox/Containerfile`): `bare` has no bun or Node, `full` must pass. It needs the
network and a few minutes.

The golden files in `test/golden/` and `test/golden-hooks.json` are recorded from the bash tools with
`scripts/golden-record.ts` and `scripts/golden-record-hooks.ts`; those need the bash tools on the machine, the tests
do not. The ledgers in `test/fixtures/` are scrubbed: made-up names, the real shape. `CLAUDE.md` has the rules of
the repo, `docs/missions/` the mission pages, `docs/handoff/` what a new lead reads first.

## Legacy: the plugin

Mission began as a Paseo plugin: agent tools (`mission_road`, `mission_open`, ...), a Mission tab in Paseo's app, and
the rules and road nudge through plugin hooks. Its code stays in `server/`, `client/`, `index.*` and
`paseo-plugin.json` and still installs (`paseo plugin install <git url of this repo>`, with `pluginsEnabled` on),
but it is not how Mission runs now, and new work does not go there.

MIT license.
