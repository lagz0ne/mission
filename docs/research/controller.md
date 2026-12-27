# Research: one Mission controller for every host

Mission page: `docs/missions/make-mission-works-cross-hosts.md`. Follows `docs/research/hosts.md` (mission/hosts, done
12-15), which built remote leads over ssh. Paseo 0.21.0; paths below: `C` = `@getpaseo/client/dist`, `S` =
`@getpaseo/server/dist/server/server`, `P` = `@getpaseo/protocol/dist`, `R` = `@getpaseo/relay/dist`.

## The picture
Mission's daemon (home) has other Paseo daemons as connected hosts. Some are linked by ssh and some by the Paseo relay.
Home reaches each host's whole API through `hosts.client(serverId)` (C/hosts/index.js:174-196). That covers agents,
terminals, files and tickets, and it works the same over both kinds of link. A lead on a host still needs three things
from home: its mission tools (ledger, road, claims, send), its checks, and its start and retire. Today two of them use
ssh: the way back is `ssh -R` (server/lead-tunnel.ts), and the shim and token go over ssh (server/lead-shim.ts
sshRun). Checks already run in a Paseo terminal through the link (server/remote-check.ts).
Superseded by the Paseo link (b-drop-ssh): both ssh paths are gone; every host uses the broker and a terminal there.

## 1. The way back from a lead to home

What the link offers (all in Paseo 0.21.0):
- **Terminals** (C/daemon-client-core.d.ts:1733-1764): create, follow, input, kill. Always a pty (S/../terminal/terminal.js:480)
  with echo and CRLF. Output goes through a headless xterm. A reader that falls behind more than 256 KiB gets a
  screen snapshot instead of the bytes (terminal-session-controller.js:706-719). Over the relay, the socket reports no
  buffered amount, so the snapshot takes over at 256 KiB every time. Input has no ack and throws while
  the link is down (daemon-client-core.js:1332). Good for short commands with line output (checks). Not good for a
  protocol: bytes can be lost.
- **Routed network tunnel** (`routedNetworkTunnel`, on since v0.18.3, S/websocket-server.js:2062). Home asks B for a
  ticket (`createNetworkTunnelTicket`, C/daemon-client-core.d.ts:1522; one use, 30 s, S/network-tunnel/internal/ticket-store.js:2,
  needs `workspace.write`, S/websocket-server.js:2516). Home then opens a route with `tunnel_hello` (let through by
  home, S/connected-hosts/index.js:468-476). B then dials TCP for home: frames Open host:port, Opened, Data,
  WindowUpdate, HalfClose, Close, Ping, Pong (P/network-tunnel/internal/codec.js). Loopback is allowed
  (destination-policy.js:118-151). The limits are 64 KiB per frame and 256 streams (P/network-tunnel/internal/codec.js:3,6),
  with flow control, and a 45 s idle timeout per session that only traffic from home resets
  (S/network-tunnel/internal/tunnel-session.js:5-7,103-108). The tunnel only runs home to B.
- **Plugin RPC** (`invokePluginRpc`, `observePluginRpc`, C/daemon-client-core.d.ts:1716-1720): binary values, and B can push
  to home on a subscription. It needs a Mission plugin installed in each host's daemon.
