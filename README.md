# mission

Mission-based development for Paseo, as a Paseo plugin. A mission is one piece of work. One agent,
its lead, holds it: it plans, does the work, checks it and reports. The plugin gives leads the tools for that:

- a **ledger** for each mission: an append-only JSONL file of streams (one line of work each), with a check for each
  stream that the tool runs itself;
- a **road**: the legs of the mission from the start to the end; each report to the human starts with it;
- a **board**: all live missions of a project on one screen, with what waits on the human.

The same commands are a command line (`mission`) and agent tools (`mission_road`, `mission_open`, ...), and a tab in
the Paseo app shows the board and the road of each mission. It is a port of a set of bash tools: the commands, their output and the ledger files are the same, and old ledgers still read.

## Set up a new machine

You need Paseo 0.17.6 or newer, git, bash with `timeout` (the checks of a stream run through them), and bun
(node 22.18 or newer works too, but each command then starts slower).

1. **Install the plugin.** A new Paseo has plugins switched off as a whole; the first line switches them on.
   ```sh
   paseo daemon config set pluginsEnabled true
   paseo plugin install <git url of this repo>
   ```
2. **Write the one config file**, `~/.config/mission/config.json`. Only `projects` is needed; the other lines show
   the defaults.
   ```json
   {
     "projects": {
       "shop": "~/dev/shop",
       "docs": "~/dev/docs"
     },
     "ledgerDir": "~/.local/share/mission",
     "lead": "claude/claude-opus-5-5",
     "mode": "auto",
     "thinking": "high",
     "reporterThinking": "high",
     "ctxMax": 400000,
     "checkTimeout": 30,
     "checkTimeoutRun": 90
   }
   ```
   A project is a name and the folder of its repo. Only agents that work in one of these folders (or in a git
   worktree of one) get the tools and the hooks.
3. **Run the setup.** It puts `mission` and `mission-hook` into `~/.local/bin` (which must be on your PATH), and it
   puts two hooks into `~/.claude/settings.json` after it made a copy of that file. `--dry-run` shows what it would do.
   ```sh
   ~/.paseo/plugins/mission/*/checkout/bin/mission-setup
   ```
4. **Check.** The log must show no error; the doctor and the status must run (there is no mission yet).
   ```sh
   paseo plugin logs mission
   mission doctor
   mission status
   ```
5. **Start the first mission.** Write `docs/handoff/<slug>.md` in the repo of the project (what the lead does first
   and why), then:
   ```sh
   mission start shop/<slug>
   ```
   Or, with no handoff file: `mission new shop/<slug> "<what the mission is>"`.

**Agent tools.** The command line works at once. For the agent tools, Paseo must be told to hand plugin tools to
agents: `paseo daemon config set daemon.mcp.injectIntoAgents true` (off by default; it needs no restart, and an
agent gets the tools at the next open of its session). With it on, each agent also gets Paseo's own tools
(`create_agent`, `update_agent` ...), which pass by the lead guard; switch off the ones you do not want with
`agents.providers.<provider>.paseoTools.disabledTools` in `~/.paseo/config.json`.

## What runs where

| Part | Where | What it does |
|---|---|---|
| `mission <command>` | the command line (`bin/`) | Every command. One that only reads is passed to the running plugin over a local socket (user only), where the code is loaded and the connection to Paseo is open. Each other one, and each one when no plugin answers, runs in the command itself. |
| `mission_<command>` | the plugin, as agent tools | The same commands, for agents in a project of the config file. |
| the Mission tab | the Paseo app, a tab of a workspace | The board of the project of that workspace (of all projects, when its folder is in none) and the road of the mission you pick, in the text the commands print. It reads again every 10 seconds. |
| rules of a lead | the plugin (`agent.open.before`) | A lead gets its rules in its system prompt at each open of its session, so no compaction drops them. |
| road nudge | the plugin (`agent.turn.after`) | A lead whose turn ends with `WAITING: human` or `WAITING: jobs` and shows no road gets one message that says so. |
| lead guard | Claude Code (`mission-hook guard`) | A lead is made only by `mission start`, `new` or `adopt`; `paseo run` or `paseo agent update` with `role=lead` is refused. |
| ledger after a compaction | Claude Code (`mission-hook session-start`) | After a compaction, a lead gets its road, its open streams and its rules again. |

The last two are hooks of Claude Code because Paseo has no hook for them. `mission-setup --remove` takes out what
the setup put in. On a machine that has the bash tools, `mission-setup --replace-bash` moves the bash `mission`
aside and takes the bash hooks out of the settings; without it, both stay as they are.

## Speed

`bun scripts/bench.ts <project>/<slug>` runs the bash tools and these in turn and prints the medians. On the first
machine (10 runs, a loaded shared box, so rough): status 8.2 s to 53 ms, board 9.3 s to 62 ms, doctor 540 ms to 49 ms,
road 36 ms to 33 ms. Road reads one file and asks Paseo nothing, so there is little to win; as an agent tool it takes
about 1 ms.

## Work on it

```sh
bun install
bun test             # golden tests against recorded output of the bash tools, on a made-up world
bunx tsc --noEmit
bun scripts/stamp.ts # after a change in server/core: the mark that the plugin and the command line compare
```

The golden files in `test/golden/` and `test/golden-hooks.json` are recorded from the bash tools with
`scripts/golden-record.ts` and `scripts/golden-record-hooks.ts`; those need the bash tools on the machine, the tests
do not. The ledgers in `test/fixtures/` are scrubbed: made-up names, the real shape. `CLAUDE.md` has the rules of
the repo, `docs/missions/` the mission pages, `docs/handoff/` what a new lead reads first.

MIT license.
