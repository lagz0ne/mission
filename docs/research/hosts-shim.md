# A mission shim on other hosts (design, 12-15)

The question (mission/hosts, leg ask-shim): a lead on another host has the mission tools over HTTP only; checks,
scripts, hooks and the human at that host's shell cannot call `mission`. The pick: a thin shim per host that sends
the lead commands home over the tunnel, as kubectl sends to one API server with a token per user. Reviewed by a
fresh Fable agent on 12-15; its changes are folded in below.

## The model
- One static file, `~/.local/share/mission/bin/mission` on the host, `#!/usr/bin/env bun` and valid under node 18+.
  No per-lead data in it. `start --host` installs it over ssh when its hash differs.
- One token file per lead: `${XDG_STATE_HOME:-~/.local/state}/mission/leads/<agentId>.json` (0600, in a 0700 folder):
  `{url, token, mission, cwd}`. Written over ssh stdin, never in a terminal's argv (other users there see argv).
- Lookup: `MISSION_LEAD_ID` (exported by remote-check's script), then `PASEO_AGENT_ID`, then the file whose cwd
  holds `$PWD`. With no id (the human's shell): reads only; writes say "run it at home".
- Commands: the 11 tools (road, leg, open, log, close, note, claim, free, who, rules, send) plus two new tools,
  `ledger {mission, all, verify}` (verify counts as a write) and `leg_show`. Everything else: "run it at home". No raw
  argv pass-through: it would skip the refusals.
- Parity: the tool result gains `_meta: {exit, out, err}` (additive); the shim replays both streams and the code.
- Read tools skip the lead's call queue, so a check that calls `mission road` during `close` does not hang; a shim
  write while a call runs is refused at once. `--verify` inside a check is refused (MISSION_IN_CHECK).
- Failures: home, tunnel or lead-mcp not reached: "mission: home not reached, not run", exit 75, and a mark in the
  file named by MISSION_NOT_RUN, so remote-check returns notRun, not a pass or a fail. A 401 (token revoked): "this
  lead is retired", the file is deleted, exit 1. A write with no answer is not retried ("check road first", 75).
- remote-check's script exports PATH (the shim's folder first), MISSION_LEAD_ID, MISSION_IN_CHECK, MISSION_NOT_RUN.
- Retire revokes the token, then removes the file over ssh, best effort.
- Multiple hosts: nothing new. `hosts` in the config is a map, one tunnel and fixed port each; tokens name their host.

## Options not taken
- A `/cli` endpoint that takes argv: exact parity for free, but a second guarded surface.
- The full CLI on each host with the ledger over the network: two code paths for every command.
- Each host runs `mission` over ssh to home: hosts would need keys into home, the trust the picks ruled out.
- A shell function injected by remote-check: checks only, not hooks or the human.

## Open risks
- `PASEO_AGENT_ID` in the far agent's shell: set for agents here (same Paseo version), not yet seen there.
- The token is a second copy on that host (it is already in the agent's record there); 0600 keeps other users out.
- New tools grow tools/list for every lead.

## Test plan
- Unit: for each tool the shim's parse of mcp.argv(a) gives a back (empty --under and --waits too); _meta matches the
  CLI; a read during a held close returns; a 401 deletes the file; a refused connection gives 75 and notRun through
  runRemoteCheck; the human path refuses writes; --verify in a check is refused.
- Real host: start --host; open a stream whose check is `mission road <p/s> | grep -q now`; close it; stop lead-mcp
  and verify: "not run"; retire, then the shim says retired and the file is gone.
