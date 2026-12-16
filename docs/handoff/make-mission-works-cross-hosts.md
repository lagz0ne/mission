# Handoff: mission/make-mission-works-cross-hosts

Written 2026-12-16 by the generation 1 lead; parked 06:45 for the move of Mission's home to smith. Generation 2 ran
on vibea from smith's home 07:02-09:00 and parked at the human's word (via mission/migrate-to-smith 08:5x): mission
leads run on smith now; create and work stay on vibea. The next lead starts on smith. Schedules and heartbeats held: none. Repo: this repo. Mission page: `docs/missions/make-mission-works-cross-hosts.md`.
Leads so far: generation 1, generation 2 (parked 09:00). Do not resume them.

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

- Proof, relay part (12-16 06:43, at 9b2c5d8, the human's yes 06:25): smith's home (controller: hosts vibea) started
  mission/far-lead-proof on vibea by label, its tools reached smith's ledger through the broker, its shell mission
  command worked, retire archived it, and the retired token got 401. Evidence: ~/.cache/mission/evidence/far-lead-proof.
  Driver: scripts/far-lead-proof.ts (mission commands in a home on another host through a Paseo terminal).
- 9b2c5d8: the controller opens Mission's daemon as the mission command resolves it ("daemon": "own"); loadConfig
  alone reads paseoHome, so on smith it asked the live daemon for hosts.

- b-mcp-reg (7fde51d, 6c37b4d): server/mcp-list.ts, the list mcp.<name> = {host, url | command, args?, envFile?,
  missions} in Mission's config, read at each call; an entry that does not read is left out with its reason (no
  logins: env, headers, URL query, login words in args; no . or .. in the url; "mission" is kept). lead-mcp's door
  /s/<name>: the token's mission must be granted (403/404, no other missions named); the route gets no
  authorization or cookie and a still() that asks token and grant again. Reviews: a Claude agent and codex, fixed.
- b-host-handoff (8cd9ea2, b355ee0), for mission/migrate-to-smith: start --host with no clone at home (or one with
  no origin/main) reads docs/handoff/<slug>.md on the host (probe HANDOFF_PROBE in server/host-start.ts, over ssh
  or a Paseo terminal). A host clone with no origin/main (work on vibea: master, no remote) works in its main
  folder there, its own workspace tagged for the mission, as such a project does at home.
- b-mcp-route (7081c93): server/mcp-route.ts mcpRoute + controllerDial: home's server dialed here, another host's
  through a Paseo tunnel (one per host); streamed both ways, hop headers off, a stream ends when still() fails.
  start --host puts each granted server in the far lead's mcpServers at /s/<name> with its token. Unit
  test/mcp-route.test.ts; smoke scripts/mcp-route-smoke.ts PASS over a real tunnel (two scratch daemons).

## In flight
- No stream open. Last done 12-16 12:43:
- b-mcp-stdio DONE (db5de86..6a0cb1d, two codex rounds): config `mcp.<name>` with `command`, `args`, `envFile`, `port`
  runs a stdio MCP server behind a bridge on its own host (home: a child; another host: a Paseo terminal named
  `mission mcp <name> <owner>`, kept alive by a lease). The controller starts, restarts and stops the bridges from config.
- proof, cross-host MCP part DONE 12-16 12:43: a throwaway lead on vibea (mission/far-lead-proof, retired) called stdio
  servers on smith and on vibea through smith's controller; a server not granted got 403 and was not in its list; a
  killed bridge came back; removing the entries stopped the bridges. Evidence on the proof leg's notes.
- Left on the proof leg: the ssh host. Then b-drop-ssh. Also open: b-mcp-home, b-far-term, b-term-retire (retire leaves
  the dead token file on a host with no ssh; one is on vibea from efddfd3, harmless, 401).
- On smith, clean main fails test/lead-shim.test.ts (8: bun is a link to bun.exe) and worktree MT2 (5 s timeout).
- Smith's config now has hosts.vibea.projects.mission (the clone on vibea), added for start --host vibea.

