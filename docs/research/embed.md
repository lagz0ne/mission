# Research: Mission with its own Paseo daemon

Mission page: `docs/missions/embed.md`. Written 2026-12-14. Sources are package paths of `@getpaseo/*@0.21.0` as
npm installs them (written `<package> <path>`), Paseo's repo (https://github.com/getpaseo/paseo) and its docs.
Key claims were checked again against the installed packages: `createPaseoDaemon` and `startDaemonInstance` in
`@getpaseo/server dist/server/server/exports.d.ts`, license Apache-2.0, `hosts: PaseoHostActions` in
`@getpaseo/client dist/index.d.ts`.

## Embed: a Paseo daemon inside Mission

### What there is
- The daemon is `@getpaseo/server` (Apache-2.0; latest 0.21.3, 2026-12-13). The `paseo` command is `@getpaseo/cli`,
  which pins server, client and protocol at the same version (`npm view @getpaseo/cli@0.21.0 dependencies`). The
  other packages: `client`, `protocol`, `relay`, `plugin`, `highlight` (Apache-2.0); `@getpaseo/import` is
  AGPL: do not bundle it.
- Two ways to start it, both exported (`@getpaseo/server dist/server/server/exports.d.ts`):
  - in process: `createPaseoDaemon(config, logger, deps)` with `start()`, `stop()`, `getListenTarget()`
    (`bootstrap.d.ts`); `loadConfig(paseoHome, {env, cli})` makes its config (`config.d.ts`);
  - as a child: `startDaemonInstance({home, command, args, env, mode: "managed" | "deployment", onReady})`, with
    `stopDaemonInstance`, `waitForDaemonReady` (`daemon-instance.d.ts`). Paseo's own supervisor holds a PID lock
    in its home and forks `dist/server/server/daemon-worker.js` (from `dist/scripts/supervisor-entrypoint.js`), which
    ends when its supervisor goes.
  Paseo Desktop runs its daemon this way (`PASEO_DESKTOP_MANAGED`, `desktopManaged` in `config-environment.js`).
- Home: `PASEO_HOME` (default `~/.paseo`, `paseo-home.js`); config is `$PASEO_HOME/config.json`, which refuses
  unknown keys (`persisted-config.js`). The PID lock is per home, so a home of Mission's own keeps it apart from a
  Paseo the user runs. The listen address is `127.0.0.1:6767` by default; `daemon.listen` takes a Unix socket path
  (`listeners.js`). In managed mode the daemon-setting variables (`DAEMON_SETTING_ENV_KEYS`, such as
  `PASEO_LISTEN`) are dropped and `config.json` counts (`daemonLaunchEnvironment`, `config-environment.js`), so Mission
  writes `listen` there; `PASEO_HOME` is always set.
- Sign-in: a local client reads a 32-byte token in `$PASEO_HOME/local-credential` (mode 0600, `local-credential.js`).
  Mission owns that home, so nothing is set up by hand.
