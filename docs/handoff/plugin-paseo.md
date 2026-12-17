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

## In flight
In the ledger: `mission ledger mission/plugin-paseo --verify`. Take `b-pack.install` first: the plugin must install
(`bun run smoke:ops -- install`) before rows 2-6 and 9 show their real gaps.

## Next steps
1. Leg b-pack: reach src/mission from server/ by a bare package name; change only import lines in
   server/{daemon-port,rotation}.ts (bugee and account-auto-rotation own them; both told 12-17).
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
- The ops test takes 80-110 s; a check's run limit is 90 s. Close its streams with
  `MISSION_CHECK_TIMEOUT_RUN=300 mission close ...`. Do not edit the shared config (auto mode refused it 12-17).
- How: ship with `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/plugin-paseo --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/plugin-paseo` and `mission leg show mission/plugin-paseo gaps`.
