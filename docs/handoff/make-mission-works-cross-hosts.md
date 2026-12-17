# Handoff: mission/make-mission-works-cross-hosts

Written 2026-12-16 by the generation 1 lead; parked 06:45 for the move of Mission's home to a new home host. Generation 2
ran on the relay host from the new home 07:02-09:00 and parked at the human's word (via mission/migrate-to-smith 08:5x):
mission leads run on the new home host now; create and work stay on the relay host. Generation 3 runs on the new home host. Schedules and heartbeats held: none. Repo: this repo. Mission page: `docs/missions/make-mission-works-cross-hosts.md`.
Leads so far: generation 1, generation 2 (parked 09:00), generation 3. Do not resume 1 or 2.

## Goal
One Mission controller (Mission's daemon and one always-on Mission service at home) runs leads on every connected
Paseo host over Paseo's host link, relay included, not only ssh. The ledgers, claims and handoffs stay in one place.

## Done
- Mission page agreed by the human 12-16 (leg ask-page).
- Research: `docs/research/controller.md`, cross-reviewed, fixes in. Probe `scripts/tunnel-probe.ts` PASS 12-16 on
  the relay host and the ssh host (Paseo routed network tunnel to the host's loopback).
- The human 12-16: yes to the four picks, and MCP across hosts in this mission (e93ac24).
- b-tunnel-client (178b8f5): server/tunnel-client.ts `tunnel()` (flow control as Paseo's host side) and
  `openTunnel(origin, serverId)`. Unit tests test/tunnel-client.test.ts; smoke scripts/tunnel-smoke.ts PASS on both hosts.
- b-broker (c3708b7): server/broker.ts BROKER (CommonJS for the host: lead port + pool port, HMAC challenge with a
  secret on stdin, LEAD marker, 503 in 2 s, raw stdin on a pty), server/pool.ts (brokerPool, splice, toLocal,
  duplexOf, dialTunnel). Tests test/broker.test.ts; e2e scripts/broker-smoke.ts PASS (two scratch Paseo daemons).
- 8cf3966: server/daemon-port.ts gives each connection its own client id (a shared one let one mission command take
  over another's Paseo session and close its host routes).
- b-controller c1 (971a1e3): server/host-broker.ts `startBroker` (the broker in a Paseo terminal on the host, secret
  at its prompt, old brokers killed) and `keepHost` (origin, route, broker, tunnel, pool; one 90 s setup deadline;
  backoff). lead-mcp starts a keeper per broker host (`brokerHostsOf`: no ssh, serverId, port, a project clone). The
  broker leaves after 2 min with no stream from home. Smoke scripts/controller-smoke.ts PASS.
- b-controller c2: `mission daemon start|stop|status` runs the controller (server/controller.ts): a transient user
  service in the daemon's slice (systemctl stops it), or a process of its own with no unit. Unit tests
  test/controller.test.ts; smoke scripts/controller-daemon-smoke.ts PASS (scratch ledger dir, no hosts).
- b-hosts (dc96129): server/host-list.ts joins Paseo's listHosts with hosts.<label> (projects; port optional,
  LEAD_PORT 47100). The controller looks every minute under a 30 s deadline, keeps a broker per linked host with a
  clone and no ssh, and writes the rows as "paseo" in .lead-mcp.json; hostLead and hostMembers find hosts there.
- b-term (4b938e5): server/term-run.ts runs a script in a Paseo pty on the host (echo off or no run, go/ready
  handshake, base64 lines checked by sha256). hostLead installs the shim and token with it on a host with no ssh;
  revoke removes the file there (15 s at most). Unit tests test/term-run.test.ts; smoke scripts/term-run-smoke.ts PASS.

- Proof, relay part (12-16 06:43, at 9b2c5d8, the human's yes 06:25): the new home (controller: the relay host) started
  mission/far-lead-proof on the relay host by label, its tools reached the home's ledger through the broker, its shell mission
  command worked, retire archived it, and the retired token got 401. Evidence: ~/.cache/mission/evidence/far-lead-proof.
  Driver: scripts/far-lead-proof.ts (mission commands in a home on another host through a Paseo terminal).
- 9b2c5d8: the controller opens Mission's daemon as the mission command resolves it ("daemon": "own"); loadConfig
  alone reads paseoHome, so on the new home it asked the live daemon for hosts.

- b-mcp-reg (7fde51d, 6c37b4d): server/mcp-list.ts, the list mcp.<name> = {host, url | command, args?, envFile?,
  missions} in Mission's config, read at each call; an entry that does not read is left out with its reason (no
  logins: env, headers, URL query, login words in args; no . or .. in the url; "mission" is kept). lead-mcp's door
  /s/<name>: the token's mission must be granted (403/404, no other missions named); the route gets no
  authorization or cookie and a still() that asks token and grant again. Reviews: a Claude agent and codex, fixed.
- b-host-handoff (8cd9ea2, b355ee0), for mission/migrate-to-smith: start --host with no clone at home (or one with
  no origin/main) reads docs/handoff/<slug>.md on the host (probe HANDOFF_PROBE in server/host-start.ts, in a
  Paseo terminal; over ssh too until b-drop-ssh). A host clone with no origin/main (work on the relay host: master, no remote) works in its main
  folder there, its own workspace tagged for the mission, as such a project does at home.
- b-mcp-route (7081c93): server/mcp-route.ts mcpRoute + controllerDial: home's server dialed here, another host's
  through a Paseo tunnel (one per host); streamed both ways, hop headers off, a stream ends when still() fails.
  start --host puts each granted server in the far lead's mcpServers at /s/<name> with its token. Unit
  test/mcp-route.test.ts; smoke scripts/mcp-route-smoke.ts PASS over a real tunnel (two scratch daemons).

- b-far-leads: send/status dedupe 12bc09a (by mission/migrate-to-smith); retire of a lead with no agent record here
  skips it with one stderr line (the human's ok to ask-retire-skip A).
- b-mcp-stdio (db5de86..6a0cb1d, two codex rounds): config `mcp.<name>` with `command`, `args`, `envFile`, `port` runs a
  stdio MCP server behind a bridge on its own host (home: a child; another host: a Paseo terminal named
  `mission mcp <name> <owner>`, kept alive by a lease). The controller starts, restarts and stops the bridges from config.
- Proof, cross-host MCP part (12-16 12:43): a throwaway lead on the relay host (mission/far-lead-proof, retired) called
  stdio servers on the home and on the relay host through the home's controller. A server not granted got 403 and was
  not in its list. A killed bridge came back. Removing the entries stopped the bridges. Evidence: the proof leg's notes.

## In flight
- No stream open. b-drop-ssh DONE (on main, ..e980b13): the ssh -R path is gone. Far hosts are reached only by Paseo
  terminals and the host link. Home keeps a broker on a host only when the config names a clone there
  (hosts.<name>.projects); mission sender says so when there is none (6320c36, from the codex review).
- Known limit (codex 12-17): mission sender needs a workspace that a lead made on the host (server/host-sender.ts
  senderTerm). A host with no lead yet cannot get its first sender. Told mission/bugee.
- test/broker.test.ts "broker and pool" (20 leads, pool refill) can fail in the full suite under load; it passes alone.
- Proof DONE (the human saw the far lead's page 12-17 00:00). mission/app shipped the far lead's chat in place (ea9ad66).
  The far lead of mission/far-lead-proof was retired 12-17 03:21.
- Auto compact (the human asked 12-17): the box timer idle-compact sends /compact to an idle Claude agent 45-56 min
  after its last call, at 100K tokens or more. It worked on this lead twice; under 100K it skips. Not this repo's code.
- mission/bugee runs a cross-host review (the human 12-17 03:06). I freed the b-drop-ssh files for its fixes.
- A far lead's tool `who` with a relative path fails; a full path of the home checkout works.
- The new home's config has `hosts.<host>.projects.mission` for both far hosts (the clones there), for `start --host`.

## Next steps
1. b-mcp-home: leads at home get the granted MCP servers too. Not in Done when.
2. The end leg: check each Done when line on the mission page against the proof notes.

## Waiting on the human
- ask-done (12-17 04:05): Done when 2 and 4 rest on notes. Pick: accept, write State: done on the page, the human
  runs mission retire. Else: run the proof again with a new far lead.

## Decisions
- The human 12-16 14:2x on ask-ssh-host: "Whatever things back to be working as designed". Done: the same proof ran on
  the former ssh host over the relay.
- The human 12-16 10:2x: ok to ask-retire-skip A. Retire skips a lead with no agent record here and prints one stderr
  line naming it (a change of the bash CLI's output: this is the yes the repo rules ask for).
- The human 12-16 10:37: a reversible step goes ahead unasked; an irreversible one is prepared and put on the road
  as an ask (what changes, the way back, the exact command, the risk).
- The human 12-16 06:25: yes to the proof run (the new home, a throwaway lead on the relay host); done 06:43.

## Others
- mission/migrate-to-smith: its move leg waits on our relay proof. It wants the home's place from config, and checks
  and evidence over the link. Send it the proof's sha when it passes.

## How
- Route smoke: `bun scripts/mcp-route-smoke.ts` (paseo on PATH, ~15 s, scratch homes under ~/.cache/mission).
- Checks for a ship: `offload --host <build host> --pull tinker.graph -- bash -c 'bun test <files> && bunx tinker check --write'`,
  commit tinker.graph, rebase, push. The ledger's close checks run in the worktree: `bun install --frozen-lockfile` there first.
- Proof driver: `bun scripts/far-lead-proof.ts <home host label or serverId> --look`, then
  `... --cwd <clone there> --config <its MISSION_CONFIG> --cli <its mission> --step <name> -- <mission words>`
  (logs in /tmp/opencode/far-lead-proof-<step>.log). Evidence of the 06:43 run: ~/.cache/mission/evidence/far-lead-proof.
- Probe: `bun scripts/tunnel-probe.ts <host label> --ports 1,<port> --http` (no bun install; imports Paseo by path
  from Mission's daemon's server folder).
- Smoke: `bun scripts/tunnel-smoke.ts <host label> --hold 60` (needs `bun install` in the worktree; read only for the host).
- Unit: `bun test test/tunnel-client.test.ts test/broker.test.ts`.
- Controller: `bun scripts/controller-smoke.ts` (keepHost on two scratch daemons, broker killed and back on the same
  port) and `bun scripts/controller-daemon-smoke.ts` (start/status/stop of lead-mcp on a scratch ledger dir).
- E2E: `bun scripts/broker-smoke.ts` (about 30 s; paseo on PATH; scratch homes under ~/.cache/mission/broker-smoke).

## Traps
- Bun 1.4.4 http.request ignores createConnection and dials the options' host itself: proxy through a unix socket
  (server/mcp-route.ts socketTo), never a custom duplex.
- The controller opens Mission's daemon from the mission command's resolved paseoHome (9b2c5d8): server/core/config.ts
  loadConfig reads only paseoHome and ignores "daemon": "own".
- In a REPL or Bun `$`, a bare `~/...` word is expanded here: pass far paths as a quoted value.
- The relay host's label on the new home's Mission daemon is that host's live Paseo daemon: a far lead's worktree is under its
  worktrees folder; `paseo agent logs <id> --home <that daemon's home>` reads the lead.
- The far mission command has no `ledger --verify`; a far lead's send to a mission whose lead is on another home is
  refused (no lead there).
- In Bun, `unshift` on a flowing stream emits again at once: take the data listener off and pause first.
- Never destroy the other side of a joined pair on a clean close: a reply still queued for the tunnel is cut.
- Each connection to a daemon needs its own client id (8cf3966): a shared id resumes one Paseo session, and the
  newer connection closes the older one's routes (seen as `host_offline` on a route open).
- `mission lead-mcp` is a background job of whoever starts it; it was not running 12-16 03:12.
- No `hosts.<name>` entry in Mission's config has `ssh` now; b-drop-ssh reads past one left there.
- Repo is public: no host names other than mission slugs, no home paths, no user names.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/make-mission-works-cross-hosts --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/make-mission-works-cross-hosts`; the notes of the now leg carry the facts.
