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

## In flight
In the ledger: `mission ledger mission/plugin-paseo --verify`. Take `gaps.matrix` first: the operations test shows
what fails today, and every build leg waits on it.

## Next steps
1. Leg gaps: write `scripts/ops-matrix.ts` (rows 1-10 of the page, home and a second Paseo). Scratch daemons as in
   `scripts/hosts-smoke.ts` (`mission daemon start` with homes of their own). `--allow-fail` exits 0 when each row
   ran and named its cause.
2. Leg research: check the same SDK parts in Paseo 0.21.0 (the ssh host). Check whether a plugin can add a test
   provider (`registerProvider`) so the test needs no model.
3. Then the build legs in road order: `mission road mission/plugin-paseo`.

## Waiting on the human
- none now. Leg ask-switch (real hosts, retire the broker path) comes at the end.

## Traps
- A genui File link fails in Mission's app ("blinks, then not found"), relative or absolute: show a file as text in
  the chat until row 8 is fixed. Cause: genui `client/web.ts:201-202` vs `app/src/routes.tsx:207`.
- Do not `find /`: it ran 10 min. The Paseo packages are under the global `@getpaseo/cli` node_modules.
- The worktree has no node_modules: `bun install` before a test.
- How: ship with `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/plugin-paseo --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/plugin-paseo` and `mission leg show mission/plugin-paseo gaps`.
