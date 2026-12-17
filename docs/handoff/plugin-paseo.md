# Handoff: plugin-paseo

Written 2026-12-17 by the generation 1 lead (`mission status mission/plugin-paseo`). Repo: this repo, worktree branch
`m-plugin-paseo`. Mission page: `docs/missions/plugin-paseo.md` (accepted by the human 2026-12-17).
Leads so far: generation 1. Do not resume an older one.

## Goal
Missions run on any Paseo that Mission links to. When a host is down, the human moves the mission to another Paseo,
and the next lead goes on from the central ledger, road, notes and this file, losing at most unpushed work.

## Done
- Mission page accepted 2026-12-17 (56d5d73). Four rewrites at the human's word: outcome first, no made-up parts
  (API key rotation cut), many Paseos plus the move.
- Read Paseo 0.21.3's plugin SDK: `agent.open.before` sets tools, appendSystemPrompt, env, mcpServers;
  `terminal.create.before` sets env; subscriptions can push; `invokePluginRpc`/`observePluginRpc` on the client;
  no skill hook. Facts with paths on leg research (`mission leg show mission/plugin-paseo research`).
- Leg gaps done: `scripts/ops-matrix.ts` (`bun run smoke:ops`), a scripted ACP lead `test/ops/probe-agent.cjs`, no
  model. 12-17: pass 1, 10; FAIL 2-6, 9 (the plugin does not install), 8 known; skip 7. Codex review fixed (a575844).
- Leg b-pack done (269471f): src/mission is the workspace package `mission-core`; the plugin's build copies it into
  node_modules. Installs from git on 0.21.0 and 0.21.3: `paseo plugin install <git url> --id mission-test --home <h>`.
  Installed and disabled on the two local daemons. The human installed on both remote hosts. Their enabled state is unknown.
- Research (477d879) passed on 0.21.0 and 0.21.3. Home got a push through a host route and sent a reply.
  The scripted ACP lead got PATH and listed the test MCP tool. The plugin exposes registerProvider.
  The test uses the scripted provider from the daemon config. It needs no model.

- The link test (9108f9c) passed on scratch servers. Research and b-link reached main at 1a2cb30.
- Host readiness (b05c68a) reached main at 5fe00fd. Doctor and the tab report the same link states.
  They use a temporary subscription. They support mission and mission-test.

- The lead tools reached main at 9f553b2. The rebase changed 893dd27 to 227015d with the same patch.

## In flight
Home watches the lead records it owns. The plugin offers the 13 lead tools and two reads, ledger and leg_show.
The controller checks the lead again before it runs a command. It uses the same permissions and queue as remote MCP.
On start, the host must report tool version 1. Home must confirm a subscription for the new lead ID.
Only then does start set missionLink=home and omit the mission MCP entry. Older hosts keep the broker.
The controller test uses a scripted lead on a scratch server. The remote start test uses a fake Paseo.
No live activation or upgrade in this round.

b-shim adds mission to PATH for a linked lead and new terminals in its workspace.
Each lead has a private folder and local socket. Archiving a lead removes both.
A terminal without a lead ID can read. Writes require the matching lead ID and stay off during checks.
The scratch test confirmed both shells read home. The lead wrote only at home.
Create the test lead with `w.agents.create` on the open workspace. Two workspaces can share a folder.

## Next steps
1. b-checks covers checks on the host through the plugin. Today the controller uses the existing remote check runner.
   Keep the old launcher for broker checks and older hosts until the switch.
2. b-cut covers lost links and stored results. The plugin call limit is 120 seconds.
   A lost reply gives an unknown result. Check the ledger before retrying.

## Waiting on the human
- Ask before pushing b-shim to main. Keep live changes for ask-switch.

## Traps
- A genui File link fails in Mission's app ("blinks, then not found"), relative or absolute: show a file as text in
  the chat until row 8 is fixed. Cause: genui `client/web.ts:201-202` vs `app/src/routes.tsx:207`.
- Do not `find /`: it ran 10 min. The Paseo packages are under the global `@getpaseo/cli` node_modules.
- Run `bun install` in a fresh worktree. Run one Bun suite at a time. Tests share a folder lock in test/world.ts.
- The ops test takes 80-110 s; a check's run limit is 90 s. Close its streams with
  `MISSION_CHECK_TIMEOUT_RUN=300 mission close ...`. Do not edit the shared config (auto mode refused it 12-17).

## How
- Run `bun run build`, then `bun run smoke:ops -- research`. Add `--paseo-cli` for the installed CLI.
- Run `bun run smoke:ops -- link` for rows 2 and 4 with a remote lead. Use separate runs for each mode.
- Run `bun run build` then `bun run smoke:ops -- ready` to compare the tab and doctor on three scratch servers.
- Run `bun run smoke:ops -- tools` after a build to check controller links, shell and terminal access, reads, writes and retirement.
- Ship with `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/plugin-paseo --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/plugin-paseo` and `mission leg show mission/plugin-paseo b-shim`.
