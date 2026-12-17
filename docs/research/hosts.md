# Research: Mission across hosts

For `docs/missions/hosts.md`, Done when 1. Sources: `@getpaseo/server@0.21.0` (paths under `dist/server/server/`,
written `S/`), `@getpaseo/protocol` (`P/` = its `dist/`), `@getpaseo/client` (`C/` = its `dist/`), Paseo's docs, this
repo. "Proven" means `scripts/hosts-probe.ts` ran it (12-15: PASS, two daemons on one machine, B routed through A).

## The picture

```
home machine                                    machine B
Mission's daemon (A) ── host link (ssh) ──────▶ B's Paseo daemon
  ledgers, claims, road                           the lead (B's provider login)
  mission MCP over HTTP ◀── reverse tunnel ────── lead's MCP client (token of this lead)
  runs checks on B ─────── routed terminal ─────▶ bash -lc '<check>' in the lead's worktree
```

One copy of every mission file, on the home machine. B holds the lead, its worktree and its own logins.

## Port: one port over N daemons

What Paseo gives (`docs/research/embed.md`, "Daemon to daemon"): A adds B (`hosts.add`), and `hosts.client(serverId)`
gives B's API routed through A (`C/hosts/index.d.ts`). One hop (`S/connected-hosts/session.js:43`). Adding a host
"grants no reverse access" (https://github.com/getpaseo/paseo/blob/main/docs/connected-hosts.md).

Which calls work routed (proven by `scripts/hosts-probe.ts`, B's agent is Paseo's `mock` provider, no login):

| Call through A | Result |
|---|---|
| `workspaces.open` of a repo on B | works |
| `agents.create` with `worktree: {mode: "branch-off"}`, `systemPrompt`, `metadata` | works; the agent runs in a worktree of the repo, on the new branch, in B's `worktrees/` |
| `agents.create` with `mcpServers` | reaches B's daemon, which checks it against the provider (`mock` refuses: "does not support MCP servers") |
| a turn (`run`), `send`, `waitForFinish` | works: both end `idle` |
| `timeline.refetch` | works: has both messages sent from A |
| `setMetadata` on the agent | works; B's own list shows it |
| `agents.list` | works |
| `terminals.create` (`bash -c` in the agent's worktree), `capture`, `kill` | works: the check's output and its real exit code (3) read back after a marker with a nonce |
| `archive` of the agent | works |
| schedules, workspace title, a streamed terminal follow | not run. `PaseoApi` has no schedules (`C/index.d.ts`, PaseoApi); `server/daemon-port.ts` uses the low-level `DaemonClient` for them, and `C/hosts/index.d.ts` exports `createHostChannelTransport`, which can carry a whole `DaemonClient` over the route |

Upstream limits (`C/hosts/index.js`, from embed.md): no local fallback, a write is not sent again after a lost link, a
finish watch is not restored after it.

Options:
- **A. `bothPort` grown to N**: the home port plus one port per online host, each a `DaemonClient` over
  `createHostChannelTransport`. Changes it needs: `server/daemon-port.ts` builds its own client today (`:33`-`36`), so its
  mapping takes a client from outside; `server/both-port.ts` makes every new workspace and worktree at home, so
  `createWorkspace` and `createWorktree` take the host the mission runs on. The id maps stay; a lead goes to the daemon
  of its workspace, as today.
- B. A second port written on `PaseoApi`: fewer internals, but no schedules and a second adapter to keep.
- C. A client per daemon held by the command line (kubeconfig style): ruled out in embed.md (a credential per client).

Offline hosts: today a failing other daemon fails each read ("a list that misses a daemon's leads could start a second
lead", `server/both-port.ts`). With N hosts that turns one offline machine into a stop for every mission. Change: a read
gives the online hosts and names the offline ones; only a start of a lead on an offline host's mission is refused.
Claims too: `src/mission/claims.ts` (`liveLeads`, from the agent files of this machine) treats a claim with no live lead
here as free. A remote lead needs a liveness that knows its host: live, offline (its claims hold), or gone.

**Pick: A.** It reuses the mapping of `daemon-port.ts` and keeps one routing rule. A remote write that lost its link is looked at
before it is sent again (the lead rules already say "check the real state before any retry").

## Ledger and claims for a remote lead

Today the mission tools reach a lead as a stdio MCP server, `mission mcp`, run beside it (`cmds/mcp.ts`), or as Paseo
agent tools of the plugin (`server/plugin.ts`, `defineAgentTool`). Both read the ledger files of the machine they run on,
and B has none.

Prior art:
| Tool | Where state lives | How the remote side reaches it |
|---|---|---|
| VS Code Remote / Codespaces | the workspace on the remote; the UI local | one ssh (or tunnel) connection carries both ways, ports forwarded each way (https://code.visualstudio.com/docs/remote/ssh) |
| Buildkite agents, GitHub Actions runners | on the server | the agent dials the server; a job token scoped to one job (https://buildkite.com/docs/agent/v3/tokens, https://docs.github.com/en/actions/security-for-github-actions/security-guides/automatic-token-authentication) |
| Paseo's own agent tools | on the daemon | an HTTP MCP server with a token per agent (`S/bootstrap.js`, `mcpBaseUrl`; embed.md "Skill") |
| MCP Streamable HTTP | on the server | `Authorization` header per request (https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) |
| Syncthing, git sync | copies on each side | conflicts settled after the fact |

Options:
- **A. One copy at home, reached through MCP over HTTP.** Mission's daemon serves the mission tools as Streamable HTTP;
  a remote lead is made with `mcpServers: {mission: {type: "http", url, headers: {Authorization: "Bearer <token>"}}}`.
  Proven: the field travels through A to B's daemon. No sync, no conflicts; the remote lead sees the same text the
  command gives. Needs a way from B to the home port (below).
- B. Sync the files to B. The ledger is append-only, but claims, the road and `mission send` cross missions: two copies
  drift, and a claim made on B is not seen at home until the next sync. Rejected.
- C. B's daemon runs the Mission plugin with its own ledgers. Two sources of truth. Rejected.

The way from B to the home port: Paseo has none. Its network tunnels go from a client to the daemon's side
(`S/network-tunnel/index.js`, `P/messages.js` `network.tunnel.create_ticket`, `workspace.script.tunnel.open`).
- **A1. `ssh -R` from the home machine** (OpenSSH remote forward, `ssh(1)` `-R`; VS Code Remote does the same): home
  dials B, so B needs no key for home and home exposes nothing. Only for hosts reached by ssh. A port on B's loopback is
  open to every user of B: the per-lead token is what guards it. Superseded by the Paseo link (b-drop-ssh in
  mission/make-mission-works-cross-hosts): home keeps a broker on each host Paseo links, and server/lead-tunnel.ts is gone.
- A2. B dials home over a private network (Tailscale or WireGuard), as runners dial their server. Simple per call; home
  must listen on that network.
- A3. A byte pipe through a routed terminal (A opens `mission relay` in a terminal on B and frames MCP over it). Works
  over any link type, relay too; a PTY is a poor transport (line rules, escapes). Fallback only.
- A4. Ask Paseo upstream for a reverse service on a host link. Not there today.

**Pick: A with A1**, ssh hosts first. One copy, no conflicts, and B never holds a way into the home machine. A2 when a
host is not reachable by ssh.

## Checks of a remote stream

A check is a shell command the tool runs at open, verify and close. For a remote lead it must run where the work is: run
at home, it tests the wrong tree, and it would let B run commands on the home machine.

**Pick:** the home tool runs the check on B through a routed terminal in the lead's workspace (proven: `bash -c`,
output and an exit marker read back through A), with a nonce in the marker so output cannot fake it. An `evidence:`
path is hashed on B the same way. The ledger keeps the result as today.

## Repo on the remote machine

- Proven: given a checkout on B, B's daemon makes the lead's worktree (`agents.create` with `worktree`), in B's own
  `worktrees/` folder, on a new branch.
- The checkout: one clone per project on each host. Options: the human clones once (a line in the host's setup); or
  Mission runs `git clone <origin>` in a routed terminal on B. Both use B's own git login.
- Commits come back by `git push` to origin from B, as from a home worktree today; the ship then runs as for any branch.
  Mission copies no commits between machines.
- The config names each project's path on each host (machine facts stay in the config file, not the repo).

**Pick:** the human clones once per host (one command, the human's own git login there); Mission checks the path exists
through a terminal before it starts a lead there, and refuses with the clone command if not.

## Logins

- B's provider logins (Claude, Codex) are B's: the lead runs as B's daemon runs it. Mission needs none of them.
- What travels to B: the lead's system prompt (its rules), its first prompt, metadata, and the MCP entry with its token.
  B keeps `mcpServers` in its agent record on disk (`S/agent/agent-storage.js:31`), so the token is stored on B.
- Never copied to B: provider credentials, git or gh tokens, ssh keys, the home daemon's local credential, `hosts.json`
  (reads strip `connection`, `S/connected-hosts/index.js`), the config file, other missions' files.

**Pick:** the token is the only secret that goes to B, one per lead, made at start, ended at retire, and it opens only
that lead's mission.

## Trust

What a remote lead may do on the home machine, and how it is enforced:
- Identity comes from the token, never from the caller (no trust in `PASEO_AGENT_ID` sent by B). The home MCP server maps
  token to (mission, lead agent id, host `serverId`), as a GitHub job token names one repo and one job.
- May: read and write its own mission (road, ledger, legs, notes, claims and frees in its project), `send` to other
  leads as itself, read `who` and other roads.
- May not: write another mission, change config, start, retire or move missions, run anything on the home machine
  (checks run on B). Each refusal is an error the lead sees.
- Ends: retire, a lead replaced, or B's `serverId` changed (the host link pins it; a change stops the host, embed.md)
  revokes the token at once.
- Link: `ssh://` or relay only, which prove B is B (embed.md, Open).

**Pick:** as above; the token check is one function in front of the existing tool runner, with a test for each refusal.

## For the human to pick

1. Ledger: one copy at home through MCP over HTTP (pick), or sync.
2. Way back from B: `ssh -R` from home, ssh hosts only at first (pick); or a private network (Tailscale) now.
3. Checks on B through a routed terminal (pick).
4. Repo: the human clones once per host (pick), or Mission clones.

With these picks the build legs: N-port (A), the HTTP MCP server with lead tokens, the ssh reverse tunnel, remote checks,
a remote lead start, then the proof of Done when 3 on two daemons, and once on a real second machine.