- Providers: `claude`, `codex` and `opencode` are found on `PATH` (`agent/providers/*`); `agents.providers.<id>.command`
  and `.env` override (https://github.com/getpaseo/paseo/blob/main/docs/custom-providers.md). The user's own logins
  stay; the child needs the full `PATH`.
- Versions: the wire protocol is version 1 (`websocket-server.js`), but Paseo releases all packages at one version
  and pins them exactly. Pin `@getpaseo/server` to the version of `@getpaseo/client`. Today the command line pins
  client 0.17.6 (`package.json`) and the app 0.21.0: one version is the first step of the build, before the embed.
- Packaging: `startDaemonInstance` takes a `command` and `args` (the CLI points them at
  `dist/scripts/supervisor-entrypoint.js`). `dist/mission` is one compiled Bun file and cannot carry the server and
  its native modules, so Mission installs `@getpaseo/server` from npm beside it: "one compiled file" ends there.
- Runtime: Node >= 22.16 (`engines`), native modules (`node-pty`, `sherpa-onnx-node` for voice,
  `photon-node`), about 52 MB unpacked. Nothing shows Paseo runs on Bun; Mission's app server runs on Bun.
- License: Apache-2.0 fits Mission's MIT; ship Paseo's LICENSE with it (0.21.0 has no NOTICE file).

### Prior art
| Tool | How it ships its engine | Trade-off |
|---|---|---|
| VS Code Server (https://code.visualstudio.com/docs/remote/vscode-server) | a child, fetched for the client's exact commit | exact version; a download step |
| Docker Desktop (https://docs.docker.com/desktop/) | its own engine, its own socket and context | never touches a system dockerd; twice the disk and RAM |
| Ollama app (https://docs.ollama.com/faq) | starts `ollama serve`, or uses one already on the port | no setup; the shared port mixes versions |
| Tailscale tsnet (https://tailscale.com/kb/1244/tsnet) | a library in the app, own state folder | one process; a crash of the app is a crash of the network |

### Options
| Option | Good | Bad |
|---|---|---|
| A. In Mission's process (`createPaseoDaemon`) | one process | Bun with native modules, untested; a daemon crash takes the app down; no supervisor |
| B. A child Mission owns (`startDaemonInstance`, Node, own home, a socket) | Paseo Desktop's own way; faults stay apart; PID lock; pinned version | needs Node >= 22.16; about 52 MB; Mission supervises and updates it |
| C. Keep the external daemon | nothing to build | the user installs Paseo; versions drift; the daemon is not ours |
| D. External when there, else B | smooth for Paseo users | two paths; which daemon owns which agent gets unclear |

### Pick
**B: a child Mission owns**, with its own `PASEO_HOME` (in Mission's data folder) and a Unix socket, the server
pinned to the client's version; relay, web UI and voice off in its `config.json`. An external daemon only when the
user names one in the config, never found by guess (Ollama's port problem). Why not A: Paseo tests the daemon on Node
under its supervisor, and a crash should not take Mission's server down.

### Open
- Require Node >= 22.16 on the machine, or ship a Node (25-40 MB, as VS Code does)? Pick: require it first; the agent
  CLIs need it too.
- Agents a user started in their own Paseo do not show in Mission's daemon. Fine as a split, or a one-time move?
- A check that `createPaseoDaemon` runs under Bun (an offload run) would settle whether A is possible at all.

## Daemon to daemon: Mission's daemon reaches other daemons

### How Paseo's hosts work (0.21.0)
- A daemon keeps its hosts in `hosts.json` in its home (mode 0600, at most 128). Reads strip `connection`, so
  a credential never comes back out (`@getpaseo/server dist/server/server/connected-hosts/index.js`). Adding a host
  "grants no reverse access" (https://github.com/getpaseo/paseo/blob/main/docs/connected-hosts.md).
- Connection strings (`@getpaseo/protocol dist/host-target.js`):
  - `unix://` and `pipe://` for a local daemon;
  - `host:port`, `tcp://`, `ws(s)://`, with an optional password: plain WebSocket and the other daemon's password;
  - `ssh://user@host?daemonPort=6767`: the system `ssh` tunnels to the port; trust is ssh keys and `known_hosts`
    (`@getpaseo/client dist/node/ssh-tunnel.js`);
  - `relay://` or a pairing link (`#connect=`): the offer carries the other daemon's `serverId` and public key,
    and the bytes are end-to-end encrypted to it (`@getpaseo/protocol dist/connection-offer.js`,
    `@getpaseo/server dist/server/server/daemon-keypair.js`).
- The link: daemon A dials B as a client marked `appKind: "daemon"` (`connected-hosts/index.js`), `hostLink: true`
  (`@getpaseo/protocol dist/messages.js`). A pins B's `serverId` at first contact; a later mismatch, a host that is A
  itself (`self_host`), a duplicate (`duplicate_host`) or a failed sign-in stops the host until someone replaces the identity (`connected-hosts/index.js`). Over plain
  `ws://` the `serverId` is only B's claim; relay (a pinned key) and ssh (a host key) prove it.
- Routing: a client of A asks `hosts.route.open.request {serverId}`; A opens a routed scope on B whose rights are the
  caller's grants cut to the link's rights (`applySessionPermissionCeiling`, `websocket-server.js`). One hop only:
  a second hop is `unsupported_capability` (`connected-hosts/session.js:43`, `link.js:89`).

### What a client of A sees
- `listHosts()`: `{ self, hosts }` with status, version, rights, `lastOnlineAt` (`@getpaseo/protocol dist/hosts.js`).
- B's agents, workspaces and chats are not merged into A. `paseo.hosts.client(serverId)` opens a routed client
  through A that speaks B's whole API, live, nothing cached on A (`@getpaseo/client dist/hosts/index.js`). Upstream
  limits: no local fallback; a write is not sent again after a lost link; a finish watch is not restored.
- Mission today: `app/src/paseo/hosts.ts` lists, adds, turns on or off and removes hosts; nothing calls `hosts.client`, so
  Mission shows a remote host's status, never its agents.

### Prior art
| Tool | Identity | Trust | Trade-off |
|---|---|---|---|
| ssh `known_hosts` | host key | trust at first use, hard stop on a change | simple; the first contact can be faked |
| Syncthing device IDs | hash of the device cert | both sides accept | strong; both sides approve |
| Tailscale / headscale | node key and a control server | a central coordinator | many nodes easily; needs the coordinator |
| VS Code Remote | ssh | the client drives a remote server | the client is the hub |
| kubeconfig contexts | credentials in the client | client-held | the client is one more client of each cluster |

### Options
| Option | What | Integrity | Cost |
|---|---|---|---|
| A. As today, plus routing | the external daemon's hosts, routed clients | the external daemon holds the hosts, not Mission | low |
| B. Mission's daemon with Paseo's connected hosts | Mission's daemon (Embed B) holds `hosts.json`; app and command line talk only to it; remote work through routed scopes | one registry, pinned `serverId`s, rights cut per link | medium: the embed, and a remote agent's key in the ledger |
| C. Own peer protocol or a mirror | copy B's agents and chats into Mission | two copies that drift | high; works against upstream |
| D. A direct client for each daemon | kubeconfig style | the "second client" the page rules out | low |

### Pick
**B.** It is Paseo's own design, so Mission builds nothing new on the wire. It keeps the work whole:
1. One registry: only Mission's daemon holds hosts and their credentials; the app and the command line hold none.
2. A fixed identity: a remote stream is keyed by `serverId` and agent id, not by address; a `serverId` mismatch stops
   the leg and becomes an ask, as `known_hosts` refuses a changed host.
3. No copies: B stays the truth for its agents; the ledger keeps only references and its own checks.
4. Least rights: a password or relay key for each link, narrow grants, which B cuts again.
At the wire, the link is still a session on B, but marked as a daemon link: a peer, not a second app.

### Open
- Refuse plain `host:port` without TLS, and take `ssh://` or relay only? Pick: yes; only those prove B is B.
- One hop: Mission cannot reach B's own hosts through B. Fine for now?
- A write is not sent again after a lost link: a remote send needs a "look before you retry" step in the lead rules.
- Hosts on the external daemon move by hand: credentials cannot be read back out of `hosts.json`.

## Skill: mission in the sessions Mission opens

The human, 2026-12-14: "to make it works with most of harnesses, we'll need to follow the way of paseo works", and
later: "but with embedded, with that we can control the paseo and running on our own, is that any different/better?"
Sources: `@getpaseo/server@0.21.0`, paths under `dist/server/server/` (written `S/`); `A/` is `S/agent/`.

### Paseo has two ways in
1. **Skill folders, global.** The six skills ship in the package (`dist/server/skills/*/SKILL.md`). `S/orchestration-skills/internal/paths.js`
   `resolveSkillTargets(home = os.homedir())` writes them to the user's `.agents/skills`, `.claude/skills` and
   `.gemini/config/skills` (Codex reads `.agents/skills`; an old `.codex/skills` copy is cleaned up). They are written
   when a client asks (`agent.skills.reconcile`, the app's Settings → Paseo skills, https://paseo.sh/docs/skills) or by
   `npx skills add getpaseo/paseo`; at each daemon start `autoUpdate()` (`S/bootstrap.js:379`) repairs drift in
   skills already there, never adds new ones (`autoUpdateInstalledSkills`, `operations.js:170`). Never per session.
   No config key adds a skill of your own, and `createOrchestrationSkills` is not exported. The folders are the
   user's home, so every session on the machine sees them, whoever opened it.
2. **Per session, through the daemon.** At each open the daemon composes the system prompt from the agent's own
   `systemPrompt`, the daemon's `daemon.appendSystemPrompt` (config key, a public option of `createPaseoDaemon`) and the
   `appendSystemPrompt` of plugins' `agent.open.before` (`composeSystemPromptParts`, `A/system-prompt.js`). It adds
   its MCP server `paseo` (HTTP, a token for each agent) when `daemon.tools.enabled` (was `daemon.mcp.injectIntoAgents`)
   is on, and plugins may add `mcpServers`, `tools`, `env`, `wrap` (`S/plugins/lifecycle/index.js`). Each provider
   adapter maps them to its harness: that layer is why it works in most harnesses.

### What reaches each provider (per-session way)
| Provider (adapter) | System prompt | MCP servers |
|---|---|---|
| Claude Code (`A/providers/claude/agent.js:191`) | yes: appended to the `claude_code` preset | yes: the SDK's server list |
| Codex (`codex-app-server-agent.js:159`) | yes: the thread's `developerInstructions` (`:3522`, `:3699`) | yes: `mcp_servers` overrides |
| OpenCode (`opencode-agent.js:44`) | yes: `system` | yes: added at run time |
| omp (`omp/agent.js:53`) | yes | yes |
| pi (`pi/agent.js:92`, `:2309`) | yes | yes: its own MCP or `pi-mcp-adapter` (`:2514`) |
| ACP: Copilot (`copilot-acp-agent.js:15`), Cursor, Kimi, Kiro, Trae, generic (`acp-agent.js:148`) | **no** (`supportsAppendSystemPrompt: false`) | yes in real sessions (`acpMcpServers()`, `:1378`, `:1417`, `:1428`; HTTP ones only when the agent says it takes HTTP) |
The `mcpServers: []` at `acp-agent.js:701`, `:743`, `:854`, `:1183` are the model probe, the import of history and
the diagnostics, not the sessions agents work in.

### With Mission's own daemon (Embed, pick B)
Yes, it is better. Way 2 is then ours to set, on every session Mission opens:
- the lead rules (`src/mission/rules.ts`, what `mission rules` prints) through `appendSystemPrompt`: in the daemon's
  config for all its sessions, or per agent at create for leads only;
- a `mission` MCP server (road, leg, open, log, close ...) through the same per-session injection;
- at Mission's version, set by Mission, with nothing written to the user's home.
The system prompt is sent with every request and is not part of the history, so a compaction does not drop it
(Claude: a preset plus `append`, rebuilt on resume; Codex: thread instructions, kept by the thread, not checked under
its own compaction). Then `mission-hook session-start` needs to bring back only the road and the open streams, not the
rules, and it stays an extra for Claude Code.
Gaps:
- ACP harnesses take no system prompt (`acp-agent.js:149`, `copilot-acp-agent.js:15`) and drop HTTP MCP servers
  when the agent declines HTTP (`acp-agent.js:2569`). So the `mission` MCP server is stdio (it reaches every adapter),
  and for ACP the MCP server plus the first prompt is the whole way in.
- `systemPrompt` is set only at create (`@getpaseo/protocol dist/agent-profile.js:7`). `mission adopt` takes a chat
  that exists, so an adopted lead gets neither: the hook and `mission rules` stay its way.
- A remote host B (Daemon to daemon) has none of our daemon's config. Per-agent `systemPrompt` and `mcpServers` at
  create do travel through a routed client (`@getpaseo/client dist/index.d.ts:195`), so a remote lead gets the rules;
  a stdio `mission` server needs the `mission` binary on B. Pick: no remote leads at first.

### Skill sync of an owned daemon
Its targets come from `os.homedir()`, not `PASEO_HOME`, so a second daemon at another version would "repair" the same
`paseo*` folders as the user's daemon. Turn it off in the owned daemon's config: `agents.skills.selection` =
`{mode: "custom", skills: []}` (`S/persisted-config.js:350`, `S/daemon-config-store.js:183`). With nothing selected,
`autoUpdate` plans no writes: removal is never automatic (`operations.js:168`-`177`). One caveat: before it, the
daemon recovers an interrupted skills transaction left in the home (`transaction.js:361`), which can still write. Pointing it elsewhere would mean a different `HOME` for the child,
which also moves the providers' logins: no.

### Prior art
| Way | Reach | Cost in context | After a compaction |
|---|---|---|---|
| Claude Code skill, plugin skill (https://code.claude.com/docs/en/skills) | Claude only | the description until used | re-attached in part, may drop |
| `.agents/skills` (Codex, https://learn.chatgpt.com/docs/build-skills) | Codex, Paseo's Gemini path | the description | not documented |
| AGENTS.md (https://agents.md) | most harnesses | always | comes back with the project |
| A daemon's system prompt (Paseo way 2) | every session that daemon opens, but ACP | always | stays |
| MCP server tools | every provider with MCP | tool descriptions | stays |

### Pick
**Way 2 on Mission's own daemon is the base**: the lead rules in the system prompt (leads only, per agent at create),
a `mission` MCP server in each session Mission opens, Paseo's skill sync off in its config. Way 1 goes with it, as
Paseo does: a small `mission` pointer skill in the user's skill folders, the way into harnesses that take no system
prompt and into sessions Mission did not open, written by `mission setup` with a manifest (that writes to the home:
the human's yes first). Claude Code hooks
(`mission-hook`) are extras. Why: it is Paseo's own per-session path, so every adapter Paseo has carries it; it is
always on and at Mission's version; and nothing global changes on the machine.

### Open
- Rules for every session of the owned daemon (`daemon.appendSystemPrompt`), or for leads only (per agent)? Pick:
  leads only; a reporter or a helper agent needs other text.
- ACP harnesses: rules in the first prompt only, lost at a compaction. Fine for now, or no leads on ACP?
- Codex: do thread `developerInstructions` stay through Codex's own compaction? One run would show it.
- Remote leads on another host: later, once the `mission` binary can be on that host.