- **Files** (readFile/writeFile, C/daemon-client-core.d.ts:1467-1490): request and reply.
- **Reverse pairing.** B adds home as a host (`hosts.add` with home's pairing offer). B's daemon then gets home's full
  grants (there is no per-host permission in `HostAdd`, P/hosts.d.ts:3-8).

Options:
- **A. Reverse broker over the routed tunnel.** A small broker runs on B (the shim in a broker mode, started by home in
  a Paseo terminal) and listens on B's loopback. Home holds a pool of idle tunnel streams to it. Each lead connection on
  B is joined to one pooled stream, and home joins that stream to its own `mission lead-mcp` (HTTP, tokens
  unchanged). Prior art: frp, chisel `R:`, ngrok and inlets. The side that can dial does the dialling, the far side
  serves, and the stream is plain TCP with flow control. Costs: we write the tunnel client from Paseo's codec (not a
  public client API, but Paseo's own feature with a dated compat gate), a new ticket per reconnect, pings inside 45 s,
  and a link drop closes every route, so leads retry.
- **B. A Mission plugin on each host daemon**, over plugin RPC. It uses an API meant for plugins, but it installs code
  into every host daemon and needs a restart there for each change.
- **C. A pipe over a terminal.** No new client code, but it loses bytes under load (the snapshot), and input has no ack.
- **D. Reverse pairing.** It gives B the whole home. Ruled out on trust.
- **E. A private network (Tailscale and the like).** It works, but it puts another network on every machine, outside
  Paseo. The relay is already end to end encrypted (Noise_NK pinned to the daemon key, R/secure-channel.js:12,52,75).
- **F. Keep `ssh -R`** for ssh hosts only. Relay hosts stay out.

Probe (`scripts/tunnel-probe.ts`, read only for the hosts: one TCP open to a loopback port, then close): PASS on
both kinds of link, 12-16, from Mission's daemon. The relay host (Paseo 0.21.3) and the ssh host (0.21.0) both have
`routedNetworkTunnel` true. On each, a ticket worked, `tunnel_ready` came in about 1 s, an Open to port 1 came back
`ConnectRefused` from the host itself, an Open to the host's daemon port came back `Opened` (window 512 KiB), and one
HTTP request and its answer went through it. Ping round trip was a median of 5 of about 210 ms on both. That is one run
on a shared box, so it is rough. Command: `bun scripts/tunnel-probe.ts <host label> --ports 1,<port> --http`. Paseo
ships no tunnel client in its packages, so the probe builds one from their codec, by absolute path from Mission's
daemon's server folder.

What A must do (from the cross-review):
- **Proof of home.** The pooled streams reach the broker as TCP from B's loopback, so any local user on B could dial
  the same port and pose as home, and then read the leads' Bearer tokens. So home gives the broker a secret when it
  starts it (on the terminal's stdin, never in argv). Each pool stream answers a challenge before the broker uses it.
  The pool port and the lead port are separate.
- **The lead agent's own MCP client.** `start --host` gives the agent an HTTP MCP entry with a URL and a Bearer header
  (server/host-start.ts:31,43), not only the shim. So the broker keeps a fixed loopback TCP port per host, and it
  carries long-lived MCP streams (one pooled stream each while open). The proof checks that the agent's MCP tools
  come back after a link drop. If they do not, the agent uses the `mission` command (the shim) until it restarts.
- **Port squatting.** While the broker is down, another user on B can bind its port. The same was true under `ssh -R`
  (server/lead-tunnel.ts:4). Home hands out a URL only after the port answers the pool's challenge.
- **Home down.** When no pool stream is free within about 2 s, the broker answers 503. The shim already reads 500 and
  above as home not reached (exit 75, "not run" in a check). No call waits out the shim's long limit. Only the start of
  an MCP session (`initialize`, `tools/list` and the two beside them) waits longer, 40 s: a harness asks for it a few
  times and then never again (12-27).
- **Keepalive and reconnect.** Home pings each session about every 15 s. A dropped session needs a new routed client
  for a new ticket (30 s, one use). A write in flight when a session drops may or may not have run, and the shim says
  so, as it does today.
- **Test coverage beyond the probe** (b-tunnel-client): a session kept open past 45 s with pings, many streams at once,
  payloads that need window updates, a reconnect after a drop, a spent ticket refused, and the broker's challenge.

**Pick: A.** It is one way for every link, it keeps lead-mcp, the tokens and the trust checks as they are, and it is
the pattern mature tunnels use. B is the fallback if Paseo changes the tunnel. After the proof, the ssh -R path goes
(F is not kept), so there is one way to maintain.

## 2. One host list
Paseo's connected hosts on Mission's daemon (`listHosts`: label, serverId, online) are the source. Mission's config
today repeats them (`hosts.<name> = {ssh, serverId, port, projects}`), and only the ssh host has an entry.
What Mission still needs per host is the clone path of each project there, because a clone is the human's own
(research hosts.md, Repo). Prior art: CI runners register with the controller, and the controller holds the list.

Each host's `server_info.features.routedNetworkTunnel` is checked at start. A host without it (Paseo before 0.18.3) is
refused with that reason.

**Pick:** the host is named by its Paseo label (or serverId). The config keeps only `hosts.<label>.projects`, and
`ssh` and `port` go. `mission start --host <label>` checks that the clone path exists on B through the link before
it starts.

## 3. The controller process
Today `mission lead-mcp` (the tools for far leads, and the tunnels) runs as a background job of whichever lead starts
it. It was not running 12-16 03:12.
Prior art: the Buildkite agent and the Nomad server run as services. The Paseo daemon itself is one.

**Pick:** `mission daemon start` also starts the controller (lead-mcp, the host links and the pools) in the same
systemd scope and slice as Mission's daemon. `stop` ends both, and `status` shows both. The controller reads the
tokens file at start and opens a pool to each host with a live lead. A lead whose pool is down gets "home not
reached" (exit 75, as today), and the next call after the pool is back works. Running both across a reboot as a user
service goes with mission/migrate-to-smith's stand-up (a machine change: the human's yes).

## 4. The shim and the token without ssh
`installShim` and `removeLeadFiles` take an `SshRun(dest, command, input)` (server/lead-shim.ts:20-66). The same
shape runs over a Paseo terminal: the command as the terminal's args (no secret in it), and the input (the shim, the
token) sent with `sendTerminalInput` after `stty -echo`, under `umask 077`. Two pty traps (cross-review): input sent
before `stty -echo` takes effect is echoed into the terminal's scrollback, which the app can show, so the sender waits
for a marker the script prints after `stty -echo`. A canonical-mode line over 4095 bytes is cut silently, so input
goes as 76-character base64 lines with an end marker, and the script checks a sha256 of the whole before it prints
`mission-shim-ok`. The terminal is killed at the end. A cleaner split is to send the shim's code (about 10 KB, not
secret) with `writeFile` into a 0700 folder the terminal made, so only the token goes through the pty.