## Next steps
0. DONE 12-16: send/status duplicates fixed by 12bc09a (migrate-to-smith; many-port agents keep the first id).
0-old. mission send to mission/migrate-to-smith failed 09:00 ("more than one lead", the same id twice): dedupe leads by
   agent id where send lists them (likely the lead seen at home and through a host link). Tell it b355ee0 if the
   human has not.
0b. mission retire of a lead on vibea from smith's home: exit 1, no output, no retired line, the agent stays
   (migrate-to-smith 09:0x; bin b93d430 and 598d96a). Workaround: paseo archive <id> on vibea. Likely the same
   cause as 0 (the home finds the far lead twice, or not at all): leg b-far-leads.
1. b-mcp-route: codex review of 7081c93 (give the diff inline; long codex reads lost their link twice), then the
   delivery to leads at home. Then b-mcp-stdio, b-far-term (a far lead's mission term/terms: shim READS/WRITES and
   host MCP tools; do not run mission terms --sweep on smith until mission/terminal ships it sweep-safe).
2. b-term-retire: retire removes the token file over a Paseo terminal on a host with no ssh (today the next use's
   401 removes it).
2. b-mcp-reg, then b-mcp-route, b-mcp-stdio (research part 6).
3. proof, the rest: the ssh host, a cross-host MCP call and a refused grant (after b-mcp). b-drop-ssh after.
3. Then b-mcp-reg, b-mcp-route, b-mcp-stdio, b-drop-ssh (research doc). Tokens stay until retire when a
   broker goes down for a while (a revoke would kill the lead); the host leaves the state file while it is down.
3. proof: a relay host and the ssh host; one run from a home on smith if it is the home by then.

## Waiting on the human
- ask-ssh-host (12-16 12:45): the ssh host (vibea2) is linked by ssh only to vibea's old home; smith cannot reach it.
  Pick A: proof done for relay hosts, ssh-host proof moves to a later mission. B: the human gives smith a way to
  vibea2, then the same proof runs there.
- none open. Decisions: the human 12-16 10:2x said ok to ask-retire-skip A: retire skips a lead with no agent record here
  and prints one stderr line naming it (a change of the bash CLI's output: this is the yes the repo rules ask for).
  The human 12-16 10:37: a reversible step goes ahead unasked; an irreversible one is prepared and put on the road
  as an ask (what changes, the way back, the exact command, the risk).
- none. The human 12-16 06:25: yes to the proof run (smith's home, a throwaway lead on vibea); done 06:43.

## Others
- mission/migrate-to-smith: its move leg waits on our relay proof. It wants the home's place from config, and checks
  and evidence over the link. Send it the proof's sha when it passes.

## How
- Route smoke: `bun scripts/mcp-route-smoke.ts` (paseo on PATH, ~15 s, scratch homes under ~/.cache/mission).
- Checks for a ship: `offload --host vibea2 --pull tinker.graph -- bash -c 'bun test <files> && bunx tinker check --write'`,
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
- The host labelled vibea on smith's Mission's daemon is vibea's live Paseo daemon: a far lead's worktree is under its
  worktrees folder; `paseo agent logs <id> --home <that daemon's home>` reads the lead.
- The far mission command has no `ledger --verify`; a far lead's send to a mission whose lead is on another home is
  refused (no lead there).
- In Bun, `unshift` on a flowing stream emits again at once: take the data listener off and pause first.
- Never destroy the other side of a joined pair on a clean close: a reply still queued for the tunnel is cut.
- Each connection to a daemon needs its own client id (8cf3966): a shared id resumes one Paseo session, and the
  newer connection closes the older one's routes (seen as `host_offline` on a route open).
- `mission lead-mcp` is a background job of whoever starts it; it was not running 12-16 03:12.
- Only the ssh host has a `hosts.<name>` entry in Mission's config; the relay hosts have none.
- Repo is public: no host names other than mission slugs, no home paths, no user names.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/make-mission-works-cross-hosts --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/make-mission-works-cross-hosts`; the notes of the now leg carry the facts.
