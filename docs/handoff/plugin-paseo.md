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

## In flight
The human approved research and b-link on 2026-12-17. Both are on main at 1a2cb30.
The link test (9108f9c) binds a remote lead to home with serveLead in server/link-home.ts.
Only a lead with the label missionLink=home uses the link. The test sets that label.
The plugin sends road, log, open and rules to home. The open check runs once in the lead folder.
Home uses its own agent and mission binding. A lost reply gives an unknown result. Check the ledger before retrying.

## Next steps
1. Host readiness (b05c68a) passed locally. Doctor and the tab report the same link states.
   The check uses a temporary subscription. It supports mission and mission-test. It does not run a lead.
   Keep the broker path for existing leads.
2. Connect serveLead to the controller and lead start (b-tools). Select the installed plugin ID.
   The normal start path does not set the label or open a subscription yet.
3. Cover the other tools, checks on close and verify, and reconnects in the later legs.
   The current call limit is 120 seconds. The test uses a short check.

## Waiting on the human
- Ask before pushing b-ready to main. Keep live activation for ask-switch.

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
- Ship with `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/plugin-paseo --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/plugin-paseo` and `mission leg show mission/plugin-paseo b-ready`.
