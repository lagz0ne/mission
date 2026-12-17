# Mission: plugin-paseo

Lead: `mission status mission/plugin-paseo`. State: draft, waits for the human's yes (leg ask-page).

Asked by the human, 2026-12-17: "to communicate, and mark a paseo is mission-ready, the easiest way is to make paseo
plugin and then those all connect to mission. mission -> paseo via paseo connections, and paseo -> mission via mission
plugin. Features like orchestrated mcp, and mission mcp (or cli shim) as well as injecting into session skill all goes
through plugin. Check what's capable."

## Mission
A Paseo host is mission-ready when it runs the Mission plugin. Then a lead on that host gets its mission tools, the
`mission` command, its MCP servers and its rules through the plugin. Home reaches the host through Paseo's host link
only: no ssh, no broker, no tunnel, no token file.

## What Paseo can do (checked 2026-12-17 in Paseo 0.21.3, `@getpaseo/plugin` and `@getpaseo/client`)
- Home to host: `hosts.client(serverId)` gives the host's whole API over ssh or relay links. Mission uses it now.
- Plugin RPC: `invokePluginRpc` and `observePluginRpc` (client), `server.handle(contract)` (plugin). A subscription
  can `push(event)` to its subscriber. So the host plugin can send to home on a channel that home opened.
- `agent.open.before` may set `tools`, `appendSystemPrompt`, `env` and `mcpServers` for each session. It also
  says what the provider takes (`capabilities.tools | appendSystemPrompt | mcpServers`).
- `terminal.create.before` and `command.run.before` may set `env` (PATH for the shim).
- `execCommand` and `spawnProcess`: the plugin runs a process on its host (checks).
- `paseo plugin install | update | reload` from a git URL; `listPlugins()` over the link shows what a host runs.
- No hook loads a skill. The plugin gives a skill as text: `appendSystemPrompt`, or the instructions of an MCP server.
- Unknown: the same for the ssh host's Paseo 0.21.0. Leg research checks it.

## What does not work across hosts out of the box (leg gaps: check these first)
The human, 2026-12-17: "the mission will need to also support something that might not work out of the box (check
that firstly), for example, the link you sent to me docs/missions/plugin-paseo.md then those can't be opened due to
the mission is on different host".
- File links in the chat. genui's File chip opens a file only from an absolute path (genui `client/web.ts:201`). It
  opens the file on the host named in the page's URL (`/h/<serverId>/workspace/<id>`, `client/web.ts:202`). So a
  relative path does nothing. A file on another host than the one in the URL does not open.
- Seen by the human 2026-12-17 in Mission's app: the absolute link "blinks, then not found". Mission's app has its own
  routes (`app/src/routes.tsx`: `/workspaces/$space/file?path=&host=`, line 207) and maps Paseo's own links to them
  (`app/src/paseo/links.tsx`). genui's File chip skips that map: it needs Paseo web's `/h/...` address. So a genui
  file link fails in Mission's app on any host. Leg gaps reproduces it with agent-browser and finds the exact step.
- To check on a scratch pair, for a lead on host B: File, Snippet, Image and Load of genui; Paseo's own file links in
  the chat; Changes() and Commits(); evidence paths of a check; the handoff file and the mission page. Each gets a row:
  works, fails (why), fix.
- genui is a plugin too. A host without it shows no ui blocks. Mission-ready may need it: leg gaps decides.

## The design (the lead's pick)
```
home: Mission controller ──hosts.client(B)──▶ host B: Paseo daemon + Mission plugin ──▶ lead on B
           ▲                                          │
           └──── subscription "mission.link" ◀────────┘  (B pushes a call, home answers by RPC)
```
- Home opens one `mission.link` subscription on each host's plugin. The plugin pushes each lead call to home. Home
  runs it on the ledger and answers with `mission.answer`. The lead is the agent id that Paseo gives the tool, so a
  lead needs no token.
- The plugin gives the leads on its host: the mission agent tools, the `mission` shim on PATH (it talks to the plugin
  on a local socket), the granted MCP servers as `mcpServers` entries, and the lead rules and skill text.
- Home asks the plugin to run a check on its host (`mission.check`), in place of a pty terminal.
- Ready: `mission doctor` and the Mission tab show each host as ready, or the reason (no plugin, an old stamp, no link).

## Success
- A lead on host B (Paseo plugin only, no ssh to B) opens, logs and closes a stream through its mission tools.
  The ledger at home shows `paseo-<id7>@<host>`.
- The same lead runs `mission road <p>/<s>` in its terminal. The output is the same as at home.
- A check of that lead runs on B and its result shows at home.
- A lead on B calls a tool of an MCP server that the config grants to it, also a server on another host.
- A lead on B has its rules and the mission-lead skill text in its prompt (a quoted line in its answer).
- Each row of leg gaps works for a lead on host B, or has a fix on this road. A file link that a lead on B sends opens
  in the human's view.
- `mission doctor` names each host: ready, or why not. A host without the plugin shows "not ready: no plugin".

## Not in
- The removal of the broker, the ssh shim, `ssh -R` and lead tokens. Back when the plugin path is proven on the real
  hosts and the human says yes (leg ask-switch).
- The install of the plugin on a real host or on the live daemon. Back at leg ask-switch.
- New mission commands or a new output. Back with the human's yes in the handoff file.

## Must not
- Change the ledger format, a command name or a command's output.
- Touch `~/.local/bin`, `~/.claude/settings.json`, a live lead or a live ledger without the human's yes.
- Put a secret, a host name, a home path or a user name in the repo.
- Break the leads that run on hosts now (broker path). Both paths work until the switch.

## Verify
- `bun test`: unit tests of the channel, the tools, the shim and the MCP entries.
- `bun scripts/plugin-paseo-smoke.ts`: two scratch Paseo daemons, home and B, linked as hosts. B runs the plugin from
  this worktree. It prints PASS for: ready, tool call, shim, check, MCP call, rules. A scripted lead makes the calls
  (a test provider that a plugin adds with `registerProvider`; leg research checks it), so no model is needed.
- Leg proof: one real lead on a scratch host with a real model: its tool call, its shim call, its quoted rule.
