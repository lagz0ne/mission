# Mission: migrate-to-smith

Goal: Mission's whole home moves from the machine it runs on today to the human's machine smith: the ledgers, the
handoff files, Mission's own Paseo daemon, the `mission` command line and hooks, the app server and the leads. The app
is served at its new public address (a subdomain of the human's domain, in the config file), behind a sign-in.
The old machine stays a Paseo host that leads can still run on (`mission start --host`, from mission/hosts).

Asked by the human, 2026-12-16: "migrating the whole mission to smith. Host it to <the new address>."
Agreed by the human, 2026-12-16 02:52 UTC: "that's right", to the page and the four picks (whole home moves; GitHub
sign-in at the new address; a helper agent on smith runs the probe; the move in a window the human names).
State: done (2026-12-16). Every Done when holds; the handoff file has the deploy steps and the traps.

## What was there before the move (checked 2026-12-16; now history, see State)
- smith is a Paseo host, joined to Mission's daemon by the Paseo relay, online, Paseo 0.21.1 (this machine 0.21.0).
  Mission's daemon lists its workspaces and agents (`list_workspaces` with its serverId). Its repos are its user's own
  clones (tinkered and others); no Mission clone there. No ssh entry to it here, and Paseo's terminal tools reach this
  machine only, so nothing here can run a command on smith yet.
- The new address resolves through Cloudflare (a wildcard: every subdomain answers). Each name answers Traefik's
  "404 page not found", so a Traefik serves the domain; where it runs (smith or elsewhere) is unknown: the probe checks.
- Here: ledgers in `ledgerDir` (config file `~/.config/mission/config.json`, plus push and bench files there);
  Mission's daemon under `$XDG_DATA_HOME/mission-daemon`; the app is a user service the hub owns (built
  `app/dist/server`, GitHub sign-in by oauth2-proxy as Traefik forwardAuth, two allowed accounts, telemetry to the
  hub's Victoria). The live `mission` bin and hooks are in `~/.local/bin` and `~/.claude/settings.json`.
- Machine-bound parts of the repo today: `offload` (the hub's tool) for full checks, `hubq` for machine work, the
  hub's telemetry URLs in the unit. None exist on smith.
- mission/embed is still moving missions onto Mission's own daemon here (leg b-past, asks ask-pair, ask-install).

## Prior art
- Moving a CI controller (Jenkins: copy JENKINS_HOME during a quiet window, start the new one, point DNS; GitLab
  backup/restore to a new host): state is files, so the move is a freeze, a copy, a check, a switch.
- DNS cut-over: the new name is new, so the old address can redirect to it for a while and then stop.
- Remote dev (VS Code Remote, Codespaces): the old machine stays a worker the home reaches, as mission/hosts built.

## Done when
1. Probe (read only) of smith: OS, CPU, memory, disk, Bun and Node, git and gh logins, Claude Code, what serves the
   domain (Traefik/cloudflared), free ports. Facts on the probe leg.
2. Portable repo: every machine fact the CLI, the app and the checks need comes from the config file or env (telemetry
   off when unset, full checks run locally when offload is absent). Tests pass here.
3. Stood up on smith: a clone, the CLI and app built at origin/main, Mission's daemon running as a user service,
   the app as a user service on a host-only port, its route on the new address behind GitHub sign-in (oauth2-proxy,
   the same two accounts, the app's error page). Proof: signed out, `/` answers 302 to GitHub; `/api/health` 200 with
   a commit that contains origin/main; the human signs in from the phone and sees the board.
4. The move: in one window the human names, running leads write their handoff and stop; ledgers, handoff state and
   config are copied to smith (sha256 of each ledger equal on both sides); each live mission starts again there
   (generation +1); a lead on smith opens and closes a stream, claims a file, and gets a `mission send`.
5. The switch: the old address redirects to the new one; the hub stops the old app and auth units (hubq). The old
   machine stays a host for `--host` leads.
6. Checks pass, a cross-review of each diff, the handoff file current.

## Out
- A change of the command line output or the ledger format.
- Moving the hub, offload or other projects off the old machine.
- Hosts more than one hop away.

## Rules
- Start the move (4) after mission/embed's b-past and the human's ask-install, so two moves do not mix.
- Files another live mission claims (`mission who`): agree with its lead first (`mission send`).
- Changes on smith only inside this mission: a clone, user services, its route on the new address. Each batch of them
  is listed first and gets the human's yes.
- One small commit per change; a cross-review before a leg is done.

## Must not
- Write a secret, a token, a home path, a user name or an email in the repo. The repo is public.
- Change `~/.local/bin`, `~/.claude/settings.json`, the live Paseo daemon or another machine without the human's yes.
- Copy provider logins or tokens between machines: each machine signs in on its own.
