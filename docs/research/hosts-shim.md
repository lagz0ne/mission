# A mission shim on other hosts (design, 12-15)

The question (mission/hosts, leg ask-shim): a lead on another host has the mission tools over HTTP only; checks,
scripts, hooks and the human at that host's shell cannot call `mission`. The pick: a thin shim per host that sends
the lead commands home over the tunnel, as kubectl sends to one API server with a token per user. Reviewed by a
fresh Fable agent on 12-15; its changes are folded in below.

## The model
- The command on the host, `~/.local/share/mission/bin/mission`, with no per-lead data in it; `start --host` puts it
  there over ssh each time (see As built).
- One token file per lead: `~/.local/state/mission/leads/<agentId>.json` (0600, in a 0700 folder; a fixed folder, see below):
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

## As built (12-15), after a second Fable review
- Two files: `mission`, an sh launcher (node 18 or later first, else `bun --no-env-file`, so a worktree's .env does
  not reach it), and `mission.cjs` (CommonJS by its name, so a `"type": "module"` package.json above does not break
  node). The install runs under `sh -c` whatever the login shell is, with temp names per process.
- The token folder is fixed, `~/.local/state/mission/leads`: an ssh session and an agent may see other XDG words.
- A read waits 10 s, twice; a home that hangs is "not run" well inside a check's 90 s.
- A 401 removes the token file only when home says "no lead has this token"; another program on that port is "not
  run", and the file stays. A shim version home does not speak is "not run" too.
- A lead's reads run at once, at most 4 (each runs a mission process at home); its writes one at a time; a batch in
  the order it came.
- `--` ends the flags, for a text that starts with `--`. Several token files for one folder (one left by a retire
  while the host was down): the newest is the lead.
- Not built yet: the `ledger` and `leg_show` tools (the shim says "run it at home"), and refusing a write while
  a call of the same lead runs: a check's writes are refused instead (MISSION_IN_CHECK); a hook's write waits behind
  that lead's running close.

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

## Far hooks (mediator-2 far-hold, 12-21)

`~/.local/share/mission/bin/mission-hook` sits beside the command: `mission-hook stop` asks home for the hold
(`mission/hold`, the facts of the turn only), `mission-hook session-start` gives the road, ledger and rules after a
compaction. A start writes the file; only `mission-setup --host <name>` puts it in the settings of Claude Code there.
Design and what changes on a host: docs/research/mediator-2/far-hold.md.

## A doer of a far lead (mediator-2 far-doer, 12-21)

Bug: a doer has its own `PASEO_AGENT_ID` and no token file. The shim then took the newest token file under its folder.
In a main checkout that was the token of another mission (a closed one). Writes were refused; reads went as that mission.

Now an agent with an id goes only as itself or as its own lead:

- Its own token file: it is the lead.
- Else this host's Paseo record of it (`$PASEO_HOME/agents/*/<id>.json`, else `~/.paseo`). It must run, name a
  mission (labels `project`, `mission`) and a parent (`paseo.parent-agent-id`). The parent's token file must be of
  that mission. Paseo gives a child no env word for its parent; the label is the only link.
- With `role=doer`: it reads and writes the ledger (leg, open, log, close, note, claim, free). It does not send, term or
  terms. The shim adds `x-mission-doer: <id>`; home runs the tool with `MISSION_FAR_DOER`, so the line says
  `paseo-<doer>@<host>`. Home refuses a doer's other tools too.
- Any other child (a worker): reads only. No record, or no match: refused. Never a token by the folder.

A shell with no id still reads by its folder, but only when the leads that work there are of one mission.

Trust: the same user can read the lead's token file. The doer word only narrows what a call may do and who it names.

At home a doer needs none of this: the command reads the caller's own Paseo labels (`callerMission`), so a doer's
labels name its mission, and it writes as itself.