**Pick:** a `TermRun` with the SshRun shape, through the host link, for start and retire. The install script and the
checks stay as they are.

## 5. Survey: each command and screen against a far lead
| Part | Today | Over the relay |
|---|---|---|
| start --host | ssh shim and token, tunnel port from `.lead-mcp.json`; `hostsOf` drops a host with no `ssh` (server/lead-tunnel.ts:29) | needs 1, 2, 3, 4 |
| the lead agent's MCP entry | HTTP URL with a Bearer header (server/host-start.ts:43) | needs 1 (fixed port, recovery after a drop) |
| mission tools, the `mission` command there | HTTP through `ssh -R` | needs 1 |
| checks, evidence | Paseo terminal through the link | works; a check that calls `mission` needs 1 (the shim is on its PATH) |
| status, send, who | hosts with a lead are merged into reads (cmds/mission.ts hostMembers, manyPort) | works; a host shows as a serverId prefix until 2 (server/host-start.ts:154) |
| liveness, park, unpark | token store and host links (server/lead-tokens.ts, host-start.ts) | works through the link; `revokeLeads` loops over `hostsOf` (host-start.ts:114), so it needs 2 |
| a host without the tunnel | none | refused at start, with that reason (2) |
| retire | archive through the link, token files removed by ssh | needs 2, 4 |
| board, reporter, news | read the ledgers at home | works |
| the app: host page, chats | read only; host chats are mission/app's | mission/app's |
| home's place | ledgerDir and hosts from the config file | works wherever the home is |

## 6. MCP across hosts (added by the human, 12-16)
An MCP server that runs on host X serves a lead on host Y. Paseo links reach one hop only, so every call goes
through home: Y's broker, the pool, home, then a routed tunnel to X's loopback. Prior art: MCP gateways (Docker MCP
Gateway; supergateway and mcp-proxy for stdio to HTTP). They put one front door before many servers, with auth at
the door. Mission's door is the controller, and its grants are per mission.

**Pick:**
- **The list** is in Mission's config: `mcp.<name> = {host: <label or "home">, url: "http://127.0.0.1:<port>/mcp"}` for
  an HTTP server, or `{host, command, args, envFile?}` for a stdio one, plus `missions: ["<project>/*", ...]`. The
  config holds no secret. A server's logins stay on its host (its own env, or an env file there).
- **Grants** are checked at home on every call. The lead's token gives its mission, the mission must match the
  server's `missions`, and anything else is refused with that reason.
- **Delivery.** At start, each granted server goes into the lead's `mcpServers` as an HTTP entry to the lead's local
  broker (`/s/<name>`, the lead's Bearer). A lead at home gets the controller's URL. Providers without HTTP MCP are
  told so at start.
- **Stdio servers** run on their own host under a small stdio-to-HTTP bridge in the shim (no npm download on the
  host), started by the controller in a Paseo terminal, on a loopback port that home reaches by the routed tunnel.
- **Cost:** two hops for a call from Y to X (about 2 x 210 ms in the probe, rough).

## For the human to pick
1. The way back: the reverse broker over Paseo's routed tunnel (pick), a Mission plugin on each host, or a private
   network.
2. Paseo's host list as the one list, with only the clone paths in Mission's config (pick).
3. The controller started and stopped by `mission daemon` (pick).
4. Start and retire over a Paseo terminal instead of ssh, and drop the ssh path after the proof (pick).

The human, 12-16: yes to all four, and MCP across hosts in this mission too (part 6). The build legs are:
b-tunnel-client, b-broker (named services, mission first), b-controller, b-hosts, b-term, b-mcp-reg (the list and
grants), b-mcp-route, b-mcp-stdio, b-drop-ssh. Then the proof on a relay host and on the ssh host, with a cross-host
MCP call and a refused grant.
