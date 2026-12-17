# Handoff: mission/hosts

Generation 1 was started on the live daemon by mistake and stopped at once by mission/embed (12-15); it did no work.
This generation runs on Mission's own daemon: it is also the trial of that daemon (mission/embed, leg ask-pair).

Mission page: `docs/missions/hosts.md`

## Start here
1. Read the mission page: docs/missions/hosts.md (agreed by the human 12-15).
2. Run `mission road mission/hosts` and `mission ledger mission/hosts --verify`.
3. The build and the proof are on main (below). What is left is on the road: b-retire, then end (Done when).

## Done
- Research (docs/research/hosts.md) and the probe of routed calls (scripts/hosts-probe.ts, PASS 12-15).
- The human said yes to the four picks (12-15). Build legs on the road under build.
- b-nport: server/many-port.ts (manyPort; bothPort is its case of two), server/daemon-port.ts portOn + hostPort.
- b-mcp: server/lead-mcp.ts, the mission tools over HTTP for remote leads; tokens by hash; checks refused until b-checks.
- b-ident: `mission lead-mcp [port]` serves it; a remote lead's words (MISSION_FAR_MISSION, MISSION_FAR_HOST; MISSION_LEAD
  and MISSION_LEAD_HOST before r-fix) count only when
  the tokens file has them; its ledger lines say `paseo-<id7>@<host name>`; who and liveness know remote leads.
- b-tunnel (removed by b-drop-ssh in mission/make-mission-works-cross-hosts; the Paseo link and a broker per host
  replaced it): server/lead-tunnel.ts, an ssh -R per host under `hosts` in the config file
  (`{"<name>": {"ssh": "<dest>", "serverId": "<id>", "port"?: N}}`), reopened with backoff and the old port; the ports
  go to `.lead-mcp.json` (0600) in the ledger dir; read it with readLeadState (null when its process is gone).
- b-checks: a mission whose lead holds a token for another host has its checks run there, whoever asks (ledger.checkRoute
  says where, Host.checkOn runs it: server/remote-check.ts): a Paseo terminal in the lead's cwd through Mission's daemon (hostLink), a mark per run. An
  unreachable host is "not run" (no result); evidence reads <host>:<path> with the sha256 from there. The probe has a
  step for it; test/remote-ledger.test.ts covers the ledger. Token store: server/lead-tokens.ts. Gaps on the leg.
- b-start (on main at 3bb964c): `mission start <p/s> --host <name>` makes the worktree of that host's clone
  and the lead there (src/mission/lead-cmds.ts hostStart, server/host-start.ts). The config needs, per host:
  `hosts.<name> = {ssh, serverId, port, projects: {<project>: "<clone path there>"}}`; `mission lead-mcp` must run here.
  The note "host: <name> (...; gen N)" sends the next start there; `--host here` comes back. A lead token blocks start
  and new until retire (also when the host is offline); retire revokes first. test/tinker/remote-start.test.ts covers it.
- proof (12-15, the human's yes): mission/hosts-proof (its page and handoff on main, 9db1ccf), started with
  `--host` on the real ssh host from a bin built in this worktree (dist/mission; the installed bin may lag). Its lead
  opened p1 with a failing check, made it pass there and closed it (the close result ran on that host), claimed a file
  (`mission who` here: "lead <id7>@<host>, live"), and got a send from here and answered twice. All through the MCP
  tools: the mission CLI is not on that host's PATH, and needs not be. The ledger is the evidence:
  `<ledgerDir>/mission/hosts-proof.jsonl`.
- s-shim (the human's yes 12-15, docs/research/hosts-shim.md): `start --host` puts `mission` (an sh launcher) and
  `mission.cjs` in `~/.local/share/mission/bin` on the host and the lead's token in `~/.local/state/mission/leads`
  (0600), over ssh stdin (server/lead-shim.ts). The lead commands go home through the tunnel with the same output and
  exit code (_meta.mission in the tool answer); the rest run at home. Checks there get it first on PATH; home not
  reached is "not run". lead-mcp runs a lead's reads at once (at most 4), its writes in order. Proven on the real host
  12-15 (hosts-proof gen 2: a check that calls mission during close, 3.7 s; retire archived the lead there and removed
  its file). The lead's own shell does not have it on PATH: its first prompt names the path.
- b-retire: the proof found retire ended with a silent exit 1 when the far lead was live (dirtyOf looked here for its
  agent record), after the token was revoked, leaving the lead there. dirtyOf now gets the ids without far.agentId; a
  failed archive there says to archive it by hand. Both cases are in test/tinker/remote-start.test.ts.
- r-fix (Fable's review, the human's yes 12-15): ledger.checkRoute (src/mission/ledger-cmds.ts) and mcp.refusal
  (cmds/mcp.ts) are Tinker operations with exit tests under test/tinker/. A check is not run here when the ledger says
  the lead works on another host with no token, or a lead there wrote it. A far lead that a retire could not archive
  (host offline) is parked in the tokens file: start refuses, the next retire archives it. The tokens file that cannot
  be read is an error, never "no leads". lead-mcp: a lock dir at start, a pid counts only if it is lead-mcp, a call
  queued after a revoke does not run. A stalled remote check is "not run". A host link opens in 8 s or is skipped for
  a minute (`<ledgerDir>/.hosts-offline.json`); start to that host and retire ask anyway. The tunnel is up when ssh's
  DEBUG1 line says the forward succeeded. Real-host rerun 12-15 17:00 (dist at a289f99, not installed): p3's close check ran
  there, both refusals right, retire archived the lead there. The offline host case is proven by test only.

## How
- The probe: `bun run build`, then `bun scripts/hosts-probe.ts` (about 30s). A is started by `mission daemon`, B by
  `paseo daemon start --home` with PASEO_NODE_ENV=development, for Paseo's `mock` provider (no login); mission daemon
  passes no PASEO_ variable on.
- Ship: `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`. Checks run on the main checkout, so a
  stream's check passes only once its commit is on main.

## Traps
- A proof run needs: the clone on the host (`git clone` once), `hosts.<name>` in the mission config file with a fixed
  port and the clone's path, and `mission lead-mcp` running here (it opens the tunnel). It runs as a background job of
  the lead that started it: stop it when the remote lead is retired.
- Backslashes in checks: since 28aebe5 `mission ledger --verify` runs each check as written, as close does (the human's
  yes, via mission/embed); it reaches a lead with the next install of the bin. Until then, and on the old plugin path
  (server/core, stamped), verify still doubles them: a bracket class (`'^[*][*]Pick'`) or `grep -F` works on both.
- scripts/hosts-smoke.ts is mission/embed's; the probe is a separate file so the two do not clash.
- The tunnel fails when the user's own ssh config has a LocalForward for that host that is already bound
  (ExitOnForwardFailure covers it too): keep a clean Host entry for the tunnel.
- tinker/exit counts only the tests of tinker.json's "tests" command (test/tinker/ and a few files): a test of a new
  operation's exits goes under test/tinker/, with exits({ file: process.env.TINKER_EXITS }) first in its scope.
- Paseo's `mock` provider refuses `mcpServers`: a test of a lead's MCP entry needs a real provider (a login) or a check
  of B's refusal message, as the probe does.
