# mission

Mission-based development, as a Paseo client. A mission is one piece of work. One agent, its lead, holds it: it
plans, does the work, checks it and reports. Mission gives the human and the leads three things:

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

Today the daemon is one you install and run yourself. Next (mission `embed`, `docs/missions/embed.md`): Mission
carries its own daemon and reaches other machines daemon to daemon.

## Set up a new machine

You need a running Paseo daemon (tested with 0.21), git, bash with `timeout` (the checks of a stream run through them),
and bun.

1. **Build the command line and add the lead hooks**, from a checkout of this repo that stays where it is.
   ```sh
   bun install
   bun run build                          # dist/mission, one file
   bun bin/mission-setup.ts               # --dry-run only says what it would do
   cp dist/mission ~/.local/bin/mission   # the compiled command line in place of the launcher
   ```
   The setup writes two launchers into `~/.local/bin` (which must be on your PATH), `mission` and `mission-hook`,
   and puts two hooks of Claude Code into `~/.claude/settings.json` after it made a copy of that file: the guard (a
   lead is made only by `mission start`, `new` or `adopt`) and the ledger after a compaction. The hooks run
   `mission-hook` from the checkout with bun. It also writes a small `mission` skill, a pointer to the mission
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
     "lead": "claude/claude-opus-5-5",
     "mode": "auto",
     "thinking": "high",
     "reporterThinking": "high",
     "ctxMax": 400000,
     "checkTimeout": 30,
     "checkTimeoutRun": 90
   }
   ```
   A project is a name and the folder of its repo. Missions live in these folders (or in a git worktree of one).
3. **Check.** The doctor and the status must run (there is no mission yet).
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
| the Mission app | `app/`: a server and a web page (a PWA) | The board, the road and ledger of each mission, the asks, and the agents' chats. It reads the ledgers itself; its server talks to the Paseo daemon for the agents and their chats, reads and writes. |
| rules of a lead | `mission start`, `new` | A lead gets its rules in its first prompt; after a compaction the hook gives them again. `mission adopt` gives none: the lead runs `mission rules`. |
| lead guard | Claude Code (`mission-hook guard`) | `paseo run` or `paseo agent update` with `role=lead` is refused. |
| ledger after a compaction | Claude Code (`mission-hook session-start`) | A lead gets its road, its open streams and its rules again. |
| road nudge | none yet | The plugin sent one message to a lead whose `WAITING` report had no road; the client has no such hook yet. |
| Paseo daemon | installed beside Mission | Agents, workspaces, chats, other machines (its hosts). |

## Speed

`bun scripts/bench.ts <project>/<slug>` runs the bash tools and these in turn and prints the medians. On the first
machine (10 runs, a loaded shared box, so rough): status 8.2 s to 53 ms, board 9.3 s to 62 ms, doctor 540 ms to 49 ms,
road 36 ms to 33 ms.

## Work on it

```sh
bun install
bun test             # golden tests against recorded output of the bash tools, on a made-up world
bunx tsc --noEmit
bun run build        # dist/mission
```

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
