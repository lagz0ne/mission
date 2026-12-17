# Mission: make-mission-works-cross-hosts

Goal: one Mission controller runs the work on every Paseo host it is connected to. Mission's own daemon and one
always-on Mission service at home start, reach, check and retire leads on any connected host, over Paseo's own host
link (ssh or relay alike), with the ledgers, claims and handoffs in one place. No per-host ssh setup, and no
background job of some lead that the remote work depends on.

Asked by the human, 2026-12-16: "now we are able to control paseo and connect to multiple daemon, we'll need to make
the work happened via single mission controller."
Agreed by the human, 2026-12-16: "Yes to the mission page as written."
The human, 2026-12-16 (ask-picks): "Yes to the picks, and put MCP across hosts in this mission too."
State: done 2026-12-17.

## What is there today (checked 2026-12-16)
- Mission's daemon is connected to four Paseo hosts, all online (`hosts.json` in its home): one by ssh, three by the
  Paseo relay (one of them is smith, where mission/migrate-to-smith moves the home).
- mission/hosts (done 12-15) built remote leads: `mission start <p/s> --host <name>`, the mission tools over HTTP
  (`mission lead-mcp`, server/lead-mcp.ts) with a token per lead, checks run on the lead's host in a Paseo terminal
  through Mission's daemon (server/remote-check.ts), retire, who and liveness for far leads.
- That build reaches ssh hosts only. The way back from the lead to home is an `ssh -R` tunnel
  (server/lead-tunnel.ts), and the `mission` shim and the lead's token reach the host over ssh (server/lead-shim.ts
  sshRun). A host needs its own entry in Mission's config file (`hosts.<name> = {ssh, serverId, port, projects}`),
  next to Paseo's own host list. Today only the ssh host has one, so the three relay hosts cannot take a lead.
- `mission lead-mcp`, which opens the tunnels and serves the tools, is a background job of the lead that starts it.
  It is not running now, so no remote lead could reach its ledger at this moment.
- Checks, by contrast, already go through Paseo's host link (a routed terminal), so that part does not need ssh.
- The app lists a host's workspaces and agents (read only). Starting a mission on a host from the app does not exist.
- mission/migrate-to-smith moves the whole home to smith, and this machine stays a host. After the move, the home
  has no ssh entry to this machine (its handoff: "No command here reaches smith"), so the controller must work over the
  relay too. mission/migrate-to-smith (12-16): its move leg waits on this mission's relay proof: a lead on this
  machine, started from a home on smith over the relay, with its ledger, claims and `mission send` working. Projects
  whose repos stay here need it; it asks for the home's place from config, and checks and evidence through the link.

## Prior art (to weigh in the research)
- VS Code Remote and JetBrains Gateway: one client, a small server on each machine, all traffic over one channel the
  client opened (ssh stdio, or a relay tunnel for Codespaces and Remote Tunnels). State stays with the client.
- CI controllers (Buildkite, GitHub Actions runners, Jenkins agents): the agent dials out to the controller, and the
  controller holds all state. No inbound port on the agent.
- Nomad and Kubernetes: one control plane, workers register, and the control plane schedules and watches them.

## Done when
1. Research, in `docs/research/controller.md`, each with sources and a pick:
   - The way back from a lead on any host to the controller without ssh. Options: a pipe over Paseo's host link (a
     routed terminal or another Paseo channel carries the mission tools' calls), a private network, or ssh -R kept for
     ssh hosts only. A probe on a relay host settles it.
   - One host list: Paseo's connected hosts on Mission's daemon is the source (name, serverId, online). What Mission
     still needs per host (the clone path of each project), and where that lives.
   - The controller process: what runs the lead tools and the links (part of `mission daemon`, or its own user
     service), how it restarts, how a lead reconnects after a restart or a reboot.
   - Putting the shim and the token on a host without ssh.
   - A survey of each command and app screen against a far lead (start, send, status, board, reporter, news, retire,
     the app's chats), with what is missing.
2. The human picks from 1. Then a plan of build legs on this road. (Done 12-16: all four picks, and MCP across hosts.)
3. The build, each leg with tests and a cross-review.
3b. MCP across hosts (the human, 12-16): an MCP server that runs on one host serves a lead on another host, routed
   through the controller. Mission keeps the list of MCP servers (host, how to reach it, which missions may use it),
   checks each call against the lead's mission, and wraps a stdio server as HTTP on its own host. The server's own
   logins stay on its host.
4. A proof that runs, on a relay host and on the ssh host: a lead started from home on each one opens and closes a
   stream whose check runs there, claims a file, gets a `mission send` and answers. `mission status` and the app
   show it, and it keeps working after the controller restarts. One run is from a home on smith to a lead on this
   machine, if smith is the home by then (mission/migrate-to-smith waits on that run). In the proof, a lead on one
   host calls a tool of an MCP server that runs on another host, and a mission without the grant is refused.

## Out
- Moving the home (mission/migrate-to-smith does that). The controller works wherever the home is.
- Hosts more than one hop away. A change of the command line's output or the ledger format.
- Moving a running lead from one host to another.

## Rules
- Research from sources: Paseo's docs and code, packages on npm, mature tools. Every claim has its link or path.
- Agree on the approach with mission/migrate-to-smith (the home moves) and mission/app (app files) before changing
  shared ground.
- One small commit per change, and a cross-review (codex, or a fresh Fable agent) before a leg is done.

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. The repo is public.
- Change `~/.local/bin`, `~/.claude/settings.json`, the live Paseo daemon or another machine without the human's yes.
  A proof run on a host (a clone there, a lead there) asks first.
