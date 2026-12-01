# Handoff: plugin

Written 2026-12-01 by paseo-4aac1d7. Repo: this repo. Mission page: `docs/missions/plugin.md`.
Leads so far: none before paseo-4aac1d7.

## Goal
Turn the bash mission tools into a Paseo plugin in this repo: same commands, same output, much faster, with a UI tab.
A new machine needs `paseo plugin install <git url>` and one config file.

## Done
- Mission page agreed by the human 2026-12-01. bin-data = A: the bin asks the running plugin over a local socket;
  `@getpaseo/client` is the fallback.
- The core (`server/core/`): all 19 commands, the same text as the bash CLI. 40 golden cases (`test/golden/`), recorded
  from the bash CLI on a made-up world (`test/world.ts`) with a made-up Paseo (`test/fake-paseo.ts`, `test/paseo-shim.ts`).
- The bin (`bin/mission`, `bin/mission.ts`) and the connection to the daemon (`server/daemon-port.ts`). On the real
  daemon, status, list, doctor and board print the same bytes as bash (`bun run live:compare`, read only).
- The plugin (`index.server.ts`, `server/tools.ts`): one agent tool for each command. It is installed on the first
  machine from the git URL under the test id `mission-test`; `paseo plugin logs mission-test` shows no error.
- Two cross-reviews by a fresh Opus agent (codex has no login). All points fixed, except those under "Differences".

## In flight
In the ledger: `mission ledger mission/plugin --verify`. Streams `core`, `paseo`, `bin` and `tools` are done in
code; they close when the human has answered leg `codex` (who reviews).

## Next steps
1. Legs in road order: `mission road mission/plugin`. Next in code: `socket`, `hooks`, `tab`, `bench`, `readme`, `proof`.
2. Leg `hooks`: the Stop hook is the road nudge only. Do not port a compaction count or an age limit (see Decisions).

## Waiting on the human
- Leg `codex`: codex is not logged in on the first machine, so no cross-review by a second model family.
- Leg `inject`: no agent on the first machine gets a plugin tool. Paseo sends agent tools only when its setting
  `daemon.mcp.injectIntoAgents` is on; the default is off. With it on, each agent also gets Paseo's own 43 tools
  (`create_agent`, `kill_agent`, `update_agent` ...), which pass by the lead guard unless they are switched off for
  the provider (`agents.providers.<id>.paseoTools.disabledTools`).
- Leg `diffs`: the differences below.

## Differences from the bash CLI (each needs the human's yes; none has it yet)
1. A missing argument. Bash prints its own inner text (`<file>: line N: 1: give ...`). The new tools print `mission: give ...`.
2. A project with no ledger folder. Bash lets a `find: ... No such file or directory` line through. The new tools print nothing.
3. start, new or reporter for a mission with two workspaces that carry its key. Bash prints the error, goes on, puts
   the key on a third workspace found by name and starts the lead. The new tools stop after the error (exit 1).
4. A live lead with no workspace id. In bash the jq of `taken` fails, so the mission counts as free and a second lead
   starts. The new tools say "has a lead" and stop.
Kept as in bash, on purpose: retire sets `role=retired` before the archive of a running lead fails; a lead with a
missing label shifts the columns of status (`alpha/?`); `--verify` doubles a backslash; the example names in texts.

## Decisions of the human (a change needs a new yes here)
- 2026-12-01: the repo is public (MIT). Nothing personal or machine-specific in any commit. Golden ledgers are scrubbed.
- 2026-12-01: page yes; bin-data A.
- 2026-12-01: leads do not take over from each other. A lead keeps one session for its whole mission; Paseo compacts
  it. No budget, no handoff at a count of compactions or an age, no new lead by itself. The generation only counts
  leads when the human starts a parked mission again. The Stop hook is the road nudge: it blocks, once, a WAITING
  report with no road, and nothing else.

## Traps
- The bash CLI and its helpers are read only, and are not in this repo (they hold machine facts). Tests use recorded outputs.
  A new golden case: add it to `test/cases.ts` or `test/paseo-cases.ts`, then `bun scripts/golden-record.ts "<name>"`.
- The test install: the one config file (`~/.config/mission/config.json`) names only a sandbox project while the id is
  `mission-test`. Never run `doctor --fix`, `send`, `retire` or `adopt` against a live lead from it.
  Update it with `paseo plugin update mission-test`; it loads in about 8 s.
- Paseo bundles only `index.server.ts`, `index.client.tsx` and the folders `client/`, `server/`, `shared/`. A git
  install has no `node_modules`: the `build` step in `paseo-plugin.json` runs `npm install` for `@getpaseo/client`.
- In the plugin process: no `import.meta.url`, the working folder is the home folder, the environment has only
  `PASEO_HOME`. The bundle is 10 MB (the client checks each message of the daemon), so the connection loads at the
  first tool call that needs Paseo.
- `agent.open.before` waits: Paseo opens no agent until it returns. It must never throw.
- Time a command inside one process (`spawnSync` + `hrtime`). A shell wrapper adds about 90 ms to each run.
- The import of `@getpaseo/client` costs about 260 ms on bun and 400 ms on node. One bundled file is not faster.
- Paseo cannot block a turn (`agent.turn.after` does not wait) and has no hook for a compaction or `paseo agent update`.
- The box is shared and loaded: speed numbers are rough. Alternate bash and new runs in a bench.
- The sort order of `list` follows `sort` in an en_US.UTF-8 locale by rules found with tests (`collate` in
  `server/core/jq.ts`); 2 of 1500 sets of made-up words with signs inside still differ.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/plugin --verify`. A FAIL or DO line is your first job.
3. Run `git pull --rebase`, `git log --oneline -10` and `git status --short`.
4. Run `bun test` and `bunx tsc --noEmit`.
