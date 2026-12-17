# Mission: plugin-paseo

Lead: `mission status mission/plugin-paseo`. State: draft, waits for the human's yes (leg ask-page).

Asked by the human, 2026-12-17: "mission -> paseo via paseo connections, and paseo -> mission via mission plugin ...
orchestrated mcp, mission mcp (or cli shim) as well as injecting into session skill all goes through plugin. Check
what's capable." Then: "we'd rather get from the view of the final outcome ... the mission to be a centralized place
for controlling mission, and the work need to be reliable and consistent ... fully overcome what are the gap between
paseos and agent operation like toolcalls and such".

## Mission
Mission is the one place that controls the work on all Paseo hosts: the missions, and the shared controls that every
agent uses (lead or not). A lead does each operation on any host the
same way as on home: the same result, or a clear "not run: <why>". Nothing is lost on the way.

## Operations (each one must work on home, an ssh host and a relay host)
| # | Operation | Who does it |
|---|---|---|
| 1 | start, retire, park a lead on a host | human, from Mission |
| 2 | mission tool calls (road, open, log, close, leg, note, claim, send, ...) | lead |
| 3 | the `mission` command in the lead's shell | lead |
| 4 | a check: run where the lead's code is, result in the ledger at home, evidence readable | Mission |
| 5 | an MCP server that the config grants, also one on another host | lead |
| 6 | rules and the mission-lead skill in the lead's session | Mission |
| 7 | `mission send` both ways, between leads on any hosts | lead |
| 8 | a file link, a Snippet, an Image, Changes, Commits that a lead shows: they open in Mission's app | human |
| 9 | the board, the road, asks and the chat of a lead on a host, live in Mission's app | human |
| 10 | a host is mission-ready, or Mission says why not | human |

## Shared controls (for every agent on every host, a lead or a plain chat)
The human, 2026-12-17: "we also have some shared controlled, for example, subscription rotation, api key rotation, mcp
orchestration, those valuable from the general work".
| # | Control | Today (checked 2026-12-17) |
|---|---|---|
| 11 | subscription rotation: an agent whose account is out moves to the account with room | leads only (`server/rotation.ts`, mission/account-auto-rotation, live lead; it owns that code) |
| 12 | API key rotation | nothing in the code. What it means: leg ask-keys |
| 13 | MCP orchestration: Mission's list of MCP servers, each granted to whom, reached from any host | leads only, granted by mission (`server/mcp-list.ts`, lead tokens) |
- Each control is set once, in Mission. The plugin applies it to each session on its host (`agent.open.before`:
  env, mcpServers). Mission's app shows its state for each agent.
- A grant in 13 can name a mission, a project, or a label of a plain chat (mission/non-mission-chat's labels).

## Success
- The operations test (`bun scripts/ops-matrix.ts`) runs each operation above for a lead on home and for a lead on
  another Paseo daemon, and prints one row each: pass, or fail with the cause. All rows pass.
- Same: for 2, 3 and 4 the output of a lead on a host is byte for byte the output on home.
- Reliable: the link between home and the host drops in the middle of each operation (the test cuts it). Each call
  then ends in its result or in "not run: <why>". No write is lost, and none is made twice.
- One place: a lead on a host needs no ssh, no token file and no setup on that host but the Mission plugin.
- The operations test runs 11, 12 and 13 for a lead and for a plain chat, on home and on B. All rows pass.
- Seen by the human: one real lead on a real other host does 2, 3, 4, 8 and 9 in Mission's app.

## Not in
- New mission commands or a new output. Back with the human's yes in the handoff file.
- A Paseo host on Windows. Back when a host needs it.

## Must not
- Change the ledger format, a command name or a command's output.
- Touch `~/.local/bin`, `~/.claude/settings.json`, a live lead, a live ledger or a real host without the human's yes.
- Put a secret, a host name, a home path or a user name in the repo.
- Write a key or a token in a ledger, a log, a chat, a label or a test output. A key goes only into a session's env.
- Change mission/account-auto-rotation's code while its lead is live. Build on it after it ships, or ask its lead.
- Break the leads that run on hosts now (broker path). Both paths work until leg ask-switch.

## Verify
- `bun test`, then `bun scripts/ops-matrix.ts`: two scratch Paseo daemons (home and B) linked as hosts, the plugin
  from this worktree. All rows pass, also with the link cut.
- Mission's app: agent-browser clicks each view of operation 8 and 9 for a lead on B. A screenshot of each is evidence.
- Leg proof: one real lead with a real model on a real host, after the human's yes.

## What fails today (leg gaps fills this in by running the test first)
- 8: a genui file link fails in Mission's app on any host. The human saw "blinks, then not found" (2026-12-17).
  genui's File chip needs Paseo web's `/h/<server>/workspace/<id>` address (genui `client/web.ts:202`). Mission's
  app uses `/workspaces/<space>/file?path=&host=` (`app/src/routes.tsx:207`, `app/src/paseo/links.tsx`).
  A relative path never opens (genui `client/web.ts:201`).
- 1-7 on a relay host: today they go through the broker and a Paseo tunnel (mission/make-mission-works-cross-hosts).
  How they act on a link cut: unknown; the test measures it.
- Other rows: unknown until the test runs.

## The means (the lead's pick; it can change when the test shows a better one)
- Home to host: `hosts.client(serverId)`, Paseo's own host link (ssh or relay).
- Host to home: the Mission plugin in each host's daemon. Home opens one subscription on it (`observePluginRpc`). The
  plugin pushes each lead call; home answers by RPC. The lead is the agent id Paseo gives the tool: no token.
- The plugin gives each session on its host: the mission tools, the `mission` shim on PATH, the granted MCP servers
  (`mcpServers`), the rules and skill text (`appendSystemPrompt`). It runs checks on its host (`execCommand`).
- Each call has an id. Home keeps the result of each id, so a call sent again after a cut is answered, not run twice.
- What Paseo gives a plugin (checked in 0.21.3, `@getpaseo/plugin` dist/server): `agent.open.before` sets tools,
  appendSystemPrompt, env, mcpServers; `terminal.create.before` sets env; subscriptions can push; no hook loads a
  skill. The ssh host runs 0.21.0: leg research checks it.
